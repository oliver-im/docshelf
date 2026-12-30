import path from 'node:path';
import { readFile, lstat, stat } from 'node:fs/promises';
import { repositoryPath } from '@docshelf/core/repositories';
import { excludedPath } from '@docshelf/core/directories';
import { checkedPath, digest, portable, shelfConfig, within } from './expansion.mjs';
import { expandCatalog, inventory, repositoryFor, repositoryTarget, routeConflict, sourceIdentity } from './repositories.mjs';

export async function readRegistration(shelfPath, roots) {
  const canonicalShelf = await checkedPath(path.dirname(shelfPath), roots);
  const requestedFile = path.join(canonicalShelf, path.basename(shelfPath));
  const shelfFile = await checkedPath(requestedFile, roots).catch(error => { if (error.code === 'ENOENT') return requestedFile; throw error; });
  const info = await lstat(shelfFile).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (info && (!info.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 * 1024)) throw new Error('Shelf must be a regular JSON file no larger than 2 MB.');
  const baseline = info ? await readFile(shelfFile, 'utf8') : null;
  const config = shelfConfig(baseline === null ? { version: 1, artifacts: [] } : JSON.parse(baseline));
  return { shelfFile, baseline, config };
}

const multiple = () => new Error('This action affects multiple indexes. Make separate changes or resolve overlapping registrations first.');
const rootOf = directory => directory.canonicalPath || directory.sourcePath;

export async function openRegistrations({ shelfPath, roots, base = path.dirname(shelfPath), relativeOnly = false }) {
  const local = await readRegistration(shelfPath, roots);
  const catalog = await expandCatalog(local.config, { shelfPath, base, roots, relativeOnly, allowUnavailable: true });
  if (catalog.trustError) throw new Error(catalog.trustError);
  if (catalog.snapshot.files.some(item => item.file === local.shelfFile)) throw new Error('The local shelf cannot also be a repository index.');
  Object.assign(catalog.indexes[0], local);
  // Bind delayed previews to the actual destination, local permission, and peer
  // indexes too. Git is not a cooperative writer, so check again before rename.
  const signature = digest(JSON.stringify([local.shelfFile, local.baseline, catalog.snapshot.signature]));
  const validate = async () => {
    const current = await readRegistration(shelfPath, roots);
    if (current.shelfFile !== local.shelfFile || current.baseline !== local.baseline ||
        (await inventory(catalog.snapshot)).signature !== catalog.snapshot.signature) {
      throw new Error('The shelf changed. Check the repository indexes and try again.');
    }
  };
  return { ...catalog, local, signature, validate };
}

export function selectOwner(catalog, matches) {
  if (matches.length > 1) throw multiple();
  const index = matches[0] || catalog.indexes[0];
  if (index.invalid) throw new Error('Resolve errors or conflicts in this repository index before changing it.');
  const { baseline, config } = index;
  const expanded = /** @type {Awaited<ReturnType<import('./expansion.mjs').expandShelf>>} */ (index.expanded);
  const shelfFile = /** @type {string} */ (index.shelfFile);
  const repository = Boolean(index.repository);
  const guard = {
    localFile: catalog.local.shelfFile,
    validate: catalog.validate,
    repository,
    destination: repository ? portable(path.relative(path.dirname(catalog.local.shelfFile), shelfFile)) : undefined,
  };
  const roots = /** @type {string[]} */ (index.roots);
  return { base: index.base, roots, repository, shelfFile, config, expanded, write: { baseline, shelfFile, config, guard }, revisionBase: [shelfFile, baseline, catalog.signature] };
}

export function projectIndexes(catalog, name) {
  return catalog.indexes.filter(({ expanded }) =>
    expanded.artifacts.some(entry => entry?.project?.trim() === name) || expanded.directories.some(entry => entry.project === name));
}

/** Resolve the selected paths before creating anything. Never fall back to a
 * local write when a trusted child has a missing, broken or ambiguous index. */
export async function additionOwner(catalog, sources, project, creating = false) {
  const [local] = catalog.indexes;
  const owners = new Set();
  const selected = [];
  for (const input of sources) {
    if (/^[a-z][a-z\d+.-]*:/i.test(input) && !path.isAbsolute(input) || input.startsWith('//') || input.startsWith('\\\\')) throw new Error('Enter a local file or folder path.');
    const sourcePath = path.resolve(local.base, input.trim());
    const canonical = creating ? path.join(await checkedPath(path.dirname(sourcePath), local.roots), path.basename(sourcePath)) : await checkedPath(sourcePath, local.roots);
    const stats = creating ? undefined : await stat(canonical);
    const repo = repositoryFor(catalog.snapshot, sourcePath);
    const target = repositoryFor(catalog.snapshot, canonical);
    if (stats?.isDirectory() && (catalog.snapshot.roots.some(root => within(canonical, root)) || catalog.snapshot.attached.some(item => item.path !== canonical && within(canonical, item.path)))) throw multiple();
    let owner = local;
    if (repo !== undefined || target !== undefined) {
      owner = catalog.indexes.find(index => index.repository && index.base === repo);
      if (!owner || sourcePath !== canonical) throw new Error('Choose a direct path inside a trusted repository with a valid docshelf.json.');
      repositoryPath(portable(path.relative(owner.base, sourcePath)) || '.', stats?.isDirectory());
      await repositoryTarget(owner.base, sourcePath);
    }
    owners.add(owner);
    selected.push({ sourcePath, canonical, stats });
  }
  const owner = selectOwner(catalog, [...owners]);
  const projects = projectIndexes(catalog, project);
  if (!owner.repository && project && projects.length && !projects.includes(local)) {
    throw new Error('This project belongs to a repository. Select paths in that repository or use a new local project name.');
  }
  const files = selected.filter(item => !item.stats?.isDirectory()).map(item => item.canonical);
  const folders = selected.filter(item => item.stats?.isDirectory()).map(item => item.canonical);
  await checkOverlap(catalog, owner, files, folders);
  return { owner, selected };
}

export async function prepareCreation(options, file) {
  const catalog = await openRegistrations(options);
  const { owner, selected } = await additionOwner(catalog, [file], options.project, true);
  const validate = async () => {
    await catalog.validate();
    if (owner.repository) await repositoryTarget(owner.base, selected[0].sourcePath);
  };
  return { shelfFile: owner.shelfFile, roots: owner.roots, destination: owner.write.guard.destination, validate };
}

// An exclusion in one index cannot keep a document out of another index.
// Reject before the first write, including when a duplicate was hidden on read.
async function checkOverlap(catalog, owner, files, folders) {
  for (const peer of catalog.indexes) {
    if (peer.shelfFile === owner.shelfFile) continue;
    for (const directory of peer.expanded.directories) {
      const root = rootOf(directory);
      if (folders.some(folder => within(root, folder) || within(folder, root))) throw multiple();
      for (const file of files) {
        if (!path.isAbsolute(file) || !within(root, file)) continue;
        const relative = portable(path.relative(root, file));
        if ((directory.recursive || !relative.includes('/')) && !excludedPath(relative, directory.exclude)) throw multiple();
      }
    }
    const affected = new Set(files);
    for (const entry of peer.expanded.artifacts) {
      const identity = await sourceIdentity(peer.base, entry.source);
      if (affected.has(identity) || folders.some(folder => path.isAbsolute(identity) && within(folder, identity))) throw multiple();
    }
  }
}

export async function checkChanges(catalog, owner, documents, folders = [], addition = false) {
  if (!catalog.snapshot.roots.length && !catalog.snapshot.attached.length) return;
  const files = await Promise.all(documents.map(entry => sourceIdentity(owner.base, entry.source)));
  await checkOverlap(catalog, owner, files, folders);
  const peers = catalog.indexes.filter(index => index.shelfFile !== owner.shelfFile);
  const routes = new Set(peers.flatMap(index => index.expanded.artifacts.map(entry => entry.route)));
  if (documents.some(entry => routeConflict(routes, entry.route))) throw new Error('A document route conflicts with another index. Resolve the conflict first.');
  if (addition && (catalog.artifacts.length + addition.documents > 2000 || catalog.directories.length + addition.folders > 100)) {
    throw new Error('Combined shelf exceeds 100 watched folders or 2,000 documents.');
  }
}
