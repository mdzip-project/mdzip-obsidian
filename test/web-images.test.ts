// The editor's own tests for web-images.ts (@mdzip/editor 2.8.0), run
// against this plugin's port, then cases for Obsidian notes and the fetcher.
import assert from 'node:assert/strict';
import test from 'node:test';

import { MdzArchiveCore, MdzPackagerCore } from '@mdzip/core-js';

import {
  downloadWebImagesIntoArchive,
  findImageSources,
  findWebImages,
  isBadgeImageUrl,
  rewriteWebImages,
  scanArchiveWebImages,
  scanMarkdownWebImages,
  sniffImageType,
  webImageFailureText,
  webImageResultSummary,
  type MdzipWebImageFetchResult,
} from '../src/web-images.ts';
import { isLocalHost, webImageFetcher, type ImageRequest } from '../src/web-image-fetch.ts';

// The fetcher uses window's timers, as Obsidian plugins should (popout windows).
(globalThis as { window?: unknown }).window ??= globalThis;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
const SVG = new TextEncoder().encode('<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg"></svg>');

async function archiveOf(files: Record<string, string | Uint8Array>, manifest: Record<string, unknown> = {}): Promise<Uint8Array> {
  const entries: { path: string; text?: string; data?: Uint8Array }[] = Object.entries(files).map(([path, value]) =>
    typeof value === 'string' ? { path, text: value } : { path, data: value });
  const entryPoint = Object.keys(files).find((path) => path.endsWith('.md'));
  entries.push({ path: 'manifest.json', text: JSON.stringify({ title: 'T', mode: 'document', entryPoint, ...manifest }) });
  const result = await MdzPackagerCore.buildArchive(entries, 'T', {
    mapFiles: true,
    filters: [...MdzPackagerCore.DEFAULT_FILTERS, ...Object.keys(files)],
    entryPoint,
  });
  const built = new Uint8Array(await result.blob.arrayBuffer());
  if (!Object.keys(manifest).length) return built;
  // buildArchive writes its own manifest; add the extra fields afterwards.
  const current = await (await MdzArchiveCore.open(built)).readManifest();
  const updated = await MdzArchiveCore.updateFiles(built, [], [], { manifest: { ...current, ...manifest } as never });
  return new Uint8Array(await updated.blob.arrayBuffer());
}

type Table = Record<string, Uint8Array | MdzipWebImageFetchResult>;
function fetcherFrom(table: Table) {
  const calls: string[] = [];
  const fetchImage = async (url: string): Promise<MdzipWebImageFetchResult> => {
    calls.push(url);
    const value = table[url];
    if (value === undefined) return { ok: false, reason: 'not-found', status: 404 };
    if (value instanceof Uint8Array) return { ok: true, bytes: value };
    return value;
  };
  return { fetchImage, calls };
}

test('finds inline, HTML and reference-style web images, skipping code and local images', () => {
  const doc = [
    '![a [b] c](<https://x.com/a b.png> "t") ![local](images/l.png)',
    '[![in link](https://i.example/x.png)](https://site.example)',
    '`![code](https://code.example/c.png)`',
    '![ref][r] ![Short] ![col][]',
    '',
    '```',
    '![fenced](https://fenced.example/f.png)',
    '<img src="https://fenced.example/g.png">',
    '```',
    '',
    '<p align="center"><img src="https://h.example/x.png" width="3"></p>',
    '',
    'text <img alt="y" src=\'https://inline.example/y.png\'> end',
    '',
    '[r]: https://ref.example/r.png "T"',
    '[short]: <https://ref.example/s.png>',
    '[col]: https://ref.example/c.png',
    '[unused]: https://ref.example/unused.png',
    '[link]: https://ref.example/page',
  ].join('\n');
  const urls = findWebImages(doc).map((ref) => [ref.kind, ref.url]);
  assert.deepEqual(urls, [
    ['markdown', 'https://x.com/a b.png'],
    ['markdown', 'https://i.example/x.png'],
    ['html', 'https://h.example/x.png'],
    ['html', 'https://inline.example/y.png'],
    ['reference', 'https://ref.example/r.png'],
    ['reference', 'https://ref.example/s.png'],
    ['reference', 'https://ref.example/c.png'],
  ]);
  for (const ref of findWebImages(doc)) assert.equal(doc.slice(ref.from, ref.to), ref.url);
});

test('findImageSources finds local images too, including brackets in alt text and references', () => {
  const doc = '![A [yellow] flower](images/flower.jpg) ![W3C][logo] <img src="pics/a b.png">\n\n`![x](no.png)`\n\n[logo]: images/w3c.png\n';
  assert.deepEqual(findImageSources(doc).map((image) => [image.kind, image.src]), [
    ['markdown', 'images/flower.jpg'],
    ['html', 'pics/a b.png'],
    ['reference', 'images/w3c.png'],
  ]);
});

test('badges are flagged and left out of the count', () => {
  assert.equal(isBadgeImageUrl('https://img.shields.io/npm/v/x.svg'), true);
  assert.equal(isBadgeImageUrl('https://github.com/o/r/actions/workflows/ci.yml/badge.svg'), true);
  assert.equal(isBadgeImageUrl('https://codecov.io/gh/o/r/branch/main/graph/badge.svg'), true);
  assert.equal(isBadgeImageUrl('https://example.com/photos/cat.png'), false);
  const scan = scanMarkdownWebImages('![v](https://img.shields.io/badge/a-b-c) ![cat](https://example.com/cat.png) ![cat again](https://example.com/cat.png)');
  assert.deepEqual(scan.urls, ['https://example.com/cat.png']);
  assert.deepEqual(scan.badges, ['https://img.shields.io/badge/a-b-c']);
});

test('rewrite changes only the address', () => {
  const doc = '[![Alt *x*](https://e.example/a.png "Title")](https://site) <img src="https://e.example/a.png" width="40" align="right">';
  const refs = findWebImages(doc);
  const out = rewriteWebImages(doc, refs, new Map([['https://e.example/a.png', 'images/a.png']]));
  assert.equal(out, '[![Alt *x*](images/a.png "Title")](https://site) <img src="images/a.png" width="40" align="right">');
});

test('sniffs image types from content', () => {
  assert.equal(sniffImageType(PNG)?.extension, 'png');
  assert.equal(sniffImageType(JPEG)?.extension, 'jpg');
  assert.equal(sniffImageType(SVG)?.extension, 'svg');
  assert.equal(sniffImageType(new TextEncoder().encode('<!DOCTYPE html><html>')), null);
  assert.equal(sniffImageType(new Uint8Array([1, 2, 3])), null);
});

test('downloads images into images/, rewrites every use, records sources, reports failures', async () => {
  const bytes = await archiveOf({
    'index.md': '# Doc\n\n![a](https://cdn.example/pics/Cat%20Photo.png)\n\n![again](https://cdn.example/pics/Cat%20Photo.png)\n\n![gone](https://cdn.example/gone.png)\n\n![page](https://cdn.example/page.png)\n\n![plain](http://old.example/p.png)\n\n![b](https://img.shields.io/badge/x-y-z)\n',
    'chapters/two.md': '<img src="https://cdn.example/logo">\n\n![cat](https://cdn.example/pics/Cat%20Photo.png)\n',
    'images/cat-photo.png': PNG,
  });
  const { fetchImage, calls } = fetcherFrom({
    'https://cdn.example/pics/Cat%20Photo.png': PNG,
    'https://cdn.example/logo': SVG,
    'https://cdn.example/page.png': new TextEncoder().encode('<html>nope</html>'),
  });
  const progress: { done: number; total: number }[] = [];
  const result = await downloadWebImagesIntoArchive(bytes, fetchImage, {
    now: () => new Date('2026-12-20T10:00:00.123Z'),
    onProgress: (p) => progress.push(p),
  });

  assert.equal(calls.filter((url) => url.includes('Cat')).length, 1, 'each URL fetched once');
  assert.ok(!calls.some((url) => url.startsWith('http:')), 'http: never fetched');
  assert.ok(!calls.some((url) => url.includes('shields')), 'badges never fetched');
  assert.deepEqual(result.added, [
    { url: 'https://cdn.example/pics/Cat%20Photo.png', path: 'images/cat-photo-2.png' },
    { url: 'https://cdn.example/logo', path: 'images/logo.svg' },
  ]);
  assert.deepEqual(result.failed, [
    { url: 'https://cdn.example/gone.png', reason: 'not-found', status: 404 },
    { url: 'https://cdn.example/page.png', reason: 'not-image' },
    { url: 'http://old.example/p.png', reason: 'not-https' },
  ]);
  assert.deepEqual(result.badges, ['https://img.shields.io/badge/x-y-z']);
  assert.deepEqual(progress.at(-1), { done: 4, total: 4 });

  const out = await MdzArchiveCore.open(result.bytes);
  const index = await out.readText('index.md');
  assert.match(index, /!\[a\]\(images\/cat-photo-2\.png\)/);
  assert.match(index, /!\[again\]\(images\/cat-photo-2\.png\)/);
  assert.match(index, /!\[gone\]\(https:\/\/cdn\.example\/gone\.png\)/);
  assert.match(index, /http:\/\/old\.example\/p\.png/);
  assert.match(index, /img\.shields\.io/);
  const two = await out.readText('chapters/two.md');
  assert.match(two, /<img src="\.\.\/images\/logo\.svg">/);
  assert.match(two, /\.\.\/images\/cat-photo-2\.png/);
  assert.deepEqual(await out.readBytes('images/cat-photo-2.png'), PNG);
  const manifest = (await out.readManifest()) as unknown as Record<string, unknown>;
  assert.deepEqual(manifest.assetSources, {
    'images/cat-photo-2.png': { url: 'https://cdn.example/pics/Cat%20Photo.png', retrieved: '2026-12-20T10:00:00Z' },
    'images/logo.svg': { url: 'https://cdn.example/logo', retrieved: '2026-12-20T10:00:00Z' },
  });
  assert.equal(manifest.title, 'T');
});

test('recordSources: false leaves the manifest without assetSources; existing entries are kept', async () => {
  const bytes = await archiveOf({ 'index.md': '![a](https://e.example/a.png)\n' }, { assetSources: { 'images/old.png': { url: 'https://o' } }, custom: 1 });
  const { fetchImage } = fetcherFrom({ 'https://e.example/a.png': PNG });
  const off = await downloadWebImagesIntoArchive(bytes, fetchImage, { recordSources: false });
  const offManifest = (await (await MdzArchiveCore.open(off.bytes)).readManifest()) as unknown as Record<string, unknown>;
  assert.deepEqual(offManifest.assetSources, { 'images/old.png': { url: 'https://o' } });
  const on = await downloadWebImagesIntoArchive(bytes, fetchImage);
  const onManifest = (await (await MdzArchiveCore.open(on.bytes)).readManifest()) as unknown as Record<string, unknown>;
  assert.deepEqual(Object.keys(onManifest.assetSources as object), ['images/old.png', 'images/a.png']);
  assert.equal(onManifest.custom, 1);
});

test('nothing downloaded or canceled: the original bytes come back unchanged', async () => {
  const bytes = await archiveOf({ 'index.md': '![a](https://e.example/a.png)\n![b](https://e.example/b.png)\n' });
  const none = await downloadWebImagesIntoArchive(bytes, async () => ({ ok: false as const, reason: 'timeout' as const }));
  assert.equal(none.bytes, bytes);
  assert.equal(none.failed.length, 2);

  const controller = new AbortController();
  const canceled = await downloadWebImagesIntoArchive(bytes, async () => {
    controller.abort();
    return { ok: true as const, bytes: PNG };
  }, { signal: controller.signal, concurrency: 1 });
  assert.equal(canceled.canceled, true);
  assert.equal(canceled.bytes, bytes);
  assert.deepEqual(canceled.added, []);
});

test('limits: too many images, too large, and the total cap', async () => {
  const bytes = await archiveOf({ 'index.md': '![a](https://e.example/a.png) ![b](https://e.example/b.png) ![c](https://e.example/c.png)\n' });
  const big = new Uint8Array(40);
  big.set(PNG);
  const { fetchImage } = fetcherFrom({ 'https://e.example/a.png': big, 'https://e.example/b.png': big, 'https://e.example/c.png': big });
  const result = await downloadWebImagesIntoArchive(bytes, fetchImage, { maxImages: 2, maxTotalBytes: 60, concurrency: 1 });
  assert.deepEqual(result.added.map((item) => item.url), ['https://e.example/a.png']);
  assert.deepEqual(result.failed.map((item) => item.reason), ['total-too-large', 'too-many']);
  const small = await downloadWebImagesIntoArchive(bytes, fetchImage, { maxImageBytes: 10 });
  assert.ok(small.failed.every((item) => item.reason === 'too-large'));
});

test('a throwing fetcher counts as a network failure', async () => {
  const bytes = await archiveOf({ 'index.md': '![a](https://e.example/a.png)\n' });
  const result = await downloadWebImagesIntoArchive(bytes, async () => { throw new Error('boom'); });
  assert.deepEqual(result.failed, [{ url: 'https://e.example/a.png', reason: 'network' }]);
});

test('scanArchiveWebImages reads every Markdown document and contacts nothing', async () => {
  const bytes = await archiveOf({ 'index.md': '![a](https://e.example/a.png)\n', 'b.md': '![b](https://e.example/b.png) ![l](x.png)\n', 'c.md': 'none\n' });
  const scan = await scanArchiveWebImages(bytes);
  assert.deepEqual(scan.urls.sort(), ['https://e.example/a.png', 'https://e.example/b.png']);
  assert.deepEqual(scan.documents.sort(), ['b.md', 'index.md']);
});

// ---- Obsidian notes ----

test('skips properties, comments, embeds and indented code; keeps list continuations', () => {
  const doc = [
    '---',
    'cover: "![p](https://props.example/p.png)"',
    '---',
    '![[https://embed.example/e.png]] ![[Pasted image 1.png]]',
    '%% ![hidden](https://comment.example/h.png) %%',
    '<!-- ![html comment](https://comment.example/c.png) -->',
    '',
    '    ![indented code](https://code.example/i.png)',
    '',
    '- item',
    '',
    '    ![continued](https://list.example/l.png)',
    '',
    '> ```',
    '> ![quoted fence](https://code.example/q.png)',
    '> ```',
    '',
    '![sized|300](https://ok.example/a.png) \\![escaped](https://esc.example/e.png)',
    '~~~~',
    '![tilde](https://code.example/t.png)',
    '~~~~',
  ].join('\n');
  assert.deepEqual(findWebImages(doc).map((ref) => ref.url), ['https://list.example/l.png', 'https://ok.example/a.png']);
  for (const ref of findWebImages(doc)) assert.equal(doc.slice(ref.from, ref.to), ref.url);
});

test('a URL with parentheses, and an unclosed image, are handled', () => {
  const doc = '![w](https://en.example/wiki/Cat_(animal).jpg) ![broken](https://x.example/a.png\n\nnext';
  assert.deepEqual(findWebImages(doc).map((ref) => ref.url), ['https://en.example/wiki/Cat_(animal).jpg']);
});

test('scanMarkdownWebImages counts across several notes', () => {
  const scan = scanMarkdownWebImages('![a](https://e.example/a.png)', '![a](https://e.example/a.png) ![b](https://e.example/b.png)', 'none');
  assert.deepEqual(scan.urls, ['https://e.example/a.png', 'https://e.example/b.png']);
});

test('failure reasons and the summary read as in MDZip Studio', () => {
  assert.equal(webImageFailureText('not-found', 404), 'not found (404)');
  assert.equal(webImageFailureText('refused', 429), 'the website said too many requests (429); try again later');
  assert.equal(webImageResultSummary({ added: [{ url: 'a', path: 'p' }], failed: [] }), 'Added 1 image to the file.');
  assert.equal(
    webImageResultSummary({ added: [], failed: [{ url: 'a', reason: 'timeout' }] }),
    "No images were added. It couldn't be added and still loads from the web:"
  );
});

// ---- The fetcher (Obsidian's requestUrl) ----

function requestFrom(respond: (url: string) => Promise<Awaited<ReturnType<ImageRequest>>>) {
  const calls: string[] = [];
  const request: ImageRequest = async (r) => {
    calls.push(r.url);
    assert.equal(r.throw, false);
    return respond(r.url);
  };
  return { request, calls };
}

test('local addresses are recognized', () => {
  for (const url of [
    'https://localhost/a.png',
    'https://printer.local/a.png',
    'https://127.0.0.1/a.png',
    'https://2130706433/a.png',
    'https://10.1.2.3/a.png',
    'https://192.168.1.1/a.png',
    'https://172.20.0.1/a.png',
    'https://169.254.169.254/a.png',
    'https://[::1]/a.png',
    'https://[::ffff:127.0.0.1]/a.png',
    'https://[fd00::1]/a.png',
    'https://[fe80::1]/a.png',
  ]) {
    assert.equal(isLocalHost(new URL(url).hostname), true, url);
  }
  for (const url of ['https://example.com/a.png', 'https://8.8.8.8/a.png', 'https://[2606:4700::1111]/a.png', 'https://172.32.0.1/a.png']) {
    assert.equal(isLocalHost(new URL(url).hostname), false, url);
  }
});

test('the fetcher checks the address before asking, and maps statuses', async () => {
  const { request, calls } = requestFrom(async (url) => {
    if (url.endsWith('/ok.png')) return { status: 200, headers: {}, arrayBuffer: PNG.slice().buffer };
    if (url.endsWith('/gone.png')) return { status: 410, headers: {}, arrayBuffer: new ArrayBuffer(0) };
    if (url.endsWith('/busy.png')) return { status: 429, headers: {}, arrayBuffer: new ArrayBuffer(0) };
    if (url.endsWith('/broken.png')) return { status: 503, headers: {}, arrayBuffer: new ArrayBuffer(0) };
    if (url.endsWith('/huge.png')) return { status: 200, headers: { 'Content-Length': '999999' }, arrayBuffer: new ArrayBuffer(0) };
    if (url.endsWith('/big.png')) return { status: 200, headers: {}, arrayBuffer: new ArrayBuffer(2000) };
    throw new Error('offline');
  });
  const fetchImage = webImageFetcher(request, { maxBytes: 1000 });
  assert.deepEqual(await fetchImage('https://e.example/ok.png', {}), { ok: true, bytes: PNG });
  assert.deepEqual(await fetchImage('https://e.example/gone.png', {}), { ok: false, reason: 'not-found', status: 410 });
  assert.deepEqual(await fetchImage('https://e.example/busy.png', {}), { ok: false, reason: 'refused', status: 429 });
  assert.deepEqual(await fetchImage('https://e.example/broken.png', {}), { ok: false, reason: 'server-error', status: 503 });
  assert.deepEqual(await fetchImage('https://e.example/huge.png', {}), { ok: false, reason: 'too-large' });
  assert.deepEqual(await fetchImage('https://e.example/big.png', {}), { ok: false, reason: 'too-large' });
  assert.deepEqual(await fetchImage('https://e.example/down.png', {}), { ok: false, reason: 'network' });
  const before = calls.length;
  assert.deepEqual(await fetchImage('http://e.example/a.png', {}), { ok: false, reason: 'not-https' });
  assert.deepEqual(await fetchImage('https://user:pw@e.example/a.png', {}), { ok: false, reason: 'refused' });
  assert.deepEqual(await fetchImage('https://192.168.0.5/a.png', {}), { ok: false, reason: 'local-address' });
  assert.equal(calls.length, before, 'refused addresses are never requested');
});

test('the fetcher gives up after the time limit, and on cancel', async () => {
  const { request } = requestFrom(() => new Promise(() => {}));
  const slow = webImageFetcher(request, { timeoutMs: 20 });
  assert.deepEqual(await slow('https://e.example/a.png', {}), { ok: false, reason: 'timeout' });
  const controller = new AbortController();
  const pending = webImageFetcher(request, { timeoutMs: 10_000 })('https://e.example/a.png', { signal: controller.signal });
  controller.abort();
  assert.deepEqual(await pending, { ok: false, reason: 'canceled' });
});

test('an export-style archive: downloads land next to vault images without clashing', async () => {
  const bytes = await archiveOf({
    'index.md': '![[x]] ![photo](images/photo.png) ![web](https://cdn.example/photo.png)\n',
    'images/photo.png': PNG,
  });
  const { fetchImage } = fetcherFrom({ 'https://cdn.example/photo.png': JPEG });
  const result = await downloadWebImagesIntoArchive(bytes, fetchImage);
  assert.deepEqual(result.added, [{ url: 'https://cdn.example/photo.png', path: 'images/photo.jpg' }]);
  const text = await (await MdzArchiveCore.open(result.bytes)).readText('index.md');
  assert.equal(text, '![[x]] ![photo](images/photo.png) ![web](images/photo.jpg)\n');
  assert.deepEqual((await MdzArchiveCore.validate(result.bytes)).errors, []);
});
