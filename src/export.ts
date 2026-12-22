// Export a note as one .mdz (or .zip, the same bytes): the note, its images
// and attachments, with links fixed up for inside the archive. The vault is
// never changed, except for the new file when it's saved there.

import { App, ButtonComponent, getLinkpath, Modal, Notice, Platform, Setting, TFile } from 'obsidian';
import { MdzArchiveCore, MdzPackagerCore } from '@mdzip/core-js';
import { availablePath, type ArchiveImage, noteDirOf, packEmbeddedImages, vaultLookup } from './convert';
import { safeFileStem } from './images';
import { rewriteForArchive } from './link-rewrite';
import { imageCount, scanMarkdownWebImages, type MdzipWebImageDownloadResult } from './web-images';
import { badgesNote, downloadWithProgress, WEB_IMAGES_HINT, WebImagesResultModal } from './web-images-ui';

export type ExportFormat = 'mdz' | 'zip';
/** `vault`: next to the note. `folder`: a folder on this computer (desktop only). */
export type ExportDestination = 'vault' | 'folder';
/** Which linked notes go in too: none, the ones the note links to, or everything reachable from it. */
export type LinkedNotes = 'none' | 'direct' | 'all';
/**
 * `document`: one publication opening on the note; the other notes are its
 * parts. `project`: notes that each stand on their own (spec Section 5.7).
 */
export type ArchiveMode = 'document' | 'project';

/** Where the dialog's "Which to choose?" goes: mdzip.org's explanation of the two archive types (a share link, stable across site changes). */
export const ARCHIVE_TYPE_HELP = 'https://mdzip.org/modes';
/** Where the Format help's "MDZip apps" goes: mdzip.org's list of apps and tools that open .mdz. */
export const MDZ_APPS = 'https://mdzip.org/apps';

/** The export dialog's choices, remembered in the plugin settings. */
export interface ExportChoices {
  format: ExportFormat;
  destination: ExportDestination;
  /** The folder for `folder`; empty means the Downloads folder. */
  folder: string;
  notes: LinkedNotes;
  /** Download the notes' images from the web into the file (asked only when they have some). */
  webImages: boolean;
  /** Record where each downloaded image came from, in the manifest's `assetSources`. */
  recordSources: boolean;
}

export const DEFAULT_EXPORT: ExportChoices = {
  format: 'mdz',
  destination: 'folder',
  folder: '',
  notes: 'direct',
  webImages: true,
  recordSources: true,
};

/** The most notes one export takes, so "everything" in a big vault stays sane. */
const MAX_NOTES = 500;

/** What went into an export. */
interface Built {
  bytes: ArrayBuffer;
  notes: number;
  images: number;
  attachments: number;
  project: boolean;
}

/**
 * The notes an export takes: the note itself, then the notes it links to
 * (links, embeds and properties), breadth-first, to the chosen depth.
 */
export function collectNotes(app: App, file: TFile, depth: LinkedNotes): TFile[] {
  const out = [file];
  const seen = new Set([file.path]);
  const levels = depth === 'none' ? 0 : depth === 'direct' ? 1 : Infinity;
  let frontier = [file];
  for (let level = 0; level < levels && frontier.length; level++) {
    const next: TFile[] = [];
    for (const note of frontier) {
      const cache = app.metadataCache.getFileCache(note);
      const refs = [...(cache?.links ?? []), ...(cache?.embeds ?? []), ...(cache?.frontmatterLinks ?? [])];
      for (const ref of refs) {
        const dest = app.metadataCache.getFirstLinkpathDest(getLinkpath(ref.link), note.path);
        if (!dest || dest.extension.toLowerCase() !== 'md' || seen.has(dest.path)) continue;
        seen.add(dest.path);
        out.push(dest);
        next.push(dest);
        if (out.length >= MAX_NOTES) return out;
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * The archive type an export suggests. Exporting a note shares that note: the
 * notes it links to are its supporting material, so it's a document. Following
 * links all the way down exports a web of notes, which is a project.
 */
export function suggestMode(depth: LinkedNotes): { mode: ArchiveMode; why: string } {
  return depth === 'all'
    ? { mode: 'project', why: "you're exporting everything it leads to" }
    : { mode: 'document', why: "you're sharing this note" };
}

/** Linked files that stay links rather than being copied into an export. */
const NOT_ATTACHMENTS = new Set(['md', 'markdown', 'mdz', 'canvas', 'base']);

/** The archive folder for an attachment, by type (spec Section 8.1). */
function attachmentFolder(ext: string): string {
  if (MdzArchiveCore.IMAGE_MIME_TYPES[ext]) return 'images';
  if (ext === 'pdf') return 'pdf';
  if (['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus', '3gp'].includes(ext)) return 'audio';
  if (['mp4', 'webm', 'mov', 'mkv', 'ogv'].includes(ext)) return 'video';
  return 'files';
}

/**
 * Build the archive for a note. One note: a document archive with the note
 * as `index.md`. With linked notes: an archive of type `mode` (suggested by
 * default) opening on the note, the others at their paths from its folder (or under `notes/` when they're
 * elsewhere in the vault). Images and attachments are copied in once each,
 * and every note's links are rewritten for its place in the archive.
 */
export async function buildNoteExport(
  app: App,
  file: TFile,
  title: string,
  depth: LinkedNotes = 'none',
  mode?: ArchiveMode
): Promise<Built> {
  const notes = collectNotes(app, file, depth);
  const archiveDir = noteDirOf(file);
  const several = notes.length > 1;
  const project = several && (mode ?? suggestMode(depth).mode) === 'project';

  const notePaths = new Map<string, string>();
  for (const note of notes) {
    let path: string;
    if (note === file) path = several ? file.name : 'index.md';
    else if (archiveDir && !note.path.startsWith(`${archiveDir}/`)) path = `notes/${note.path}`;
    else path = archiveDir ? note.path.slice(archiveDir.length + 1) : note.path;
    notePaths.set(note.path, path);
  }

  const taken = new Set([...notePaths.values()].map((p) => p.toLowerCase()));
  const claimIn = (folder: string, stem: string, ext: string) => {
    let path = `${folder}/${stem}.${ext}`;
    for (let n = 1; taken.has(path.toLowerCase()); n++) path = `${folder}/${stem}-${n}.${ext}`;
    taken.add(path.toLowerCase());
    return path;
  };
  // Vault path → archive path, shared by every note so each file goes in once.
  const imagePaths = new Map<string, string>();
  const attachmentPaths = new Map<string, string | null>();
  const placeAttachment = (vaultPath: string): string | null => {
    const image = imagePaths.get(vaultPath);
    if (image) return image;
    if (!attachmentPaths.has(vaultPath)) {
      const f = app.vault.getAbstractFileByPath(vaultPath);
      const ext = f instanceof TFile ? f.extension.toLowerCase() : '';
      attachmentPaths.set(
        vaultPath,
        f instanceof TFile && !NOT_ATTACHMENTS.has(ext)
          ? claimIn(attachmentFolder(ext), safeFileStem(f.basename) || 'file', ext)
          : null
      );
    }
    return attachmentPaths.get(vaultPath) ?? null;
  };

  const entries: { path: string; text?: string; data?: Uint8Array }[] = [];
  const images: ArchiveImage[] = [];
  for (const note of notes) {
    const docPath = notePaths.get(note.path)!;
    const packed = await packEmbeddedImages(
      app,
      note,
      await app.vault.read(note),
      (stem, ext) => claimIn('images', stem, ext),
      new Set(),
      imagePaths
    );
    images.push(...packed.images);
    const text = rewriteForArchive(packed.text, {
      noteDir: noteDirOf(note),
      docPath,
      archiveDir,
      lookup: vaultLookup(app, note),
      place: (vaultPath) => notePaths.get(vaultPath) ?? placeAttachment(vaultPath),
      rootPaths: new Set(imagePaths.values()),
      wikiToMarkdown: true,
    });
    entries.push({ path: docPath, text });
  }
  let attachments = 0;
  for (const [vaultPath, path] of attachmentPaths) {
    const f = app.vault.getAbstractFileByPath(vaultPath);
    if (!path || !(f instanceof TFile)) continue;
    entries.push({ path, data: new Uint8Array(await app.vault.readBinary(f)) });
    attachments++;
  }
  entries.push(...images.map((img) => ({ path: img.path, data: img.data })));

  const result = await MdzPackagerCore.buildArchive(entries, title, {
    createIndex: false,
    mapFiles: false,
    filters: ['**/*'],
    mode: project ? 'project' : 'document',
    entryPoint: notePaths.get(file.path)!,
    title,
  });
  return { bytes: await result.blob.arrayBuffer(), notes: notes.length, images: images.length, attachments, project };
}

// ---- Files outside the vault (desktop only) ----

// Node and Electron exist only on desktop, so they're loaded on demand through window.require.
type NodeFs = { existsSync(p: string): boolean; statSync(p: string): { isDirectory(): boolean }; promises: { writeFile(p: string, d: Uint8Array): Promise<void> } };
const nodeRequire = (id: string): unknown => (window as unknown as { require?: (id: string) => unknown }).require?.(id);
const fs = () => nodeRequire('fs') as NodeFs;
const nodePath = () => nodeRequire('path') as { join(...p: string[]): string };
const os = () => nodeRequire('os') as { homedir(): string };

/** Electron's remote module, when plugins can reach it. */
type Remote = {
  app?: { getPath(name: string): string };
  dialog?: { showOpenDialog(o: object): Promise<{ canceled: boolean; filePaths: string[] }> };
};
function remote(): Remote | undefined {
  return (nodeRequire('electron') as { remote?: Remote } | undefined)?.remote ??
    safe(() => nodeRequire('@electron/remote') as Remote);
}

/** The user's Downloads folder (wherever the system keeps it), else their home folder. */
function downloadsFolder(): string {
  const system = safe(() => remote()?.app?.getPath('downloads'));
  if (system) return system;
  const home = os().homedir();
  const guess = nodePath().join(home, 'Downloads');
  return fs().existsSync(guess) ? guess : home;
}

/** A folder picker, when Electron offers one to plugins; null otherwise. */
function folderPicker(): ((start: string) => Promise<string | null>) | null {
  const dialog = safe(() => remote()?.dialog);
  if (!dialog) return null;
  return async (start) => {
    const r = await dialog.showOpenDialog({ defaultPath: start, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  };
}

/** Show a file in the system file manager, if Electron lets us. */
function showInFolder(path: string): boolean {
  const shell = (nodeRequire('electron') as { shell?: { showItemInFolder(p: string): void } } | undefined)?.shell;
  if (!shell) return false;
  shell.showItemInFolder(path);
  return true;
}

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

/** `folder/name.ext`, or `name 1.ext`, `name 2.ext`, … if that's taken, on disk. */
function availableDiskPath(folder: string, name: string, ext: string): string {
  const path = nodePath();
  let file = path.join(folder, `${name}.${ext}`);
  for (let n = 1; fs().existsSync(file); n++) file = path.join(folder, `${name} ${n}.${ext}`);
  return file;
}

/** Whether exports can be saved outside the vault here. */
export function canSaveOutsideVault(): boolean {
  return Platform.isDesktopApp && !!safe(() => fs()?.promises);
}

// ---- Exporting ----

/** Whether a name has a character a file name can't have on Windows, macOS or Linux: \ / : * ? " < > | or a control character. */
const hasBadNameChar = (name: string): boolean =>
  /[\\/:*?"<>|]/.test(name) || [...name].some((c) => c.charCodeAt(0) < 0x20);

/**
 * Export `file` with the given name and choices: build it, save it without
 * overwriting anything, and say where it went.
 */
export async function exportNote(
  app: App,
  file: TFile,
  name: string,
  choices: ExportChoices,
  mode?: ArchiveMode
): Promise<string | null> {
  try {
    const built = await buildNoteExport(app, file, name, choices.notes, mode);
    // Images from the web, if the user chose to download them (the dialog
    // only offers it when there are some).
    let web: MdzipWebImageDownloadResult | null = null;
    if (choices.webImages) {
      web = await downloadWithProgress(app, built.bytes, choices.recordSources);
      if (!web.canceled && web.added.length) built.bytes = web.bytes.slice().buffer as ArrayBuffer;
    }
    const ext = choices.format;
    let saved: string;
    let onDisk = false;
    if (choices.destination === 'folder' && canSaveOutsideVault()) {
      const folder = choices.folder || downloadsFolder();
      if (!fs().existsSync(folder) || !fs().statSync(folder).isDirectory()) throw new Error(`The folder ${folder} doesn't exist.`);
      saved = availableDiskPath(folder, name, ext);
      await fs().promises.writeFile(saved, new Uint8Array(built.bytes));
      onDisk = true;
    } else {
      saved = availablePath(app, file.parent?.path ?? '', name, ext);
      await app.vault.createBinary(saved, built.bytes);
    }

    const counts = [
      plural(built.notes - 1, 'linked note'),
      plural(built.images, 'image'),
      plural(web?.added.length ?? 0, 'image') && `${plural(web?.added.length ?? 0, 'image')} from the web`,
      plural(built.attachments, 'attachment'),
    ].filter(Boolean);
    const fragment = createFragment((f) => {
      f.appendText(`Exported ${saved}` + (counts.length ? ` with ${listOf(counts)}` : '') + (built.project ? ', as a project' : '') + '.');
      if (!onDisk && ext === 'zip') f.appendText(" Obsidian doesn't list .zip files; find it in the vault's folder.");
      if (web?.canceled) f.appendText(' Downloading was canceled, so its images from the web still load from the web.');
      if (onDisk) {
        f.createEl('br');
        const link = f.createEl('a', { text: 'Show in folder', href: '#' });
        link.addEventListener('click', (e) => {
          e.preventDefault();
          if (!showInFolder(saved)) new Notice(saved);
        });
      }
    });
    new Notice(fragment, 8000);
    if (web && !web.canceled && web.failed.length) {
      new WebImagesResultModal(app, web, `The file was saved as ${saved}.`).open();
    }
    return saved;
  } catch (err) {
    new Notice(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** `a`, `a and b`, `a, b and c`. */
function listOf(items: string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** `3 images`, `1 image`, or '' for none. */
function plural(n: number, word: string): string {
  return n ? `${n} ${word}${n === 1 ? '' : 's'}` : '';
}

/** The Export dialog: name, format, and where to save. */
export class ExportModal extends Modal {
  constructor(
    app: App,
    private file: TFile,
    private choices: ExportChoices,
    /** Called with the choices made, to remember them, and the export's path (null if it failed). */
    private onDone: (choices: ExportChoices, saved: string | null) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    const c = { ...this.choices };
    const outside = canSaveOutsideVault();
    if (!outside) c.destination = 'vault';
    let name = this.file.basename;
    let exportButton: ButtonComponent | undefined;

    this.setTitle(`Export ${this.file.basename}`);
    contentEl.createEl('p', {
      text: 'One file with the note, its images and attachments, and the notes it links to if you like. Your notes stay as they are.',
    });

    const nameSetting = new Setting(contentEl).setName('File name');
    const checkName = () => {
      const bad = !name.trim() ? 'Enter a name.' : hasBadNameChar(name) ? 'A file name can\'t contain \\ / : * ? " < > |' : '';
      nameSetting.setDesc(bad || `${name.trim()}.${c.format}`);
      nameSetting.descEl.toggleClass('mdz-path-prompt-error', !!bad);
      exportButton?.setDisabled(!!bad);
      return !bad;
    };
    nameSetting.addText((t) =>
      t.setValue(name).onChange((v) => {
        name = v;
        checkName();
      })
    );

    const formatSetting = new Setting(contentEl).setName('Format');
    formatSetting.descEl.appendText("It's the same file either way. A .zip opens with any zip tool, anywhere. An .mdz opens in ");
    formatSetting.descEl.createEl('a', { text: 'MDZip apps', href: MDZ_APPS });
    formatSetting.descEl.appendText(', and a zip tool can still open it.');
    formatSetting
      .addDropdown((d) =>
        d
          .addOptions({ mdz: '.mdz', zip: '.zip' })
          .setValue(c.format)
          .onChange((v) => {
            c.format = v as ExportFormat;
            checkName();
          })
      );

    const notesSetting = new Setting(contentEl).setName('Linked notes');
    const notesWatchers: (() => void)[] = [];
    // The archive type follows the suggestion until it's picked by hand. It
    // isn't remembered: what fits depends on the note.
    const typeSetting = new Setting(contentEl).setName('Archive type');
    let picked: ArchiveMode | null = null;
    let mode: ArchiveMode = 'document';
    let typeDropdown: { setValue(v: string): unknown } | undefined;
    const describeType = (suggested: { mode: ArchiveMode; why: string }) => {
      typeSetting.descEl.empty();
      typeSetting.descEl.appendText(
        mode === 'document'
          ? 'One document: this note, with the notes it links to as supporting material. '
          : 'A set of separate notes to move between, opening on this note. '
      );
      typeSetting.descEl.appendText(
        mode === suggested.mode ? `Suggested, since ${suggested.why}. ` : `Suggested: ${suggested.mode}, since ${suggested.why}. `
      );
      typeSetting.descEl.createEl('a', { text: 'Which to choose?', href: ARCHIVE_TYPE_HELP });
    };
    const describeNotes = () => {
      const notes = collectNotes(this.app, this.file, c.notes);
      const n = notes.length - 1;
      const suggested = suggestMode(c.notes);
      mode = picked ?? suggested.mode;
      typeDropdown?.setValue(mode);
      typeSetting.settingEl.toggle(n > 0);
      describeType(suggested);
      const more = n >= MAX_NOTES - 1 ? ' (the most one export takes)' : '';
      notesSetting.setDesc(
        c.notes === 'none'
          ? 'Just this note. Links to other notes stay links to your vault.'
          : n
            ? `Adds ${plural(n, 'note')}${more}, with their images and attachments.`
            : "This note doesn't link to any other notes."
      );
    };
    notesSetting.addDropdown((d) =>
      d
        .addOptions({ none: 'None', direct: 'Notes it links to', all: 'Everything it links to, all the way down' })
        .setValue(c.notes)
        .onChange((v) => {
          c.notes = v as LinkedNotes;
          describeNotes();
          for (const watch of notesWatchers) watch();
        })
    );
    // Keep the type row under "Linked notes".
    contentEl.appendChild(typeSetting.settingEl);
    typeSetting.addDropdown((d) => {
      typeDropdown = d;
      d.addOptions({ document: 'Document', project: 'Project' }).onChange((v) => {
        picked = v as ArchiveMode;
        describeNotes();
      });
    });
    describeNotes();

    // Images from the web: offered when the notes going in use some.
    const webSetting = new Setting(contentEl).setName('Images from the web');
    const recordSetting = new Setting(contentEl)
      .setName('Note where each one came from')
      .setDesc("Records each image's web address in the file's manifest.")
      .addToggle((t) => t.setValue(c.recordSources).onChange((v) => (c.recordSources = v)));
    recordSetting.settingEl.addClass('mdz-setting-indent');
    webSetting.addToggle((t) =>
      t.setValue(c.webImages).onChange((v) => {
        c.webImages = v;
        showRecord();
      })
    );
    let webCount = 0;
    const showRecord = () => recordSetting.settingEl.toggle(webCount > 0 && c.webImages);
    let scanRun = 0;
    const describeWeb = async () => {
      const run = ++scanRun;
      const texts = await Promise.all(collectNotes(this.app, this.file, c.notes).map((n) => this.app.vault.cachedRead(n)));
      if (run !== scanRun) return;
      const scan = scanMarkdownWebImages(...texts);
      const using = texts.filter((t) => scanMarkdownWebImages(t).urls.length).length;
      webCount = scan.urls.length;
      webSetting.settingEl.toggle(webCount > 0);
      webSetting.descEl.empty();
      webSetting.descEl.appendText(
        `${using > 1 ? `These ${using} notes use` : 'The note uses'} ${imageCount(webCount)} from the web. Download them into the file? `
      );
      const badges = badgesNote(scan.badges.length);
      if (badges) webSetting.descEl.appendText(`${badges} `);
      webSetting.descEl.appendText(WEB_IMAGES_HINT);
      showRecord();
    };
    webSetting.settingEl.toggle(false);
    recordSetting.settingEl.toggle(false);
    void describeWeb();
    notesWatchers.push(() => void describeWeb());

    if (outside) {
      const folderSetting = new Setting(contentEl).setName('Folder');
      const showFolder = () => {
        folderSetting.settingEl.toggle(c.destination === 'folder');
      };
      new Setting(contentEl)
        .setName('Save to')
        .addDropdown((d) =>
          d
            .addOptions({ folder: 'A folder on this computer', vault: 'Next to the note, in the vault' })
            .setValue(c.destination)
            .onChange((v) => {
              c.destination = v as ExportDestination;
              showFolder();
            })
        );
      // Keep the folder row under "Save to".
      contentEl.appendChild(folderSetting.settingEl);
      folderSetting.addText((t) => {
        t.setPlaceholder(downloadsFolder())
          .setValue(c.folder)
          .onChange((v) => (c.folder = v.trim()));
        const pick = folderPicker();
        if (pick) {
          folderSetting.addButton((b) =>
            b.setButtonText('Browse…').onClick(async () => {
              const chosen = await pick(c.folder || downloadsFolder());
              if (chosen) {
                c.folder = chosen;
                t.setValue(chosen);
              }
            })
          );
        }
      });
      showFolder();
    }

    const run = async () => {
      if (!checkName()) return;
      exportButton?.setDisabled(true);
      // Download only when the dialog offered it.
      const saved = await exportNote(this.app, this.file, name.trim(), { ...c, webImages: c.webImages && webCount > 0 }, mode);
      this.onDone(c, saved);
      if (saved) this.close();
      else exportButton?.setDisabled(false);
    };
    new Setting(contentEl).addButton((b) => {
      exportButton = b;
      b.setButtonText('Export').setCta().onClick(() => void run());
    });
    contentEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && (e.target as HTMLElement).tagName === 'INPUT') {
        e.preventDefault();
        void run();
      }
    });
    checkName();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
