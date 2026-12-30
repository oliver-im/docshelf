import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function testDirectories({ page, poll, workspace, shelfPath }) {
  const baseline = JSON.parse(await readFile(shelfPath, 'utf8'));
  const directory = path.join(workspace, 'watched-documents');
  await mkdir(path.join(directory, 'nested'), { recursive: true });
  await writeFile(path.join(directory, 'first.md'), '# Folder first\n');
  await writeFile(path.join(directory, 'nested/second.md'), '# Folder second\n');
  const loose = path.join(workspace, 'loose-document.md');
  await writeFile(loose, '# Loose document\n');
  await page.evaluate(() => app.plugins.getPlugin('docshelf').openShelf());
  // Stub only the operating-system chooser in this disposable profile; exercise the real Add flow.
  await page.evaluate(paths => {
    const dialog = require('@electron/remote').dialog;
    window.docshelfPickerTest = { original: dialog.showOpenDialog, calls: [], paths, resolve: null, hold: true };
    dialog.showOpenDialog = options => {
      const state = window.docshelfPickerTest;
      state.calls.push({ options, modalOpen: !!document.querySelector('.docshelf-add, .docshelf-project-picker') });
      return state.hold ? new Promise(resolve => { state.resolve = resolve; }) : Promise.resolve({ canceled: false, filePaths: state.paths });
    };
  }, [directory, loose]);
  const chooseProject = async (name = 'Watched project') => {
    await page.getByRole('textbox', { name: 'Project', exact: true }).fill(name);
    await page.locator('.docshelf-project-picker [data-docshelf-project]').filter({ hasText: name }).click();
  };
  await page.getByLabel('Add…', { exact: true }).first().click();
  await poll(() => page.evaluate(() => window.docshelfPickerTest.calls.length === 1), 'Add did not open the native chooser first.');
  await page.evaluate(() => app.plugins.getPlugin('docshelf').showAdd());
  assert.deepEqual(await page.evaluate(() => window.docshelfPickerTest.calls.map(call => ({ properties: call.options.properties, buttonLabel: call.options.buttonLabel, title: call.options.title, modalOpen: call.modalOpen }))), [{ properties: ['openFile', 'openDirectory', 'multiSelections', 'showHiddenFiles'], buttonLabel: 'Choose', title: 'Choose files or folders for DocShelf', modalOpen: false }]);
  await page.evaluate(() => { window.docshelfPickerTest.resolve({ canceled: true, filePaths: [] }); window.docshelfPickerTest.hold = false; });
  await poll(() => page.evaluate(() => !app.plugins.getPlugin('docshelf').pickingSources), 'Cancel did not finish the picker.');
  assert.equal(await page.locator('.docshelf-add, .docshelf-project-picker').count(), 0, 'Cancelling the picker must not open another window.');
  assert.deepEqual(JSON.parse(await readFile(shelfPath, 'utf8')), baseline, 'Cancelling must not create an empty project.');

  await page.evaluate(folder => { window.docshelfPickerTest.paths = [folder]; }, directory);
  await page.getByLabel('Add…', { exact: true }).first().click();
  await page.waitForSelector('.docshelf-project-picker');
  assert.equal(await page.locator('.docshelf-project-picker [data-docshelf-project]').first().getAttribute('data-docshelf-project'), 'watched-documents', 'The selected folder supplies a useful default project.');
  await page.evaluate(() => app.plugins.getPlugin('docshelf').showAdd());
  assert.equal(await page.evaluate(() => window.docshelfPickerTest.calls.length), 2, 'Repeated Add commands must not open another Finder while choosing a project.');
  await page.getByRole('textbox', { name: 'Project', exact: true }).press('Escape');
  assert.equal(await page.locator('.docshelf-project-picker').count(), 0);
  assert.deepEqual(JSON.parse(await readFile(shelfPath, 'utf8')), baseline, 'Cancelling project selection must not register selected documents.');

  await page.evaluate(paths => { window.docshelfPickerTest.paths = paths; }, [directory, loose]);
  await page.getByLabel('Add…', { exact: true }).first().click();
  await chooseProject();
  await poll(() => page.evaluate(count => app.plugins.getPlugin('docshelf').catalog.artifacts.length === count && !app.plugins.getPlugin('docshelf').pickingSources, baseline.artifacts.length + 3), 'Mixed picker selection was not added after selecting a project.');
  assert.equal(await page.locator('.docshelf-add, .docshelf-project-picker').count(), 0, 'Adding must close project selection.');
  const saved = JSON.parse(await readFile(shelfPath, 'utf8'));
  assert.equal(saved.directories[0].project, 'Watched project');
  assert.equal(saved.artifacts.find(entry => entry.source.endsWith('loose-document.md')).project, 'Watched project');
  // Folder documents nest as they sit on disk, while the loose file stays at the project root.
  const outline = () => page.evaluate(() => {
    const group = [...document.querySelectorAll('.docshelf-project')].find(group => group.querySelector('.docshelf-project-name')?.textContent === 'Watched project');
    const walk = parent => [...parent.children].map(child => child.matches('.docshelf-folder')
      ? { [child.querySelector(':scope > .docshelf-folder-toggle').textContent]: walk(child.querySelector(':scope > .docshelf-folder-items')) }
      : child.querySelector('.docshelf-item-title').textContent);
    return group && walk(group.querySelector('.docshelf-project-items'));
  });
  const expectedOutline = JSON.stringify([{ 'watched-documents': [{ nested: ['second.md'] }, 'first.md'] }, 'loose-document.md']);
  await poll(async () => JSON.stringify(await outline()) === expectedOutline, 'Folder documents did not nest as they sit on disk.');
  const nestedRow = page.locator('.docshelf-project .docshelf-item').filter({ has: page.getByText('second.md', { exact: true }) });
  await nestedRow.click({ button: 'right' });
  await page.getByText('Pin document', { exact: true }).click();
  await poll(async () => await page.locator('.docshelf-pinned .docshelf-item').count() === 1, 'The nested document did not pin.');
  assert.equal(await page.locator('.docshelf-pinned .docshelf-item-project').textContent(), 'Watched project › watched-documents/nested');
  await nestedRow.click({ button: 'right' });
  await page.getByText('Unpin document', { exact: true }).click();
  await poll(async () => await page.locator('.docshelf-pinned').count() === 0, 'Unpinning the original row left a shortcut behind.');
  await page.screenshot({ path: '.local/runtime/directories-added.png' });
  const unreadRows = () => page.evaluate(() => {
    const group = [...document.querySelectorAll('.docshelf-project')].find(group => group.querySelector('.docshelf-project-name')?.textContent === 'Watched project');
    return [...group.querySelectorAll('.docshelf-unread-dot')].map(dot => dot.parentElement.querySelector('.docshelf-project-name, .docshelf-folder-name, .docshelf-item-title').textContent);
  });
  assert.deepEqual(await unreadRows(), [], 'Documents added through Add must not arrive unread.');
  const folderToggle = page.locator('.docshelf-folder-toggle[data-project="Watched project"]').filter({ has: page.getByText('watched-documents', { exact: true }) });
  const folderId = await folderToggle.getAttribute('data-folder');
  await folderToggle.click();
  assert.equal(await folderToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.docshelf-item').filter({ hasText: 'Folder second' }).isVisible(), false);
  assert.deepEqual(await page.evaluate(() => app.workspace.getLeavesOfType('docshelf-shelf')[0].view.getState().collapsedFolders), [JSON.stringify(['Watched project', folderId])]);
  await folderToggle.click();
  assert.equal(await page.locator('.docshelf-item').filter({ hasText: 'Folder second' }).isVisible(), true);
  // Reordering stays within a folder, so a document alone in its folder cannot move.
  await page.locator('.docshelf-item').filter({ hasText: 'Folder first' }).click({ button: 'right' });
  assert.deepEqual(await page.locator('.menu-item').filter({ hasText: /^Move (up|down)$/ }).evaluateAll(items => items.map(item => item.classList.contains('is-disabled'))), [true, true]);
  await page.keyboard.press('Escape');
  await page.evaluate(folder => { window.docshelfPickerTest.paths = [folder]; }, directory);
  await page.getByLabel('Add…', { exact: true }).first().click();
  await page.waitForSelector('.docshelf-project-picker');
  assert.equal(await page.locator('.docshelf-project-picker [data-docshelf-project]').first().getAttribute('data-docshelf-project'), 'Watched project', 'Suggest the existing project for a watched folder.');
  await page.getByRole('textbox', { name: 'Project', exact: true }).press('Enter');
  await poll(() => page.evaluate(() => !app.plugins.getPlugin('docshelf').pickingSources && !app.plugins.getPlugin('docshelf').projectPicker), 'Repeated selection did not finish.');
  assert.deepEqual(JSON.parse(await readFile(shelfPath, 'utf8')), saved, 'Accepting the default must not duplicate registrations.');

  await page.evaluate(() => { window.docshelfPickerTest.paths = []; });
  await page.getByLabel('Add…', { exact: true }).first().click();
  await poll(() => page.evaluate(() => !app.plugins.getPlugin('docshelf').pickingSources), 'Empty picker did not finish.');
  assert.equal(await page.locator('.docshelf-project-picker').count(), 0, 'An empty selection must not open the project picker.');
  assert.deepEqual(JSON.parse(await readFile(shelfPath, 'utf8')), saved, 'An empty picker must leave the shelf unchanged.');

  const contextual = path.join(workspace, 'context-document.md');
  await writeFile(contextual, '# Context document\n');
  await page.evaluate(file => { window.docshelfPickerTest.paths = [file]; }, contextual);
  const heading = page.locator('.docshelf-project-toggle').first();
  const project = await heading.locator('.docshelf-project-name').textContent();
  await heading.click({ button: 'right' });
  await page.locator('.menu-item').filter({ hasText: 'Add…' }).click();
  await poll(() => page.evaluate(file => app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), contextual), 'Project-context selection was not added.');
  assert.equal(await page.evaluate(file => app.plugins.getPlugin('docshelf').catalog.artifacts.find(entry => entry.sourcePath === file).project, contextual), project);
  assert.equal(await page.locator('.docshelf-add').count(), 0);

  const invalid = path.join(workspace, 'unsupported.txt');
  const candidate = path.join(workspace, 'must-not-be-added.md');
  await writeFile(invalid, 'Unsupported file');
  await writeFile(candidate, '# Do not partially add');
  const beforeInvalid = await readFile(shelfPath, 'utf8');
  await page.evaluate(paths => { window.docshelfPickerTest.paths = paths; }, [candidate, invalid]);
  await page.getByLabel('Add…', { exact: true }).first().click();
  await chooseProject();
  await poll(() => page.evaluate(() => !app.plugins.getPlugin('docshelf').pickingSources), 'Invalid selection did not finish.');
  assert.equal(await readFile(shelfPath, 'utf8'), beforeInvalid, 'An invalid mixed selection must not partially add files.');
  assert.equal(await page.locator('.docshelf-add').count(), 0);
  assert.match(await page.locator('.notice').allTextContents().then(texts => texts.join('\n')), /Choose Markdown or HTML files/);
  const live = path.join(directory, 'nested/live.md');
  await writeFile(live, '# Live discovery\ninitialmarker\n');
  await poll(() => page.evaluate(file => app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), live), 'A new nested document was not discovered.');
  await poll(async () => JSON.stringify(await unreadRows()) === JSON.stringify(['Watched project', 'watched-documents', 'nested', 'live.md']), 'A document arriving in a watched folder was not unread with its folder and project.');
  await page.getByRole('searchbox', { name: 'Search DocShelf' }).fill('Live discovery');
  const fromSearch = path.join(workspace, 'search-context.md');
  await writeFile(fromSearch, '# Search context\n');
  await page.evaluate(file => { window.docshelfPickerTest.paths = [file]; }, fromSearch);
  assert.equal(await page.locator('.docshelf-search-result').filter({ hasText: 'Live discovery' }).locator('.docshelf-item-project').textContent(), 'Watched project › watched-documents/nested');
  await page.locator('.docshelf-search-result').filter({ hasText: 'Live discovery' }).click({ button: 'right' });
  assert.equal(await page.locator('.menu-item').filter({ hasText: /^Move (up|down)$/ }).count(), 0, 'Search rows must not reorder the hidden project list.');
  await page.locator('.menu-item').filter({ hasText: 'Add…' }).click();
  await poll(() => page.evaluate(file => app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), fromSearch), 'Search-row selection was not added.');
  assert.equal(await page.evaluate(file => app.plugins.getPlugin('docshelf').catalog.artifacts.find(entry => entry.sourcePath === file).project, fromSearch), 'Watched project');
  assert.equal(await page.locator('.docshelf-add').count(), 0);
  await page.getByRole('searchbox', { name: 'Search DocShelf' }).fill('');
  await page.evaluate(() => { require('@electron/remote').dialog.showOpenDialog = window.docshelfPickerTest.original; delete window.docshelfPickerTest; });
  const openRemove = async title => {
    await page.getByRole('searchbox', { name: 'Search DocShelf' }).fill(title);
    await page.locator('.docshelf-search-result').filter({ hasText: title }).first().click({ button: 'right' });
    await page.locator('.menu-item').filter({ hasText: 'Remove from shelf…' }).click();
    await page.waitForSelector('.docshelf-remove');
    await poll(() => page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).isEnabled(), 'Remove confirmation did not become ready.');
  };
  const blank = path.join(workspace, 'blank-file-test.md');
  await page.evaluate(file => {
    const dialog = require('@electron/remote').dialog;
    window.docshelfSavePicker = dialog.showSaveDialog;
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  }, blank);
  await page.getByLabel('Create blank file…', { exact: true }).first().click();
  await chooseProject();
  await poll(() => page.evaluate(file => app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), blank), 'Blank file was not created and registered.');
  assert.equal(await readFile(blank, 'utf8'), '');
  await poll(() => page.evaluate(file => app.plugins.getPlugin('docshelf').nativeViews().some(view => view.artifact?.sourcePath === file), blank), 'Blank file did not open in the native reader.');
  await page.evaluate(() => { const dialog = require('@electron/remote').dialog; dialog.showSaveDialog = window.docshelfSavePicker; delete window.docshelfSavePicker; });
  // A closed editor's pending checkpoint must also prevent Trash. Create a
  // real recovery record in the isolated vault with no corresponding open tab.
  const checkpoint = await page.evaluate(file => {
    const plugin = app.plugins.getPlugin('docshelf');
    const artifact = plugin.catalog.artifacts.find(entry => entry.sourcePath === file);
    for (const leaf of app.workspace.getLeavesOfType('docshelf-markdown')) if (leaf.view.artifact?.sourcePath === file) leaf.detach();
    const id = require('node:crypto').randomUUID();
    const snapshot = { canonicalPath: artifact.canonicalPath, bytes: Buffer.alloc(0) };
    plugin.recovery.record(id, file, artifact.route, snapshot, '# Pending checkpoint', true);
    return id;
  }, blank);
  await openRemove('blank-file-test');
  assert.equal(await page.locator('.docshelf-remove input[type=checkbox]').count(), 0, 'A closed editor recovery draft must block Trash.');
  await page.locator('.docshelf-remove button').filter({ hasText: 'Cancel' }).click();
  await page.evaluate(({ file, id }) => {
    const plugin = app.plugins.getPlugin('docshelf');
    const artifact = plugin.catalog.artifacts.find(entry => entry.sourcePath === file);
    plugin.recovery.record(id, file, artifact.route, { canonicalPath: artifact.canonicalPath, bytes: Buffer.alloc(0) }, '', false);
  }, { file: blank, id: checkpoint });
  await openRemove('blank-file-test');
  const trash = page.locator('.docshelf-remove input[type=checkbox]');
  assert.equal(await trash.isChecked(), false, 'Trash must never be selected by default.');
  await trash.check();
  assert.equal(await page.locator('.docshelf-remove button').filter({ hasText: /^Move to Trash$/ }).isEnabled(), true);
  // Change the original after confirmation starts. Refuse both the index
  // mutation and the trash operation rather than acting on stale approval.
  await writeFile(blank, '# Replaced blank file');
  await page.locator('.docshelf-remove button').filter({ hasText: /^Move to Trash$/ }).click();
  await poll(() => page.locator('.docshelf-remove .docshelf-error').filter({ hasText: 'changed' }).count(), 'A changed original was not rejected.');
  assert.equal(await readFile(blank, 'utf8'), '# Replaced blank file');
  assert.equal(await page.evaluate(file => app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), blank), true);
  await page.locator('.docshelf-remove button').filter({ hasText: 'Cancel' }).click();
  await openRemove('blank-file-test');
  await trash.check();
  // Exercise the actual Electron Trash call on a disposable test document.
  await page.locator('.docshelf-remove button').filter({ hasText: /^Move to Trash$/ }).click();
  await poll(() => page.evaluate(file => !app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), blank), 'Trash did not remove the document from the index.');
  await assert.rejects(readFile(blank), { code: 'ENOENT' });

  const beforeRemove = await readFile(shelfPath, 'utf8');
  await openRemove('Context document');
  assert.match(await page.locator('.docshelf-remove').textContent(), /original file or remote document will stay untouched/);
  await page.locator('.docshelf-remove button').filter({ hasText: 'Cancel' }).click();
  assert.equal(await readFile(shelfPath, 'utf8'), beforeRemove);
  await openRemove('Context document');
  await page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).click();
  await poll(() => page.evaluate(file => !app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), contextual), 'Confirmed removal did not remove the document.');
  assert.equal(await readFile(contextual, 'utf8'), '# Context document\n');

  // A project with only a missing source stays manageable without polluting
  // browse/search results or deleting its registration automatically.
  const lonely = path.join(workspace, 'lonely-missing.md');
  await writeFile(lonely, '# Lonely missing');
  await page.evaluate(file => app.plugins.getPlugin('docshelf').addSources([file], 'Missing only project'), lonely);
  await rm(lonely);
  await page.getByRole('searchbox', { name: 'Search DocShelf' }).fill('');
  const unavailable = page.locator('.docshelf-project').filter({ has: page.locator('.docshelf-project-name', { hasText: 'Missing only project' }) }).locator('.docshelf-unavailable');
  await poll(() => unavailable.count(), 'A missing-only project lost its cleanup action.');
  await unavailable.locator('summary').click();
  await page.getByLabel('Remove unavailable Lonely missing from shelf').click();
  await poll(() => page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).isEnabled(), 'Missing-registration removal was not available.');
  assert.equal(await page.locator('.docshelf-remove input[type=checkbox]').count(), 0);
  await page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).click();
  await poll(() => page.evaluate(file => !app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), lonely), 'Missing registration was not removed.');

  const first = path.join(directory, 'first.md');
  await page.evaluate(async file => {
    const plugin = app.plugins.getPlugin('docshelf');
    await plugin.openArtifact(plugin.catalog.artifacts.find(entry => entry.sourcePath === file));
    const view = app.workspace.getLeavesOfType('docshelf-markdown').find(leaf => leaf.view.artifact?.sourcePath === file).view;
    view.editor.setValue('# Kept removal draft');
    // A real external conflict keeps the draft unsaved while the user opens the menu.
    require('node:fs').writeFileSync(file, '# Folder first externally updated\n');
    await view.save();
  }, first);
  await openRemove('Folder first');
  assert.match(await page.locator('.docshelf-remove').textContent(), /unsaved draft will be kept/);
  assert.equal(await page.locator('.docshelf-remove input[type=checkbox]').count(), 0, 'An open unsaved draft must block Trash.');
  assert.match(await page.locator('.docshelf-remove').textContent(), /excluded from its watched folders/);
  await page.screenshot({ path: '.local/runtime/remove-confirmation.png' });
  await page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).click();
  await poll(() => page.evaluate(file => !app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), first), 'Discovered document reappeared after removal.');
  await page.evaluate(file => app.workspace.getLeavesOfType('docshelf-markdown').find(leaf => leaf.view.artifact?.sourcePath === file).view.save(), first);
  assert.equal(await readFile(first, 'utf8'), '# Folder first externally updated\n');
  assert.ok(await page.evaluate(file => app.workspace.getLeavesOfType('docshelf-markdown').some(leaf => leaf.view.artifact?.sourcePath === file && leaf.view.hasUnsavedEdits && leaf.view.editor.getValue() === '# Kept removal draft' && !!leaf.view.saveProblem), first));
  assert.deepEqual(JSON.parse(await readFile(shelfPath, 'utf8')).directories[0].exclude, ['./first.md']);
  const removedRoute = await page.evaluate(file => app.plugins.getPlugin('docshelf').nativeViews().find(view => view.artifact?.sourcePath === file).route, first);
  await page.evaluate(file => app.plugins.getPlugin('docshelf').addSources([file], 'Watched project'), first);
  await poll(() => page.evaluate(({ file, removedRoute }) => {
    const plugin = app.plugins.getPlugin('docshelf');
    const view = plugin.nativeViews().find(view => view.artifact?.sourcePath === file);
    return view?.route !== removedRoute && view?.route === plugin.catalog.artifacts.find(artifact => artifact.sourcePath === file)?.route;
  }, { file: first, removedRoute }), 'The open draft did not reconnect to the re-added source.');
  await page.evaluate(file => app.plugins.getPlugin('docshelf').nativeViews().find(view => view.artifact?.sourcePath === file).save(), first);
  assert.equal(await readFile(first, 'utf8'), '# Folder first externally updated\n', 'Re-registration must not bypass an external conflict.');
  // Once the original baseline returns, the same open draft can resume saving.
  await writeFile(first, '# Folder first\n');
  await poll(async () => (await readFile(first, 'utf8')) === '# Kept removal draft', 'The reconnected draft could not save after its conflict cleared.');
  await page.getByRole('searchbox', { name: 'Search DocShelf' }).fill('');
  await page.evaluate(async file => {
    const plugin = app.plugins.getPlugin('docshelf');
    await plugin.openArtifact(plugin.catalog.artifacts.find(entry => entry.sourcePath === file));
  }, live);
  assert.deepEqual(await unreadRows(), [], 'Opening a document must mark it read.');
  await writeFile(live, '# Live discovery\nupdatedfromoutside\n');
  await poll(() => page.evaluate(() => app.workspace.getLeavesOfType('docshelf-markdown').some(leaf => leaf.view.editor.getValue().includes('updatedfromoutside'))), 'A discovered document did not refresh in the editor.');
  assert.deepEqual(await unreadRows(), [], 'Editing a read document must not mark it unread.');
  // Agents announce their edits through the real command, which appends to the log beside the shelf.
  const announce = file => run(process.execPath, [fileURLToPath(new URL('../../../scripts/event.mjs', import.meta.url)), 'updated', file, '--shelf', shelfPath, '--workspace', workspace, '--strict']);
  const announcementsRead = () => page.evaluate(log => {
    const plugin = app.plugins.getPlugin('docshelf');
    return JSON.parse(localStorage.getItem(`docshelf:obsidian:read-state:${plugin.catalog.shelfPath}`))?.cursor.offset === require('node:fs').statSync(log).size;
  }, path.join(path.dirname(shelfPath), 'shelf.local.events.jsonl'));
  const second = path.join(directory, 'nested/second.md');
  await announce(second);
  await poll(async () => JSON.stringify(await unreadRows()) === JSON.stringify(['Watched project', 'watched-documents', 'nested', 'second.md']), 'An announced update did not mark the document unread.');
  // Stub only window focus, which the test cannot control, around the document on screen.
  await page.evaluate(() => { document.hasFocus = () => true; });
  await announce(live);
  await poll(announcementsRead, 'The announcement for the focused document was not read.');
  assert.deepEqual(await unreadRows(), ['Watched project', 'watched-documents', 'nested', 'second.md'], 'The document on screen in a focused window must stay read.');
  await page.evaluate(() => { document.hasFocus = () => false; });
  await writeFile(live, '# Live discovery\nupdatedfromoutside\nupdatedbyagent\n');
  await announce(live);
  await poll(async () => (await unreadRows()).includes('live.md'), 'A displayed document did not become unread while its window lacked focus.');
  // Refreshing the document on screen with the agent's edit is not reading it.
  await poll(() => page.evaluate(file => app.plugins.getPlugin('docshelf').nativeViews().some(view => view.artifact?.sourcePath === file && view.editor.getValue().includes('updatedbyagent')), live), 'The announced edit did not refresh the open document.');
  assert.ok((await unreadRows()).includes('live.md'), 'Refreshing the displayed document must keep an announced update unread.');
  await page.evaluate(() => { delete document.hasFocus; });
  for (const file of [second, live]) await page.evaluate(async file => {
    const plugin = app.plugins.getPlugin('docshelf');
    await plugin.openArtifact(plugin.catalog.artifacts.find(entry => entry.sourcePath === file));
  }, file);
  assert.deepEqual(await unreadRows(), [], 'Opening announced documents must mark them read.');
  await page.evaluate(file => app.plugins.getPlugin('docshelf').nativeViews().find(view => view.artifact?.sourcePath === file).leaf.detach(), second);
  // Bulk reads include collapsed descendants but stay within the selected folder or project.
  const outside = baseline.artifacts[0].source;
  const beforeBulkRead = await readFile(shelfPath, 'utf8');
  await page.evaluate(() => { document.hasFocus = () => false; });
  for (const file of [first, second, live, loose, outside]) await announce(file);
  await poll(announcementsRead, 'Bulk-read fixtures were not announced.');
  await page.evaluate(() => { delete document.hasFocus; });
  const nestedToggle = page.locator('.docshelf-folder-toggle[data-project="Watched project"]').filter({ has: page.getByText('nested', { exact: true }) });
  await nestedToggle.click();
  const markAllRead = async toggle => {
    await toggle.click({ button: 'right' });
    const labels = await page.locator('.menu-item-title').allTextContents();
    assert.equal(labels[labels.indexOf('Mark all as read') + 1], 'Remove from shelf…');
    await page.locator('.menu-item').filter({ hasText: /^Mark all as read$/ }).click();
    await poll(() => toggle.evaluate(button => !button.querySelector('.docshelf-unread-dot')), 'The group did not become read.');
  };
  await markAllRead(nestedToggle);
  assert.deepEqual(await unreadRows(), ['Watched project', 'watched-documents', 'first.md', 'loose-document.md'], 'Reading a nested folder must leave its siblings unread.');
  assert.equal(await nestedToggle.getAttribute('aria-expanded'), 'false', 'Bulk reading must not expand the folder.');
  await markAllRead(folderToggle);
  assert.deepEqual(await unreadRows(), ['Watched project', 'loose-document.md'], 'Reading a folder must leave loose project documents unread.');
  const watchedProject = page.locator('.docshelf-project-toggle[data-project="Watched project"]');
  await markAllRead(watchedProject);
  assert.deepEqual(await unreadRows(), []);
  assert.equal(await page.evaluate(file => {
    const plugin = app.plugins.getPlugin('docshelf');
    return plugin.isUnread(plugin.catalog.artifacts.find(artifact => artifact.sourcePath === file));
  }, outside), true, 'Reading a project must leave other projects unread.');
  await page.evaluate(() => app.plugins.getPlugin('docshelf').refresh());
  assert.deepEqual(await unreadRows(), [], 'Bulk reads must survive loading read state again.');
  assert.equal(await readFile(shelfPath, 'utf8'), beforeBulkRead, 'Bulk reads must not change the shared shelf.');
  await watchedProject.focus();
  await watchedProject.press('Shift+F10');
  assert.equal(await page.locator('.menu-item').filter({ hasText: /^Mark all as read$/ }).evaluate(item => item.classList.contains('is-disabled')), true);
  await page.keyboard.press('Escape');
  await poll(async () => await page.locator('.menu').count() === 0, 'Escape did not dismiss the shelf menu after a read-state refresh.');
  const later = path.join(directory, 'nested/later.md');
  await writeFile(later, '# Arrived after bulk read\n');
  await poll(async () => (await unreadRows()).includes('later.md'), 'Documents arriving after a bulk read must still be unread.');
  await markAllRead(folderToggle);
  assert.deepEqual(await unreadRows(), [], 'Reading a parent folder must include unread collapsed descendants.');
  await rm(later);
  await nestedToggle.click();
  await page.screenshot({ path: '.local/runtime/directories-live.png' });
  // Check removal before the asynchronous catalog watcher can update its cache.
  await page.evaluate(({ file, shelfPath }) => {
    const plugin = app.plugins.getPlugin('docshelf');
    const view = app.workspace.getLeavesOfType('docshelf-markdown').find(leaf => leaf.view.artifact?.sourcePath === file).view;
    view.editor.setValue('# Unsaved folder draft');
    const fs = require('node:fs');
    const shelf = JSON.parse(fs.readFileSync(shelfPath, 'utf8'));
    shelf.directories = [];
    fs.writeFileSync(shelfPath, JSON.stringify(shelf));
    return view.save();
  }, { file: live, shelfPath });
  assert.match(await readFile(live, 'utf8'), /updatedfromoutside/);
  await poll(() => page.evaluate(file => {
    const view = app.workspace.getLeavesOfType('docshelf-markdown').find(leaf => leaf.view.artifact?.sourcePath === file)?.view;
    return view?.hasUnsavedEdits && /no longer registered/.test(view.saveProblem);
  }, live), 'Removing a folder did not preserve and block its unsaved draft.');

  // A closed draft must also recover when the new registration has a different route.
  await page.evaluate(file => app.plugins.getPlugin('docshelf').nativeViews().find(view => view.artifact?.sourcePath === file).leaf.detach(), live);
  await page.evaluate(async file => {
    const plugin = app.plugins.getPlugin('docshelf');
    await plugin.addSources([file], 'Restored');
    await plugin.openArtifact(plugin.catalog.artifacts.find(artifact => artifact.sourcePath === file));
  }, live);
  await poll(() => page.evaluate(file => {
    const view = app.plugins.getPlugin('docshelf').nativeViews().find(view => view.artifact?.sourcePath === file);
    return view?.editor.getValue() === '# Unsaved folder draft' && view.recoveryReviewRequired;
  }, live), 'A closed draft was not recovered through the new registration.');
  assert.match(await readFile(live, 'utf8'), /updatedfromoutside/);
  await page.getByRole('button', { name: 'Review changes', exact: true }).click();
  const review = await poll(async () => {
    for (const candidate of page.context().pages()) {
      if (await candidate.getByRole('textbox', { name: 'Your edits', exact: true }).isVisible()) return candidate;
    }
  }, 'Recovered draft review did not open.');
  assert.equal(await review.getByRole('textbox', { name: 'Your edits', exact: true }).inputValue(), '# Unsaved folder draft');
  await review.getByRole('button', { name: 'Save edited version', exact: true }).click();
  await poll(async () => (await readFile(live, 'utf8')) === '# Unsaved folder draft', 'The recovered draft could not save after review.');
  // Folder rows reorder among themselves, and removing one keeps files added to it later off the shelf.
  const alphaNote = path.join(directory, 'alpha/alpha-note.md');
  await mkdir(path.dirname(alphaNote));
  await writeFile(alphaNote, '# Alpha note\n');
  await page.evaluate(folder => app.plugins.getPlugin('docshelf').addSources([folder], 'Removable project'), directory);
  const folderRow = name => page.locator('.docshelf-folder-toggle[data-project="Removable project"]').filter({ has: page.getByText(name, { exact: true }) });
  const folderNames = () => page.evaluate(() => [...document.querySelectorAll('.docshelf-folder-toggle[data-project="Removable project"]')].map(toggle => toggle.querySelector('.docshelf-folder-name').textContent).slice(1));
  const moveFolder = async (name, direction) => {
    await folderRow(name).click({ button: 'right' });
    await page.locator('.menu-item').filter({ hasText: new RegExp(`^Move ${direction}$`) }).click();
  };
  const savedFolderOrder = () => page.evaluate(() => app.workspace.getLeavesOfType('docshelf-shelf')[0].view.getState().folderOrder);
  await poll(async () => JSON.stringify(await folderNames()) === JSON.stringify(['alpha', 'nested']), 'Project folders did not render alphabetically.');
  const parentId = await folderRow('watched-documents').getAttribute('data-folder');
  const alphaId = await folderRow('alpha').getAttribute('data-folder');
  const nestedId = await folderRow('nested').getAttribute('data-folder');
  await moveFolder('nested', 'up');
  assert.deepEqual(await folderNames(), ['nested', 'alpha']);
  assert.equal(await folderRow('nested').evaluate(el => el === document.activeElement), true);
  assert.deepEqual(await savedFolderOrder(), { [JSON.stringify(['Removable project', parentId])]: [nestedId, alphaId] });
  await folderRow('alpha').dragTo(folderRow('nested'), { targetPosition: { x: 30, y: 2 } });
  assert.deepEqual(await folderNames(), ['alpha', 'nested']);
  await moveFolder('alpha', 'down');
  assert.deepEqual(await folderNames(), ['nested', 'alpha']);
  await page.locator('.docshelf-project-toggle').filter({ hasText: 'Removable project' }).click({ button: 'right' });
  await page.locator('.menu-item').filter({ hasText: 'Reset to alphabetical' }).click();
  assert.deepEqual(await folderNames(), ['alpha', 'nested']);
  assert.deepEqual(await savedFolderOrder(), {});
  await folderRow('alpha').click({ button: 'right' });
  await page.locator('.menu-item').filter({ hasText: 'Remove from shelf…' }).click();
  await page.waitForSelector('.docshelf-remove');
  await poll(() => page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).isEnabled(), 'Folder removal confirmation did not become ready.');
  assert.match(await page.locator('.docshelf-remove').textContent(), /“watched-documents\/alpha” folder[\s\S]*1 document from the shelf\. Files added to this folder later will stay off the shelf too\./);
  await page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).click();
  await poll(() => page.evaluate(file => !app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), alphaNote), 'Removing a folder left its document on the shelf.');
  assert.deepEqual(JSON.parse(await readFile(shelfPath, 'utf8')).directories.find(entry => entry.project === 'Removable project').exclude, ['./alpha']);
  assert.equal(await readFile(alphaNote, 'utf8'), '# Alpha note\n');
  const laterAlpha = path.join(directory, 'alpha/later.md');
  await writeFile(laterAlpha, '# Later alpha\n');
  await page.evaluate(() => app.plugins.getPlugin('docshelf').refresh());
  assert.equal(await page.evaluate(file => app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.sourcePath === file), laterAlpha), false, 'A file added to a removed folder reappeared.');
  await poll(async () => JSON.stringify(await folderNames()) === JSON.stringify(['nested']), 'The removed folder row did not disappear.');

  // A project heading removes its watched folder and documents from the shelf only.
  await page.locator('.docshelf-project-toggle').filter({ hasText: 'Removable project' }).click({ button: 'right' });
  await page.locator('.menu-item').filter({ hasText: 'Remove from shelf…' }).click();
  await page.waitForSelector('.docshelf-remove');
  await poll(() => page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).isEnabled(), 'Project removal confirmation did not become ready.');
  assert.match(await page.locator('.docshelf-remove').textContent(), /“Removable project” project[\s\S]*1 watched folder/);
  await page.screenshot({ path: '.local/runtime/remove-project-confirmation.png' });
  await page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).click();
  await poll(() => page.evaluate(() => !app.plugins.getPlugin('docshelf').catalog.artifacts.some(entry => entry.project === 'Removable project')), 'Removing a project left its documents on the shelf.');
  assert.deepEqual(JSON.parse(await readFile(shelfPath, 'utf8')).directories, []);
  assert.equal(await readFile(path.join(directory, 'nested/second.md'), 'utf8'), '# Folder second\n');

  // Explicit empty registrations remain in the same tree, preserving identity and collapse state.
  const emptyRoot = path.join(workspace, 'empty-watched');
  await mkdir(path.join(emptyRoot, 'unregistered'), { recursive: true });
  await page.evaluate(folder => app.plugins.getPlugin('docshelf').addSources([folder], 'Empty project'), emptyRoot);
  const emptyProject = page.locator('.docshelf-project-toggle[data-project="Empty project"]');
  const emptyRow = page.locator('.docshelf-folder-toggle[data-project="Empty project"]');
  await poll(() => emptyRow.isVisible(), 'An empty watched folder was hidden.');
  assert.equal(await emptyRow.count(), 1, 'Unregistered empty descendants must remain hidden.');
  assert.equal(await emptyRow.locator('.docshelf-folder-empty').textContent(), 'No documents');
  assert.equal(await emptyProject.locator('.docshelf-project-count').textContent(), '0');
  const emptyKey = await emptyRow.getAttribute('data-folder');
  await emptyRow.click();
  assert.equal(await emptyRow.getAttribute('aria-expanded'), 'false');
  await poll(() => page.evaluate(() => {
    const plugin = app.plugins.getPlugin('docshelf');
    return plugin.watcher?._readyEmitted && !plugin.loading && !plugin.refreshPending && plugin.timer === null;
  }), 'The empty folder watch did not finish starting.');
  const newNote = path.join(emptyRoot, 'arrived.md');
  await writeFile(newNote, '# Arrived later\n');
  await poll(() => page.evaluate(file => {
    const plugin = app.plugins.getPlugin('docshelf');
    return plugin.catalog.artifacts.some(artifact => artifact.sourcePath === file) && !plugin.loading && !plugin.refreshPending && plugin.timer === null && plugin.watcher._pendingWrites.size === 0;
  }, newNote), 'An empty folder stopped watching for documents.');
  await poll(async () => await emptyRow.locator('.docshelf-folder-empty').count() === 0, 'The empty-folder label remained after discovery.');
  assert.equal(await emptyRow.getAttribute('data-folder'), emptyKey);
  assert.equal(await emptyRow.getAttribute('aria-expanded'), 'false', 'Discovery must preserve folder collapse state.');
  await rm(newNote);
  await poll(() => emptyRow.locator('.docshelf-folder-empty').isVisible(), 'The folder disappeared when its last document was removed.');
  assert.equal(await emptyRow.getAttribute('data-folder'), emptyKey);
  await page.screenshot({ path: '.local/runtime/empty-watched-folder.png' });
  await emptyRow.press('Shift+F10');
  await page.locator('.menu-item').filter({ hasText: 'Remove from shelf…' }).click();
  await poll(() => page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).isEnabled(), 'Empty folder removal did not become ready.');
  assert.match(await page.locator('.docshelf-remove').textContent(), /1 watched folder/);
  await page.locator('.docshelf-remove button').filter({ hasText: /^Remove$/ }).click();
  await poll(async () => await emptyProject.count() === 0, 'The last registration left an empty project behind.');
  assert.deepEqual(JSON.parse(await readFile(shelfPath, 'utf8')).directories, []);
  await writeFile(newNote, '# After removal\n');
  await page.evaluate(() => app.plugins.getPlugin('docshelf').refresh());
  assert.equal(await page.evaluate(file => app.plugins.getPlugin('docshelf').catalog.artifacts.some(artifact => artifact.sourcePath === file), newNote), false);

  await rm(live);
  await writeFile(shelfPath, JSON.stringify(baseline));
  await poll(() => page.evaluate(count => app.plugins.getPlugin('docshelf').catalog.artifacts.length === count, baseline.artifacts.length), 'Removing a folder left discovered documents in the catalog.');
  console.log('Project selection/creation, immediate mixed-picker registration, cancellation, deduplication, invalid selections, contextual Add, recursive discovery, live edits, nested folder rows, folder and document ordering, confirmed document, folder, and project removal/cancellation, exact folder exclusions, source preservation, and unsaved draft protection passed.');
}
