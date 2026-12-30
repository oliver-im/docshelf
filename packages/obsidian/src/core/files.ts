import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync, statSync } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { outsideWorkspace } from '../../../local/shelf.mjs';

export function within(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export async function canonicalFileInfo(file: string, roots: string[]) {
  const resolved = await realpath(file);
  if (!roots.some(root => within(root, resolved))) throw outsideWorkspace(file, resolved, roots);
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error('Source is not a regular file.');
  return { path: resolved, info };
}

export async function canonicalFile(file: string, roots: string[], direct = false): Promise<string> {
  const canonical = (await canonicalFileInfo(file, roots)).path;
  if (direct && canonical !== file) throw new Error('A repository source was replaced by a link.');
  return canonical;
}

/** Open a checked target and read a bounded snapshot. Never open sources for writing. */
export async function readBoundedFile(file: string, roots: string[], limit: number, direct = false): Promise<Buffer> {
  const resolved = await canonicalFile(file, roots, direct);
  const handle = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened = await handle.stat();
    const currentPath = await canonicalFile(file, roots, direct);
    const current = await stat(currentPath);
    if (currentPath !== resolved || opened.dev !== current.dev || opened.ino !== current.ino) {
      throw new Error('Source changed while opening it. Try again.');
    }
    if (!opened.isFile() || opened.size > limit) throw new Error(`File exceeds the ${limit / 1024 / 1024} MB limit.`);
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const buffer = Buffer.alloc(Math.min(64 * 1024, limit + 1 - total));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > limit) throw new Error(`File exceeds the ${limit / 1024 / 1024} MB limit.`);
      chunks.push(buffer.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total);
  } finally {
    await handle.close();
  }
}

/** Missing sources are a normal watcher event, unlike permission or containment failures. */
export function isMissingFile(error: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException)?.code || '');
}

export interface CreatedFile { path: string; dev: number; ino: number }

/** Exclusive creation; no event-loop yield between the containment check and opening.
 * Node's portable pathname API is not an atomic openat operation. Verify the
 * original directory and opened inode, and never register an observed swap. */
export async function createBlankFile(file: string, roots: string[]): Promise<CreatedFile> {
  if (!['.md', '.markdown', '.html', '.htm'].includes(path.extname(file).toLowerCase())) throw new Error('Choose a Markdown or HTML filename.');
  const parent = realpathSync(path.dirname(file));
  if (!roots.some(root => within(root, parent))) throw outsideWorkspace(file, parent, roots);
  const before = statSync(parent);
  const target = path.join(parent, path.basename(file));
  const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0));
  try {
    const opened = fstatSync(fd);
    const after = statSync(parent);
    const current = lstatSync(target);
    if (realpathSync(path.dirname(file)) !== parent || realpathSync(parent) !== parent
      || before.dev !== after.dev || before.ino !== after.ino || !current.isFile()
      || opened.dev !== current.dev || opened.ino !== current.ino) throw new Error('The selected location changed during creation; an empty file may remain. No registration was added.');
    return { path: target, dev: opened.dev, ino: opened.ino };
  } finally { closeSync(fd); }
}

/** Never trash a symlink target, a newly replaced file, or a changed document. */
export async function trashCandidate(file: string, roots: string[]): Promise<{ file: string; revision: string }> {
  const canonical = await canonicalFile(file, roots);
  const direct = await lstat(file, { bigint: true });
  const current = await lstat(canonical, { bigint: true });
  if (!direct.isFile() || !current.isFile() || direct.dev !== current.dev || direct.ino !== current.ino) throw new Error('The source is not an ordinary local file.');
  return { file: canonical, revision: [current.dev, current.ino, current.size, current.mtimeNs, current.ctimeNs].join(':') };
}
