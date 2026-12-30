import { parseClaudeArtifactUrl } from './claude-artifacts.js';
import { documentExtensions, excludedPath } from './directories.js';

/** @type {Record<string, string>} */
export const ASSET_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

/** @param {string} value */
export function safeRelative(value) {
  return value.length > 0 && !/[\\\0?#%:]/.test(value) && !value.startsWith('/') &&
    value.split('/').every(part => part !== '' && part !== '.' && part !== '..' && !part.startsWith('.'));
}

/** Shared routes must also be safe as paths in the web build.
 * @param {string} route */
export function portableRoute(route) {
  return route.endsWith('.html') && route.split('/').every(segment => /^[a-z0-9][a-z0-9._-]*$/.test(segment));
}

/** Repository indexes cannot select parent paths, hidden trees, drive names or URLs.
 * @param {string} source @param {boolean} [folder] */
export function repositoryPath(source, folder = false) {
  const value = source.replace(/^\.\//, '');
  const relative = folder ? value.replace(/\/$/, '') : value;
  if (folder && (source === '.' || source === './')) return;
  if (!relative || /[\\:\0]/.test(relative) || relative.split('/').includes('') || excludedPath(relative)) {
    throw new Error(`Use a visible repository-relative path without traversal: ${source}`);
  }
  if (!folder && !documentExtensions.some(extension => relative.toLowerCase().endsWith('.' + extension))) {
    throw new Error('Repository documents must be Markdown or HTML.');
  }
}

/** Validate the portable subset before a repository can claim a route in either app.
 * @param {Record<string, unknown>} entry */
export function validateRepositoryEntry(entry) {
  if (!entry || typeof entry !== 'object') throw new Error('Expected a document registration.');
  for (const field of ['source', 'project', 'route', 'title', 'description']) {
    const value = entry[field];
    if (field === 'description' && value === undefined) continue;
    if (typeof value !== 'string' || value.length > 8192 || value.includes('\0') || (field !== 'description' && (!value.trim() || value !== value.trim()))) {
      throw new Error(`Invalid document ${field}.`);
    }
  }
  const { route, source, assets } = /** @type {{route: string, source: string, assets?: unknown}} */ (entry);
  if (!portableRoute(route) || route.length > 1024 || route.split('/').some(segment => segment.length > 255)) throw new Error(`Invalid repository route: ${route}`);
  const remote = parseClaudeArtifactUrl(source);
  if (!remote) repositoryPath(source);
  if (assets !== undefined && (remote || !Array.isArray(assets) || assets.length > 500 || assets.some(asset =>
    typeof asset !== 'string' || !safeRelative(asset) || !Object.hasOwn(ASSET_TYPES, asset.slice(asset.lastIndexOf('.')).toLowerCase())))) {
    throw new Error('Invalid repository asset list.');
  }
}
