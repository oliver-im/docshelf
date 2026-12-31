import assert from 'node:assert/strict';
import fs, { cp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { tsImport } from 'tsx/esm/api';
import { createRegistrationHandler } from '../scripts/registration.mjs';
import { SourceWatcher } from '../scripts/source-watcher.mjs';
import { directoryIdentity, matchesAttachment } from '../packages/local/directory-identity.mjs';
import { prepareCreation } from '../packages/local/ownership.mjs';
import { assertRegisteredSource, commitAddition, documentLayout, findRegisteredFile, prepareAddition, prepareRemoval, removeFromShelf } from '../packages/local/shelf.mjs';
import { isolatedArtifacts } from './helpers/isolated-artifacts.mjs';

const { loadCatalog } = await tsImport('../packages/obsidian/src/core/catalog.ts', import.meta.url);
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const save = (file, value) => writeFile(file, JSON.stringify(value));
const entry = (source, route = 'example/report.html', project = 'Example') => ({ project, source, route, title: 'Report' });
const manifest = (artifacts = [], directories = []) => ({ version: 2, artifacts, directories });

async function setup(t, trust = true) {
  const { fixture: base, implementation: web } = await isolatedArtifacts(t);
  const shelfPath = path.join(base, 'shelf.local.json');
  const root = path.join(base, 'repositories');
  const repo = path.join(root, 'example');
  const index = path.join(repo, 'docshelf.json');
  await mkdir(path.join(repo, 'docs'), { recursive: true });
  await writeFile(path.join(repo, 'docs/report.md'), '# Report');
  await writeFile(path.join(base, 'local.md'), '# Local');
  await save(index, manifest([entry('docs/report.md')]));
  await save(shelfPath, { version: 1, artifacts: [entry('local.md', 'local.html', 'Local')], ...(trust && { trustedRepositoryRoots: [root] }) });
  const options = { base, shelfPath, roots: [base] };
  const register = createRegistrationHandler({ root: base, getShelfPath: async () => shelfPath, getRoots: async () => ({ workspace: base, checkout: base }) });
  const both = async () => {
    const browser = await web.loadShelfFrom(shelfPath, { workspaceRoot: base });
    const plugin = await loadCatalog(shelfPath, base, { allowUnavailableFiles: true });
    const visible = shelf => shelf.artifacts.filter(item => !item.missing).map(({ route, title, sourcePath }) => [route, title, sourcePath]);
    assert.deepEqual(visible(browser), visible(plugin));
    assert.deepEqual(browser.warnings, plugin.warnings);
    return { browser, plugin, routes: visible(browser).map(([route]) => route) };
  };
  return { base, shelfPath, root, repo, index, options, register, web, both };
}

test('trust requires a local preview, stays bounded and follows the same index in relocated clones', async t => {
  const { root, repo, index, base, shelfPath, register, both, web } = await setup(t, false);
  for (const name of ['.hidden', 'node_modules', 'nested/deeper']) {
    await cp(repo, path.join(root, name), { recursive: true });
  }
  await symlink(repo, path.join(root, 'alias'));
  assert.deepEqual((await both()).routes, ['local.html']);
  await assert.rejects(register({ action: 'trust', root }), /Preview/);
  for (const invalid of [homedir(), path.dirname(base), '.', path.join(root, 'alias')]) {
    await assert.rejects(register({ action: 'trust-preview', root: invalid }), /workspace|absolute|symbolic/);
  }
  const preview = await register({ action: 'trust-preview', root });
  assert.equal((await json(shelfPath)).trustedRepositoryRoots, undefined);
  await register({ action: 'trust', ...preview });
  const { browser, routes } = await both();
  assert.deepEqual(routes, ['local.html', 'example/report.html']);
  assert.deepEqual(browser.warnings, []);
  const revisions = await web.syncArtifacts(browser);
  assert.equal(await web.artifactSourcesMatch(browser, revisions), true);
  assert.ok(!(await readFile(web.generatedShelfPath, 'utf8')).includes(root));
  const updated = manifest([{ ...entry('docs/report.md'), title: 'Changed in Git' }]);
  await save(index + '.new', updated);
  await rename(index + '.new', index);
  assert.equal(await web.artifactSourcesMatch(browser, revisions), false, 'Metadata-only pulls invalidate a build.');
  assert.equal((await both()).browser.artifacts[1].title, 'Changed in Git');
  const clone = path.join(root, 'relocated');
  await cp(repo, clone, { recursive: true });
  await rm(repo, { recursive: true });
  const moved = await both();
  assert.deepEqual(moved.routes, routes);
  assert.equal(moved.plugin.artifacts[1].sourcePath, path.join(clone, 'docs/report.md'));
  await rm(clone, { recursive: true });
  assert.deepEqual((await both()).routes, ['local.html']);
});

test('bad indexes, duplicate routes and sources, missing files and symlink escapes leave healthy entries intact', async t => {
  const { base, root, repo, index, both, register } = await setup(t);
  const install = async (name, data) => {
    const dir = path.join(root, name);
    await mkdir(dir);
    await writeFile(path.join(dir, 'docshelf.json'), data);
  };
  await install('broken', '{');
  await install('recursive', JSON.stringify({ ...manifest(), trustedRepositoryRoots: [base] }));
  await mkdir(path.join(root, 'linked'));
  await symlink(index, path.join(root, 'linked/docshelf.json'));
  await symlink(base, path.join(repo, 'alias'));
  await symlink(path.join(base, 'local.md'), path.join(repo, 'linked.md'));
  await writeFile(path.join(repo, 'ok.md'), '# OK');
  await writeFile(path.join(repo, 'clash.md'), '# Clash');
  await save(index, manifest([
    entry('docs/report.md'), entry('./docs/report.md', 'duplicate.html'),
    entry('clash.md', 'local.html'), entry('clash.md', 'local.html/path.html'),
    entry('ok.md', 'good.html'), entry('gone.md', 'missing.html'),
    entry('alias/local.md', 'alias.html'), entry('linked.md', 'linked.html'),
    entry('../escape.md', 'escape.html'), entry(path.join(base, 'local.md'), 'absolute.html'),
    entry('https://example.com/remote.md', 'remote.html'), entry('ok.md', '../../bad.html'),
    { ...entry('ok.md', 'assets.html'), assets: ['alias/data.js'] },
  ], [{ id: 'outside', project: 'Escape', source: 'alias' }]));
  const { routes, browser, plugin } = await both();
  assert.deepEqual(routes, ['local.html', 'example/report.html', 'good.html']);
  assert.equal(plugin.artifacts.find(item => item.route === 'missing.html').missing, true);
  for (const problem of ['Invalid JSON', 'cannot grant trust', 'duplicate source', 'duplicate route', 'Symbolic links', 'without traversal', 'Invalid repository route']) {
    assert.ok(browser.warnings.some(message => message.includes(problem)), problem);
  }
  await assert.rejects(register({ action: 'remove-preview', route: 'local.html' }), /multiple indexes/);
  await assert.rejects(register({ action: 'preview', sources: ['repositories/example/ok.md'] }), /conflict/);
  await writeFile(path.join(repo, 'gone.md'), '# Restored');
  assert.ok((await both()).routes.includes('missing.html'));
});

test('approval preserves local settings, and a missing child index never redirects Add to the local shelf', async t => {
  const { base, root, shelfPath, register, both } = await setup(t, false);
  const local = { ...await json(shelfPath), version: 2, directories: [{ id: 'empty', project: 'Local', source: 'empty' }] };
  await mkdir(path.join(base, 'empty'));
  await save(shelfPath, local);
  await register({ action: 'trust', ...await register({ action: 'trust-preview', root }) });
  assert.deepEqual(await json(shelfPath), { ...local, trustedRepositoryRoots: [root] });
  const unindexed = path.join(root, 'incomplete');
  await mkdir(unindexed);
  const file = path.join(unindexed, 'new.md');
  await writeFile(file, '# New');
  await assert.rejects(register({ action: 'preview', sources: [file] }), /valid docshelf.json/);
  await writeFile(path.join(unindexed, 'docshelf.json'), '{');
  await assert.rejects(register({ action: 'preview', sources: [file] }), /valid docshelf.json/);
  assert.deepEqual(await json(shelfPath), { ...local, trustedRepositoryRoots: [root] });

  // A shelf alias is supported, but an index reached through it cannot opt the user into discovery.
  const aliasTarget = path.join(base, 'docshelf.json');
  await rename(shelfPath, aliasTarget);
  await symlink(aliasTarget, shelfPath);
  const { routes, plugin } = await both();
  assert.deepEqual(routes, ['local.html']);
  assert.match(plugin.warnings[0], /can trust repositories/);
});

test('Add, file creation and Remove bind to one owner and reject stale or multi-index writes', async t => {
  const { base, root, shelfPath, repo, index, register, both, options } = await setup(t);
  const peer = path.join(root, 'peer');
  const peerIndex = path.join(peer, 'docshelf.json');
  await mkdir(peer);
  await writeFile(path.join(peer, 'report.md'), '# Peer');
  await save(peerIndex, manifest([entry('report.md', 'peer.html')]));
  const local = await readFile(shelfPath, 'utf8');
  const original = await readFile(index, 'utf8');
  const other = await readFile(peerIndex, 'utf8');
  const file = path.join(repo, 'new.md');
  assert.equal((await prepareCreation({ ...options, project: 'Example' }, file)).shelfFile, index);
  await assert.rejects(prepareCreation({ ...options, project: 'Example' }, path.join(base, 'new.md')), /belongs to a repository/);
  await writeFile(file, '# New');
  const add = { sources: [file], project: 'Example' };
  await assert.rejects(register({ ...add, action: 'preview', sources: [file, path.join(peer, 'report.md')] }), /multiple indexes/);
  await assert.rejects(register({ action: 'remove-preview', project: 'Example' }), /multiple indexes/);
  assert.equal(await readFile(index, 'utf8'), original);
  const first = await register({ ...add, action: 'preview' });
  assert.ok(first.destination.endsWith('docshelf.json'));
  await save(peerIndex, manifest([]));
  await assert.rejects(register({ ...add, action: 'add', revision: first.revision }), /changed/);
  await writeFile(peerIndex, other);
  const prepared = await prepareAddition({ ...options, ...add });
  await assert.rejects(commitAddition(prepared, () => writeFile(index, original + '\n')), /changed/);
  assert.equal(await readFile(index, 'utf8'), original + '\n');
  const { revision } = await register({ ...add, action: 'preview' });
  await register({ ...add, action: 'add', revision });
  const saved = await json(index);
  assert.equal(saved.artifacts[1].source, 'new.md');
  assert.deepEqual(saved.artifacts[0], entry('docs/report.md'));
  assert.equal(await findRegisteredFile({ ...options, file }), file);
  const { plugin } = await both();
  const artifact = plugin.artifacts.find(item => item.sourcePath === file);
  assertRegisteredSource(shelfPath, artifact, options.roots);
  const remove = { ...options, route: artifact.route, source: artifact.source };
  const removal = await prepareRemoval(remove);
  await save(shelfPath, { ...JSON.parse(local), trustedRepositoryRoots: [] });
  assert.throws(() => assertRegisteredSource(shelfPath, artifact, options.roots), /no longer trusted/);
  await assert.rejects(removeFromShelf(remove, removal.revision), /changed|no longer/);
  await writeFile(shelfPath, local);
  await removeFromShelf(remove, (await prepareRemoval(remove)).revision);
  assert.throws(() => assertRegisteredSource(shelfPath, artifact, options.roots), /no longer registered/);
  assert.equal(await readFile(file, 'utf8'), '# New');
  assert.equal(await readFile(shelfPath, 'utf8'), local);
  assert.equal(await readFile(peerIndex, 'utf8'), other);
  assert.deepEqual(await json(index), JSON.parse(original));
});

test('repository folders preserve IDs, exclude removed paths and refuse resurrection from a local folder', async t => {
  const { base, repo, shelfPath, index, register, both, options } = await setup(t);
  const directory = { id: 'stable', source: 'docs', project: 'Example' };
  await mkdir(path.join(repo, 'docs/sub'));
  await writeFile(path.join(repo, 'docs/sub/one.md'), '# One');
  await save(index, manifest([entry('docs/report.md')], [directory]));
  const { plugin } = await both();
  const discovered = plugin.artifacts.find(item => item.directoryId);
  assert.ok(discovered.route.startsWith('folders/stable/'));
  assertRegisteredSource(shelfPath, discovered, options.roots);
  const local = await json(shelfPath);
  const overlap = { ...directory, id: 'local-docs', source: path.relative(base, path.join(repo, 'docs')), project: 'Local' };
  await save(shelfPath, { ...local, version: 2, directories: [overlap] });
  await assert.rejects(register({ action: 'remove-preview', project: 'Example' }), /multiple indexes|conflicts/);
  await assert.rejects(prepareCreation({ ...options, project: 'Example' }, path.join(repo, 'docs/new.md')), /multiple indexes|conflicts/);
  await save(shelfPath, local);
  const remove = async target => {
    const { revision } = await register({ action: 'remove-preview', ...target });
    await register({ action: 'remove', ...target, revision });
  };
  await remove({ route: 'example/report.html' });
  assert.deepEqual((await json(index)).directories[0].exclude, ['./report.md']);
  const layout = documentLayout([{ project: 'Example', path: discovered.sourcePath }], plugin.directories);
  await remove({ project: 'Example', folder: layout.documents[0].at(-1).key });
  assert.throws(() => assertRegisteredSource(shelfPath, discovered, options.roots), /no longer included/);
  await writeFile(path.join(repo, 'docs/sub/two.md'), '# Two');
  assert.deepEqual((await both()).routes, ['local.html']);
  await remove({ project: 'Example' });
  assert.deepEqual(await json(index), manifest());
  assert.deepEqual(await json(shelfPath), local);
});

test('the watcher notices a clone, an atomic update and disappearance with no initial manifest', { timeout: 20000 }, async t => {
  const { web, shelfPath, index, base, both } = await setup(t);
  await rm(index);
  const watcher = new SourceWatcher(reason => {
    if (reason === 'repository indexes changed') wake();
  }, error => assert.fail(error));
  let wake;
  t.after(() => watcher.close());
  const update = async change => {
    const shelf = await web.loadShelfFrom(shelfPath, { workspaceRoot: base });
    await watcher.update([], [], { repositories: shelf.repositories });
    const changed = new Promise(resolve => { wake = resolve; });
    await change();
    await changed;
  };
  await update(() => save(index, manifest([entry('docs/report.md')])));
  assert.equal((await both()).routes.length, 2);
  await update(async () => { await writeFile(index + '.new', '{'); await rename(index + '.new', index); });
  assert.match((await both()).browser.warnings[0], /Invalid JSON/);
  await update(() => rm(index));
  assert.deepEqual((await both()).browser.warnings, []);
});

test('Add refuses a replaced repository path and an approval withdrawn while it holds the lock', async t => {
  const { base, repo, index, shelfPath, options } = await setup(t);
  const file = path.join(repo, 'new.md');
  const original = await readFile(index, 'utf8');
  await writeFile(file, '# New');
  const add = () => prepareAddition({ ...options, project: 'Example', sources: [file] });
  await assert.rejects(commitAddition(await add(), async () => {
    await rename(file, file + '.backup');
    await symlink(path.join(base, 'local.md'), file);
  }), /Symbolic links/);
  assert.equal(await readFile(index, 'utf8'), original);
  await rename(file + '.backup', file);
  const prepared = await add();
  await assert.rejects(commitAddition(prepared, () => save(shelfPath, manifest())), /changed/);
  assert.equal(await readFile(index, 'utf8'), original);
});

test('a second worktree cannot claim an active route, accept edits or receive announcements', async t => {
  const { repo, root, both, register, options, shelfPath } = await setup(t);
  const { plugin } = await both();
  const previous = plugin.artifacts[1];
  const peer = path.join(root, 'aaa');
  await cp(repo, peer, { recursive: true });
  await writeFile(path.join(peer, '.git'), 'gitdir: ../example/.git/worktrees/aaa');
  await writeFile(path.join(peer, 'docs/report.md'), '# Different checkout');
  const conflict = await both();
  assert.deepEqual(conflict.routes, ['local.html']);
  assert.match(conflict.browser.warnings.join(' '), /duplicate route/);
  assert.throws(() => assertRegisteredSource(shelfPath, previous, options.roots), /changed|conflict/);
  await assert.rejects(register({ action: 'remove-preview', route: previous.route }), /multiple indexes|conflict/);
  for (const base of [peer, repo]) {
    const file = path.join(base, 'docs/report.md');
    assert.equal(await findRegisteredFile({ ...options, file }), null);
    await assert.rejects(register({ action: 'preview', sources: [file] }), /conflict/);
  }
  await rm(peer, { recursive: true });
  assert.equal((await both()).plugin.artifacts[1].sourcePath, previous.sourcePath);
});

test('a changed registration cannot be removed from a stale web page', async t => {
  const { web, both, register, index, repo } = await setup(t);
  const previous = (await both()).browser.artifacts[1];
  const target = { action: 'remove-preview', route: previous.route, sourceId: web.artifactSourceId(previous) };
  await register(target);
  await writeFile(path.join(repo, 'other.md'), '# Other');
  await save(index, manifest([entry('other.md')]));
  await assert.rejects(register(target), /changed/);
});

test('a replaced temporary file cannot become the repository index', async t => {
  const { options, index, repo } = await setup(t);
  const original = await readFile(index, 'utf8');
  const file = path.join(repo, 'new.md');
  await writeFile(file, '# Included');
  const prepared = await prepareAddition({ ...options, sources: [file] });
  await assert.rejects(commitAddition(prepared, async () => {
    const temporary = path.join(repo, (await readdir(repo)).find(name => name.endsWith('.tmp')));
    await rename(temporary, temporary + '.old');
    await symlink(file, temporary);
  }), /changed|replaced/);
  assert.equal(await readFile(index, 'utf8'), original);
});

test('volume approvals survive device renumbering while live stamps and legacy approvals stay device-bound', () => {
  const info = { dev: 10n, ino: 42n, birthtimeNs: 123n };
  const rebooted = { ...info, dev: 11n };
  const uuid = '12345678-1234-1234-1234-123456789ABC';
  const saved = directoryIdentity(info, uuid);
  assert.equal(directoryIdentity(rebooted, uuid), saved);
  assert.notEqual(directoryIdentity(rebooted, uuid.replace('A', 'B')), saved);
  assert.notEqual(directoryIdentity({ ...info, ino: 43n }, uuid), saved);
  assert.notEqual(directoryIdentity({ ...info, birthtimeNs: 124n }, uuid), saved);
  assert.equal(matchesAttachment(info, saved), false, 'A volume approval requires a verified volume.');
  assert.equal(matchesAttachment(info, directoryIdentity(info)), true);
  assert.equal(matchesAttachment(rebooted, directoryIdentity(info)), false);
});

test('a stale exact approval can be renewed only after reviewing the current index', async t => {
  const { repo, root, register, both, shelfPath, index, options } = await setup(t, false);
  const info = await fs.stat(repo, { bigint: true });
  const local = await json(shelfPath);
  const stale = { path: repo, identity: directoryIdentity({ ...info, dev: info.dev + 1n }) };
  const other = { path: path.join(root, 'offline'), identity: '1:2:3' };
  await save(shelfPath, { ...local, trustedRepositories: [stale, other] });
  assert.deepEqual((await both()).routes, ['local.html']);
  const preview = () => register({ action: 'trust-preview', root: repo, exact: true });
  const approve = revision => register({ action: 'trust', root: repo, exact: true, revision });
  const first = await preview();
  assert.deepEqual((await json(shelfPath)).trustedRepositories, [stale, other]);
  await assert.rejects(register({ action: 'trust-preview', root: repo }), /overlap/);
  await fs.appendFile(index, '\n');
  await assert.rejects(approve(first.revision), /changed/);
  await approve((await preview()).revision);
  const updated = await json(shelfPath);
  assert.equal(updated.trustedRepositories.length, 2);
  assert.deepEqual(updated.trustedRepositories.find(item => item.path === other.path), other);
  assert.deepEqual(updated.artifacts, local.artifacts);
  const { routes, plugin } = await both();
  assert.deepEqual(routes, ['local.html', 'example/report.html']);
  assertRegisteredSource(shelfPath, plugin.artifacts[1], options.roots);
});

test('attaching one directory binds approval to its index and excludes siblings, descendants and replacements', async t => {
  const { root, repo, base, register, both, shelfPath, index, options, web } = await setup(t, false);
  const duplicate = path.join(root, 'another');
  await cp(repo, duplicate, { recursive: true });
  await cp(duplicate, path.join(repo, 'nested'), { recursive: true });
  const attach = { root: repo, exact: true };
  const preview = () => register({ action: 'trust-preview', ...attach });
  const approve = revision => register({ action: 'trust', ...attach, revision });
  const first = await preview();
  await cp(index, index + '.new');
  await rename(index + '.new', index);
  await assert.rejects(approve(first.revision), /changed/);
  await symlink(repo, path.join(base, 'alias'));
  for (const root of [path.join(base, 'alias'), path.dirname(base), repo + '/../another']) {
    await assert.rejects(register({ action: 'trust-preview', root, exact: true }));
  }
  await approve((await preview()).revision);
  assert.equal((await json(shelfPath)).trustedRepositoryRoots, undefined);
  await assert.rejects(register({ action: 'trust-preview', root }), /overlap/);
  const { routes, browser, plugin } = await both();
  assert.deepEqual(routes, ['local.html', 'example/report.html']);
  assert.equal(browser.warnings.length, 0);
  const file = plugin.artifacts[1].sourcePath;
  assertRegisteredSource(shelfPath, plugin.artifacts[1], options.roots);
  assert.equal(await findRegisteredFile({ ...options, file }), file);
  const revision = await web.syncArtifacts(browser);
  await rename(index, index + '.saved');
  await symlink(index + '.saved', index);
  assert.deepEqual((await both()).routes, ['local.html']);
  assert.equal(await web.artifactSourcesMatch(browser, revision), false);
  await assert.rejects(register({ action: 'preview', sources: [file] }), /valid docshelf.json/);
  await rename(index + '.saved', index);
  await rename(repo, repo + '.saved');
  await cp(duplicate, repo, { recursive: true });
  assert.deepEqual((await both()).routes, ['local.html']);
  assert.equal(await findRegisteredFile({ ...options, file }), null);
  assert.throws(() => assertRegisteredSource(shelfPath, plugin.artifacts[1], options.roots));
  await assert.rejects(register({ action: 'preview', sources: [file] }), /valid docshelf.json/);
});

test('sync refuses a cached repository after replacement or revocation, even with identical file contents', async t => {
  const { repo, register, web, both, shelfPath } = await setup(t, false);
  const attach = { root: repo, exact: true };
  await register({ action: 'trust', ...attach, ...await register({ action: 'trust-preview', ...attach }) });
  const { browser } = await both();
  await rename(repo, repo + '.old');
  await cp(repo + '.old', repo, { recursive: true });
  await assert.rejects(web.syncArtifacts(browser), /changed|replaced/);
  await rename(repo, repo + '.new');
  await rename(repo + '.old', repo);
  const restored = (await both()).browser;
  await save(shelfPath, manifest());
  await assert.rejects(web.syncArtifacts(restored), /changed|replaced/);
});

test('native loading cannot bind a revoked approval to a replacement local shelf', async t => {
  const { base, shelfPath } = await setup(t);
  await save(shelfPath + '.new', manifest());
  // Simulate a second application atomically revoking trust as the reader closes the old file.
  const open = fs.open;
  const mock = t.mock.method(fs, 'open', async (file, ...args) => {
    const handle = await open(file, ...args);
    if (file === shelfPath) {
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        await rename(shelfPath + '.new', shelfPath);
      };
    }
    return handle;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(loadCatalog(shelfPath, base), /shelf changed/);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual((await loadCatalog(shelfPath, base)).artifacts, []);
});

test('duplicate routes cannot make an available document disappear by marking a later entry missing', async t => {
  const { index, both } = await setup(t);
  await save(index, manifest([entry('docs/report.md'), entry('missing.md')]));
  assert.deepEqual((await both()).routes, ['local.html', 'example/report.html']);
});

test('concurrent registration through Web and the plugin cannot overwrite the other writer', async t => {
  const { repo, shelfPath, index, register, options, both } = await setup(t, false);
  const attach = { root: repo, exact: true };
  await register({ action: 'trust', ...attach, ...await register({ action: 'trust-preview', ...attach }) });
  const local = await readFile(shelfPath, 'utf8');
  const additions = ['web.md', 'plugin.md'].map(name => ({ sources: [path.join(repo, name)], project: 'Example' }));
  for (const { sources: [file] } of additions) await writeFile(file, '# Concurrent');
  const { revision } = await register({ action: 'preview', ...additions[0] });
  const prepared = await prepareAddition({ ...options, ...additions[1] });
  const outcomes = await Promise.allSettled([
    register({ action: 'add', ...additions[0], revision }),
    commitAddition(prepared),
  ]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(outcomes.find(result => result.status === 'rejected').reason.message, /changed/);
  const winner = additions[outcomes.findIndex(result => result.status === 'fulfilled')].sources[0];
  const artifacts = (await json(index)).artifacts;
  assert.equal(artifacts.length, 2);
  assert.equal(path.resolve(repo, artifacts[1].source), winner);
  assert.equal(await readFile(shelfPath, 'utf8'), local);
  assert.equal((await both()).routes.length, 3);
});

test('the repository directory itself can be registered as a watched folder', async t => {
  const { repo, register, index } = await setup(t);
  const add = { sources: [repo], project: 'Example' };
  const { revision } = await register({ action: 'preview', ...add });
  await register({ action: 'add', ...add, revision });
  assert.equal((await json(index)).directories[0].source, '.');
});
