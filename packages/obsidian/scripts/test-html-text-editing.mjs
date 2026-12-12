import assert from 'node:assert/strict';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function testHtmlTextEditing({ page, poll, workspace, shelfPath, shelf }) {
  const original = '\uFEFF<!doctype html>\r\n<meta charset="utf-8"><style>h2{color:teal}span{display:block}</style>'
    + '<h2>Same</h2><h2>Same</h2><p id="generated"></p><p role="status">Waiting for the chart</p>\r\n'
    + '<p id="mixed">Start &#38; stay <strong>bold <em>inside</em></strong> then '
    + '<a HREF="#destination?x=1&amp;y=2">read</a> <code data-docshelf-edit-text="0">run(&lt;x&gt;)</code> again.</p>\r\n'
    + '<script>document.querySelector("#generated").textContent = "Generated"</script>';
  const source = path.join(workspace, 'copy-edit.html');
  const route = 'examples/copy-edit.html';
  const folder = path.join(workspace, 'copy-edit-folder');
  const folderSource = path.join(folder, 'folder-report.html');
  const baselineShelf = await readFile(shelfPath, 'utf8');
  const registered = { ...shelf, version: 2, artifacts: [...shelf.artifacts, { project: 'Reports', source, route, title: 'Copy edit test' }], directories: [{ id: 'copy-edit-folder', source: folder, project: 'Reports' }] };
  const removed = { ...registered, artifacts: shelf.artifacts };
  const excluded = { ...registered, directories: [{ ...registered.directories[0], exclude: ['./folder-report.html'] }] };
  await mkdir(folder);
  await writeFile(source, original);
  await writeFile(folderSource, original);
  await writeFile(shelfPath, JSON.stringify(registered));
  const folderRoute = await poll(() => page.evaluate(({ source, folderSource }) => {
    const items = app.plugins.getPlugin('docshelf').catalog.artifacts;
    return items.some(item => item.sourcePath === source) && items.find(item => item.sourcePath === folderSource)?.route;
  }, { source, folderSource }), 'Copy edit fixtures were not registered.');
  const leaf = await page.evaluateHandle(() => {
    const leaf = app.workspace.getLeaf('tab');
    leaf.containerEl.setAttribute('data-docshelf-html-test', '');
    return leaf;
  });
  const root = page.locator('[data-docshelf-html-test]');
  const edit = root.getByLabel('Edit text', { exact: true }).locator('visible=true');
  const toolbar = root.locator('.docshelf-html-edit-toolbar:visible');
  const status = toolbar.getByRole('status');
  const frame = root.locator('iframe[title="Static report text editor"]');
  const preview = frame.contentFrame();
  const heading = preview.locator('h2[tabindex="0"]').last();
  const mixed = preview.locator('#mixed');
  const runs = mixed.locator('[data-docshelf-edit-text]');
  const live = root.locator('webview.docshelf-webview:visible');
  const save = toolbar.getByRole('button', { name: 'Save', exact: true });
  const keep = toolbar.getByRole('button', { name: 'Keep draft and close', exact: true });
  const discard = toolbar.getByRole('button', { name: 'Discard draft', exact: true });
  const field = preview.getByRole('textbox', { name: 'Edit wording' });
  const recovered = root.getByRole('textbox', { name: 'Recovered wording' });
  const back = root.locator('.view-header-nav-buttons button').nth(0);
  const forward = root.locator('.view-header-nav-buttons button').nth(1);
  const state = () => page.evaluate(leaf => ({
    type: leaf.view.getViewType(), ...leaf.view.getState(), history: JSON.parse(JSON.stringify(leaf.history.serialize())),
  }), leaf);
  const open = (query, requestedRoute = route) => page.evaluate(async ({ leaf, query, route }) => {
    const plugin = app.plugins.getPlugin('docshelf');
    await plugin.openArtifact(plugin.catalog.artifacts.find(item => item.route === route), null, '', leaf, query);
  }, { leaf, query, route: requestedRoute });
  const start = async () => {
    await edit.click();
    await heading.waitFor();
  };
  const wording = async words => { await heading.click(); await field.fill(words); };
  const stored = file => page.evaluate(file => app.plugins.getPlugin('docshelf').htmlRecovery.pending(file, new Set()), file);
  const liveWording = () => poll(() => live.evaluate(async webview => webview.executeJavaScript(
    'document.querySelector("#mixed")?.innerText ?? null')), 'The live report did not load.');
  const waitQuery = query => poll(async () => (await state()).query === query && await edit.isVisible(), 'The report session did not open.');
  // Change the shelf and invoke the UI in one renderer turn, before the
  // watcher can publish a new catalog. The cached entry must not authorize it.
  const withStaleShelf = (config, action) => page.evaluate(({ leaf, shelfPath, config, action }) => {
    const fs = require('node:fs');
    const original = fs.readFileSync(shelfPath);
    try {
      fs.writeFileSync(shelfPath, config);
      if (action === 'open') leaf.view.editAction.click();
      else leaf.view.contentEl.querySelector('button.mod-cta').click();
    } finally { fs.writeFileSync(shelfPath, original); }
  }, { leaf, shelfPath, config: JSON.stringify(config), action });

  try {
    await open('?session=first');
    const originalWording = 'Start & stay bold inside then read run(<x>) again.';
    assert.equal(await liveWording(), originalWording);
    await start();
    assert.equal(await frame.getAttribute('sandbox'), 'allow-same-origin');
    assert.equal(await live.count(), 0);
    assert.deepEqual(await runs.allTextContents(), ['Start & stay', 'bold', 'inside', 'then', 'read', 'again.']);
    assert.equal(await mixed.innerText(), originalWording);
    assert.equal(await runs.first().evaluate(el => getComputedStyle(el).outlineStyle), 'dashed');
    assert.equal(await mixed.locator('strong em').evaluate(el => getComputedStyle(el).fontStyle), 'italic');
    assert.equal(await mixed.locator('a').getAttribute('href'), null);
    assert.equal(await mixed.locator('code').innerText(), 'run(<x>)');
    await mixed.locator('code').click();
    assert.equal(await field.count(), 0);
    assert.equal(await preview.locator('#generated').textContent(), '');
    assert.equal(await heading.evaluate(el => getComputedStyle(el).color), 'rgb(0, 128, 128)');

    await runs.first().press('Enter');
    await field.fill('New start');
    await field.press('Tab');
    assert.equal(await runs.nth(1).evaluate(el => el === document.activeElement), true);
    await runs.nth(1).press('Space');
    assert.equal(await field.inputValue(), 'bold');
    await field.press('Escape');
    assert.equal(await runs.nth(1).evaluate(el => el === document.activeElement), true);
    await mixed.locator('a').getByText('read', { exact: true }).click();
    await field.fill('open <details>');
    await keep.click();
    assert.equal(await liveWording(), originalWording, 'Kept wording must not appear in the live report.');
    await start();
    assert.deepEqual(await runs.allTextContents(), ['New start', 'bold', 'inside', 'then', 'open <details>', 'again.']);

    await mixed.locator('strong em').getByText('inside', { exact: true }).click();
    await field.dispatchEvent('compositionstart');
    await field.fill('안쪽');
    await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
    assert.equal(await field.inputValue(), '안쪽');
    await field.dispatchEvent('compositionend');
    await field.press('Escape');
    await poll(async () => (await stored(source))?.text.includes('안쪽'), 'The composed wording did not reach recovery.');
    await heading.press('Enter');
    await field.fill('한글 & 🙂');
    await field.dispatchEvent('compositionstart');
    assert.equal(await save.isDisabled(), true);
    await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    const composingState = await state();
    await open('?session=other');
    assert.deepEqual(await state(), composingState, 'Navigation changed the report state while composing.');
    assert.equal(await field.inputValue(), '한글 & 🙂');
    assert.equal(await readFile(source, 'utf8'), original);
    await field.dispatchEvent('compositionend');
    await save.click();
    const expected = original.replace('<h2>Same</h2><h2>Same</h2>', '<h2>Same</h2><h2>한글 &amp; 🙂</h2>')
      .replace('Start &#38; stay', 'New start').replace('>inside</em>', '>안쪽</em>').replace('>read</a>', '>open &lt;details&gt;</a>');
    assert.deepEqual(await readFile(source), Buffer.from(expected));
    await edit.waitFor();
    assert.equal(await liveWording(), 'New start bold 안쪽 then open <details> run(<x>) again.');

    await start();
    await wording('Discard this');
    await poll(async () => (await stored(source))?.text.includes('Discard this'), 'The discard test needs a pending draft on disk.');
    await discard.click();
    assert.equal(await stored(source), undefined);
    assert.equal(await readFile(source, 'utf8'), expected);
    await start();
    await wording('Keep my draft');
    const changed = expected.replace('<h2>Same</h2>', '<h2>External change</h2>');
    await writeFile(source, changed);
    await save.click();
    await toolbar.getByText(/changed outside/).waitFor();
    assert.equal(await readFile(source, 'utf8'), changed);
    await keep.click();
    assert.match((await stored(source)).text, /Keep my draft/);
    await edit.click();
    assert.equal(await recovered.inputValue(), 'Keep my draft');
    assert.equal(await save.isDisabled(), true);
    await keep.click();
    assert.match((await stored(source)).text, /Keep my draft/);
    await edit.click();
    await discard.click();
    assert.equal(await stored(source), undefined);
    assert.equal(await readFile(source, 'utf8'), changed);

    await edit.waitFor();
    await withStaleShelf(removed, 'open');
    await root.getByText(/no longer registered/).waitFor();
    assert.equal(await root.locator('iframe[title="Static report text editor"]').count(), 0);
    await start();
    await wording('Do not save through an old catalog');
    await withStaleShelf(removed, 'save');
    assert.match(await status.innerText(), /no longer registered/);
    assert.equal(await readFile(source, 'utf8'), changed);
    await writeFile(shelfPath, '{ broken JSON');
    await page.evaluate(() => app.plugins.getPlugin('docshelf').refresh());
    assert.match(await page.evaluate(() => app.plugins.getPlugin('docshelf').error), /Showing the last valid shelf/);
    await save.click();
    assert.match(await status.innerText(), /Shelf is not valid JSON/);
    assert.equal(await readFile(source, 'utf8'), changed);
    await keep.click();
    await edit.waitFor();
    await edit.click();
    await root.getByText(/Shelf is not valid JSON/).waitFor();
    assert.equal(await root.locator('iframe[title="Static report text editor"]').count(), 0);
    await writeFile(shelfPath, JSON.stringify(registered));
    await page.evaluate(() => app.plugins.getPlugin('docshelf').refresh());
    await start();
    assert.equal(await heading.textContent(), 'Do not save through an old catalog');
    await discard.click();

    // Changing the workspace setting takes effect before a new catalog can be published.
    await start();
    await wording('Draft from the former workspace');
    await page.evaluate(({ leaf, shelfDirectory }) => {
      const plugin = app.plugins.getPlugin('docshelf');
      const prior = plugin.settings.workspaceRoot;
      try {
        plugin.settings.workspaceRoot = shelfDirectory;
        leaf.view.contentEl.querySelector('button.mod-cta').click();
      } finally { plugin.settings.workspaceRoot = prior; }
    }, { leaf, shelfDirectory: path.dirname(shelfPath) });
    assert.match(await status.innerText(), /outside (?:the )?(?:configured )?workspace/i);
    assert.equal(await readFile(source, 'utf8'), changed);
    await discard.click();

    // Reverting a previously checkpointed edit must not resurrect an empty draft.
    await start();
    await wording('Reverted draft');
    await poll(async () => (await stored(source))?.text.includes('Reverted draft'), 'Expected draft before reverting.');
    await field.fill('한글 & 🙂');
    await toolbar.getByRole('button', { name: /^(Keep draft and close|Close)$/ }).click();
    assert.equal(await stored(source), undefined);

    await open('', folderRoute);
    await withStaleShelf(excluded, 'open');
    await root.getByText(/no longer included in its folder/).waitFor();
    assert.equal(await root.locator('iframe[title="Static report text editor"]').count(), 0);
    await start();
    await wording('Do not save through an old folder scan');
    await withStaleShelf(excluded, 'save');
    assert.match(await status.innerText(), /no longer included in its folder/);
    assert.equal(await readFile(folderSource, 'utf8'), original);
    await discard.click();

    // Establish both native history directions on the same report. Neither can
    // consume an entry if the latest wording is not recoverable.
    await open('?session=back');
    await open('?session=middle');
    await open('?session=forward');
    await back.click();
    await waitQuery('?session=middle');
    await start();
    await wording('Earlier checkpoint');
    await poll(async () => (await stored(source))?.text.includes('Earlier checkpoint'), 'The I/O test needs an older checkpoint on disk.');
    const directory = await page.evaluate(() => app.plugins.getPlugin('docshelf').htmlRecovery.directory);
    const backup = directory + '-html-test';
    const before = await state();
    await rename(directory, backup);
    try {
      await writeFile(directory, 'Recovery storage unavailable');
      await field.fill('Latest wording after the old checkpoint');
      await page.evaluate(async ({ leaf, route }) => {
        const plugin = app.plugins.getPlugin('docshelf');
        await plugin.openArtifact(plugin.catalog.artifacts.find(item => item.route === route));
      }, { leaf, route });
      assert.deepEqual(await state(), before, 'Shelf re-selection must keep the same report query and editor.');
      await open('?session=another');
      await toolbar.getByText(/Could not store the draft/).waitFor();
      await back.click();
      await forward.click();
      await page.evaluate(leaf => leaf.setViewState({ type: 'empty' }), leaf);
      await page.evaluate(leaf => leaf.tabHeaderCloseEl.click(), leaf);
      assert.deepEqual(await state(), before, 'Blocked transitions must not change the route, query, or either history stack.');
      assert.equal(await readFile(source, 'utf8'), changed);
      // Exercise the plain-text copy fallback without writing the Mac clipboard.
      await page.evaluate(() => {
        navigator.clipboard.writeText = async () => { throw new Error('Test clipboard unavailable'); };
      });
      try {
        await toolbar.getByRole('button', { name: 'Copy draft wording' }).click();
        assert.equal(await recovered.inputValue(), 'Latest wording after the old checkpoint');
      } finally { await page.evaluate(() => { delete navigator.clipboard.writeText; }); }
    } finally {
      await rm(directory, { force: true });
      await rename(backup, directory);
    }
    // A recent input or blur can retry after storage is restored, before the
    // manual retry gets a turn. If the button remains, trigger the explicit retry.
    await toolbar.evaluate(bar => {
      const retry = [...bar.querySelectorAll('button')].find(button => button.textContent === 'Retry draft storage');
      if (retry?.getClientRects().length) retry.click();
    });
    await poll(async () => (await stored(source))?.text.includes('Latest wording after the old checkpoint'), 'The latest wording did not reach recovery after retry.');
    await back.click();
    await waitQuery('?session=back');
    await forward.click();
    await waitQuery('?session=middle');
    await start();
    assert.equal(await preview.locator('h2').first().textContent(), 'External change');
    assert.equal(await heading.textContent(), 'Latest wording after the old checkpoint');

    // The new report read can stall after the checkpoint. A disposed editor
    // must not still appear editable while the new report is loading.
    await page.evaluate(({ leaf, route }) => {
      const plugin = app.plugins.getPlugin('docshelf');
      const read = plugin.readArtifact;
      const blocked = new Promise(resolve => { leaf.releaseHtmlTestRead = resolve; });
      plugin.readArtifact = async (...args) => { await blocked; return read.apply(plugin, args); };
      leaf.pendingHtmlTestRead = plugin.openArtifact(plugin.catalog.artifacts.find(item => item.route === route), null, '', leaf, '?session=slow')
        .finally(() => { plugin.readArtifact = read; });
    }, { leaf, route });
    try {
      await poll(async () => (await state()).query === '?session=slow', 'The blocked report load did not begin.');
      assert.equal(await root.locator('iframe[title="Static report text editor"]').count(), 0);
      assert.match((await stored(source)).text, /Latest wording after the old checkpoint/);
    } finally {
      await page.evaluate(async leaf => {
        leaf.releaseHtmlTestRead();
        await leaf.pendingHtmlTestRead;
        delete leaf.releaseHtmlTestRead;
        delete leaf.pendingHtmlTestRead;
      }, leaf);
    }
    await start();
    assert.equal(await heading.textContent(), 'Latest wording after the old checkpoint');
    // A host-driven view close can bypass the tab and transition guards.
    await wording('Latest wording before host view close');
    await page.evaluate(async leaf => { await leaf.open(null); }, leaf);
    assert.match((await stored(source)).text, /Latest wording before host view close/);
    assert.equal(await readFile(source, 'utf8'), changed);
    await open();
    await start();
    assert.equal(await heading.textContent(), 'Latest wording before host view close');
    await discard.click();

    for (const [text, copy] of [
      [JSON.stringify([[1, 'Legacy <b>wording</b>']]), 'Legacy <b>wording</b>'],
      [JSON.stringify({ version: 1, edits: [{ start: 0, end: 4, original: '<!do', value: 'Span no longer eligible' }] }), 'Span no longer eligible'],
      ['{"version":1,"edits":[{"value":"Malformed', '{"version":1,"edits":[{"value":"Malformed'],
    ]) {
      await page.evaluate(({ text, source, route }) => {
        const plugin = app.plugins.getPlugin('docshelf');
        const fs = require('node:fs');
        plugin.htmlRecovery.record(require('node:crypto').randomUUID(), source, route,
          { canonicalPath: fs.realpathSync(source), bytes: fs.readFileSync(source) }, text, true);
      }, { text, source, route });
      await edit.click();
      assert.equal(await recovered.inputValue(), copy);
      assert.equal(await root.locator('iframe[title="Static report text editor"]').count(), 0);
      assert.equal(await save.isDisabled(), true);
      await keep.click();
      assert.equal((await stored(source)).text, text);
      await edit.click();
      await discard.click();
      assert.equal(await stored(source), undefined);
      assert.equal(await readFile(source, 'utf8'), changed);
    }
    await start();
    assert.equal(await heading.textContent(), '한글 & 🙂', 'Discarding a copy-only draft must unblock a fresh edit.');
    await toolbar.getByRole('button', { name: 'Close', exact: true }).click();
    console.log('Native HTML text editing: exact spans, IME, stale authority, draft keep/discard, copy-only recovery, I/O failure, history and close passed.');
  } finally {
    await page.evaluate(leaf => leaf.detach(), leaf);
    await leaf.dispose();
    await writeFile(shelfPath, baselineShelf);
    await page.evaluate(() => app.plugins.getPlugin('docshelf').refresh());
    await rm(folder, { recursive: true, force: true });
    await rm(source, { force: true });
  }
}
