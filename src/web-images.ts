// Images from the web in an .mdz (spec Section 9.2): find them, and copy them
// into the archive with their links rewritten to the packaged copies.
//
// A port of @mdzip/editor's web-images.ts (2.8.0), the logic behind MDZip
// Studio's Download Web Images. The editor finds images with CodeMirror's
// Markdown parser, which this plugin doesn't bundle, so `findImageSources`
// here is a small scanner instead; the rest follows the editor line for line,
// with the same names, limits, failure reasons and manifest record, so the
// two can be swapped if this logic moves into @mdzip/core-js.
//
// The download itself is passed in (in Obsidian, `requestUrl`; see
// web-image-fetch.ts). Kept free of Obsidian imports so it can be tested
// directly.

import { MdzArchiveCore, type MdzManifest } from '@mdzip/core-js';

export type MdzipWebImageKind = 'markdown' | 'html' | 'reference';

/** One place in a Markdown document whose image address is a web URL. */
export interface MdzipWebImageReference {
  /** The URL as written (angle brackets removed). */
  url: string;
  /** Range of the address in the document, half-open. Only this range is rewritten. */
  from: number;
  to: number;
  /**
   * `markdown` for `![alt](url)`, `html` for `<img src="url">`, `reference`
   * for the `[label]: url` definition an image like `![alt][label]` uses.
   */
  kind: MdzipWebImageKind;
  /** A status badge (shields.io and the like): meant to stay live, so it's left as a link. */
  badge: boolean;
}

const WEB_URL_RE = /^https?:\/\//i;

// Badges show live status, so copying them would freeze them. Hosts that serve
// only badges, plus the badge paths of CI and coverage services.
const BADGE_HOSTS = new Set([
  'img.shields.io',
  'shields.io',
  'badgen.net',
  'flat.badgen.net',
  'badge.fury.io',
  'forthebadge.com',
  'api.netlify.com',
  'app.codacy.com',
  'api.codacy.com',
  'deepsource.io',
  'app.deepsource.com',
  'snyk.io',
  'sonarcloud.io',
  'img.badgesize.io',
  'badges.gitter.im',
  'pepy.tech',
  'static.pepy.tech',
  'www.codetriage.com',
  'bestpractices.coreinfrastructure.org',
  'www.bestpractices.dev',
  'api.securityscorecards.dev',
]);
const BADGE_PATH_RE = /(?:^|\/)(?:badge|badges|shield|status)(?:\.svg|\.png)?$|\/badge\/|\/badges\/|\/(?:shield|badge)\.svg|deploy-status$/i;

/** Whether an image URL is a status badge that should stay a live link. */
export function isBadgeImageUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (BADGE_HOSTS.has(parsed.hostname.toLowerCase())) return true;
  return BADGE_PATH_RE.test(parsed.pathname);
}

function normalizeLabel(label: string): string {
  // CommonMark: case-fold and collapse internal whitespace.
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

// ---- Finding images ----

/** Blank out `from`–`to` of `chars`, keeping line breaks so offsets and lines stay put. */
function blank(chars: string[], from: number, to: number): void {
  for (let i = from; i < to; i++) if (chars[i] !== '\n') chars[i] = ' ';
}

const FENCE_OPEN_RE = /^[ \t>]*(`{3,}|~{3,})/;
const LIST_ITEM_RE = /^[ \t>]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;

/**
 * The text with everything that can't hold a rendered image blanked out:
 * YAML properties, fenced and indented code blocks, code spans, HTML comments
 * and Obsidian `%% comments %%`. Same length as the text, so offsets found in
 * it point into the original.
 */
export function maskNonContent(text: string): string {
  // By UTF-16 code unit, so offsets match the string's.
  const units = text.split('');
  const lines: { start: number; end: number }[] = [];
  for (let start = 0; start <= text.length; ) {
    const nl = text.indexOf('\n', start);
    const end = nl < 0 ? text.length : nl;
    lines.push({ start, end });
    if (nl < 0) break;
    start = nl + 1;
  }
  const lineText = (i: number) => text.slice(lines[i].start, lines[i].end).replace(/\r$/, '');
  const isBlank = (i: number) => !lineText(i).trim();

  let i = 0;
  // YAML properties at the very top.
  if (lines.length > 1 && lineText(0) === '---') {
    for (let j = 1; j < lines.length; j++) {
      if (lineText(j) === '---' || lineText(j) === '...') {
        blank(units, 0, lines[j].end);
        i = j + 1;
        break;
      }
    }
  }

  let lastContent = -1; // the last non-blank line outside code, for indented code blocks
  for (; i < lines.length; i++) {
    const line = lineText(i);
    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const mark = fence[1];
      const close = new RegExp(`^[ \\t>]*\\${mark[0]}{${mark.length},}\\s*$`);
      let j = i + 1;
      while (j < lines.length && !close.test(lineText(j))) j++;
      const last = Math.min(j, lines.length - 1);
      blank(units, lines[i].start, lines[last].end);
      i = last;
      lastContent = -1;
      continue;
    }
    // An indented code block: four spaces or a tab, after a blank line, and not
    // the continuation of a list item.
    if (/^(?: {4}|\t)/.test(line) && line.trim() && (i === 0 || isBlank(i - 1))) {
      const prev = lastContent >= 0 ? lineText(lastContent) : '';
      const inList = prev && (LIST_ITEM_RE.test(prev) || /^(?: {2,}|\t)/.test(prev));
      if (!inList) {
        let j = i;
        let end = i;
        while (j < lines.length && (/^(?: {4}|\t)/.test(lineText(j)) || isBlank(j))) {
          if (!isBlank(j)) end = j;
          j++;
        }
        blank(units, lines[i].start, lines[end].end);
        i = end;
        lastContent = -1;
        continue;
      }
    }
    if (line.trim()) lastContent = i;
  }

  let masked = units.join('');
  // Comments, then code spans (which can't cross a blank line).
  masked = masked.replace(/<!--[\s\S]*?-->|%%[\s\S]*?%%/g, (m) => m.replace(/[^\n]/g, ' '));
  const out = masked.split('');
  const ticks = /`+/g;
  let open: RegExpExecArray | null;
  while ((open = ticks.exec(masked))) {
    const run = open[0];
    const closeAt = findClosingTicks(masked, open.index + run.length, run.length);
    if (closeAt < 0) continue;
    blank(out, open.index, closeAt + run.length);
    ticks.lastIndex = closeAt + run.length;
  }
  return out.join('');
}

function findClosingTicks(text: string, from: number, length: number): number {
  const re = /`+|\n[ \t]*\n/g;
  re.lastIndex = from;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0][0] === '\n') return -1;
    if (m[0].length === length) return m.index;
  }
  return -1;
}

/** One image address in a Markdown document, wherever it points. */
export interface MdzipImageSource {
  /** The address as written (angle brackets removed). */
  src: string;
  /** Range of the address in the document, half-open. */
  from: number;
  to: number;
  kind: MdzipWebImageKind;
}

const IMG_TAG_RE = /<img\b[^>]*>/gi;
const SRC_ATTR_RE = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const REF_DEF_RE = /^[ \t>]{0,8}\[((?:[^\]\\\n]|\\.){1,999})\]:[ \t]*(?:\n[ \t]*)?(<[^>\n]*>|\S+)/gm;

/** The index just past the `]` closing the bracket opened before `from`, or -1. Brackets nest; a blank line ends it. */
function closeBracket(text: string, from: number): number {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '\n' && /^\n[ \t]*\n/.test(text.slice(i, i + 64))) return -1;
    if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return i + 1;
  }
  return -1;
}

/** The destination of an inline image whose `(` is at `open`: its range, or null if it isn't one. */
function inlineDestination(text: string, open: number): { from: number; to: number } | null {
  let i = open + 1;
  while (text[i] === ' ' || text[i] === '\t' || text[i] === '\n') i++;
  let from: number;
  let to: number;
  if (text[i] === '<') {
    const end = text.indexOf('>', i + 1);
    if (end < 0 || text.slice(i + 1, end).includes('\n')) return null;
    from = i + 1;
    to = end;
    i = end + 1;
  } else {
    from = i;
    let depth = 0;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === '\\') {
        i++;
        continue;
      }
      if (/\s/.test(c)) break;
      if (c === '(') depth++;
      else if (c === ')') {
        if (depth === 0) break;
        depth--;
      }
    }
    to = i;
  }
  // An optional title, then `)`.
  const rest = /^[ \t\n]*(?:(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\))[ \t\n]*)?\)/.exec(text.slice(i, i + 2000));
  return rest ? { from, to } : null;
}

/**
 * Finds every image address in a Markdown document, local or on the web:
 * `![alt](src)` (alt text with brackets included), `<img src="…">`, and
 * reference-style images (`![alt][label]`, `![label][]`, `![label]`) through
 * their definitions. Code, comments and properties are skipped, as are
 * Obsidian's `![[embeds]]`. Returned in document order.
 */
export function findImageSources(markdown: string): MdzipImageSource[] {
  const text = maskNonContent(markdown);
  const found: MdzipImageSource[] = [];
  const usedLabels = new Set<string>();
  const covered: { from: number; to: number }[] = [];

  for (let at = text.indexOf('!['); at >= 0; at = text.indexOf('![', at + 1)) {
    if (covered.some((c) => at >= c.from && at < c.to)) continue;
    let backslashes = 0;
    for (let k = at - 1; k >= 0 && text[k] === '\\'; k--) backslashes++;
    if (backslashes % 2) continue;
    if (text[at + 2] === '[') {
      // An Obsidian embed, `![[file]]`: a vault file, never a web image.
      const end = text.indexOf(']]', at + 3);
      if (end >= 0) at = end;
      continue;
    }
    const altEnd = closeBracket(text, at + 2);
    if (altEnd < 0) continue;
    const alt = text.slice(at + 2, altEnd - 1);
    if (text[altEnd] === '(') {
      const dest = inlineDestination(text, altEnd);
      if (dest) {
        const src = markdown.slice(dest.from, dest.to);
        if (src) found.push({ src, from: dest.from, to: dest.to, kind: 'markdown' });
        covered.push({ from: at, to: dest.to });
        continue;
      }
    }
    let label = alt;
    if (text[altEnd] === '[') {
      const labelEnd = closeBracket(text, altEnd + 1);
      if (labelEnd > 0) {
        const given = text.slice(altEnd + 1, labelEnd - 1);
        if (given.trim()) label = given;
        covered.push({ from: at, to: labelEnd });
      }
    }
    if (label.trim()) usedLabels.add(normalizeLabel(label));
  }

  // CommonMark: the first definition of a label wins.
  const seenLabels = new Set<string>();
  REF_DEF_RE.lastIndex = 0;
  let def: RegExpExecArray | null;
  while ((def = REF_DEF_RE.exec(text))) {
    const label = normalizeLabel(def[1]);
    if (seenLabels.has(label)) continue;
    seenLabels.add(label);
    if (!usedLabels.has(label)) continue;
    let from = def.index + def[0].length - def[2].length;
    let to = from + def[2].length;
    if (def[2].startsWith('<')) {
      from++;
      to--;
    }
    if (to > from) found.push({ src: markdown.slice(from, to), from, to, kind: 'reference' });
  }

  IMG_TAG_RE.lastIndex = 0;
  let tag: RegExpExecArray | null;
  while ((tag = IMG_TAG_RE.exec(text))) {
    const src = SRC_ATTR_RE.exec(tag[0]);
    if (!src) continue;
    const value = src[1] ?? src[2] ?? src[3] ?? '';
    const valueOffset = src.index + src[0].length - value.length - (src[3] === undefined ? 1 : 0);
    const start = tag.index + valueOffset;
    const url = value.trim();
    if (!url) continue;
    const lead = value.indexOf(url);
    found.push({ src: markdown.slice(start + lead, start + lead + url.length), from: start + lead, to: start + lead + url.length, kind: 'html' });
  }
  return found.sort((a, b) => a.from - b.from);
}

/**
 * The images in a Markdown document whose address is a web (`https:` or
 * `http:`) URL, from {@link findImageSources}.
 */
export function findWebImages(markdown: string): MdzipWebImageReference[] {
  return findImageSources(markdown)
    .filter((image) => WEB_URL_RE.test(image.src))
    .map((image) => ({ url: image.src, from: image.from, to: image.to, kind: image.kind, badge: isBadgeImageUrl(image.src) }));
}

/**
 * Replaces the addresses of `refs` (from {@link findWebImages} on the same
 * text) whose URL has an entry in `replacements`. Everything else, alt text,
 * titles, sizes, alignment and surrounding links, stays as it is.
 */
export function rewriteWebImages(
  markdown: string,
  refs: readonly MdzipWebImageReference[],
  replacements: ReadonlyMap<string, string>
): string {
  let out = markdown;
  for (const ref of [...refs].sort((a, b) => b.from - a.from)) {
    const next = replacements.get(ref.url);
    if (next === undefined) continue;
    const value = ref.kind === 'html' ? next.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;') : next;
    out = out.slice(0, ref.from) + value + out.slice(ref.to);
  }
  return out;
}

// ---- What came back ----

export interface MdzipSniffedImage {
  mime: string;
  extension: string;
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, index) => bytes[offset + index] === value);
}

/**
 * The image type of some bytes, judged from their content (not a header or a
 * file name), or null if they aren't a PNG, JPEG, GIF, WebP, AVIF, BMP or SVG
 * image.
 */
export function sniffImageType(bytes: Uint8Array): MdzipSniffedImage | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: 'image/png', extension: 'png' };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', extension: 'jpg' };
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) {
    return { mime: 'image/gif', extension: 'gif' };
  }
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return { mime: 'image/webp', extension: 'webp' };
  }
  if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (brand === 'avif' || brand === 'avis') return { mime: 'image/avif', extension: 'avif' };
  }
  if (startsWith(bytes, [0x42, 0x4d]) && bytes.length > 26) return { mime: 'image/bmp', extension: 'bmp' };
  return isSvg(bytes) ? { mime: 'image/svg+xml', extension: 'svg' } : null;
}

function isSvg(bytes: Uint8Array): boolean {
  let head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 4096));
  head = head.replace(/^\uFEFF/, '');
  // Skip the XML declaration, comments, processing instructions and a doctype.
  for (;;) {
    const trimmed = head.trimStart();
    const skip = /^(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>)/i.exec(trimmed);
    if (!skip) {
      head = trimmed;
      break;
    }
    head = trimmed.slice(skip[0].length);
  }
  return /^<svg[\s>/]/i.test(head);
}

// ---- Downloading into an archive ----

/** Why an image couldn't be copied into the file. */
export type MdzipWebImageFailureReason =
  | 'not-https'
  | 'local-address'
  | 'not-found'
  | 'refused'
  | 'server-error'
  | 'timeout'
  | 'too-large'
  | 'not-image'
  | 'network'
  | 'too-many'
  | 'canceled'
  | 'total-too-large';

export type MdzipWebImageFetchResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: MdzipWebImageFailureReason; status?: number };

/**
 * Downloads one image for {@link downloadWebImagesIntoArchive}. The host
 * decides how (and enforces its own network rules); it should resolve, not
 * throw, with a reason when it can't. A throw counts as `network`.
 */
export type MdzipWebImageFetcher = (url: string, options: { signal?: AbortSignal }) => Promise<MdzipWebImageFetchResult>;

export interface MdzipWebImageScan {
  /** Distinct web image URLs to offer, in first-use order. Badges are left out. */
  urls: string[];
  /** Badge URLs left as links. */
  badges: string[];
  /** Markdown documents that use at least one of `urls`. */
  documents: string[];
}

const MARKDOWN_PATH_RE = /\.(?:md|markdown)$/i;

interface ScannedDoc {
  path: string;
  text: string;
  refs: MdzipWebImageReference[];
}

async function readMarkdownDocuments(archive: MdzArchiveCore): Promise<ScannedDoc[]> {
  const docs: ScannedDoc[] = [];
  // The entry point first, then the rest by path, so results read in a sensible order.
  const entryPoint = ((await archive.readManifest())?.entryPoint ?? '').replace(/^\.\//, '');
  const paths = archive.listPaths().sort((a, b) => (a === entryPoint ? -1 : b === entryPoint ? 1 : a.localeCompare(b)));
  for (const path of paths) {
    if (!MARKDOWN_PATH_RE.test(path)) continue;
    const text = await archive.readText(path);
    const refs = findWebImages(text);
    if (refs.length) docs.push({ path, text, refs });
  }
  return docs;
}

function scanDocs(docs: { path: string; refs: MdzipWebImageReference[] }[]): MdzipWebImageScan {
  const urls: string[] = [];
  const badges: string[] = [];
  const documents: string[] = [];
  for (const doc of docs) {
    let uses = false;
    for (const ref of doc.refs) {
      const list = ref.badge ? badges : urls;
      if (!ref.badge) uses = true;
      if (!list.includes(ref.url)) list.push(ref.url);
    }
    if (uses) documents.push(doc.path);
  }
  return { urls, badges, documents };
}

/** Counts the web images in an .mdz's Markdown documents. Reads only the archive; contacts nothing. */
export async function scanArchiveWebImages(bytes: Uint8Array | ArrayBuffer): Promise<MdzipWebImageScan> {
  const archive = await MdzArchiveCore.open(bytes);
  return scanDocs(await readMarkdownDocuments(archive));
}

/** Counts the web images in some Markdown texts (one note, or a note and those it links to). Contacts nothing. */
export function scanMarkdownWebImages(...markdown: string[]): MdzipWebImageScan {
  return scanDocs(markdown.map((text, i) => ({ path: String(i), refs: findWebImages(text) })));
}

export interface MdzipWebImageDownloadOptions {
  /** Archive folder the images go in. Default `images`. */
  folder?: string;
  /**
   * Record where each copied image came from, in the manifest's
   * `assetSources` field (archive path → `{ url, retrieved }`). Default true.
   */
  recordSources?: boolean;
  /** Most images to download. Default 200. */
  maxImages?: number;
  /** Largest one image may be, in bytes. Default 20 MB. The host should stop reading sooner. */
  maxImageBytes?: number;
  /** Most all images together may be, in bytes. Default 100 MB. */
  maxTotalBytes?: number;
  /** Downloads at a time. Default 4. */
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (progress: { done: number; total: number }) => void;
  /** For tests. */
  now?: () => Date;
}

export interface MdzipWebImageDownloadResult {
  /** The new archive, or the original bytes when nothing was added or it was canceled. */
  bytes: Uint8Array;
  added: { url: string; path: string }[];
  failed: { url: string; reason: MdzipWebImageFailureReason; status?: number }[];
  /** Badge URLs left as links on purpose. */
  badges: string[];
  canceled: boolean;
}

export const MDZIP_WEB_IMAGE_LIMITS = Object.freeze({
  maxImages: 200,
  maxImageBytes: 20 * 1024 * 1024,
  maxTotalBytes: 100 * 1024 * 1024,
  concurrency: 4,
});

function baseNameFor(url: string): string {
  let segment = '';
  try {
    const parsed = new URL(url);
    segment = parsed.pathname.split('/').filter(Boolean).pop() ?? '';
    try {
      segment = decodeURIComponent(segment);
    } catch {
      /* keep as-is */
    }
  } catch {
    /* fall through */
  }
  const stem = segment.replace(/\.[a-z0-9]{1,5}$/i, '');
  const safe = stem
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 60)
    .replace(/[-.]+$/g, '');
  return safe || 'image';
}

function relativeFrom(documentPath: string, target: string): string {
  const depth = documentPath.split('/').length - 1;
  return '../'.repeat(depth) + target;
}

/**
 * Downloads an .mdz's web images (through the host's `fetchImage`) into
 * `images/`, rewrites every use to the packaged copy, and returns the new
 * archive. Badges and anything that fails keep their links. Each URL is
 * fetched once. Nothing changes if it's canceled.
 */
export async function downloadWebImagesIntoArchive(
  input: Uint8Array | ArrayBuffer,
  fetchImage: MdzipWebImageFetcher,
  options: MdzipWebImageDownloadOptions = {}
): Promise<MdzipWebImageDownloadResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const folder = (options.folder ?? 'images').replace(/^\/+|\/+$/g, '') || 'images';
  const maxImages = options.maxImages ?? MDZIP_WEB_IMAGE_LIMITS.maxImages;
  const maxImageBytes = options.maxImageBytes ?? MDZIP_WEB_IMAGE_LIMITS.maxImageBytes;
  const maxTotalBytes = options.maxTotalBytes ?? MDZIP_WEB_IMAGE_LIMITS.maxTotalBytes;
  const concurrency = Math.max(1, options.concurrency ?? MDZIP_WEB_IMAGE_LIMITS.concurrency);
  const recordSources = options.recordSources ?? true;
  const now = options.now ?? (() => new Date());

  const archive = await MdzArchiveCore.open(bytes);
  const docs = await readMarkdownDocuments(archive);
  const scan = scanDocs(docs);
  const failed: MdzipWebImageDownloadResult['failed'] = [];
  const unchanged = (canceled: boolean): MdzipWebImageDownloadResult => ({ bytes, added: [], failed, badges: scan.badges, canceled });

  const wanted: string[] = [];
  for (const url of scan.urls) {
    if (!/^https:\/\//i.test(url)) failed.push({ url, reason: 'not-https' });
    else if (wanted.length >= maxImages) failed.push({ url, reason: 'too-many' });
    else wanted.push(url);
  }

  const downloaded = new Map<string, { bytes: Uint8Array; type: MdzipSniffedImage }>();
  let totalBytes = 0;
  let done = 0;
  options.onProgress?.({ done, total: wanted.length });
  const queue = [...wanted];
  const worker = async () => {
    for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
      if (options.signal?.aborted) return;
      let result: MdzipWebImageFetchResult;
      try {
        result = await fetchImage(url, { signal: options.signal });
      } catch {
        result = { ok: false, reason: options.signal?.aborted ? 'timeout' : 'network' };
      }
      if (options.signal?.aborted) return;
      if (!result.ok) {
        failed.push({ url, reason: result.reason, ...(result.status !== undefined ? { status: result.status } : {}) });
      } else if (result.bytes.length > maxImageBytes) {
        failed.push({ url, reason: 'too-large' });
      } else {
        const type = sniffImageType(result.bytes);
        if (!type) failed.push({ url, reason: 'not-image' });
        else if (totalBytes + result.bytes.length > maxTotalBytes) failed.push({ url, reason: 'total-too-large' });
        else {
          totalBytes += result.bytes.length;
          downloaded.set(url, { bytes: result.bytes, type });
        }
      }
      done += 1;
      options.onProgress?.({ done, total: wanted.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, wanted.length) }, worker));
  if (options.signal?.aborted) return unchanged(true);

  // Keep the result's failures in the document's order, not finish order.
  const order = new Map(scan.urls.map((url, index) => [url, index]));
  failed.sort((a, b) => (order.get(a.url) ?? 0) - (order.get(b.url) ?? 0));
  if (!downloaded.size) return unchanged(false);

  const taken = new Set(archive.listPaths().map((path) => path.toLowerCase()));
  const added: MdzipWebImageDownloadResult['added'] = [];
  const writes: { path: string; content: Uint8Array | string }[] = [];
  const pathFor = new Map<string, string>();
  for (const url of scan.urls) {
    const image = downloaded.get(url);
    if (!image) continue;
    const base = baseNameFor(url);
    let path = `${folder}/${base}.${image.type.extension}`;
    for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${folder}/${base}-${n}.${image.type.extension}`;
    taken.add(path.toLowerCase());
    pathFor.set(url, path);
    added.push({ url, path });
    writes.push({ path, content: image.bytes });
  }

  for (const doc of docs) {
    const replacements = new Map<string, string>();
    for (const [url, path] of pathFor) replacements.set(url, relativeFrom(doc.path, path));
    const next = rewriteWebImages(doc.text, doc.refs, replacements);
    if (next !== doc.text) writes.push({ path: doc.path, content: next });
  }

  let manifest: MdzManifest | undefined;
  if (recordSources) {
    const current = (await archive.readManifest()) ?? ({} as MdzManifest);
    const retrieved = now().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const previous = (current as { assetSources?: unknown }).assetSources;
    const sources: Record<string, unknown> =
      previous && typeof previous === 'object' && !Array.isArray(previous) ? { ...(previous as Record<string, unknown>) } : {};
    for (const item of added) sources[item.path] = { url: item.url, retrieved };
    manifest = { ...current, assetSources: sources } as MdzManifest;
  }

  const result = await MdzArchiveCore.updateFiles(bytes, writes, [], manifest ? { manifest } : {});
  return {
    bytes: new Uint8Array(await result.blob.arrayBuffer()),
    added,
    failed,
    badges: scan.badges,
    canceled: false,
  };
}

// ---- Words for the user (as in MDZip Studio) ----

/** `1 image`, `3 images`. */
export function imageCount(n: number): string {
  return `${n} image${n === 1 ? '' : 's'}`;
}

/** Why an image wasn't added, in a few words. */
export function webImageFailureText(reason: MdzipWebImageFailureReason, status?: number): string {
  switch (reason) {
    case 'not-https':
      return "not a secure (https) address, so it wasn't downloaded";
    case 'local-address':
      return 'on this computer or your local network';
    case 'not-found':
      return 'not found' + (status ? ` (${status})` : '');
    case 'refused':
      return status === 429
        ? 'the website said too many requests (429); try again later'
        : 'the website refused' + (status ? ` (${status})` : '');
    case 'server-error':
      return 'the website had a problem' + (status ? ` (${status})` : '');
    case 'timeout':
      return 'took too long';
    case 'too-large':
      return 'too large (over 20 MB)';
    case 'total-too-large':
      return 'over the 100 MB limit for all images together';
    case 'too-many':
      return 'over the limit of 200 images';
    case 'not-image':
      return "what came back isn't an image";
    case 'canceled':
      return 'canceled';
    case 'network':
      return "couldn't connect";
  }
}

/** A short line for the address in the result list: host and path, no scheme or query. */
export function shortImageUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const text = `${parsed.host}${parsed.pathname}`;
    return text.length > 70 ? `${text.slice(0, 40)}…${text.slice(-28)}` : text;
  } catch {
    return url;
  }
}

/** The result's first sentence. */
export function webImageResultSummary(result: Pick<MdzipWebImageDownloadResult, 'added' | 'failed'>): string {
  const added = result.added.length;
  const failed = result.failed.length;
  if (!added && !failed) return 'There were no images to download.';
  if (!failed) return `Added ${imageCount(added)} to the file.`;
  const rest =
    failed === 1 ? "1 couldn't be added and still loads from the web:" : `${failed} couldn't be added and still load from the web:`;
  return added
    ? `Added ${imageCount(added)} to the file. ${rest}`
    : `No images were added. ${rest.replace(/^1 couldn't/, "It couldn't").replace(/^\d+ couldn't/, "They couldn't")}`;
}
