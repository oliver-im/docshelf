import type { FolderSegment } from '@docshelf/core/directories';
import { documentLabel } from './catalog';
import type { Artifact, Catalog } from './types';

export function compareDocumentNames(a: Artifact, b: Artifact): number {
  return documentLabel(a).name.localeCompare(documentLabel(b).name) || a.route.localeCompare(b.route);
}

/** Order document siblings only. The tree keeps the order of its folder rows. */
export function modifiedDocumentOrder({ artifacts, modifiedTimes }: Catalog, folders: ReadonlyMap<string, FolderSegment[]>): Map<string, Artifact[]> {
  const projects = new Map<string, Map<string, Artifact[]>>();
  for (const artifact of artifacts) {
    let groups = projects.get(artifact.project);
    if (!groups) projects.set(artifact.project, groups = new Map<string, Artifact[]>());
    const parent = folders.get(artifact.route)?.at(-1)?.key || '';
    let siblings = groups.get(parent);
    if (!siblings) groups.set(parent, siblings = []);
    siblings.push(artifact);
  }
  const compare = (a: Artifact, b: Artifact) => {
    const aTime = modifiedTimes.get(a.route);
    const bTime = modifiedTimes.get(b.route);
    if (aTime !== bTime) {
      if (aTime === undefined) return 1;
      if (bTime === undefined) return -1;
      return bTime - aTime;
    }
    return compareDocumentNames(a, b);
  };
  return new Map([...projects].map(([project, groups]) => [
    project, [...groups.values()].flatMap(siblings => siblings.sort(compare)),
  ]));
}
