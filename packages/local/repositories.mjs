// Only the device's local shelf grants trust. A repository cannot discover peers
// or grant access to another directory, even through a missing path or a link.
import { constants, lstatSync, opendirSync, realpathSync } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { attachmentIdentity, directoryIdentity, matchesAttachment } from './directory-identity.mjs';
import { homedir } from 'node:os';
import path from 'node:path';
import { excludedPath } from '@docshelf/core/directories';
import { repositoryPath, validateRepositoryEntry } from '@docshelf/core/repositories';
import { digest, expandShelf, MAX_DOCUMENTS, normalizedSource, portable, shelfConfig, within } from './expansion.mjs';

const MAX_CHILDREN = 512;
const MAX_REPOSITORIES = 64;
const MAX_BYTES = 2 * 1024 * 1024;
const missing = error => error.code === 'ENOENT' || error.code === 'ENOTDIR';
function label(file) {
  const repository = path.dirname(file);
  const parent = path.dirname(repository);
  return portable(path.join(path.basename(parent), path.basename(repository), 'docshelf.json'));
}

export function hasTrust(config) {
  return config.trustedRepositoryRoots !== undefined || config.trustedRepositories !== undefined;
}

export function trustedRoots(config, shelfPath, roots, localFile, candidate = undefined) {
  if (!hasTrust(config) && candidate === undefined) return { roots: [], attached: [] };
  if (!['shelf.local.json', 'artifacts.local.json'].includes(path.basename(shelfPath)) || path.basename(localFile) === 'docshelf.json') {
    throw new Error('Only a local shelf.local.json or artifacts.local.json can trust repositories.');
  }
  const { trustedRepositoryRoots: parents = [], trustedRepositories: attached = [] } = config;
  if (!Array.isArray(parents) || parents.length > 16 || !Array.isArray(attached) || attached.length > MAX_REPOSITORIES) {
    throw new Error('Use arrays of at most 16 trusted parents and 64 attached repositories.');
  }
  const selected = [];
  const check = value => {
    if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\n\r]/.test(value) || value.split(path.sep).includes('..')) throw new Error('Trusted repository roots must be absolute local paths without traversal.');
    const root = path.resolve(value);
    if (root === path.dirname(root) || within(root, homedir()) || !roots.some(allowed => within(allowed, root))) throw new Error('Choose a dedicated trusted folder inside the workspace, never your home directory or its parents.');
    if (selected.some(other => within(other, root) || within(root, other))) throw new Error('Trusted repository roots must not overlap.');
    selected.push(root);
    return root;
  };
  const approved = parents.map(check);
  for (const item of attached) {
    if (!item || check(item.path) !== item.path || typeof item.identity !== 'string' || !item.identity || excludedPath(path.basename(item.path))) {
      throw new Error('Attach a visible repository with its original directory identity.');
    }
  }
  return { roots: approved, attached, candidate: candidate === undefined ? undefined : check(candidate) };
}

export function repositoryFor({ roots, attached }, file) {
  const exact = attached.find(item => within(item.path, file));
  if (exact) return exact.path;
  const parent = roots.find(root => within(root, file));
  if (!parent) return;
  const name = path.relative(parent, file).split(path.sep)[0];
  return name && !excludedPath(name) ? path.join(parent, name) : null;
}

async function directDirectory(folder, bigint = true) {
  const info = await lstat(folder, { bigint });
  if (!info.isDirectory() || await realpath(folder) !== folder) throw new Error('Use a real directory without symbolic links.');
  return info;
}

const stamp = (directory, info) => [directoryIdentity(directory), info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');

/** A shallow inventory is also the watch baseline. Never enumerate an attached repository's siblings. */
export async function inventory({ roots, attached }) {
  const files = [];
  const warnings = [];
  const inspect = async (base, identity) => {
    const file = path.join(base, 'docshelf.json');
    try {
      const directory = await directDirectory(base);
      if (identity) {
        const current = identity.startsWith('volume:') ? await attachmentIdentity(base, directory) : directoryIdentity(directory);
        if (current !== identity) throw new Error('Cannot verify the attached directory. Check the folder and attach it again.');
      }
      const info = await lstat(file, { bigint: true });
      if (files.length >= MAX_REPOSITORIES) { warnings.push('At most 64 repository indexes are supported.'); return false; }
      files.push({ file, stamp: stamp(directory, info) });
    } catch (error) {
      if (!missing(error) || identity) warnings.push(`${label(file)}: ${missing(error) ? 'Attached index unavailable.' : error.message}`);
    }
  };
  for (const item of attached) await inspect(item.path, item.identity);
  for (const root of roots) {
    try {
      await directDirectory(root);
      const names = [];
      let count = 0;
      for await (const entry of await opendir(root)) {
        if (++count > MAX_CHILDREN) throw new Error(`Choose a smaller root (at most ${MAX_CHILDREN} entries).`);
        if (entry.isDirectory() && !excludedPath(entry.name)) names.push(entry.name);
      }
      for (const name of names.sort()) {
        if (await inspect(path.join(root, name)) === false) break;
      }
    } catch (error) { warnings.push(`Trusted folder ${path.basename(root)}: ${error.message}`); }
  }
  return { roots, attached, files, warnings, signature: digest(JSON.stringify([roots, attached, files, warnings])) };
}

/** Watch directory moves, new clones, and editor/Git renames, including across a
 * missing root. Poll metadata only. Ordinary document changes use the host watcher. */
export function watchRepositories(snapshot, changed) {
  if (!snapshot || !snapshot.roots.length && !snapshot.attached.length) return () => {};
  let stopped = false;
  let signature = snapshot.signature;
  let timer;
  const check = async () => {
    const next = await inventory(snapshot);
    if (stopped) return;
    if (signature !== next.signature) {
      signature = next.signature;
      changed();
    }
    timer = setTimeout(check, 2000);
  };
  timer = setTimeout(check, 2000);
  return () => { stopped = true; clearTimeout(timer); };
}

export async function readManifest(file, expected = undefined) {
  const base = path.dirname(file);
  const directory = await directDirectory(base);
  const info = await lstat(file, { bigint: true });
  const revision = stamp(directory, info);
  if (expected !== undefined && revision !== expected) throw new Error('Repository index changed during loading.');
  if (!info.isFile() || info.size > MAX_BYTES) throw new Error('Use a regular docshelf.json file of at most 2 MB without symlinks.');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await handle.stat({ bigint: true });
    if (!current.isFile() || stamp(directory, current) !== revision || await realpath(file) !== file) throw new Error('Repository index changed during loading.');
    const buffer = Buffer.alloc(Number(current.size) + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== Number(current.size) ||
        stamp(await directDirectory(base), await lstat(file, { bigint: true })) !== revision) throw new Error('Repository index changed during loading.');
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset));
  } finally { await handle.close(); }
}

// Check components in order. realpath alone cannot distinguish an absent
// document from a dangling link, and must not follow a symlink to a sibling.
export async function repositoryTarget(base, file, watchFiles = new Set()) {
  if (!within(base, file)) throw new Error('Source is outside its repository.');
  let current = base;
  let info = await directDirectory(base, false);
  for (const name of path.relative(base, file).split(path.sep).filter(Boolean)) {
    current = path.join(current, name);
    info = await lstat(current).catch(error => { if (missing(error)) return null; throw error; });
    if (!info) { watchFiles.add(current); return null; }
    if (info.isSymbolicLink() || await realpath(current) !== current) {
      watchFiles.add(current);
      throw new Error(`Symbolic links are not allowed: ${path.relative(base, current)}`);
    }
  }
  return info;
}

export async function sourceIdentity(base, source) {
  if (/^https?:/i.test(source)) return normalizedSource(source);
  const file = path.resolve(base, source);
  return realpath(file).catch(() => file);
}

async function repositoryIndex({ file, stamp }, watchFiles, warnings, budget) {
  const base = path.dirname(file);
  const baseline = await readManifest(file, stamp);
  let value;
  try { value = JSON.parse(baseline); } catch { throw new Error('Invalid JSON.'); }
  const config = shelfConfig(value);
  if (hasTrust(config)) throw new Error('Repository indexes cannot grant trust.');
  if (config.directories.length > budget.folders || config.artifacts.length > budget.documents) throw new Error('Combined shelf exceeds 100 watched folders or 2,000 documents.');

  const artifacts = [];
  const directories = [];
  let invalid = false;
  const warn = error => { invalid = true; warnings.push(`${label(file)}: ${error.message}`); };
  for (const entry of config.artifacts) {
    try {
      validateRepositoryEntry(entry);
      let missing = false;
      if (!/^https?:/i.test(entry.source)) {
        const target = path.resolve(base, entry.source);
        const info = await repositoryTarget(base, target, watchFiles);
        if (!info) missing = true;
        else if (!info.isFile() || info.size > 8 * 1024 * 1024) {
          watchFiles.add(target);
          throw new Error(`Expected a regular document of at most 8 MB: ${entry.source}`);
        }
        for (const asset of entry.assets || []) {
          const assetInfo = await repositoryTarget(base, path.resolve(path.dirname(target), asset), watchFiles);
          if (assetInfo && !assetInfo.isFile()) throw new Error(`Invalid asset: ${asset}`);
        }
      }
      artifacts.push({ ...entry, missing });
    } catch (error) { warn(error); }
  }
  for (const directory of config.directories) {
    try {
      repositoryPath(directory.source, true);
      const target = path.resolve(base, directory.source);
      const info = await repositoryTarget(base, target, watchFiles);
      if (info && !info.isDirectory()) { watchFiles.add(target); throw new Error(`Expected a folder: ${directory.source}`); }
      directories.push(directory);
    } catch (error) { warn(error); }
  }
  const expanded = await expandShelf({ ...config, artifacts, directories }, base, [base], { allowUnavailable: true, relativeOnly: true, retainConflicts: true });
  if (expanded.artifacts.length > budget.documents) throw new Error('Combined shelf exceeds 2,000 documents.');
  budget.documents -= expanded.artifacts.length;
  budget.folders -= directories.length;
  return { shelfFile: file, base, roots: [base], config, baseline, expanded, invalid, repository: true };
}

/** Keep owner-relative entries for mutation. Only the read projection uses the
 * host's base. Local registrations win. Conflicting clones cannot own a route. */
export async function expandCatalog(value, { shelfPath, base, roots, relativeOnly = false, allowUnavailable = false }) {
  const config = shelfConfig(value);
  const local = await expandShelf(config, base, roots, { relativeOnly, allowUnavailable });
  const indexes = [{ shelfFile: shelfPath, base, roots, config, expanded: local, repository: false }];
  const warnings = [...local.warnings];
  let selected = { roots: [], attached: [] };
  let trustError;
  try {
    if (hasTrust(config)) selected = trustedRoots(config, shelfPath, roots, await realpath(shelfPath));
  }
  catch (error) { trustError = error.message; warnings.push(trustError); }
  const snapshot = await inventory(selected);
  warnings.push(...snapshot.warnings);
  const watchFiles = new Set();
  const artifacts = [...local.artifacts];
  const directories = [...local.directories];
  if (snapshot.files.length) {
    const routes = new Set(artifacts.map(entry => entry?.route));
    const identities = new Set(await Promise.all(artifacts.map(entry => typeof entry?.source === 'string' && sourceIdentity(base, entry.source))));
    const folders = new Set(directories.map(entry => entry.canonicalPath || entry.sourcePath));
    const budget = { documents: MAX_DOCUMENTS - artifacts.length, folders: 100 - directories.length };
    for (const item of snapshot.files) {
      const { file } = item;
      let index;
      try { index = await repositoryIndex(item, watchFiles, warnings, budget); }
      catch (error) { warnings.push(`${label(file)}: ${error.message}`); continue; }
      indexes.push(index);
      for (const warning of index.expanded.warnings) warnings.push(`${label(file)}: ${warning}`);
      for (const directory of index.expanded.directories) {
        const root = directory.canonicalPath || directory.sourcePath;
        if (folders.has(root)) {
          warnings.push(`${label(file)}: duplicate folder ${directory.source}.`);
          index.invalid = true;
          continue;
        }
        folders.add(root);
        directories.push({ ...directory, source: portable(path.join(path.basename(index.base), directory.source)), manifestPath: file });
      }
    }
    // Never let a new clone change a route's owner just because its name
    // sorts earlier. Quarantine conflicting repository routes on both sides.
    const claims = new Map();
    const conflicts = new Set();
    for (const index of indexes.slice(1)) {
      for (const { route } of index.expanded.artifacts) {
        const owner = claims.get(route);
        if (owner && owner !== index) conflicts.add(route);
        claims.set(route, index);
      }
    }
    for (const [route, owner] of claims) {
      for (let i = route.indexOf('/'); i >= 0; i = route.indexOf('/', i + 1)) {
        const prefix = route.slice(0, i);
        if (claims.has(prefix) && claims.get(prefix) !== owner) {
          conflicts.add(prefix);
          conflicts.add(route);
        }
      }
    }
    for (const index of indexes.slice(1)) {
      const file = index.shelfFile;
      for (const entry of index.expanded.artifacts) {
        if (conflicts.has(entry.route)) {
          warnings.push(`${label(file)}: duplicate route ${entry.route} in multiple repositories. Hidden until resolved.`);
          index.invalid = true;
          continue;
        }
        const identity = await sourceIdentity(index.base, entry.source);
        const duplicate = identities.has(identity) ? 'source' : routeConflict(routes, entry.route) ? 'route' : '';
        if (duplicate) {
          warnings.push(`${label(file)}: duplicate ${duplicate} for ${entry.route}. Resolve the conflict in the indexes.`);
          index.invalid = true;
          continue;
        }
        identities.add(identity);
        routes.add(entry.route);
        const remote = /^https?:/i.test(entry.source);
        const source = remote ? entry.source : portable(path.relative(base, path.resolve(index.base, entry.source)));
        const missing = Boolean(entry.missing);
        if (missing) warnings.push(`${label(file)}: unavailable document ${entry.source}.`);
        artifacts.push({ ...entry, source, manifestPath: file, ...(!remote && { discoveryRoot: entry.discoveryRoot || index.base, missing }) });
      }
    }
  }
  return { artifacts, directories, warnings, indexes, snapshot, trustError, watchFiles: [...watchFiles] };
}

// A file cannot also be the parent directory of another route in a web build.
export function routeConflict(routes, route) {
  if (routes.has(route)) return true;
  for (const other of routes) if (other && (route.startsWith(other + '/') || other.startsWith(route + '/'))) return true;
  return false;
}

// A stale native tab must not save after a pull, a new conflicting clone,
// or revocation, even during the interval before the watcher refreshes.
const binding = Symbol.for('docshelf.repositorySnapshot');

export function bindSnapshot(artifact, snapshot, shelfPath, shelf) {
  if (artifact.manifestPath) Object.defineProperty(artifact, binding, { value: { snapshot, shelfPath, shelf } });
}

export function fileStamp(file) {
  const canonical = realpathSync(file);
  const info = lstatSync(canonical, { bigint: true });
  return [canonical, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

export function assertSnapshot(artifact, ownerOnly = false) {
  const lease = artifact[binding];
  if (!lease) return;
  const { snapshot, shelfPath, shelf } = lease;
  const changed = () => { throw new Error('The repository catalog changed. Reload the shelf before editing.'); };
  if (fileStamp(shelfPath) !== shelf) changed();
  const expected = new Map(snapshot.files.map(item => [item.file, item.stamp]));
  const check = base => {
    const file = path.join(base, 'docshelf.json');
    try {
      const folder = lstatSync(base, { bigint: true });
      if (!folder.isDirectory() || realpathSync(base) !== base) { if (expected.has(file)) changed(); return; }
      if (stamp(folder, lstatSync(file, { bigint: true })) !== expected.get(file)) changed();
    } catch (error) {
      if (expected.has(file) || !missing(error)) throw error;
    }
  };
  if (ownerOnly) return check(path.dirname(artifact.manifestPath));
  for (const { file } of snapshot.files) check(path.dirname(file));
  for (const item of snapshot.attached) {
    if (!expected.has(path.join(item.path, 'docshelf.json'))) {
      const info = lstatSync(item.path, { bigint: true, throwIfNoEntry: false });
      if (info && matchesAttachment(info, item.identity)) check(item.path);
    }
  }
  for (const root of snapshot.roots) {
    if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory() || realpathSync(root) !== root) continue;
    const dir = opendirSync(root);
    try {
      let count = 0;
      for (let child; (child = dir.readSync());) {
        if (++count > MAX_CHILDREN) changed();
        if (!child.isDirectory() || excludedPath(child.name)) continue;
        const base = path.join(root, child.name);
        if (!expected.has(path.join(base, 'docshelf.json'))) check(base);
      }
    } finally { dir.closeSync(); }
  }
}
