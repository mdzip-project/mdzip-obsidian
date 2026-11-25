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
