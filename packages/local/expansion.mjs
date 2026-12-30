// Shared Node filesystem code. Keep host APIs out of this module and all filesystem code out of core.
import path from 'node:path';
import { constants } from 'node:fs';
import { open, realpath, stat, lstat, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parseDirectories, excludedPath, documentExtensions, documentTitle } from '@docshelf/core/directories';
import { parseClaudeArtifactUrl } from '@docshelf/core/claude-artifacts';
import { parseGitHubMarkdownUrl } from '@docshelf/core/github-markdown';

export const MAX_DOCUMENTS = 2000;
const MAX_ENTRIES = 20000;
export const digest = value => createHash('sha256').update(value).digest('hex');
export const within = (root, file) => { const relative = path.relative(root, file); return relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); };
export const portable = (/** @type {string} */ value) => value.split(path.sep).join('/');
export const unavailable = error => ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error?.code);
const scanLimit = message => Object.assign(new Error(message), { code: 'SCAN_LIMIT' });
export const regularDocument = file => documentExtensions.includes(path.extname(file).slice(1).toLowerCase());
export const slug = value => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 55) || 'document';
export const normalizedSource = source => parseClaudeArtifactUrl(source)?.publicUrl || parseGitHubMarkdownUrl(source)?.sourceUrl || source;

export function shelfConfig(value) {
  if (!value || ![1, 2].includes(value.version) || !Array.isArray(value.artifacts)) throw new Error('Shelf must contain version 1 or 2 and an artifacts array.');
  if (value.version === 1 && value.directories !== undefined && (!Array.isArray(value.directories) || value.directories.length > 0)) throw new Error('Folder registrations require shelf version 2.');
  if (value.artifacts.length > MAX_DOCUMENTS) throw new Error('A shelf supports at most 2,000 documents.');
  return { ...value, directories: parseDirectories(value.directories) };
}

/** Names the path, its target when a symlink moved it, and where it may be. */
export function outsideWorkspace(file, canonical, roots) {
  const shown = path.resolve(file) === canonical ? canonical : `${file} (${canonical})`;
  return new Error(`${shown} is outside the workspace: ${roots.join(', ')}.`);
}

export async function checkedPath(file, roots) {
  const canonical = await realpath(file);
  if (!roots.some(root => within(root, canonical))) throw outsideWorkspace(file, canonical, roots);
  return canonical;
}

export async function titleFor(file, roots) {
  const canonical = await checkedPath(file, roots);
  const handle = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    const current = await stat(await checkedPath(file, roots));
    if (!info.isFile() || info.dev !== current.dev || info.ino !== current.ino) throw new Error('Document changed while it was being read.');
    if (info.size > 8 * 1024 * 1024) throw Object.assign(new Error('Document exceeds 8 MB.'), { code: 'DOC_TOO_LARGE' });
    const buffer = Buffer.alloc(Math.min(info.size, 65536));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return documentTitle(buffer.subarray(0, bytesRead).toString('utf8'), path.basename(file));
  } finally { await handle.close(); }
}

/** Expand only explicitly selected folders. Missing folders remain watchable.
 * @returns {Promise<{ artifacts: unknown[], directories: (import('../core/src/directories.js').DirectoryEntry & { sourcePath: string, canonicalPath: string | undefined })[], warnings: string[] }>} */
export async function expandShelf(value, base, roots, { allowUnavailable = false, relativeOnly = false, retainConflicts = false } = {}) {
  const config = shelfConfig(value);
  const artifacts = config.artifacts.map(entry => {
    if (!entry || typeof entry !== 'object') return entry;
    const { discoveryRoot, directoryId, manifestPath, ...registration } = entry;
    return registration;
  });
  const identities = new Set();
  for (const entry of artifacts) if (typeof entry?.source === 'string' && !/^https?:/i.test(entry.source)) {
    const source = path.resolve(base, entry.source);
    identities.add(await realpath(source).catch(() => source));
  }
  const directories = [];
  const warnings = [];
  const routes = new Set(artifacts.map(entry => entry?.route));
  for (const directory of config.directories) {
    if (/^[a-z][a-z\d+.-]*:/i.test(directory.source) && !path.isAbsolute(directory.source) || directory.source.startsWith('//') || directory.source.startsWith('\\\\') || relativeOnly && path.isAbsolute(directory.source)) throw new Error('Folder sources must be local paths; shared shelves require relative paths.');
    const sourcePath = path.resolve(base, directory.source);
    const watch = { ...directory, sourcePath, canonicalPath: undefined };
    directories.push(watch);
    let canonicalRoot;
    try {
      // A broken symlink is unavailable too, but existing ancestors must stay contained.
      let ancestor = sourcePath;
      while (!(await lstat(ancestor).catch(error => { if (unavailable(error)) return null; throw error; }))) {
        const parent = path.dirname(ancestor);
        if (parent === ancestor) break;
        ancestor = parent;
      }
      await checkedPath(ancestor, roots);
      canonicalRoot = await checkedPath(sourcePath, roots);
      if (!(await stat(canonicalRoot)).isDirectory()) throw new Error('Registered folder is not a directory.');
      watch.canonicalPath = canonicalRoot;
    } catch (error) {
      if (!allowUnavailable || !unavailable(error)) throw error;
      warnings.push(`${directory.project}: folder unavailable: ${directory.source}`);
      continue;
    }
  }
  // Canonical depth makes the most specific folder win, including symlink aliases.
  const depthOf = directory => (directory.canonicalPath || directory.sourcePath).split(path.sep).length;
  directories.sort((a, b) => depthOf(b) - depthOf(a) || a.id.localeCompare(b.id));
  for (const directory of directories) {
    const { sourcePath, canonicalPath: canonicalRoot } = directory;
    if (!canonicalRoot) continue;
    const start = artifacts.length;
    const addedIdentities = [];
    let scanned = 0;
    const walk = async (folder, depth = 0) => {
      if (depth > 32) throw scanLimit('Folder nesting exceeds the 32-level limit.');
      let entries;
      try {
        const canonical = await checkedPath(folder, [canonicalRoot]);
        entries = await readdir(canonical, { withFileTypes: true });
      } catch (error) {
        if (!allowUnavailable || !unavailable(error)) throw error;
        warnings.push(`${directory.project}: folder unavailable: ${portable(path.relative(base, folder))}`);
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (++scanned > MAX_ENTRIES) throw scanLimit('Folder scan exceeds 20,000 entries. Select a smaller folder or add exclusions.');
        const file = path.join(folder, entry.name);
        const relative = portable(path.relative(sourcePath, file));
        if (excludedPath(relative, directory.exclude) || entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) { if (directory.recursive) await walk(file, depth + 1); continue; }
        if (!entry.isFile() || !regularDocument(file)) continue;
        try {
          const target = await checkedPath(file, [canonicalRoot]);
          if (identities.has(target)) continue;
          if (artifacts.length >= MAX_DOCUMENTS) throw scanLimit('A shelf supports at most 2,000 documents. Select a smaller folder or add exclusions.');
          const title = await titleFor(file, [canonicalRoot]);
          const route = `folders/${directory.id}/${slug(relative)}-${digest(relative).slice(0, 16)}.html`;
          if (!retainConflicts && routes.has(route)) throw new Error(`Duplicate generated route: ${route}`);
          routes.add(route); identities.add(target); addedIdentities.push(target);
          artifacts.push({ project: directory.project, source: portable(path.relative(base, file)), route, title, description: '', discoveryRoot: canonicalRoot, directoryId: directory.id });
        } catch (error) {
          if (allowUnavailable && error.code === 'DOC_TOO_LARGE') { warnings.push(`${directory.project}: document exceeds 8 MB: ${relative}`); continue; }
          if (!allowUnavailable || !unavailable(error)) throw error;
          warnings.push(`${directory.project}: document unavailable: ${relative}`);
        }
      }
    };
    try { await walk(sourcePath); }
    catch (error) {
      if (!allowUnavailable || error.code !== 'SCAN_LIMIT') throw error;
      for (const entry of artifacts.splice(start)) routes.delete(entry.route);
      for (const identity of addedIdentities) identities.delete(identity);
      warnings.push(`${directory.project}: folder skipped: ${directory.source}. ${error.message}`);
    }
  }
  return { artifacts, directories, warnings };
}
