// Images from the web: Export offers to download them into the file, and the
// "Download web images into archive" command does it for an .mdz. Downloads
// one real image from the project's own GitHub repository, and asks for one
// that isn't there.

const savedExport = plugin.settings.export;
const IMAGE = 'https://raw.githubusercontent.com/mdzip-project/.github/main/announcements/2026-12-21-itsfoss/tile.png';
const MISSING = 'https://raw.githubusercontent.com/mdzip-project/.github/main/announcements/no-such-image.png';
const PLAIN = 'http://example.com/plain.png';
const BADGE = 'https://img.shields.io/badge/mdzip-yes-lightgrey';
const BODY = `# Web\n\n![tile](${IMAGE})\n\n![missing](${MISSING})\n\n<img src="${PLAIN}" width="20">\n\n![badge](${BADGE})\n\n\`![code](${IMAGE})\`\n`;

const setField = (el, value) => {
  el.value = value;
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const rowIn = (dialog, name) =>
  [...dialog.querySelectorAll('.setting-item')].find((el) => el.querySelector('.setting-item-name')?.textContent === name);
/** Set the toggle in the row called `name`. */
const setToggle = (dialog, name, on) => {
  const toggle = rowIn(dialog, name)?.querySelector('.checkbox-container');
  if (toggle && toggle.classList.contains('is-enabled') !== on) toggle.click();
};
const shown = (el) => !!el && el.style.display !== 'none';
const manifestOf = async (path) => {
  const leaf = await openFile(path);
  return JSON.parse(await leaf.view.readArchiveText('manifest.json'));
};
const resultDialog = () =>
  waitFor(() => (lastModal()?.querySelector('.modal-title')?.textContent === 'Images from the web' && lastModal()?.querySelector('ul, p') ? lastModal() : null), 20000);

/** A note with web images, in the scratch folder, opened. */
const makeNote = async (name) => {
  const dir = await scratch();
  const md = `${dir}/${name}.md`;
  await app.vault.create(md, BODY);
  await sleep(800);
  await openFile(md);
  return { dir, md };
};

/** Open the Export dialog on the open note, wait for the web image count, set the toggles, export to the vault. */
const exportWith = async ({ download, record = true, name }) => {
  app.commands.executeCommandById('mdzip:export-note-as-mdz');
  const dialog = await waitFor(() => (/^Export /.test(lastModal()?.querySelector('.modal-title')?.textContent ?? '') ? lastModal() : null), 3000);
  const webRow = await waitFor(() => (shown(rowIn(dialog, 'Images from the web')) ? rowIn(dialog, 'Images from the web') : null), 3000);
  const desc = webRow?.querySelector('.setting-item-description')?.textContent ?? null;
  setField(dialog.querySelectorAll('input[type=text]')[0], name);
  setField(rowIn(dialog, 'Format').querySelector('select'), 'mdz');
  setField(rowIn(dialog, 'Linked notes').querySelector('select'), 'none');
  const saveTo = rowIn(dialog, 'Save to')?.querySelector('select');
  if (saveTo) setField(saveTo, 'vault');
  setToggle(dialog, 'Images from the web', download);
  const recordShown = shown(rowIn(dialog, 'Note where each one came from'));
  setToggle(dialog, 'Note where each one came from', record);
  clickButton(dialog, 'Export');
  return { dialog, desc, recordShown };
};

await check('Export counts the web images (not badges or code) and offers to download them', async () => {
  await makeNote('Counted');
  app.commands.executeCommandById('mdzip:export-note-as-mdz');
  const dialog = await waitFor(() => lastModal(), 3000);
  const row = await waitFor(() => (shown(rowIn(dialog, 'Images from the web')) ? rowIn(dialog, 'Images from the web') : null), 3000);
  const desc = row?.querySelector('.setting-item-description')?.textContent ?? '';
  const record = shown(rowIn(dialog, 'Note where each one came from'));
  dialog.querySelector('.modal-close-button')?.click();
  await sleep(300);
  return {
    ok: /^The note uses 3 images from the web\./.test(desc) && /1 status badge stays a link/.test(desc) && /allowed to share/.test(desc) && record,
    detail: { desc, record },
  };
});

await check('Export with download on: the image goes in, failures are listed with reasons, sources are noted', async () => {
  const { dir } = await makeNote('Downloaded');
  const { desc } = await exportWith({ download: true, record: true, name: 'Downloaded' });
  const result = await resultDialog();
  const listed = [...(result?.querySelectorAll('li') ?? [])].map((li) => li.textContent);
  const summary = result?.querySelector('p')?.textContent;
  clickButton(result, 'OK');
  const mdz = await waitFor(() => file(`${dir}/Downloaded.mdz`), 5000);
  const leaf = await openFile(mdz.path);
  const entries = leaf.view.listArchiveEntries().map((e) => e.path);
  const text = leaf.view.editor.getValue();
  const manifest = await manifestOf(mdz.path);
  const source = manifest.assetSources?.['images/tile.png'];
  return {
    ok:
      entries.includes('images/tile.png') &&
      text.includes('![tile](images/tile.png)') &&
      text.includes(`![missing](${MISSING})`) &&
      text.includes(PLAIN) && text.includes(BADGE) && text.includes(`\`![code](${IMAGE})\``) &&
      summary === "Added 1 image to the file. 2 couldn't be added and still load from the web:" &&
      listed.length === 2 && listed.some((l) => /not found \(404\)/.test(l)) && listed.some((l) => /not a secure \(https\) address/.test(l)) &&
      source?.url === IMAGE && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(source?.retrieved ?? ''),
    detail: { desc, summary, listed, entries, text, assetSources: manifest.assetSources },
  };
});

await check('Export with "Note where each one came from" off: no assetSources', async () => {
  const { dir } = await makeNote('Unnoted');
  await exportWith({ download: true, record: false, name: 'Unnoted' });
  const result = await resultDialog();
  clickButton(result, 'OK');
  const mdz = await waitFor(() => file(`${dir}/Unnoted.mdz`), 5000);
  const manifest = await manifestOf(mdz.path);
  const entries = (await openFile(mdz.path)).view.listArchiveEntries().map((e) => e.path);
  return { ok: entries.includes('images/tile.png') && !manifest.assetSources, detail: { entries, manifest } };
});

await check('Export with download off: nothing is downloaded, the links stay', async () => {
  const { dir } = await makeNote('Linked only');
  const { recordShown } = await exportWith({ download: false, name: 'Linked only' });
  const mdz = await waitFor(() => file(`${dir}/Linked only.mdz`), 5000);
  await sleep(500);
  const noResult = lastModal()?.querySelector('.modal-title')?.textContent !== 'Images from the web';
  const leaf = await openFile(mdz.path);
  const entries = leaf.view.listArchiveEntries().map((e) => e.path).filter((p) => p.startsWith('images/') && !p.endsWith('/'));
  const text = leaf.view.editor.getValue();
  return { ok: noResult && !entries.length && text.includes(`![tile](${IMAGE})`), detail: { recordShown, noResult, entries, text } };
});

await check('Download web images into archive: offers, downloads into the open .mdz, and lists failures', async () => {
  const mdz = `${SCRATCH}/Linked only.mdz`;
  await openFile(mdz);
  app.commands.executeCommandById('mdzip:download-web-images');
  const offer = await waitFor(() => (lastModal()?.querySelector('.modal-title')?.textContent === 'Images from the web' && lastModal()), 5000);
  const question = offer?.querySelector('p')?.textContent;
  const hasToggle = !!rowIn(offer, 'Note where each one came from');
  clickButton(offer, 'Download');
  await waitFor(() => !offer?.isConnected, 3000);
  const result = await resultDialog();
  const summary = result?.querySelector('p')?.textContent;
  const listed = result?.querySelectorAll('li').length;
  clickButton(result, 'OK');
  await sleep(500);
  const leaf = await openFile(mdz);
  const entries = leaf.view.listArchiveEntries().map((e) => e.path);
  const text = leaf.view.editor.getValue();
  const manifest = await manifestOf(mdz);
  return {
    ok:
      /^This archive uses 3 images from the web\./.test(question ?? '') && hasToggle &&
      summary?.startsWith('Added 1 image to the file.') && listed === 2 &&
      entries.includes('images/tile.png') && text.includes('![tile](images/tile.png)') && manifest.assetSources?.['images/tile.png']?.url === IMAGE,
    detail: { question, summary, listed, entries, text },
  };
});

await check('Download web images: "Not now" changes nothing', async () => {
  const dir = await scratch();
  const md = `${dir}/Declined.md`;
  await app.vault.create(md, BODY);
  await sleep(800);
  await openFile(md);
  await exportWith({ download: false, name: 'Declined' });
  const mdz = (await waitFor(() => file(`${dir}/Declined.mdz`), 5000)).path;
  await openFile(mdz);
  const before = new Uint8Array(await app.vault.adapter.readBinary(mdz)).join(',');
  app.commands.executeCommandById('mdzip:download-web-images');
  const offer = await waitFor(() => (lastModal()?.querySelector('.modal-title')?.textContent === 'Images from the web' && lastModal()), 5000);
  clickButton(offer, 'Not now');
  await sleep(1000);
  const after = new Uint8Array(await app.vault.adapter.readBinary(mdz)).join(',');
  const open = lastModal()?.querySelector('.modal-title')?.textContent ?? null;
  return { ok: !!offer && !offer.isConnected && before === after && open !== 'Images from the web', detail: { offered: !!offer, unchanged: before === after, open } };
});

await check('Convert to MDZip offers to download the web images into the new .mdz', async () => {
  setConfig('alwaysUpdateLinks', true);
  const dir = await scratch();
  const md = `${dir}/Converted.md`;
  await app.vault.create(md, BODY);
  await sleep(800);
  await openFile(md);
  app.commands.executeCommandById('mdzip:convert-note-to-mdz');
  const offer = await waitFor(() => (lastModal()?.querySelector('.modal-title')?.textContent === 'Images from the web' && lastModal()), 8000);
  const question = offer?.querySelector('p')?.textContent;
  clickButton(offer, 'Download');
  const result = await resultDialog();
  const summary = result?.querySelector('p')?.textContent;
  clickButton(result, 'OK');
  await sleep(500);
  const mdz = `${dir}/Converted.mdz`;
  const leaf = await openFile(mdz);
  const entries = leaf.view.listArchiveEntries().map((e) => e.path);
  const text = leaf.view.editor.getValue();
  return {
    ok: !file(md) && /^This archive uses 3 images from the web\./.test(question ?? '') &&
      summary?.startsWith('Added 1 image to the file.') && entries.includes('images/tile.png') && text.includes('![tile](images/tile.png)'),
    detail: { question, summary, entries, text },
  };
});

await check('Convert to MDZip without web images asks nothing more', async () => {
  setConfig('alwaysUpdateLinks', true);
  const dir = await scratch();
  const md = `${dir}/Plain.md`;
  await app.vault.create(md, '# Plain\n\n![badge](https://img.shields.io/badge/a-b-c)\n');
  await sleep(800);
  await openFile(md);
  app.commands.executeCommandById('mdzip:convert-note-to-mdz');
  const converted = await waitFor(() => file(`${dir}/Plain.mdz`), 8000);
  await sleep(1500);
  const open = lastModal()?.querySelector('.modal-title')?.textContent ?? null;
  return { ok: !!converted && open !== 'Images from the web', detail: { converted: !!converted, open } };
});

plugin.settings.export = savedExport;
await plugin.saveSettings();
