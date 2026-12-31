import assert from 'node:assert/strict';
import { cp, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export async function testRepositories({ page, poll, workspace, shelfPath }) {
  const original = await readFile(shelfPath, 'utf8');
  const parent = path.join(await realpath(workspace), 'trusted');
  const repo = path.join(parent, 'example');
  const index = path.join(repo, 'docshelf.json');
  const file = path.join(repo, 'repository.md');
  const extra = path.join(repo, 'extra.md');
  await mkdir(parent);

  // Stub only native dialogs in the disposable app. The plugin must bind each
  // consent to the displayed path, and discover the clone after startup.
  await page.evaluate(root => {
    const dialog = require('@electron/remote').dialog;
    window.repositoryDialogs = { showOpenDialog: dialog.showOpenDialog, showSaveDialog: dialog.showSaveDialog, showMessageBox: dialog.showMessageBox };
    window.repositoryApprovals = [];
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    dialog.showMessageBox = async options => { window.repositoryApprovals.push(options); return { response: 1 }; };
    app.commands.executeCommandById('docshelf:trust-repositories');
  }, parent);
  const title = () => page.evaluate(() => app.plugins.getPlugin('docshelf').catalog.artifacts.find(item => item.route === 'example/stable.html')?.title);
  try {
    await poll(() => page.evaluate(() => app.plugins.getPlugin('docshelf').catalog.repositories.roots.length === 1), 'Trust command did not attach the selected folder.');
    assert.match(await page.evaluate(() => window.repositoryApprovals[0].message), /HTML may run scripts/);
    const local = await readFile(shelfPath, 'utf8');
    assert.deepEqual(JSON.parse(local).trustedRepositoryRoots, [parent]);
    await mkdir(repo);
    await writeFile(file, '# Repository\n');
    await writeFile(extra, '# Extra\n');
    const entry = { source: 'repository.md', route: 'example/stable.html', title: 'First', project: 'Repository' };
    const manifest = { version: 2, artifacts: [entry], directories: [] };
    await writeFile(index, JSON.stringify(manifest));
    await poll(async () => await title() === 'First', 'New clone did not load.');
    const search = page.locator('.docshelf-search');
    const result = page.locator('.docshelf-item').filter({ hasText: 'repository.md' });
    await result.click();
    const text = () => page.evaluate(() => app.plugins.getPlugin('docshelf').nativeViews().find(view => view.artifact?.route === 'example/stable.html')?.getViewData());
    await poll(async () => (await text())?.includes('# Repository'), 'New clone did not open in the native viewer.');
    const pulled = path.join(repo, 'pulled.md');
    await writeFile(pulled, '# Transientneedle');
    await writeFile(file + '.new', '# Changedneedle\n');
    await rename(file + '.new', file);
    await writeFile(index + '.new', JSON.stringify({ ...manifest, artifacts: [entry, { ...entry, source: 'pulled.md', route: 'example/extra.html' }] }));
    await rename(index + '.new', index);
    await poll(async () => (await text())?.includes('# Changedneedle'), 'Open native viewer missed a pull.');
    await search.fill('Changedneedle');
    await poll(async () => await result.count() === 1, 'Search missed new text.');
    await search.fill('Transientneedle');
    const transient = page.locator('.docshelf-item').filter({ hasText: 'pulled.md' });
    await poll(async () => await transient.count() === 1, 'Search missed added registration.');
    await rename(pulled, pulled + '.removed');
    await writeFile(file, '# Repository\n');
    entry.title = 'After pull';
    await writeFile(index + '.new', JSON.stringify(manifest));
    await rename(index + '.new', index);
    await poll(async () => await title() === 'After pull', 'Atomic repository index replacement was missed.');
    await poll(async () => await transient.count() === 0 && (await text())?.includes('# Repository'), 'Removed source stayed in search or viewer failed to refresh.');
    await search.fill('');
    await page.evaluate(file => app.plugins.getPlugin('docshelf').nativeViews().find(view => view.artifact?.sourcePath === file).leaf.detach(), file);
    const peer = path.join(parent, 'aaa');
    await cp(repo, peer, { recursive: true });
    await writeFile(path.join(peer, '.git'), 'gitdir: ../example/.git/worktrees/aaa');
    await writeFile(path.join(peer, 'repository.md'), '# Wrong checkout');
    await poll(() => page.evaluate(() => app.plugins.getPlugin('docshelf').error.includes('duplicate route')), 'Clone conflict was not reported.');
    assert.equal(await title(), undefined);
    await rename(peer, path.join(workspace, 'outside'));
    await poll(async () => await title() === 'After pull', 'Route did not recover after removing duplicate clone.');
    await page.evaluate(async source => {
      const dialog = require('@electron/remote').dialog;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] });
      await app.plugins.getPlugin('docshelf').showAdd('Repository');
    }, extra);
    assert.equal(await page.evaluate(() => window.repositoryApprovals.at(-1).detail), index);
    assert.equal(JSON.parse(await readFile(index, 'utf8')).artifacts[1].source, 'extra.md');
    const row = page.locator('.docshelf-project .docshelf-item').filter({ hasText: 'extra.md' });
    await row.click({ button: 'right' });
    await page.locator('.menu-item').filter({ hasText: 'Remove from shelf…' }).click();
    const remove = page.locator('.docshelf-remove');
    await poll(() => remove.getByRole('button', { name: 'Remove', exact: true }).isEnabled(), 'Repository removal was not available.');
    assert.match(await remove.textContent(), /example\/docshelf.json/);
    await remove.getByRole('button', { name: 'Remove', exact: true }).click();
    await poll(async () => await row.count() === 0, 'Removed entry remained on the shelf.');
    assert.deepEqual(JSON.parse(await readFile(index, 'utf8')), manifest);
    assert.equal(await readFile(extra, 'utf8'), '# Extra\n');
    assert.equal(await readFile(shelfPath, 'utf8'), local);

    // A pull after the Trash preview must invalidate consent even when the
    // original file itself has not changed.
    const blank = path.join(repo, 'blank.md');
    await page.evaluate(async file => {
      const plugin = app.plugins.getPlugin('docshelf');
      require('@electron/remote').dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
      await plugin.showCreate('Repository');
      plugin.nativeViews().find(view => view.artifact?.sourcePath === file).leaf.detach();
    }, blank);
    const created = JSON.parse(await readFile(index, 'utf8'));
    assert.equal(created.artifacts[1].source, 'blank.md');
    const stale = await page.evaluate(async ({ blank, index }) => {
      const plugin = app.plugins.getPlugin('docshelf');
      const artifact = plugin.catalog.artifacts.find(item => item.sourcePath === blank);
      const preview = await plugin.prepareRemove({ artifact });
      if (preview.trashPath !== blank) return 'Trash did not select the created file.';
      require('node:fs').appendFileSync(index, '\n');
      try { await preview.commit(true); } catch (error) { return error.message; }
      return 'Stale Trash succeeded.';
    }, { blank, index });
    assert.match(stale, /changed/);
    assert.deepEqual(JSON.parse(await readFile(index, 'utf8')), created);
    assert.equal(await readFile(blank, 'utf8'), '');
    assert.equal(await readFile(shelfPath, 'utf8'), local);
    await writeFile(index, JSON.stringify(manifest));

    await poll(() => page.evaluate(() => !app.plugins.getPlugin('docshelf').catalog.artifacts.some(item => item.source.endsWith('/blank.md'))), 'Removed blank remained listed.');
    // Remove the registration while the native view still has a stale catalog.
    // Its immediate pre-write check must keep the draft off disk.
    const draft = await page.evaluate(async ({ file, index }) => {
      const plugin = app.plugins.getPlugin('docshelf');
      const artifact = plugin.catalog.artifacts.find(item => item.sourcePath === file);
      await plugin.openArtifact(artifact);
      const view = plugin.nativeViews().find(view => view.artifact?.sourcePath === file);
      view.editor.setValue('# Pending edit');
      const fs = require('node:fs');
      const original = fs.readFileSync(index);
      fs.writeFileSync(index, JSON.stringify({ version: 2, artifacts: [] }));
      await view.save();
      const blocked = view.hasUnsavedEdits && /no longer registered/.test(view.saveProblem) && fs.readFileSync(file, 'utf8') === '# Repository\n';
      fs.writeFileSync(index, original);
      const canTrash = !!(await plugin.prepareRemove({ artifact })).trashPath;
      return { blocked, canTrash };
    }, { file, index });
    assert.deepEqual(draft, { blocked: true, canTrash: false });
    await poll(async () => (await readFile(file, 'utf8')) === '# Pending edit', 'Restoring the repository registration did not reconnect the open draft.');
    await page.evaluate(file => app.plugins.getPlugin('docshelf').nativeViews().find(view => view.artifact?.sourcePath === file).leaf.detach(), file);
    await rename(repo, path.join(parent, 'relocated'));
    await poll(() => page.evaluate(() => app.plugins.getPlugin('docshelf').catalog.artifacts.some(item => item.sourcePath?.endsWith('/relocated/repository.md'))), 'Moved clone did not reconnect.');
    await testAttachment({ page, poll, workspace, shelfPath, original });
    console.log('Repository trust, clone discovery, pull, Add, Remove, creation, stale Trash, draft protection and relocation passed.');
  } finally {
    await page.evaluate(() => {
      Object.assign(require('@electron/remote').dialog, window.repositoryDialogs);
      delete window.repositoryDialogs;
      delete window.repositoryApprovals;
    });
    await writeFile(shelfPath, original);
    await poll(() => page.evaluate(() => app.plugins.getPlugin('docshelf').catalog.artifacts.length === 2), 'Revoking trust did not detach the repository.');
  }
}

// A 0.13.0 local shelf can migrate in place without publishing its local state.
async function testAttachment({ page, poll, workspace, shelfPath, original }) {
  const folder = path.join(await realpath(workspace), 'mixed');
  const repo = path.join(folder, 'chosen');
  const index = path.join(repo, 'docshelf.json');
  await mkdir(repo, { recursive: true });
  const artifacts = Array.from({ length: 14 }, (_, i) => ({
    project: 'Migration', route: `migration/part-${i}.html`, title: `Part ${i}`, source: `part-${i}.md`,
  }));
  for (const entry of artifacts) await writeFile(path.join(repo, entry.source), '# ' + entry.title);
  await writeFile(index, JSON.stringify({ version: 2, artifacts }));
  await cp(repo, path.join(folder, 'unapproved'), { recursive: true });
  const local = JSON.parse(original);
  const legacy = { ...local, artifacts: [...local.artifacts, ...artifacts.map(entry => ({ ...entry, source: path.join(repo, entry.source) }))] };
  await writeFile(shelfPath, JSON.stringify(legacy));
  const identities = () => page.evaluate(() => app.plugins.getPlugin('docshelf').catalog.artifacts.map(a => [a.route, a.sourcePath, a.title, a.project]));
  await poll(async () => (await identities()).length === 16, 'Legacy shelf did not load.');
  const before = await identities();
  // Selecting an index through ordinary Add must never go through project selection or write before consent.
  const unchanged = await readFile(shelfPath, 'utf8');
  const indexBytes = await readFile(index, 'utf8');
  const approvalsBefore = await page.evaluate(() => window.repositoryApprovals.length);
  await page.evaluate(async paths => {
    const dialog = require('@electron/remote').dialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
    await app.plugins.getPlugin('docshelf').showAdd();
  }, [index, path.join(repo, artifacts[0].source)]);
  assert.equal(await page.evaluate(() => window.repositoryApprovals.length), approvalsBefore, 'A mixed selection must not request or grant trust.');
  assert.match(await page.locator('.notice').allTextContents().then(texts => texts.join('\n')), /Choose one docshelf.json on its own/);
  assert.equal(await page.locator('.docshelf-project-picker').count(), 0);
  assert.equal(await readFile(shelfPath, 'utf8'), unchanged);
  await page.evaluate(async index => {
    const dialog = require('@electron/remote').dialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [index] });
    dialog.showMessageBox = async options => { window.repositoryApprovals.push(options); return { response: 0 }; };
    await app.plugins.getPlugin('docshelf').showAdd();
  }, index);
  assert.equal(await page.evaluate(() => window.repositoryApprovals.at(-1).detail), `${repo}\n\nHTML reports may run scripts.`);
  assert.equal(await page.evaluate(() => window.repositoryApprovals.at(-1).message), 'Trust this repository and its future updates?');
  assert.deepEqual(await page.evaluate(() => { const { buttons, defaultId, cancelId } = window.repositoryApprovals.at(-1); return { buttons, defaultId, cancelId }; }), { buttons: ['Cancel', 'Attach repository'], defaultId: 0, cancelId: 0 });
  assert.equal(await page.locator('.docshelf-project-picker').count(), 0);
  assert.equal(await readFile(shelfPath, 'utf8'), unchanged, 'Declining attachment must not alter the local shelf.');
  assert.equal(await readFile(index, 'utf8'), indexBytes, 'Declining attachment must not alter the index.');
  // The explicit folder command remains usable; confirm that it too can be cancelled.
  await page.evaluate(async repo => {
    require('@electron/remote').dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });
    app.commands.executeCommandById('docshelf:attach-repository');
  }, repo);
  await poll(() => page.evaluate(() => !app.plugins.getPlugin('docshelf').pickingSources && window.repositoryApprovals.at(-1).detail.split('\n')[0].endsWith('/chosen')), 'Explicit Attach command did not finish.');
  assert.equal(await page.evaluate(() => window.repositoryApprovals.length), approvalsBefore + 2);
  assert.equal(await readFile(shelfPath, 'utf8'), unchanged);
  await page.evaluate(async index => {
    const p = app.plugins.getPlugin('docshelf');
    const selected = p.catalog.artifacts[2];
    await p.pinDocument(selected, true);
    await p.markArtifactsRead([selected]);
    const dialog = require('@electron/remote').dialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [index] });
    dialog.showMessageBox = async options => { window.repositoryApprovals.push(options); return { response: 1 }; };
    await p.showAdd();
  }, index);
  assert.equal(await page.locator('.docshelf-project-picker').count(), 0, 'A selected index must never open project selection.');
  assert.equal(await page.evaluate(() => window.repositoryApprovals.at(-1).detail), `${repo}\n\nHTML reports may run scripts.`);
  assert.equal(await readFile(index, 'utf8'), indexBytes, 'Attachment must not rewrite the index.');
  await poll(() => page.evaluate(() => app.plugins.getPlugin('docshelf').error.includes('duplicate source')), 'No migration overlap warning.');
  const approved = JSON.parse(await readFile(shelfPath, 'utf8'));
  assert.deepEqual(approved.trustedRepositories.map(item => item.path), [repo]);
  assert.equal(approved.trustedRepositoryRoots, undefined);
  if (process.platform === 'darwin') assert.match(approved.trustedRepositories[0].identity, /^volume:[A-F0-9-]{36}:/);
  assert.deepEqual(await identities(), before);
  await writeFile(shelfPath, JSON.stringify({ ...approved, artifacts: local.artifacts }));
  await poll(() => page.evaluate(() => {
    const p = app.plugins.getPlugin('docshelf');
    return !p.loading && !p.error && p.catalog.artifacts.filter(a => a.manifestPath).length === 14;
  }), 'Exact attachment failed or included an unrelated sibling.');
  assert.deepEqual(await identities(), before);
  const attachedBytes = await readFile(shelfPath, 'utf8');
  const attachedApprovals = await page.evaluate(() => window.repositoryApprovals.length);
  await page.evaluate(async index => {
    require('@electron/remote').dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [index] });
    await app.plugins.getPlugin('docshelf').showAdd();
  }, index);
  assert.equal(await page.evaluate(() => window.repositoryApprovals.length), attachedApprovals, 'An already tracked index should not request another trust grant.');
  assert.equal(await readFile(shelfPath, 'utf8'), attachedBytes);
  assert.match(await page.locator('.notice').allTextContents().then(texts => texts.join('\n')), /Repository already on the shelf/);
  const state = () => page.evaluate(() => {
    const p = app.plugins.getPlugin('docshelf');
    return [p.isPinned(p.catalog.artifacts[2]), p.isUnread(p.catalog.artifacts[2])];
  });
  assert.deepEqual(await state(), [true, false]);
  const source = path.join(repo, artifacts[0].source);
  await writeFile(source, '# Agent edit');
  execFileSync(process.execPath, ['../../scripts/event.mjs', 'updated', source, '--strict', '--agent', 'Fixture', '--workspace', workspace, '--shelf', shelfPath]);
  await poll(async () => (await state())[1], 'Agent event did not mark the attached document unread.');
  await page.evaluate(async () => {
    const p = app.plugins.getPlugin('docshelf');
    await p.pinDocument(p.catalog.artifacts[2], false);
  });
  assert.deepEqual(JSON.parse(await readFile(index, 'utf8')), { version: 2, artifacts });
  const protectedDraft = await page.evaluate(async source => {
    const p = app.plugins.getPlugin('docshelf');
    await p.openArtifact(p.catalog.artifacts[2]);
    const view = p.nativeViews().find(item => item.artifact?.sourcePath === source);
    view.editor.setValue('# Draft for original');
    const fs = require('node:fs');
    fs.copyFileSync(source, source + '.new');
    fs.renameSync(source + '.new', source);
    await view.save();
    return view.hasUnsavedEdits && view.saveProblem.includes('replaced') && !!p.recovery.pending(source, new Set());
  }, source);
  assert.equal(protectedDraft, true, 'A same-byte replacement must stop autosave and preserve the draft.');
  assert.equal(await readFile(source, 'utf8'), '# Agent edit');
  await page.evaluate(source => app.plugins.getPlugin('docshelf').nativeViews().find(view => view.artifact?.sourcePath === source).leaf.detach(), source);
  console.log('Native viewer and search updates, duplicate worktree, direct index attachment, mixed/cancel safety, 14 stable routes, local pins, read state and agent update passed.');
}
