// Export note as .mdz: never overwrites, and the note's links still work
// from inside the exported archive. Runs on scratch notes.

const plugin = app.plugins.plugins.mdzip;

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
  app.commands.executeCommandById('mdzip:export-note-as-mdz');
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
  app.commands.executeCommandById('mdzip:export-note-as-mdz');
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
  app.commands.executeCommandById('mdzip:export-note-as-mdz');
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
  app.commands.executeCommandById('mdzip:export-note-as-mdz');
  const mdz = await waitFor(() => file(`${dir}/Attached.mdz`), 5000);
  const leaf = await openFile(mdz.path);
  const entries = leaf.view.listArchiveEntries().map((e) => e.path).filter((p) => !p.endsWith('/'));
  const text = leaf.view.editor.getValue();
  return {
    ok:
      entries.includes('pdf/Report-Q1.pdf') && entries.includes('audio/clip.mp3') && entries.length === 4 &&
      text.includes('[report](pdf/Report-Q1.pdf)') && text.includes('[[pdf/Report-Q1.pdf|again]]') &&
      text.includes('![[audio/clip.mp3]]') && text.includes('[sib](../Sibling.md)'),
    detail: { entries, text },
  };
});
