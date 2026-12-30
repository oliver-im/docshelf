export interface ShelfEntry {
  project: string;
  source: string;
  route: string;
  title: string;
  description?: string;
  /** Asset paths relative to this local document's directory. */
  assets?: string[];
}

export interface Shelf { version: 1 | 2; artifacts: ShelfEntry[]; trustedRepositoryRoots?: string[]; trustedRepositories?: { path: string; identity: string }[]; directories?: import('@docshelf/core/directories').DirectoryEntry[] }

export interface Artifact extends ShelfEntry {
  /** Omitted descriptions are normalized to an empty string. */
  description: string;
  id: string;
  kind: 'markdown' | 'html' | 'github' | 'claude';
  sourcePath?: string;
  canonicalPath?: string;
  missing?: boolean;
  rawUrl?: string;
  linkBaseUrl?: string;
  manifestPath?: string;
  discoveryRoot?: string;
  directoryId?: string;
}

export interface Catalog {
  artifacts: Artifact[];
  modifiedTimes: ReadonlyMap<string, number>;
  shelfPath: string;
  roots: string[];
  directories?: Array<import('@docshelf/core/directories').DirectoryEntry & { sourcePath: string; canonicalPath?: string }>;
  warnings?: string[];
  repositories?: Awaited<ReturnType<typeof import('../../../local/repositories.mjs').inventory>>;
  watchFiles?: string[];
}

export function artifactRoots(artifact: Artifact, roots: string[]): string[] { return artifact.discoveryRoot ? [artifact.discoveryRoot] : roots; }

export interface LineRange { start: number; end: number }

export interface Settings {
  shelfPath: string;
  workspaceRoot: string;
  runHtmlScripts: boolean;
  vaultId: string;
}

export const DEFAULT_SETTINGS: Settings = {
  shelfPath: 'shelf.local.json',
  workspaceRoot: '',
  runHtmlScripts: true,
  vaultId: '',
};

export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
export const MAX_REMOTE_BYTES = 2 * 1024 * 1024;
export const MAX_ASSET_BYTES = 16 * 1024 * 1024;

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
