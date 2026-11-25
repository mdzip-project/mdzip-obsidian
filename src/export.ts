// Export a note as one .mdz (or .zip, the same bytes): the note, its images
// and attachments, with links fixed up for inside the archive. The vault is
// never changed, except for the new file when it's saved there.

import { App, ButtonComponent, Modal, Notice, Platform, Setting, TFile } from 'obsidian';
import { MdzPackagerCore } from '@mdzip/core-js';
import { availablePath, packNote } from './convert';

export type ExportFormat = 'mdz' | 'zip';
/** `vault`: next to the note. `folder`: a folder on this computer (desktop only). */
export type ExportDestination = 'vault' | 'folder';

/** The export dialog's choices, remembered in the plugin settings. */
export interface ExportChoices {
  format: ExportFormat;
  destination: ExportDestination;
  /** The folder for `folder`; empty means the Downloads folder. */
  folder: string;
}

export const DEFAULT_EXPORT: ExportChoices = { format: 'mdz', destination: 'folder', folder: '' };

/** What went into an export. */
interface Built {
  bytes: ArrayBuffer;
  images: number;
  attachments: number;
}

/** Build the archive for a note. */
export async function buildNoteExport(app: App, file: TFile, title: string): Promise<Built> {
  const { text, images, attachments } = await packNote(app, file, await app.vault.read(file));
  const result = await MdzPackagerCore.buildArchive(
    [{ path: 'index.md', text }, ...[...images, ...attachments].map((f) => ({ path: f.path, data: f.data }))],
    title,
    { createIndex: false, mapFiles: false, filters: ['**/*'], mode: 'document', entryPoint: 'index.md', title }
  );
  return { bytes: await result.blob.arrayBuffer(), images: images.length, attachments: attachments.length };
}

// ---- Files outside the vault (desktop only) ----

/* eslint-disable @typescript-eslint/no-require-imports -- Node and Electron exist only on desktop; loaded on demand. */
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
  return ((nodeRequire('electron') as { remote?: Remote } | undefined)?.remote ??
    safe(() => nodeRequire('@electron/remote') as Remote)) as Remote | undefined;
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
/* eslint-enable @typescript-eslint/no-require-imports */

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

/** `folder/name.ext`, or `name 1.ext`, `name 2.ext`, … if that's taken, on disk. */
function availableDiskPath(folder: string, name: string, ext: string): string {
  const join = nodePath().join;
  let path = join(folder, `${name}.${ext}`);
  for (let n = 1; fs().existsSync(path); n++) path = join(folder, `${name} ${n}.${ext}`);
  return path;
}

/** Whether exports can be saved outside the vault here. */
export function canSaveOutsideVault(): boolean {
  return Platform.isDesktopApp && !!safe(() => fs()?.promises);
}

// ---- Exporting ----

/** Characters a file name can't have on Windows, macOS or Linux. */
const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f]/;

/**
 * Export `file` with the given name and choices: build it, save it without
 * overwriting anything, and say where it went.
 */
export async function exportNote(app: App, file: TFile, name: string, choices: ExportChoices): Promise<string | null> {
  try {
    const built = await buildNoteExport(app, file, name);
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

    const counts = [plural(built.images, 'image'), plural(built.attachments, 'attachment')].filter(Boolean);
    const fragment = createFragment((f) => {
      f.appendText(`Exported ${saved}` + (counts.length ? ` with ${counts.join(' and ')}` : '') + '.');
      if (!onDisk && ext === 'zip') f.appendText(" Obsidian doesn't list .zip files; find it in the vault's folder.");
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
    return saved;
  } catch (err) {
    new Notice(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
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
      text: 'One file with the note, its images and attachments. Your notes stay as they are.',
    });

    const nameSetting = new Setting(contentEl).setName('File name');
    const checkName = () => {
      const bad = !name.trim() ? 'Enter a name.' : BAD_NAME.test(name) ? 'A file name can\'t contain \\ / : * ? " < > |' : '';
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

    new Setting(contentEl)
      .setName('Format')
      .setDesc("Export as .mdz or .zip: it's the same file either way. A .zip opens with a double-click anywhere; an .mdz opens in MDZip apps.")
      .addDropdown((d) =>
        d
          .addOptions({ mdz: '.mdz', zip: '.zip' })
          .setValue(c.format)
          .onChange((v) => {
            c.format = v as ExportFormat;
            checkName();
          })
      );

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
      const saved = await exportNote(this.app, this.file, name.trim(), c);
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
