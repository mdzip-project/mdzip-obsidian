// Export note as .mdz: never overwrites, and the note's links still work
// from inside the exported archive. Runs on scratch notes.

const plugin = app.plugins.plugins.mdzip;
const savedChoices = plugin.settings.export;

/** Set a form field in a dialog the way typing would. */
const setField = (el, value) => {
  el.value = value;
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};

/** The dropdown in the dialog's setting called `name`. */
const selectIn = (dialog, name) =>
  [...dialog.querySelectorAll('.setting-item')]
    .find((el) => el.querySelector('.setting-item-name')?.textContent === name)
    ?.querySelector('select:not(.is-measuring)');

/**
 * Run the Export command on the open note and answer its dialog. `to` is
 * 'vault' or a folder on disk; `format` 'mdz' or 'zip'; `name` the file name.
 */
const runExport = async ({ to = 'vault', format = 'mdz', name, notes = 'none', type } = {}) => {
  app.commands.executeCommandById('mdzip:export-note-as-mdz');
  const dialog = await waitFor(() => (/^Export /.test(lastModal()?.querySelector('.modal-title')?.textContent ?? '') ? lastModal() : null), 3000);
  const texts = dialog.querySelectorAll('input[type=text]');
  if (name) setField(texts[0], name);
  setField(selectIn(dialog, 'Format'), format);
  setField(selectIn(dialog, 'Linked notes'), notes);
  if (type) setField(selectIn(dialog, 'Archive type'), type);
  const saveTo = selectIn(dialog, 'Save to');
  if (saveTo) {
    setField(saveTo, to === 'vault' ? 'vault' : 'folder');
    if (to !== 'vault') setField(texts[1], to);
  }
  clickButton(dialog, 'Export');
  await waitFor(() => !dialog.isConnected, 5000);
};

/** Make a note in a scratch folder linking to an archive elsewhere and to a note next to it, then export it. */
const exportNote = async (name) => {
  const dir = await scratch();
  const up = '../'.repeat(dir.split('/').length);
  if (!file(`${dir}/Sibling.md`)) await app.vault.create(`${dir}/Sibling.md`, '# Sibling\n');
  const md = `${dir}/${name}.md`;
  await app.vault.create(
    md,
    `# ${name}\n\nThe [Field Guide](${up}Archives/Field%20Guide.mdz) and my [sibling](Sibling.md).\n`
  );
  await sleep(800);
  await openFile(md);
  await runExport();
  return { dir, md };
};

/** Where each Markdown link in `index.md` of an archive points, by the plugin's own resolver. */
const resolveAll = async (mdz) => {
  const leaf = await openFile(mdz);
  const text = leaf.view.editor.getValue();
  const out = [];
  for (const m of text.matchAll(/\]\(([^)]+)\)/g)) {
    out.push({ link: m[1], target: await plugin.links.resolve({ archive: mdz, path: 'index.md' }, m[1]) });
  }
  return out;
};

await check('Export: links to vault files still resolve from inside the archive', async () => {
  const { dir } = await exportNote('Linked');
  const mdz = `${dir}/Linked.mdz`;
  await waitFor(() => file(mdz), 5000);
  const r = await resolveAll(mdz);
  const fg = r.find((x) => x.link.includes('Field'))?.target;
  const sib = r.find((x) => x.link.includes('Sibling'))?.target;
  return {
    ok: fg?.kind === 'archive' && fg.archive === 'Archives/Field Guide.mdz' && sib?.kind === 'host' && sib.path === `${dir}/Sibling.md`,
    detail: r,
  };
});

await check('Export never overwrites: a second export goes to "Name 1.mdz"', async () => {
  const { dir, md } = await exportNote('Twice');
  const first = `${dir}/Twice.mdz`;
  await waitFor(() => file(first), 5000);
  const bytes = new Uint8Array(await app.vault.adapter.readBinary(first)).join(',');
  await openFile(md);
  await runExport();
  const second = await waitFor(() => file(`${dir}/Twice 1.mdz`), 5000);
  const same = new Uint8Array(await app.vault.adapter.readBinary(first)).join(',') === bytes;
  return { ok: !!second && same, detail: { second: !!second, firstUnchanged: same } };
});

await check('Export packs embedded vault images into images/ and leaves the note and the vault as they were', async () => {
  const dir = await scratch();
  const md = `${dir}/Pictures.md`;
  const body = '# Pictures\n\n![photo](../Attachments/photo.png)\n\n![[photo.png|120]]\n';
  await app.vault.create(md, body);
  await sleep(800);
  await openFile(md);
  await runExport();
  const mdz = await waitFor(() => file(`${dir}/Pictures.mdz`), 5000);
  const leaf = await openFile(mdz.path);
  const entries = leaf.view.listArchiveEntries().map((e) => e.path);
  const text = leaf.view.editor.getValue();
  const r = {
    entries,
    text,
    noteUnchanged: (await app.vault.read(file(md))) === body,
    vaultImageKept: !!file('Attachments/photo.png'),
  };
  return {
    ok:
      entries.filter((p) => p.startsWith('images/') && !p.endsWith('/')).length === 1 && entries.includes('images/photo.png') &&
      text.includes('![photo](images/photo.png)') && text.includes('<img src="images/photo.png"') &&
      r.noteUnchanged && r.vaultImageKept,
    detail: r,
  };
});

await check('Export copies linked attachments (PDF, audio) into type folders; notes stay links', async () => {
  const dir = await scratch();
  const bytes = new TextEncoder().encode('%PDF-1.4 test').buffer;
  if (!file(`${dir}/Report Q1.pdf`)) await app.vault.createBinary(`${dir}/Report Q1.pdf`, bytes);
  if (!file(`${dir}/clip.mp3`)) await app.vault.createBinary(`${dir}/clip.mp3`, new Uint8Array([0x49, 0x44, 0x33]).buffer);
  if (!file(`${dir}/Sibling.md`)) await app.vault.create(`${dir}/Sibling.md`, '# Sibling\n');
  const md = `${dir}/Attached.md`;
  await app.vault.create(md, '# Attached\n\n[report](Report%20Q1.pdf) and [[Report Q1.pdf|again]], ![[clip.mp3]], [sib](Sibling.md)\n');
  await sleep(800);
  await openFile(md);
  await runExport();
  const mdz = await waitFor(() => file(`${dir}/Attached.mdz`), 5000);
  const leaf = await openFile(mdz.path);
  const entries = leaf.view.listArchiveEntries().map((e) => e.path).filter((p) => !p.endsWith('/'));
  const text = leaf.view.editor.getValue();
  return {
    ok:
      entries.includes('pdf/Report-Q1.pdf') && entries.includes('audio/clip.mp3') && entries.length === 4 &&
      text.includes('[report](pdf/Report-Q1.pdf)') && text.includes('[again](pdf/Report-Q1.pdf)') &&
      text.includes('![clip.mp3](audio/clip.mp3)') && text.includes('[sib](../Sibling.md)'),
    detail: { entries, text },
  };
});

await check('Export as .zip: the same archive with a .zip name', async () => {
  const dir = await scratch();
  const md = `${dir}/Zipped.md`;
  await app.vault.create(md, '# Zipped\n');
  await sleep(500);
  await openFile(md);
  await runExport({ format: 'zip' });
  const zipPath = `${dir}/Zipped.zip`;
  const ok = await waitFor(() => app.vault.adapter.exists(zipPath), 5000);
  const bytes = ok ? new Uint8Array(await app.vault.adapter.readBinary(zipPath)) : new Uint8Array();
  const text = new TextDecoder().decode(bytes);
  return { ok: bytes[0] === 0x50 && bytes[1] === 0x4b && text.includes('manifest.json') && text.includes('index.md'), detail: { exists: !!ok, size: bytes.length } };
});

await check('Export to a folder outside the vault, with a new name; never overwrites there either', async () => {
  const fs = require('fs');
  const path = require('path');
  const folder = fs.mkdtempSync(path.join(require('os').tmpdir(), 'mdzip-export-'));
  try {
    const dir = await scratch();
    const md = `${dir}/Outside.md`;
    await app.vault.create(md, '# Outside\n');
    await sleep(500);
    await openFile(md);
    await runExport({ to: folder, name: 'Shared copy' });
    await openFile(md);
    await runExport({ to: folder, name: 'Shared copy' });
    const names = fs.readdirSync(folder).sort();
    const inVault = !!file(`${dir}/Shared copy.mdz`);
    return { ok: names.join('|') === 'Shared copy 1.mdz|Shared copy.mdz' && !inVault, detail: { names, inVault } };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

await check('The dialog remembers the last format and destination', async () => {
  const remembered = { ...plugin.settings.export };
  const dir = await scratch();
  const md = `${dir}/Remembered.md`;
  await app.vault.create(md, '# Remembered\n');
  await sleep(500);
  await openFile(md);
  await runExport({ format: 'zip' });
  const after = { ...plugin.settings.export };
  app.commands.executeCommandById('mdzip:export-note-as-mdz');
  const dialog = await waitFor(() => lastModal(), 3000);
  const shown = { format: selectIn(dialog, 'Format')?.value, saveTo: selectIn(dialog, 'Save to')?.value };
  dialog.querySelector('.modal-header-button, .modal-close-button')?.click();
  await sleep(300);
  return { ok: after.format === 'zip' && after.destination === 'vault' && shown.format === 'zip' && shown.saveTo === 'vault', detail: { remembered, after, shown } };
});

/** A hub note linking to a sibling (which links on to a deeper note and embeds a photo) and to a note elsewhere. */
const makeHub = async (name) => {
  const dir = await scratch();
  const up = '../'.repeat(dir.split('/').length);
  await app.vault.create(`${dir}/${name} Deep.md`, '# Deep\n');
  await app.vault.create(`${dir}/${name} Sibling.md`, `# Sibling\n\n[[${name} Deep]]\n\n![photo](${up}Attachments/photo.png)\n`);
  const md = `${dir}/${name}.md`;
  await app.vault.create(
    md,
    `# ${name}\n\n[sib](${encodeURI(name)}%20Sibling.md) and [Grace](${up}People/Grace%20Hopper.md) and ![photo](${up}Attachments/photo.png)\n\n` +
      `Wikilinks: [[${name} Sibling|the sibling]], [[Grace Hopper]] and [[Ada Lovelace]].\n`
  );
  await sleep(1500);
  return { dir, md };
};

const entriesOf = async (path) => {
  const leaf = await openFile(path);
  return { leaf, entries: leaf.view.listArchiveEntries().map((e) => e.path).filter((p) => !p.endsWith('/')).sort() };
};

await check('Linked notes "Notes it links to": a document archive opening on the note, one copy of the shared photo', async () => {
  const { dir, md } = await makeHub('Hub');
  await openFile(md);
  await runExport({ notes: 'direct' });
  const mdz = await waitFor(() => file(`${dir}/Hub.mdz`), 8000);
  const { leaf, entries } = await entriesOf(mdz.path);
  const text = leaf.view.editor.getValue();
  const sib = await plugin.links.resolve({ archive: mdz.path, path: 'Hub.md' }, 'Hub%20Sibling.md');
  const grace = await plugin.links.resolve({ archive: mdz.path, path: 'Hub.md' }, 'notes/People/Grace%20Hopper.md');
  const want = ['Hub Sibling.md', 'Hub.md', 'images/photo.png', 'manifest.json', 'notes/People/Ada Lovelace.md', 'notes/People/Grace Hopper.md'];
  return {
    ok: entries.join('|') === want.join('|') && leaf.view.getCurrentDocument() === 'Hub.md' && sib.kind === 'internal' && grace.kind === 'internal' &&
      text.includes('[sib](Hub%20Sibling.md)') && text.includes('[Grace](notes/People/Grace%20Hopper.md)') &&
      // Wikilinks to notes in the archive become Markdown links (other MDZip tools needn't read wikilinks).
      text.includes('[the sibling](Hub%20Sibling.md)') && text.includes('[Grace Hopper](notes/People/Grace%20Hopper.md)') &&
      text.includes('[Ada Lovelace](notes/People/Ada%20Lovelace.md)') && !text.includes('[['),
    detail: { entries, doc: leaf.view.getCurrentDocument(), text, sib, grace },
  };
});

await check('Linked notes "Everything": follows links to the end; the sibling\'s links point inside', async () => {
  const { dir, md } = await makeHub('Deep Hub');
  await openFile(md);
  await runExport({ notes: 'all' });
  const mdz = await waitFor(() => file(`${dir}/Deep Hub.mdz`), 8000);
  const { entries } = await entriesOf(mdz.path);
  const bytes = new Uint8Array(await app.vault.adapter.readBinary(mdz.path));
  return {
    ok: entries.includes('Deep Hub Deep.md') && entries.includes('Deep Hub Sibling.md') && entries.filter((p) => p.startsWith('images/')).length === 1,
    detail: { entries, size: bytes.length },
  };
});

/** The manifest of an archive in the vault. */
const manifestOf = async (path) => {
  const leaf = await openFile(path);
  return JSON.parse(await leaf.view.readArchiveText('manifest.json'));
};

/** What the open dialog's Archive type row shows for the open note with these linked notes. */
const suggestedType = async (notes) => {
  app.commands.executeCommandById('mdzip:export-note-as-mdz');
  const dialog = await waitFor(() => lastModal(), 3000);
  setField(selectIn(dialog, 'Linked notes'), notes);
  const select = selectIn(dialog, 'Archive type');
  const row = select.closest('.setting-item');
  const shown = { value: select.value, visible: row.style.display !== 'none', desc: row.querySelector('.setting-item-description')?.textContent };
  dialog.querySelector('.modal-header-button, .modal-close-button')?.click();
  await sleep(300);
  return shown;
};

await check('Archive type: a document with the notes it links to, a project with everything; no type for a single note', async () => {
  const { md } = await makeHub('Type Hub');
  await openFile(md);
  const linked = await suggestedType('direct');
  const all = await suggestedType('all');
  const single = await suggestedType('none');
  return {
    ok: linked.value === 'document' && linked.visible && /sharing this note/.test(linked.desc) && /Which to choose/.test(linked.desc) &&
      all.value === 'project' && /everything it leads to/.test(all.desc) && !single.visible,
    detail: { linked, all, single },
  };
});

await check('Format help links "MDZip apps" to the list of apps that open .mdz', async () => {
  const { md } = await makeHub('Format Hub');
  await openFile(md);
  app.commands.executeCommandById('mdzip:export-note-as-mdz');
  const dialog = await waitFor(() => lastModal(), 3000);
  const row = selectIn(dialog, 'Format').closest('.setting-item');
  const link = row.querySelector('.setting-item-description a');
  const shown = { text: link?.textContent, href: link?.getAttribute('href'), desc: row.querySelector('.setting-item-description')?.textContent };
  dialog.querySelector('.modal-header-button, .modal-close-button')?.click();
  await sleep(300);
  return {
    ok: shown.text === 'MDZip apps' && shown.href === 'https://mdzip.org/apps' && /a zip tool can still open it\.$/.test(shown.desc),
    detail: shown,
  };
});

await check('Archive type: the suggested document is what gets written; choosing Project by hand wins', async () => {
  const dir = await scratch();
  await app.vault.create(`${dir}/Part One.md`, '# Part one\n');
  await app.vault.create(`${dir}/Part Two.md`, '# Part two\n');
  const md = `${dir}/Book.md`;
  await app.vault.create(md, '# Book\n\n![[Part One]]\n\n![[Part Two]]\n');
  await sleep(1500);
  await openFile(md);
  const shown = await suggestedType('direct');
  await runExport({ notes: 'direct', name: 'Book as document' });
  await runExport({ notes: 'direct', name: 'Book as project', type: 'project' });
  const doc = await waitFor(() => file(`${dir}/Book as document.mdz`), 8000);
  const proj = await waitFor(() => file(`${dir}/Book as project.mdz`), 8000);
  const docManifest = await manifestOf(doc.path);
  const projManifest = await manifestOf(proj.path);
  return {
    ok: shown.value === 'document' &&
      (docManifest?.mode ?? 'document') === 'document' && docManifest?.entryPoint === 'Book.md' && projManifest?.mode === 'project',
    detail: { shown, docManifest, projManifest },
  };
});

plugin.settings.export = savedChoices;
await plugin.saveSettings();
