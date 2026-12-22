// Downloading a document's web images into an .mdz, in Obsidian: the offer,
// the progress dialog and the result, as in MDZip Studio's Download Web
// Images. Used by Export and by the "Download web images" command for an
// archive. Nothing is downloaded until the user says so.

import { App, Modal, Notice, requestUrl, Setting, TFile } from 'obsidian';
import { changeArchive, viewsOf } from './support-files';
import {
  downloadWebImagesIntoArchive,
  imageCount,
  scanArchiveWebImages,
  shortImageUrl,
  webImageFailureText,
  webImageResultSummary,
  type MdzipWebImageDownloadResult,
  type MdzipWebImageFetcher,
  type MdzipWebImageFetchResult,
} from './web-images';
import { webImageFetcher, type ImageRequest } from './web-image-fetch';

/** The line under every offer. */
export const WEB_IMAGES_HINT = "Downloading contacts those websites. Only copy images you're allowed to share.";

/** Downloads through Obsidian's requestUrl: no CORS limits, and it works on mobile. */
export function obsidianFetcher(): MdzipWebImageFetcher {
  return webImageFetcher(requestUrl as unknown as ImageRequest);
}

/** A fetcher that asks `fetch` once per URL and remembers the answer, so a second pass doesn't go back to the web. */
function remembering(fetch: MdzipWebImageFetcher): MdzipWebImageFetcher {
  const seen = new Map<string, Promise<MdzipWebImageFetchResult>>();
  return (url, options) => {
    let result = seen.get(url);
    if (!result) {
      result = fetch(url, options);
      seen.set(url, result);
    }
    return result;
  };
}

/** `1 status badge stays a link…`, or '' for none. */
export function badgesNote(badges: number): string {
  if (!badges) return '';
  return `${badges === 1 ? '1 status badge stays a link' : `${badges} status badges stay links`}, since it's meant to show the latest status.`;
}

/**
 * Download the web images of an archive (its bytes), showing progress with a
 * Cancel button. Canceling leaves the bytes as they were (`canceled` is set).
 */
export async function downloadWithProgress(
  app: App,
  bytes: Uint8Array | ArrayBuffer,
  recordSources: boolean,
  fetchImage: MdzipWebImageFetcher = obsidianFetcher()
): Promise<MdzipWebImageDownloadResult> {
  const controller = new AbortController();
  const progress = new ProgressModal(app, () => controller.abort());
  progress.open();
  try {
    return await downloadWebImagesIntoArchive(bytes, fetchImage, {
      recordSources,
      signal: controller.signal,
      onProgress: (p) => progress.update(p.done, p.total),
    });
  } finally {
    progress.finish();
  }
}

/** "Downloading 3 of 10…", with Cancel. */
class ProgressModal extends Modal {
  private line!: HTMLElement;
  private bar!: HTMLProgressElement;
  private done = false;

  constructor(app: App, private onCancel: () => void) {
    super(app);
  }

  onOpen(): void {
    this.setTitle('Downloading images');
    this.line = this.contentEl.createEl('p', { text: 'Starting…' });
    this.bar = this.contentEl.createEl('progress', { cls: 'mdz-web-images-progress' });
    new Setting(this.contentEl).addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()));
  }

  update(done: number, total: number): void {
    if (!this.line) return;
    this.line.setText(`Downloading ${done < total ? done + 1 : total} of ${total}…`);
    this.bar.max = total || 1;
    this.bar.value = done;
  }

  /** Close without counting it as a cancel. */
  finish(): void {
    this.done = true;
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.done) this.onCancel();
  }
}

/** What happened: what was added, and each image that wasn't, with why. */
export class WebImagesResultModal extends Modal {
  constructor(
    app: App,
    private result: Pick<MdzipWebImageDownloadResult, 'added' | 'failed'>,
    /** A line after the list, e.g. where the file was saved. */
    private footnote = ''
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle('Images from the web');
    contentEl.createEl('p', { text: webImageResultSummary(this.result) });
    if (this.result.failed.length) {
      const list = contentEl.createEl('ul', { cls: 'mdz-web-images-failures' });
      for (const item of this.result.failed) {
        const li = list.createEl('li');
        li.createEl('code', { text: shortImageUrl(item.url), attr: { title: item.url } });
        li.appendText(` — ${webImageFailureText(item.reason, item.status)}`);
      }
    }
    if (this.footnote) contentEl.createEl('p', { text: this.footnote, cls: 'setting-item-description' });
    new Setting(contentEl).addButton((b) => b.setButtonText('OK').setCta().onClick(() => this.close()));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** "Download them into the file?", for an archive that's already made. */
class WebImagesOfferModal extends Modal {
  private decided = false;

  constructor(
    app: App,
    private count: number,
    private badges: number,
    private recordSources: boolean,
    private onDecide: (download: boolean, recordSources: boolean) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle('Images from the web');
    contentEl.createEl('p', {
      text: `This archive uses ${imageCount(this.count)} from the web. They still load from their websites, so the file isn't self-contained. Download them into the file?`,
    });
    const badges = badgesNote(this.badges);
    if (badges) contentEl.createEl('p', { text: badges, cls: 'setting-item-description' });
    let record = this.recordSources;
    new Setting(contentEl)
      .setName('Note where each one came from')
      .setDesc("Records each image's web address in the archive's manifest.")
      .addToggle((t) => t.setValue(record).onChange((v) => (record = v)));
    contentEl.createEl('p', { text: WEB_IMAGES_HINT, cls: 'setting-item-description' });
    new Setting(contentEl)
      .addButton((b) => b.setButtonText('Not now').onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText('Download')
          .setCta()
          .onClick(() => {
            this.decided = true;
            this.close();
            this.onDecide(true, record);
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.decided) this.onDecide(false, this.recordSources);
  }
}

/**
 * Offer to download an archive's web images into it; on yes, download them
 * and save the archive. `recordSources` is the toggle's starting value;
 * `remember` gets what the user picked.
 */
export async function downloadWebImagesIntoFile(
  app: App,
  file: TFile,
  recordSources: boolean,
  remember: (recordSources: boolean) => void,
  /** Say nothing when there's nothing to download (after Convert to MDZip). */
  quiet = false
): Promise<void> {
  try {
    // Save open tabs first, so the scan sees the latest text.
    for (const view of viewsOf(app, file)) await view.save();
    const scan = await scanArchiveWebImages(await app.vault.readBinary(file));
    if (!scan.urls.length) {
      if (quiet) return;
      new Notice(
        scan.badges.length
          ? `${file.name} has no images from the web to download. ${badgesNote(scan.badges.length)}`
          : `${file.name} has no images from the web.`
      );
      return;
    }
    const choice = await new Promise<{ download: boolean; record: boolean }>((resolve) =>
      new WebImagesOfferModal(app, scan.urls.length, scan.badges.length, recordSources, (download, record) =>
        resolve({ download, record })
      ).open()
    );
    if (!choice.download) return;
    remember(choice.record);

    // Download outside the archive's write queue, then apply to the archive as
    // it is by then: the second pass reuses the answers, so it doesn't go back
    // to the web (unless the text gained new images meanwhile).
    const fetchImage = remembering(obsidianFetcher());
    const first = await downloadWithProgress(app, await app.vault.readBinary(file), choice.record, fetchImage);
    if (first.canceled) {
      new Notice('Canceled. Nothing was added.');
      return;
    }
    let result = first;
    if (first.added.length) {
      await changeArchive(app, file, async (bytes) => {
        result = await downloadWebImagesIntoArchive(bytes, fetchImage, { recordSources: choice.record });
        return result.bytes.slice().buffer as ArrayBuffer;
      });
    }
    new WebImagesResultModal(app, result).open();
  } catch (err) {
    new Notice(`Downloading images failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
