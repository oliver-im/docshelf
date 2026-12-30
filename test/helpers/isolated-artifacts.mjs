import { cp, symlink } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { docShelfRoot } from '../../scripts/artifacts.mjs';
import { temporaryDirectory } from './temporary-directory.mjs';

export async function isolatedArtifacts(t) {
  // Copy the implementation into an isolated checkout so sync cannot touch the
  // developer's registrations, generated output, or running watcher.
  const fixture = await temporaryDirectory(t, path.join(docShelfRoot, '.docshelf-runtime'), 'mixed-shelf-');
  for (const entry of ['packages/local', 'scripts', 'src/lib', '.agents/skills/docshelf/assets', 'package.json']) {
    await cp(path.join(docShelfRoot, entry), path.join(fixture, entry), { recursive: true });
  }
  await symlink(path.join(docShelfRoot, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  const implementation = await import(pathToFileURL(path.join(fixture, 'scripts/artifacts.mjs')).href);
  return { fixture, implementation };
}
