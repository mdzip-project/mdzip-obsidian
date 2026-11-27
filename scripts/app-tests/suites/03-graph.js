// Archive documents in the graph, with filters and color groups (issue #2).
// Graph options are set through the graph's own controls and reset afterwards.

const leaf = ws.getLeaf('tab');
await leaf.setViewState({ type: 'graph', active: true });
await sleep(1500);
const engine = leaf.view.dataEngine;
const original = engine.getOptions();
/**
 * Apply graph options and read the nodes once the graph has settled: the
 * search runs in the background, so wait until the drawn nodes stop changing
 * (at least 1.5s, at most 10s) rather than for a fixed time.
 */
const show = async (options) => {
  engine.setOptions({ ...engine.getOptions(), ...options });
  engine.updateSearch();
  const snapshot = () => JSON.stringify(leaf.view.renderer.nodes.map((n) => [n.id, n.color?.rgb ?? null]));
  const t0 = Date.now();
  let last = snapshot();
  let steadySince = Date.now();
  while (Date.now() - t0 < 10000) {
    await sleep(250);
    const now = snapshot();
    if (now !== last) {
      last = now;
      steadySince = Date.now();
    } else if (Date.now() - t0 >= 1500 && Date.now() - steadySince >= 1000) break;
  }
  const nodes = leaf.view.renderer.nodes.map((n) => ({ id: n.id, color: n.color ? n.color.rgb : null }));
  return {
    recipes: nodes.filter((n) => n.id.startsWith('Recipes.mdz')),
    otherArchives: nodes.filter((n) => n.id.includes('.mdz') && !n.id.startsWith('Recipes.mdz')),
    notes: nodes.filter((n) => !n.id.includes('.mdz')),
    // For a failure report: how long it took and the filter state the plugin read.
    waited: Date.now() - t0,
    engine: { hasFilter: engine.hasFilter, queries: engine.searchQueries?.length ?? 0, filterKeys: Object.keys(engine.fileFilter ?? {}).length },
  };
};
const RED = { a: 1, rgb: 0xff0000 };

try {
  await check('Archive documents appear as nodes, without stand-ins for resolved links', async () => {
    const g = await show({ search: '', colorGroups: [] });
    const ids = g.recipes.map((n) => n.id);
    return { ok: ids.includes('Recipes.mdz/recipes/pancakes.md') && g.otherArchives.length > 200 && !g.notes.some((n) => n.id === 'Project.mdz/chapters/intro'), detail: ids };
  });

  await check('A color group matching an archive colors its documents (#2)', async () => {
    const g = await show({ search: '', colorGroups: [{ query: 'path:"Recipes.mdz"', color: RED }] });
    return { ok: g.recipes.length === 4 && g.recipes.every((n) => n.color === RED.rgb) && g.otherArchives.length > 200, detail: g.recipes };
  });

  await check('A color group for notes keeps archive documents, uncolored (#2)', async () => {
    const g = await show({ search: '', colorGroups: [{ query: 'path:People', color: RED }] });
    return { ok: g.recipes.length === 4 && g.recipes.every((n) => n.color === null) && g.notes.some((n) => n.color === RED.rgb), detail: g.recipes };
  });

  await check('A search filter matching an archive shows only its documents', async () => {
    const g = await show({ search: 'path:"Recipes.mdz"', colorGroups: [] });
    return { ok: g.recipes.length === 4 && !g.otherArchives.length && !g.notes.length, detail: g };
  });

  await check('A search filter for notes hides archive documents', async () => {
    const g = await show({ search: 'path:People', colorGroups: [] });
    return {
      ok: !g.recipes.length && !g.otherArchives.length && g.notes.length === 2,
      detail: {
        notes: g.notes.map((n) => n.id),
        archiveNodes: [...g.recipes, ...g.otherArchives].length,
        firstArchiveNodes: [...g.recipes, ...g.otherArchives].slice(0, 5).map((n) => n.id),
        waited: g.waited,
        engine: g.engine,
      },
    };
  });
} finally {
  engine.setOptions(original);
  engine.updateSearch();
  await sleep(500);
  leaf.detach();
}
