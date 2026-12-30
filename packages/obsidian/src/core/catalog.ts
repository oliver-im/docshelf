import path from 'node:path';
import { homedir } from 'node:os';
import { realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { canonicalFileInfo, isMissingFile, readBoundedFile } from './files';
import { parseClaudeArtifactUrl } from '@docshelf/core/claude-artifacts';
import { parseGitHubMarkdownUrl } from '@docshelf/core/github-markdown';
import { distinctTitle } from '@docshelf/core/directories';
import { MAX_REMOTE_BYTES, type Artifact, type Catalog } from './types';
import { ASSET_TYPES, safeRelative } from '@docshelf/core/repositories';
export { ASSET_TYPES, safeRelative } from '@docshelf/core/repositories';
import { bindSnapshot, expandCatalog, fileStamp } from '../../../local/repositories.mjs';

/** Files are named by their filename, which is always present and matches the disk; a distinct inferred title is secondary. */
export function documentLabel(artifact: Pick<Artifact, 'kind' | 'source' | 'title'>): { name: string; title: string } {
  if (artifact.kind === 'claude') return { name: artifact.title, title: '' };
  const name = artifact.kind === 'github' ? parseGitHubMarkdownUrl(artifact.source)?.fileName || '' : artifact.source.split(/[\\/]/).pop() || '';
  return name ? { name, title: distinctTitle(artifact.title, name) } : { name: artifact.title, title: '' };
}

function required(value: unknown, field: string, index: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192 || value.includes('\0')) {
    throw new Error(`Artifact ${index + 1}: ${field} must be a nonempty string.`);
  }
  return value.trim();
}

function optionalDescription(value: unknown, index: number): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 8192 || value.includes('\0')) {
    throw new Error(`Artifact ${index + 1}: description must be a string of at most 8192 characters without NUL characters.`);
  }
  return value.trim();
}

interface CatalogOptions { allowUnavailableFiles?: boolean }

// Runtime catalogs retain unavailable registrations so healthy documents can
// still refresh and the watcher can detect recovery. Validation stays strict.
async function registeredFile(file: string, roots: string[], options: CatalogOptions, onMissing?: () => void) {
  try { return await canonicalFileInfo(file, roots); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (options.allowUnavailableFiles && ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(code || '')) { if (isMissingFile(error)) onMissing?.(); return undefined; }
    throw error;
  }
}

// Local sources must stay inside the shelf's directory or this workspace root,
// which defaults to the home directory.
export function workspaceDirectory(shelfDirectory: string, configuredRoot?: string): string {
  return configuredRoot ? path.resolve(shelfDirectory, configuredRoot) : homedir();
}

export async function loadCatalog(shelfPath: string, configuredRoot?: string, options: CatalogOptions = {}): Promise<Catalog> {
  const shelfDirectory = path.dirname(path.resolve(shelfPath));
  const roots = [...new Set(await Promise.all([realpath(shelfDirectory), realpath(workspaceDirectory(shelfDirectory, configuredRoot))]))];
  for (const root of roots) if (!(await stat(root)).isDirectory()) throw new Error('Workspace must be a directory.');
  // Never bind old approvals to a replacement shelf that arrived during the read.
  const shelfStamp = fileStamp((await canonicalFileInfo(shelfPath, roots)).path);
  const bytes = await readBoundedFile(shelfPath, roots, MAX_REMOTE_BYTES);
  if (fileStamp(shelfPath) !== shelfStamp) throw new Error('The shelf changed while loading. Reload the shelf.');
  let parsed: unknown;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Shelf is not valid JSON.'); }
  const expanded = await expandCatalog(parsed, { shelfPath, base: shelfDirectory, roots, allowUnavailable: options.allowUnavailableFiles });
  const routes = new Set<string>();
  const sources = new Set<string>();
  const artifacts: Artifact[] = [];
  const modifiedTimes = new Map<string, number>();
  for (const [index, value] of expanded.artifacts.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Artifact ${index + 1} must be an object.`);
    const input = value as Record<string, unknown>;
    const entry = {
      project: required(input.project, 'project', index), source: required(input.source, 'source', index),
      route: required(input.route, 'route', index), title: required(input.title, 'title', index),
      description: optionalDescription(input.description, index),
      ...(typeof input.manifestPath === 'string' ? { manifestPath: input.manifestPath } : {}),
    };
    if (!safeRelative(entry.route) || !/\.html$/i.test(entry.route)) throw new Error(`Artifact ${index + 1}: route must be a relative .html path without traversal.`);
    if (routes.has(entry.route)) throw new Error(`Duplicate route: ${entry.route}`);
    routes.add(entry.route);
    // A moved clone or reassigned route must not inherit another report's read capability.
    const key = entry.manifestPath ? JSON.stringify([entry.route, entry.manifestPath, entry.source]) : entry.route;
    const id = createHash('sha256').update(key).digest('hex').slice(0, 24);
    const claude = parseClaudeArtifactUrl(entry.source);
    const github = parseGitHubMarkdownUrl(entry.source);
    let artifact: Artifact;
    if (claude) {
      artifact = { ...entry, id, source: claude.publicUrl, kind: 'claude' };
    } else if (github) {
      artifact = { ...entry, id, source: github.sourceUrl, kind: 'github', rawUrl: github.rawUrl, linkBaseUrl: github.linkBaseUrl };
    } else {
      if ((!path.isAbsolute(entry.source) && /^[a-z][a-z\d+.-]*:/i.test(entry.source)) || /^https?:/i.test(entry.source) || entry.source.startsWith('//') || entry.source.startsWith('\\\\')) {
        throw new Error(`Artifact ${index + 1}: only public GitHub Markdown and published Claude Artifact URLs are accepted.`);
      }
      const extension = path.extname(entry.source).toLowerCase();
      if (!['.md', '.markdown', '.html', '.htm'].includes(extension)) throw new Error(`Artifact ${index + 1}: source must be Markdown or HTML.`);
      const sourcePath = path.resolve(shelfDirectory, entry.source);
      const discoveryRoot = typeof input.discoveryRoot === 'string' ? input.discoveryRoot : undefined;
      const directoryId = typeof input.directoryId === 'string' ? input.directoryId : undefined;
      let missing = false;
      const file = await registeredFile(sourcePath, discoveryRoot ? [discoveryRoot] : roots, entry.manifestPath ? { allowUnavailableFiles: true } : options, () => { missing = true; });
      if (file) modifiedTimes.set(entry.route, file.info.mtimeMs);
      artifact = { ...entry, id, sourcePath, canonicalPath: file?.path, ...(missing ? { missing: true } : {}), kind: ['.md', '.markdown'].includes(extension) ? 'markdown' : 'html', ...(discoveryRoot ? { discoveryRoot, directoryId } : {}) };
    }
    const identity = sourceIdentity(artifact);
    if (sources.has(identity)) throw new Error(`Duplicate source: ${entry.source}`);
    sources.add(identity);
    if (input.assets !== undefined) {
      if (!artifact.sourcePath || !Array.isArray(input.assets) || input.assets.length > 500) throw new Error(`Artifact ${index + 1}: assets require a local source and an array of at most 500 paths.`);
      const assets = new Set<string>();
      const values: unknown[] = input.assets;
      for (const value of values) {
        if (typeof value !== 'string' || !safeRelative(value) || !ASSET_TYPES[path.extname(value).toLowerCase()]) throw new Error(`Artifact ${index + 1}: invalid asset path.`);
        await registeredFile(path.resolve(path.dirname(artifact.sourcePath), value), artifact.discoveryRoot ? [artifact.discoveryRoot] : roots, entry.manifestPath ? { allowUnavailableFiles: true } : options);
        assets.add(value);
      }
      artifact.assets = [...assets];
    }
    bindSnapshot(artifact, expanded.snapshot, shelfPath, shelfStamp);
    artifacts.push(artifact);
  }
  return { shelfPath: path.resolve(shelfPath), roots, artifacts, modifiedTimes, directories: expanded.directories, warnings: expanded.warnings, repositories: expanded.snapshot, watchFiles: expanded.watchFiles };
}

/** The document a registration points to, unchanged by its route or by an equivalent spelling of its source. */
export function sourceIdentity(artifact: Artifact): string {
  if (artifact.kind === 'claude') return artifact.source;
  if (artifact.kind === 'github') return artifact.rawUrl!;
  return artifact.canonicalPath || artifact.sourcePath!;
}

export function findSource(catalog: Catalog, source: string): Artifact | undefined {
  return catalog.artifacts.find(artifact => artifact.sourcePath === source || artifact.canonicalPath === source || artifact.source === source);
}
