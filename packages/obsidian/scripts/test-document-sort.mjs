import assert from 'node:assert/strict';
import { appendFile, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function testDocumentSort({ page, poll, shelfPath, workspace }) {
  const baseline = await readFile(shelfPath, 'utf8');
  const root = path.join(workspace, 'sort-fixtures');
  const watched = path.join(root, 'watched');
  const project = 'Document sort tests';
  const old = 1_500_000_000, tied = 1_550_000_000, recent = 1_600_000_000;
  await mkdir(path.join(watched, 'nested'), { recursive: true });
  const file = (name) => path.join(root, name);
  const saveFixture = async (name, source, mtime) => {
    await writeFile(file(name), source);
    await utimes(file(name), old, mtime);
  };
  await saveFixture('c-old.md', '# Old note\n', old);
  await saveFixture('d-tie.md', '# Tie\n', tied);
  await saveFixture('e-tie.md', '# Tie\n', tied);
  await saveFixture('z-new.html', '<p>Quincepriority</p>', recent);
  await saveFixture('watched/a-folder.md', '# Old in folder\n', old);
  await saveFixture('watched/m-folder.md', '# Middle in folder\n', tied);
  await saveFixture('watched/z-folder.md', '# New in folder\n', recent);
  await saveFixture('watched/nested/inner.md', '# Nested\n', recent + 100);
  const shelf = JSON.parse(baseline);
  const entries = ['z-new.html', 'e-tie.md', 'a-missing.md', 'c-old.md', 'd-tie.md', 'b-remote.md'].map(name => ({
    project, route: `sort/${path.parse(name).name}.html`, title: name === 'c-old.md' ? 'Quincepriority' : name,
    source: name === 'b-remote.md' ? 'https://github.com/owner/repo/blob/main/b-remote.md' : file(name),
  }));
  const fixtureShelf = JSON.stringify({ ...shelf, version: 2, artifacts: [...shelf.artifacts, ...entries],
    directories: [{ id: 'sort-folder', source: watched, project, recursive: true, exclude: [] }],
  });
  const sort = page.getByRole('combobox', { name: 'Sort documents', exact: true });
  const search = page.locator('.docshelf-search');
  const group = page.locator('.docshelf-project').filter({ has: page.locator(`.docshelf-project-toggle[data-project="${project}"]`) });
  const items = group.locator(':scope > .docshelf-project-items');
  const names = parent => parent.locator(':scope > .docshelf-item .docshelf-item-title').allTextContents();
  const row = name => group.locator(`.docshelf-item[data-route="sort/${path.parse(name).name}.html"]`);
  const orderIs = async (wanted) => (await names(items)).join(',') === wanted.join(',');
  const shortcuts = () => page.locator('.docshelf-pinned .docshelf-item-title').allTextContents();
  const alphabetical = ['b-remote.md', 'c-old.md', 'd-tie.md', 'e-tie.md', 'z-new.html'];
  const manual = ['e-tie.md', 'b-remote.md', 'c-old.md', 'd-tie.md', 'z-new.html'];
  const modified = ['z-new.html', 'd-tie.md', 'e-tie.md', 'c-old.md', 'b-remote.md'];
  const watchedManual = ['z-folder.md', 'a-folder.md', 'm-folder.md'];
  const watchedAlphabetical = ['a-folder.md', 'm-folder.md', 'z-folder.md'];
  const watchedModified = ['z-folder.md', 'm-folder.md', 'a-folder.md'];
  const watchedItems = items.locator(':scope > .docshelf-folder > .docshelf-folder-items');
  const shelfViewState = () => page.evaluate(() => app.workspace.getLeavesOfType('docshelf-shelf')[0].getViewState());
  const layoutFile = path.join(path.dirname(shelfPath), '.obsidian', 'workspace.json');
  const findShelf = (node) => {
    if (!node || typeof node !== 'object') return undefined;
    if (node.type === 'leaf' && node.state?.type === 'docshelf-shelf') return node.state;
    return Object.values(node).map(findShelf).find(Boolean);
  };
  const savedState = async () => findShelf(JSON.parse(await readFile(layoutFile, 'utf8')));
  const restoreSort = async (mode) => {
    const restored = await poll(async () => {
      const state = await savedState();
      return state?.state?.documentSort === mode && state;
    }, `Obsidian did not persist ${mode} in the workspace layout.`);
    await page.evaluate(async state => {
      const leaf = app.workspace.getLeavesOfType('docshelf-shelf')[0];
      await leaf.setViewState({ type: 'empty' });
      await leaf.setViewState(state);
    }, restored);
    assert.equal(await sort.inputValue(), mode);
  };
  const pin = async name => {
    await row(name).press('Shift+F10');
    await page.getByText('Pin document', { exact: true }).click();
    await poll(async () => (await shortcuts()).includes(name), 'The pinned shortcut did not appear.');
  };
  const pick = async (key, value) => {
    await sort.press(key);
    assert.equal(await sort.inputValue(), value);
  };
  let previousState;
  try {
    previousState = await shelfViewState();
    await writeFile(shelfPath, fixtureShelf);
    const refreshed = await page.evaluate(async route => {
      const plugin = app.plugins.getPlugin('docshelf');
      await plugin.refresh();
      return { error: plugin.error, registered: plugin.catalog.artifacts.some(item => item.route === route) };
    }, 'sort/e-tie.html');
    assert.equal(refreshed.registered, true, refreshed.error || 'The catalog did not include the sort fixtures.');
    await poll(() => row('e-tie.md').isVisible(), 'The sort fixture was registered but not visible.');
    assert.equal(await sort.inputValue(), 'manual');
    assert.deepEqual(await names(items), alphabetical);
    assert.equal(await page.evaluate(() => app.plugins.getPlugin('docshelf').catalog.artifacts.some(item => item.route === 'sort/a-missing.html' && item.missing)), true);
    assert.equal(await row('a-missing.md').count(), 0);
    await search.fill('a-missing');
    assert.equal(await page.locator('.docshelf-search-result[data-route="sort/a-missing.html"]').count(), 0);
    await search.fill('');

    await row('e-tie.md').dragTo(row('b-remote.md'), { targetPosition: { x: 20, y: 2 } });
    assert.deepEqual(await names(items), manual, 'Manual drag did not change the sibling order.');
    // Restoring a temporarily unavailable registration must retain its slot
    // instead of appending it after a reorder of the visible documents.
    await saveFixture('a-missing.md', '# Restored', old);
    await poll(() => orderIs(['a-missing.md', ...manual]), 'A missing route lost its manual position after reorder.');
    await rm(file('a-missing.md'));
    await poll(() => orderIs(manual), 'Restored fixture did not become unavailable again.');
    const watchedRow = title => watchedItems.locator(':scope > .docshelf-item').filter({ hasText: title });
    await watchedRow('z-folder.md').dragTo(watchedRow('a-folder.md'), { targetPosition: { x: 20, y: 2 } });
    assert.deepEqual(await names(watchedItems), watchedManual, 'Manual drag must also work inside a watched folder.');
    await sort.selectOption('alphabetical');
    assert.deepEqual(await names(items), alphabetical, 'Changing the mode must update already visible rows.');
    assert.deepEqual(await names(watchedItems), watchedAlphabetical);
    await sort.selectOption('manual');
    assert.deepEqual(await names(items), manual, 'Switching back must restore saved root order.');
    assert.deepEqual(await names(watchedItems), watchedManual, 'Switching back must restore saved folder order.');
    await poll(async () => (await savedState())?.state?.documentOrder?.[project]?.find(route => route.startsWith('sort/') && route !== 'sort/a-missing.html') === 'sort/e-tie.html', 'The manual order did not save.');
    await pin('c-old.md');
    await pin('z-new.html');
    const pins = await shortcuts();
    assert.equal(pins.length, 2);
    const projects = await page.locator('.docshelf-project-name').allTextContents();

    await search.fill('Quincepriority');
    const searchResults = () => page.locator('.docshelf-search-result .docshelf-item-title').allTextContents();
    assert.deepEqual(await searchResults(), ['c-old.md', 'z-new.html']);
    await search.focus();
    await page.keyboard.press('Tab');
    assert.equal(await sort.evaluate(el => el === document.activeElement), true, 'Tab from search must reach Sort documents.');
    assert.equal(await sort.evaluate(el => el.parentElement.previousElementSibling?.matches('.docshelf-search')), true);
    const [searchBox, sortBox] = await Promise.all([search.boundingBox(), sort.boundingBox()]);
    assert.ok(searchBox && sortBox && Math.abs((searchBox.y + searchBox.height / 2) - (sortBox.y + sortBox.height / 2)) < 2 && sortBox.width <= 32, `Sort should fit the search row, got ${JSON.stringify({ searchBox, sortBox })}.`);
    await pick('a', 'alphabetical');
    assert.deepEqual(await searchResults(), ['c-old.md', 'z-new.html'], 'Alphabetical must not override search relevance.');
    await search.fill('');
    assert.deepEqual(await names(items), alphabetical, 'Alphabetical must bypass the saved manual order.');
    assert.deepEqual(await names(watchedItems), watchedAlphabetical);
    assert.deepEqual(await page.locator('.docshelf-project-name').allTextContents(), projects);
    assert.deepEqual(await shortcuts(), pins);
    assert.equal(await page.locator('.docshelf-results [draggable="true"]').count(), 0);
    await restoreSort('alphabetical');
    assert.deepEqual(await names(items), alphabetical);

    await search.fill('Quincepriority');
    await pick('l', 'last-modified');
    assert.deepEqual(await searchResults(), ['c-old.md', 'z-new.html'], 'Search relevance must take precedence over time.');
    assert.deepEqual(await shortcuts(), [], 'Pins must not bypass active search.');
    await search.fill('');

    assert.deepEqual(await names(items), modified, 'Dated siblings should precede remote files, with alphabetical ties.');
    assert.deepEqual(await names(watchedItems), watchedModified);
    assert.deepEqual(await names(watchedItems.locator(':scope > .docshelf-folder > .docshelf-folder-items')), ['inner.md']);
    assert.deepEqual(await page.locator('.docshelf-project-name').allTextContents(), projects);
    assert.deepEqual(await shortcuts(), pins, 'Sort must not reorder pinned shortcuts.');
    assert.equal(await page.locator('.docshelf-results [draggable="true"]').count(), 0, 'Time-sorted shelves should not allow reordering.');
    await row('d-tie.md').press('Shift+F10');
    assert.equal(await page.getByText('Move up', { exact: true }).count(), 0, 'Time-sorted documents should not offer manual moves.');
    await page.keyboard.press('Escape');

    await restoreSort('last-modified');
    assert.deepEqual(await names(items), modified);

    // A timestamp change that does not change the row order must keep focus.
    await row('z-new.html').focus();
    await utimes(file('z-new.html'), old, recent + 10);
    await poll(() => page.evaluate(time => !app.plugins.getPlugin('docshelf').loading
      && app.plugins.getPlugin('docshelf').catalog.modifiedTimes.get('sort/z-new.html') === time, (recent + 10) * 1000), 'The watcher did not pick up the timestamp change.');
    assert.equal(await row('z-new.html').evaluate(el => el === document.activeElement), true);

    // Do not call refresh or reopen the shelf after the external edit.
    await appendFile(file('c-old.md'), '\nChanged outside Obsidian.\n');
    const afterEdit = ['c-old.md', 'z-new.html', 'd-tie.md', 'e-tie.md', 'b-remote.md'];
    await poll(() => orderIs(afterEdit), 'A source edit outside Obsidian did not resort the open shelf.');
    assert.deepEqual(await shortcuts(), pins);

    await row('e-tie.md').click();
    await poll(() => page.evaluate(() => {
      const view = app.workspace.activeLeaf?.view;
      return view?.artifact?.route === 'sort/e-tie.html' && !!view.externalSnapshot;
    }), 'The native editor did not open the save fixture.');
    assert.equal(await page.evaluate(() => {
      const view = app.plugins.getPlugin('docshelf').nativeViews().find(view => view.artifact?.route === 'sort/e-tie.html');
      view.editor.setValue('# Saved from Obsidian\n');
      return app.commands.executeCommandById('editor:save-file');
    }), true);
    await poll(async () => (await readFile(file('e-tie.md'), 'utf8')).includes('Saved from Obsidian'), 'Save did not write the fixture.');
    await poll(() => orderIs(['e-tie.md', ...afterEdit.filter(name => name !== 'e-tie.md')]), 'Save did not resort the open shelf.');

    await pick('m', 'manual');
    assert.deepEqual(await names(items), manual, 'Switching back must restore the exact manual order.');
    assert.deepEqual(await names(watchedItems), watchedManual);
    assert.equal(await row('e-tie.md').getAttribute('draggable'), 'true');
    assert.equal(await readFile(shelfPath, 'utf8'), fixtureShelf, 'Sorting and ordering must not write the shared shelf.');
    console.log('Document sorting passed for Alphabetical, real mtimes, ties, unknown dates, sibling groups, pins, search, workspace persistence, external edits, Save, and restoring manual order.');
  } finally {
    await page.evaluate(async entries => {
      const plugin = app.plugins.getPlugin('docshelf');
      for (const view of plugin.nativeViews()) if (entries.includes(view.artifact?.route)) view.leaf.detach();
      for (const artifact of plugin.catalog.artifacts) if (entries.includes(artifact.route) && plugin.isPinned(artifact)) await plugin.pinDocument(artifact, false);
    }, entries.map(entry => entry.route));
    await writeFile(shelfPath, baseline);
    await rm(root, { recursive: true, force: true });
    await page.evaluate(async state => {
      await app.plugins.getPlugin('docshelf').refresh();
      if (state) await app.workspace.getLeavesOfType('docshelf-shelf')[0].setViewState(state);
    }, previousState);
  }
}
