// Shared Node filesystem code. Keep host APIs out of this module and all filesystem code out of core.
import path from 'node:path';
import { constants, closeSync, fstatSync, openSync, readFileSync, realpathSync, lstatSync, renameSync } from 'node:fs';
import { acquireRegistrationLock } from './locks.mjs';
import { open, readFile, realpath, stat, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { excludedPath } from '@docshelf/core/directories';
import { repositoryPath, validateRepositoryEntry } from '@docshelf/core/repositories';
import { checkedPath, digest, expandShelf, normalizedSource, portable, regularDocument, shelfConfig, slug, titleFor, unavailable, within } from './expansion.mjs';
export { checkedPath, digest, expandShelf, outsideWorkspace, shelfConfig, within } from './expansion.mjs';

import { attachmentIdentity, directoryIdentity, matchesAttachment } from './directory-identity.mjs';
import { assertSnapshot, expandCatalog, hasTrust, inventory, readManifest, repositoryFor, repositoryTarget, routeConflict, sourceIdentity, trustedRoots } from './repositories.mjs';
import { additionOwner, checkChanges, openRegistrations, projectIndexes, readRegistration, selectOwner } from './ownership.mjs';

/** @typedef {{ project: string, source: string, sourcePath: string, canonicalPath?: string }} PlacedDirectory */

/** Place local documents and explicit registrations in the same physical tree within each project.
 * Folder identities use source paths independently of display names, document counts, and tree compaction.
 * @param {Array<{ project: string, path?: string }>} documents
 * @param {PlacedDirectory[]} directories
 */
export function documentLayout(documents, directories) {
  const rootOf = (/** @type {PlacedDirectory} */ directory) => directory.canonicalPath || directory.sourcePath;
  const depth = (/** @type {string} */ value) => value.split(path.sep).length;
  const ordered = [...directories].sort((a, b) => depth(rootOf(a)) - depth(rootOf(b)) || a.source.localeCompare(b.source));
  const outer = (/** @type {string} */ project, /** @type {string | undefined} */ folder) => folder === undefined ? undefined : ordered.find(directory => directory.project === project.trim() && within(rootOf(directory), folder));
  const roots = [...new Set(directories.map(directory => outer(directory.project, rootOf(directory))))].filter(directory => directory !== undefined);
  const name = (/** @type {PlacedDirectory} */ directory) => path.basename(directory.sourcePath) || directory.source;
  const keyFor = (/** @type {string} */ project, /** @type {string} */ folder) => digest(JSON.stringify([project.trim(), folder]));
  const registered = new Set(directories.map(directory => keyFor(directory.project, rootOf(directory))));
  /** @type {Map<string, string>} */
  const paths = new Map();
  /** @param {string} project @param {string | undefined} folder @returns {import('../core/src/directories.js').FolderSegment[]} */
  const place = (project, folder) => {
    const directory = outer(project, folder);
    if (!directory || folder === undefined) return [];
    const root = rootOf(directory);
    const label = roots.some(other => other !== directory && other.project === directory.project && name(other) === name(directory)) ? directory.source : name(directory);
    const parts = path.relative(root, folder).split(path.sep).filter(Boolean);
    return [label, ...parts].map((name, index) => {
      const source = path.join(root, ...parts.slice(0, index));
      const key = keyFor(project, source);
      paths.set(key, source);
      return { name, key, ...(registered.has(key) ? { registered: true } : {}) };
    });
  };
  return {
    documents: documents.map(document => place(document.project, document.path === undefined ? undefined : path.dirname(document.path))),
    directories: directories.map(directory => ({ project: directory.project, folders: place(directory.project, rootOf(directory)) })),
    paths,
  };
}

/** Display folder names for each document, in input order.
 * @param {Array<{ project: string, path?: string }>} documents @param {PlacedDirectory[]} directories @returns {string[][]} */
export function documentFolders(documents, directories) {
  return documentLayout(documents, directories).documents.map(folders => folders.map(folder => folder.name));
}

/** Review one index, or just the parent directory for opt-in discovery. */
export async function prepareTrust({ shelfPath, roots, root, exact = false }) {
  const { shelfFile, config: parsed, baseline } = await readRegistration(shelfPath, roots);
  const config = baseline === null ? { version: 1, artifacts: [] } : JSON.parse(baseline);
  if (typeof exact !== 'boolean') throw new Error('Choose one repository or a dedicated parent.');
  // Validate the scope before touching the supplied path. Never promote an
  // attached repository to a discovery parent.
  if (typeof root !== 'string') throw new Error('Choose an absolute folder path.');
  // Renew only an explicitly selected, previously attached path. Validate
  // the original shelf first and keep the complete baseline in the review.
  const previous = trustedRoots(parsed, shelfPath, roots, shelfFile);
  const remaining = exact ? previous.attached.filter(item => item.path !== root) : previous.attached;
  const { candidate: selected } = trustedRoots({ ...parsed, trustedRepositories: remaining }, shelfPath, roots, shelfFile, root);
  if (await checkedPath(selected, roots) !== selected) throw new Error('Choose a real folder without symbolic links.');
  const info = await stat(selected, { bigint: true });
  if (!info.isDirectory()) throw new Error('Choose a trusted directory.');
  const identity = directoryIdentity(info);
  let manifest;
  if (exact) {
    const attached = [{ path: selected, identity: await attachmentIdentity(selected, info) }];
    config.trustedRepositories = [...remaining, ...attached];
    manifest = async () => {
      const state = await inventory({ roots: [], attached });
      if (!state.files.length) throw new Error('Choose a repository with an existing docshelf.json.');
      const contents = await readManifest(state.files[0].file, state.files[0].stamp);
      const index = shelfConfig(JSON.parse(contents));
      if (hasTrust(index)) throw new Error('Repository indexes cannot grant trust.');
      return [state.signature, digest(contents)];
    };
  } else config.trustedRepositoryRoots = [...previous.roots, selected];
  trustedRoots(config, shelfPath, roots, shelfFile);
  const fingerprint = async () => digest(JSON.stringify([shelfFile, baseline, selected, identity, exact, await manifest?.()]));
  const revision = await fingerprint();
  const validate = async () => {
    const current = await stat(selected, { bigint: true });
    if (directoryIdentity(current) !== identity || await realpath(selected) !== selected || await fingerprint() !== revision ||
        (await readRegistration(shelfPath, roots)).shelfFile !== shelfFile) throw new Error('The shelf, index or selected directory changed. Try again.');
  };
  return { shelfFile, config, baseline, revision, root: selected, guard: { localFile: shelfFile, validate, repository: false } };
}

export async function trustRepositoryRoot(options, revision, validate = async () => {}) {
  const prepared = await prepareTrust(options);
  if (prepared.revision !== revision) throw new Error('The shelf or selected directory changed. Preview again.');
  await commitRegistration(prepared, 'The shelf changed. Preview again.', validate);
  return { trusted: true };
}

/** The same preview/commit API is used by the Obsidian modal and loopback web interface.
 * The optional expectedFile restricts creation to the one selected inode.
 */
export async function prepareAddition({ shelfPath, base = path.dirname(shelfPath), roots, sources, project = '', title = '', relativeOnly = false }, expectedFile = /** @type {{path: string, dev: number, ino: number} | undefined} */ (undefined)) {
  if (!Array.isArray(sources) || !sources.length || sources.length > 100 || sources.some(source => typeof source !== 'string' || !source.trim() || source.length > 8192 || source.includes('\0'))) throw new Error('Enter up to 100 file or folder paths, one per line.');
  if (typeof project !== 'string' || project.length > 300 || typeof title !== 'string' || title.length > 300) throw new Error('Names must be at most 300 characters.');
  const catalog = await openRegistrations({ shelfPath, base, roots, relativeOnly });
  const { owner, selected: paths } = await additionOwner(catalog, sources, project.trim());
  const { config, expanded: existing, revisionBase, write } = owner;
  base = owner.base;
  roots = owner.roots;
  const routes = new Set(existing.artifacts.map(entry => entry.route));
  const files = new Set(await Promise.all(existing.artifacts.filter(entry => typeof entry.source === 'string' && !/^https?:/.test(entry.source)).map(entry => realpath(path.resolve(base, entry.source)).catch(() => path.resolve(base, entry.source)))));
  const folders = new Set(existing.directories.map(directory => directory.canonicalPath || directory.sourcePath));
  const selected = [];
  for (const { sourcePath, canonical, stats } of paths) {
    if (expectedFile && (sources.length !== 1 || !stats.isFile() || canonical !== expectedFile.path || stats.dev !== expectedFile.dev || stats.ino !== expectedFile.ino)) throw new Error('The newly created file changed before registration.');
    const source = portable(path.relative(base, sourcePath)) || '.';
    const label = project.trim() || path.basename(stats.isDirectory() ? sourcePath : path.dirname(sourcePath));
    const seed = owner.repository ? JSON.stringify([label, source]) : source;
    selected.push([source, canonical, stats.dev, stats.ino]);
    if (stats.isDirectory()) {
      if (folders.has(canonical)) continue;
      const id = `${slug(path.basename(sourcePath))}-${digest(seed).slice(0, 12)}`;
      if (config.directories.some(entry => entry.id === id)) throw new Error('Another folder already uses this ID.');
      config.directories.push({ id, source, project: label, recursive: true, exclude: [] });
      config.version = 2; folders.add(canonical);
    } else {
      if (!stats.isFile() || !regularDocument(sourcePath)) throw new Error('Choose Markdown or HTML files, or folders containing them.');
      if (files.has(canonical)) continue;
      const inferred = await titleFor(sourcePath, roots);
      const route = `files/${slug(source)}-${digest(seed).slice(0, 16)}.html`;
      if (routeConflict(routes, route)) throw new Error('Another document already uses this route.');
      const entry = { source, route, title: sources.length === 1 && title.trim() || inferred, project: label };
      if (owner.repository) validateRepositoryEntry(entry);
      config.artifacts.push(entry);
      routes.add(route);
      files.add(canonical);
    }
  }
  if (config.version === 1) delete config.directories;
  const expanded = await expandShelf(config, base, roots, { relativeOnly, allowUnavailable: true });
  const identity = entry => sourceIdentity(base, entry.source);
  const old = new Map(await Promise.all(existing.artifacts.map(async entry => [await identity(entry), entry])));
  const documents = [];
  const moved = [];
  const changedEntries = [];
  for (const entry of expanded.artifacts) {
    const previous = old.get(await identity(entry));
    const { title, source, project } = entry;
    if (!previous) documents.push({ title, source, project });
    else if (previous.route !== entry.route || previous.project !== project) moved.push({ title, source, project, previousProject: previous.project });
    else continue;
    changedEntries.push(entry);
  }
  const foldersAdded = expanded.directories.length - existing.directories.length;
  await checkChanges(catalog, owner, changedEntries, [], { documents: documents.length, folders: foldersAdded });
  if (owner.repository) {
    write.guard.validate = async () => {
      await catalog.validate();
      for (const { canonical, stats } of paths) {
        const current = await repositoryTarget(base, canonical);
        if (!current || current.ino !== stats.ino || current.dev !== stats.dev) throw new Error('The selected repository paths changed. Try again.');
      }
    };
  }
  const revision = digest(JSON.stringify([revisionBase, selected, config, changedEntries]));
  return { ...write, revision, documents, moved, foldersAdded, warnings: expanded.warnings };
}

export async function addToShelf(options, expectedRevision) {
  const prepared = await prepareAddition(options);
  if (prepared.revision !== expectedRevision) throw new Error('The shelf or selected paths changed. Preview again before adding.');
  return commitAddition(prepared);
}

/** Commit a freshly prepared addition immediately; delayed previews use addToShelf to revalidate. */
export async function commitAddition(prepared, validate = async () => {}) {
  if (prepared.documents.length || prepared.moved.length || prepared.foldersAdded) {
    await commitRegistration(prepared, 'The shelf changed. Preview again before adding.', validate);
  } else {
    await prepared.guard.validate();
    await validate();
  }
  return { documentsAdded: prepared.documents.length, documentsMoved: prepared.moved.length, foldersAdded: prepared.foldersAdded };
}

/** Remove registrations only; exclude the exact source from every overlapping watched folder. */
export async function prepareRemoval({ shelfPath, base = path.dirname(shelfPath), roots, route, source: expectedSource, sourceId = undefined, relativeOnly = false }) {
  if (typeof route !== 'string' || !route || route.length > 8192 || expectedSource !== undefined && (typeof expectedSource !== 'string' || !expectedSource || expectedSource.length > 8192)) throw new Error('Choose a registered document to remove.');
  const catalog = await openRegistrations({ shelfPath, base, roots, relativeOnly });
  const visible = catalog.artifacts.find(entry => entry.route === route);
  const owner = selectOwner(catalog, catalog.indexes.filter(index => index.expanded.artifacts.some(entry => entry.route === route)));
  const { config, expanded, revisionBase, write } = owner;
  base = owner.base;
  const artifact = expanded.artifacts.find(entry => entry.route === route);
  if (!visible || !artifact || expectedSource !== undefined && normalizedSource(visible.source) !== normalizedSource(expectedSource)) throw new Error('This document changed or is no longer on the shelf. Close this dialog and try again.');
  if (sourceId !== undefined && digest(await sourceIdentity(base, artifact.source)).slice(0, 16) !== sourceId) {
    throw new Error('This document changed. Reload the shelf and try again.');
  }
  await checkChanges(catalog, owner, [artifact]);
  const { canonical, changed } = await withoutDocuments(config, expanded.directories, base, [artifact]);
  const revision = digest(JSON.stringify([revisionBase, artifact, canonical, config]));
  return { ...write, revision, title: artifact.title, foldersExcluded: changed.size };
}

export async function removeFromShelf(options, expectedRevision, validate = async () => {}) {
  const prepared = await prepareRemoval(options);
  if (prepared.revision !== expectedRevision) throw new Error('The shelf or document changed. Close this dialog and try again.');
  await commitRegistration(prepared, 'The shelf changed. Close this dialog and try again.', validate);
  return { removed: true };
}

/** Remove a project's folders and every document listed under it; other projects' folders exclude those exact sources. */
export async function prepareProjectRemoval({ shelfPath, base = path.dirname(shelfPath), roots, project, relativeOnly = false }) {
  if (typeof project !== 'string' || !project.trim() || project.length > 8192) throw new Error('Choose a project to remove.');
  const name = project.trim();
  const catalog = await openRegistrations({ shelfPath, base, roots, relativeOnly });
  const owner = selectOwner(catalog, projectIndexes(catalog, name));
  const { config, expanded, revisionBase, write } = owner;
  base = owner.base;
  // Apps trim labels before grouping, so match the heading the same way.
  const documents = expanded.artifacts.filter(entry => typeof entry?.project === 'string' && entry.project.trim() === name);
  const folders = expanded.directories.filter(entry => entry.project === name).length;
  if (!documents.length && !folders) throw new Error('This project changed or is no longer on the shelf. Close this dialog and try again.');
  config.directories = config.directories.filter(entry => entry.project !== name);
  // Keep files added later to a removed folder off the other projects' folders too.
  const removedRoots = expanded.directories.filter(entry => entry.project === name).map(entry => entry.canonicalPath || entry.sourcePath);
  await checkChanges(catalog, owner, documents, removedRoots);
  const excluded = excludeFolders(config, expanded.directories, removedRoots);
  const { canonical, changed } = await withoutDocuments(config, expanded.directories, base, documents);
  const revision = digest(JSON.stringify([revisionBase, name, documents, canonical, config]));
  return { ...write, revision, title: name, documents: documents.length, folders, foldersExcluded: new Set([...excluded, ...changed]).size };
}

export async function removeProjectFromShelf(options, expectedRevision, validate = async () => {}) {
  const prepared = await prepareProjectRemoval(options);
  if (prepared.revision !== expectedRevision) throw new Error('The shelf or project changed. Close this dialog and try again.');
  await commitRegistration(prepared, 'The shelf changed. Close this dialog and try again.', validate);
  return { removed: true };
}

async function indexLayout({ expanded, base }) {
  const local = await Promise.all(expanded.artifacts.map(async entry => {
    if (typeof entry?.source !== 'string' || /^https?:/i.test(entry.source)) return undefined;
    const source = path.resolve(base, entry.source);
    return realpath(source).catch(() => source);
  }));
  return documentLayout(expanded.artifacts.map((entry, index) => ({ project: typeof entry?.project === 'string' ? entry.project : '', path: local[index] })), expanded.directories);
}

/** Remove one folder row: this project's documents listed under it and its folders inside it. Every folder still
 * registered that contains it, whatever its project, excludes it so files added there later stay off the shelf too. */
export async function prepareFolderRemoval({ shelfPath, base = path.dirname(shelfPath), roots, project, folder, relativeOnly = false }) {
  if (typeof project !== 'string' || !project.trim() || project.length > 8192 || typeof folder !== 'string' || !/^[a-f0-9]{64}$/.test(folder)) throw new Error('Choose a folder to remove.');
  const name = project.trim();
  const catalog = await openRegistrations({ shelfPath, base, roots, relativeOnly });
  const matches = [];
  for (const index of projectIndexes(catalog, name)) {
    const layout = await indexLayout(index);
    if (layout.paths.has(folder)) matches.push(index);
  }
  const owner = selectOwner(catalog, matches);
  const { config, expanded, revisionBase, write } = owner;
  base = owner.base;
  const layout = await indexLayout(owner);
  const candidates = [
    ...layout.documents.filter((_, index) => expanded.artifacts[index]?.project?.trim() === name),
    ...layout.directories.filter(entry => entry.project === name).map(entry => entry.folders),
  ];
  const selected = candidates.find(folders => folders.some(segment => segment.key === folder));
  const target = layout.paths.get(folder);
  if (!selected || !target) throw new Error('This folder changed or is no longer on the shelf. Close this dialog and try again.');
  const title = selected.slice(0, selected.findIndex(segment => segment.key === folder) + 1).map(segment => segment.name).join('/');
  const listed = layout.documents.flatMap((folders, index) => expanded.artifacts[index]?.project?.trim() === name && folders.some(segment => segment.key === folder) ? [index] : []);
  const documents = listed.map(index => expanded.artifacts[index]);
  const inside = new Set(expanded.directories.filter(entry => entry.project === name && within(target, entry.canonicalPath || entry.sourcePath)).map(entry => entry.id));
  await checkChanges(catalog, owner, documents, [target]);
  config.directories = config.directories.filter(entry => !inside.has(entry.id));
  const excluded = excludeFolders(config, expanded.directories, [target]);
  const { canonical, changed } = await withoutDocuments(config, expanded.directories, base, documents);
  const revision = digest(JSON.stringify([revisionBase, name, folder, target, documents, canonical, config]));
  return { ...write, revision, title, documents: documents.length, folders: inside.size, foldersExcluded: new Set([...excluded, ...changed]).size };
}

export async function removeFolderFromShelf(options, expectedRevision, validate = async () => {}) {
  const prepared = await prepareFolderRemoval(options);
  if (prepared.revision !== expectedRevision) throw new Error('The shelf or folder changed. Close this dialog and try again.');
  await commitRegistration(prepared, 'The shelf changed. Close this dialog and try again.', validate);
  return { removed: true };
}

/** Exclude each removed folder, by exact path, from every registered folder that strictly contains it.
 * @returns {Set<string>} IDs of the folders that gained an exclusion. */
function excludeFolders(config, directories, removed) {
  const changed = new Set();
  for (const directory of directories) {
    const registration = config.directories.find(entry => entry.id === directory.id);
    if (!registration?.recursive) continue;
    const root = directory.canonicalPath || directory.sourcePath;
    for (const folder of removed) {
      const relative = portable(path.relative(root, folder));
      if (!relative || !within(root, folder) || excludedPath(relative, registration.exclude)) continue;
      registration.exclude.push(`./${relative}`);
      changed.add(registration.id);
    }
  }
  return changed;
}

/** Drop explicit registrations of the removed documents, then exclude their exact sources from every folder still registered. */
async function withoutDocuments(config, directories, base, removed) {
  const routes = new Set();
  const canonical = [];
  for (const artifact of removed) {
    const source = normalizedSource(artifact.source);
    const sourcePath = path.resolve(base, source);
    if (/^https?:/i.test(source)) routes.add(artifact.route);
    else canonical.push(await realpath(sourcePath).catch(error => { if (unavailable(error)) return sourcePath; throw error; }));
  }
  const files = new Set(canonical);
  const keep = [];
  for (const entry of config.artifacts) {
    const same = routes.has(entry.route) || files.size > 0 && !/^https?:/i.test(entry.source) && files.has(await realpath(path.resolve(base, entry.source)).catch(() => path.resolve(base, entry.source)));
    if (!same) keep.push(entry);
  }
  config.artifacts = keep;
  const changed = new Set();
  for (const directory of directories) {
    const registration = config.directories.find(entry => entry.id === directory.id);
    if (!registration) continue;
    const root = directory.canonicalPath || directory.sourcePath;
    for (const file of files) {
      const relative = portable(path.relative(root, file));
      if (!relative || !within(root, file) || !registration.recursive && relative.includes('/') || excludedPath(relative, registration.exclude)) continue;
      registration.exclude.push(`./${relative}`);
      changed.add(registration.id);
    }
  }
  if (config.version === 1) delete config.directories;
  shelfConfig(config); // Validate generated exclusions before offering confirmation.
  return { canonical, changed };
}

async function commitRegistration(prepared, changedMessage, validate = async () => {}) {
  const config = { ...prepared.config };
  // Keep hand-authored optional fields and avoid normalizing every folder
  // when a single file changes. Only exclusions change on existing folders.
  if (prepared.guard.repository && config.directories) {
    const original = JSON.parse(prepared.baseline);
    const previous = new Map((original.directories || []).map(entry => [entry.id, entry]));
    config.directories = config.directories.map(entry => {
      const prior = previous.get(entry.id);
      if (!prior) return entry;
      return entry.exclude.length ? { ...prior, exclude: entry.exclude } : prior;
    });
    if (!original.directories && !config.directories.length) delete config.directories;
  }
  const serialized = `${JSON.stringify(config, null, 2)}\n`;
  if (Buffer.byteLength(serialized) > 2 * 1024 * 1024) throw new Error('Shelf exceeds the 2 MB limit.');
  // A cooperative lock serializes both apps; compare the original again before replacing the shelf.
  const { guard } = prepared;
  const locks = [];
  const readCurrent = () => guard.repository ? readManifest(prepared.shelfFile)
    : readFile(prepared.shelfFile, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  let created;
  const temporary = path.join(path.dirname(prepared.shelfFile), `.${path.basename(prepared.shelfFile)}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    await guard.validate();
    for (const file of [...new Set([guard.localFile, prepared.shelfFile])].sort()) locks.push(await acquireRegistrationLock(file));
    await guard.validate();
    const current = await readCurrent();
    if (current !== prepared.baseline) throw new Error(changedMessage);
    const output = await open(temporary, 'wx', 0o600);
    try {
      created = await output.stat({ bigint: true });
      await output.writeFile(serialized);
      await output.sync();
      created = await output.stat({ bigint: true });
    } finally { await output.close(); }
    await validate();
    await guard.validate();
    const latest = await readCurrent();
    if (latest !== prepared.baseline) throw new Error(changedMessage);
    // A writer can replace the temporary name while the final guards await.
    const check = lstatSync(temporary, { bigint: true });
    if (!check.isFile() || check.dev !== created.dev || check.ino !== created.ino || check.ctimeNs !== created.ctimeNs ||
        realpathSync(temporary) !== temporary) throw new Error(changedMessage);
    renameSync(temporary, prepared.shelfFile);
    created = undefined;
  } finally {
    if (created) {
      try {
        const check = lstatSync(temporary, { bigint: true });
        if (check.dev === created.dev && check.ino === created.ino && realpathSync(temporary) === temporary) await unlink(temporary);
      } catch { /* Never clean up a replacement. */ }
    }
    for (const lock of locks.reverse()) lock.release();
  }
}

/** The canonical path of a local file the shelf lists, or null. Folder discovery rules are applied
 * directly to local edits. For repository edits check effective membership across indexes. */
export async function findRegisteredFile({ shelfPath, base = path.dirname(shelfPath), roots, file }) {
  const { config, shelfFile } = await readRegistration(shelfPath, roots);
  const canonical = await realpath(file).catch(error => { if (unavailable(error)) return null; throw error; });
  if (!canonical || !roots.some(root => within(root, canonical))) return null;
  if (await listsFile(config, base, roots, canonical)) return canonical;
  // Skip unrelated edits cheaply. A matching repository edit must also be
  // visible in the combined catalog (another clone may claim its route).
  const trust = trustedRoots(config, shelfPath, roots, shelfFile);
  if (!repositoryFor(trust, canonical) || !regularDocument(canonical)) return null;
  const catalog = await expandCatalog(config, { shelfPath, base, roots, allowUnavailable: true });
  return catalog.artifacts.some(entry => entry?.manifestPath && !entry.missing &&
    path.resolve(base, entry.source) === canonical) ? canonical : null;
}

async function listsFile(config, base, roots, canonical) {
  const local = source => typeof source === 'string' && !(/^[a-z][a-z\d+.-]*:/i.test(source) && !path.isAbsolute(source)) && !source.startsWith('//');
  for (const entry of config.artifacts) {
    if (local(entry?.source) && regularDocument(entry.source) && await realpath(path.resolve(base, entry.source)).catch(() => null) === canonical) return canonical;
  }
  if (!regularDocument(canonical)) return null;
  for (const directory of config.directories) {
    const root = await realpath(path.resolve(base, directory.source)).catch(() => null);
    if (!root || !roots.some(allowed => within(allowed, root)) || !within(root, canonical)) continue;
    const relative = portable(path.relative(root, canonical));
    const depth = relative.split('/').length - 1;
    if (!relative || excludedPath(relative, directory.exclude) || !directory.recursive && depth > 0 || depth > 32) continue;
    const info = await stat(canonical);
    if (info.isFile() && info.size <= 8 * 1024 * 1024) return canonical;
  }
  return null;
}

function currentConfig(shelfPath, roots) {
  const canonical = realpathSync(shelfPath);
  if (!roots.some(root => within(root, canonical))) throw new Error('Shelf is outside the configured workspace.');
  const handle = openSync(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let config;
  try {
    const info = fstatSync(handle);
    if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error('Shelf is unavailable or exceeds 2 MB.');
    const source = readFileSync(handle, 'utf8');
    let parsed;
    try { parsed = JSON.parse(source); } catch { throw new Error('Shelf is not valid JSON.'); }
    config = shelfConfig(parsed);
  } finally { closeSync(handle); }
  return config;
}

/** Revalidate membership synchronously immediately before native editor reads/writes. */
export function assertRegisteredSource(shelfPath, artifact, roots) {
  let config = currentConfig(shelfPath, roots);
  if (artifact.manifestPath) {
    const file = artifact.manifestPath;
    const base = path.dirname(file);
    const trusted = trustedRoots(config, shelfPath, roots, realpathSync(shelfPath));
    const exact = trusted.attached.find(item => item.path === base);
    if (repositoryFor(trusted, artifact.sourcePath) !== base || path.basename(file) !== 'docshelf.json' ||
        exact && !matchesAttachment(lstatSync(base, { bigint: true }), exact.identity) ||
        realpathSync(file) !== file || !within(base, artifact.sourcePath) || realpathSync(artifact.sourcePath) !== artifact.sourcePath) {
      throw new Error('This repository source is no longer trusted.');
    }
    config = currentConfig(file, [base]);
    if (hasTrust(config)) throw new Error('Repository indexes cannot grant trust.');
    shelfPath = file;
  }
  const base = path.dirname(shelfPath);
  const matches = config.artifacts.filter(entry => typeof entry?.route === 'string' && entry.route.trim() === artifact.route);
  if (matches.length > 1) throw new Error(`Duplicate route: ${artifact.route}`);
  const [explicit] = matches;
  if (artifact.manifestPath && explicit) validateRepositoryEntry(explicit);
  if (typeof explicit?.source === 'string' && path.resolve(base, explicit.source.trim()) === artifact.sourcePath) return assertSnapshot(artifact);
  if (!artifact.directoryId || explicit) throw new Error('This source is no longer registered.');
  const directory = config.directories.find(entry => entry.id === artifact.directoryId);
  if (!directory) throw new Error('This folder is no longer registered.');
  if (artifact.manifestPath) repositoryPath(directory.source, true);
  const root = path.resolve(base, directory.source);
  const relative = portable(path.relative(root, artifact.sourcePath));
  if (!relative || !within(root, artifact.sourcePath) || excludedPath(relative, directory.exclude) || !directory.recursive && relative.includes('/') || realpathSync(root) !== artifact.discoveryRoot) throw new Error('This source is no longer included in its folder.');
  assertSnapshot(artifact);
}
