import { addIcon, FileSystemAdapter, Notice, Plugin, removeIcon, type WorkspaceLeaf } from 'obsidian';
import { watch, type FSWatcher } from 'chokidar';
import { stat, lstat, realpath } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { loadCatalog, findSource, sourceIdentity, workspaceDirectory } from './core/catalog';
import { canonicalFile, createBlankFile, isMissingFile, readBoundedFile, trashCandidate, within, type CreatedFile } from './core/files';
import { DocumentServer } from './core/server';
import { ShelfSearch } from './core/search';
import { fetchGitHubMarkdown } from './core/remote';
import { parseProtocol } from './core/protocol';
import { DEFAULT_SETTINGS, MAX_DOCUMENT_BYTES, artifactRoots, message, type Artifact, type Catalog, type LineRange, type Settings } from './core/types';
import { DocumentView, DOCUMENT_VIEW } from './ui/document';
import { ShelfView, SHELF_VIEW, SearchModal } from './ui/shelf';
import { ConfigureModal, ShelfSettingsTab } from './ui/settings';
import { DOCSHELF_ICON, DOCSHELF_ICON_SVG } from './ui/icon';
import { NativeMarkdownView, NATIVE_MARKDOWN_VIEW, nativeMarkdownExtension } from './ui/native-markdown';
import { RecoveryStore } from './core/editing';
import { IndexSources } from './core/index-sources';
import { MAX_SEARCH_CHARACTERS, type SearchContent } from './core/search-text';
import { assertSnapshot, watchRepositories } from '../../local/repositories.mjs';
import { prepareCreation } from '../../local/ownership.mjs';
import { watchScope } from '../../local/watch-scope.mjs';
import { AddModal, ProjectPicker, confirmRepository, pickBlankFile, pickRepositoryRoot, pickSources, suggestProject } from './ui/add';
import { prepareTrust, trustRepositoryRoot, prepareAddition, commitAddition, prepareRemoval, removeFromShelf, prepareProjectRemoval, removeProjectFromShelf, prepareFolderRemoval, removeFolderFromShelf, documentLayout } from '../../local/shelf.mjs';
import { documentTree, type DocumentTreeNode, type FolderSegment } from '@docshelf/core/directories';
import { unreadSources } from '@docshelf/core/read-state';
import { readPins, setPin, pinStorageKey, pinnedIdentities, folderPinIdentity, type PinKind, type PinState } from '@docshelf/core/pins';
import { ShelfReadState } from './core/read-state';
import { eventLogPath } from '../../local/events.mjs';
import { RemoveModal, type RemovalTarget } from './ui/remove';
import { shell } from 'electron';

export default class DocShelfPlugin extends Plugin {
  settings: Settings = { ...DEFAULT_SETTINGS };
  catalog: Catalog | null = null;
  search = new ShelfSearch();
  server = new DocumentServer();
  ready: Promise<void> = Promise.resolve();
  error = '';
  loading = false;
  /** The shelf file does not exist yet. Adding creates it. */
  shelfMissing = false;
  recovery!: RecoveryStore;
  htmlRecovery!: RecoveryStore;
  private watcher: FSWatcher | null = null;
  private eventWatcher: FSWatcher | null = null;
  private eventLog = '';
  private stopRepositories: () => void = () => {};
  private repositorySignature = '';
  private watchSignature = '';
  private knownWatchTargets = new Map<string, string>();
  private knownWatchShelf = '';
  private listeners = new Set<() => void>();
  private timer: number | null = null;
  private disposed = false;
  private pickingSources = false;
  private projectPicker: ProjectPicker | null = null;
  private removeModal: RemoveModal | null = null;
  private refreshPending: Promise<void> | null = null;
  private refreshRequested = false;
  private indexSources = new IndexSources();
  private remoteCache = new Map<string, string>();
  private remoteRequests = new Map<string, Promise<string>>();
  private abort = new AbortController();
  private revisions = new Map<string, string>();
  /** Opened documents, and those on the shelf when tracking began, kept per device and shelf rather than in the shared shelf file. */
  private readState: ShelfReadState | null = null;
  pinnedSources: string[] = [];
  pinnedFolders: string[] = [];
  pinnedProjects: string[] = [];
  private pinsKey = '';
  private readStatusError = '';
  private unread = new Set<string>();
  /** Sources on the shelf before an addition in progress; the documents it adds are already known to the reader. */
  private additionBaseline: Set<string> | null = null;
  private announcementsPending: Promise<void> | null = null;
  private announcementsRequested = false;

  async onload(): Promise<void> {
    addIcon(DOCSHELF_ICON, DOCSHELF_ICON_SVG);
    this.register(() => removeIcon(DOCSHELF_ICON));
    const saved: unknown = await this.loadData();
    const data = saved && typeof saved === 'object' ? saved as Record<string, unknown> : {};
    this.recovery = new RecoveryStore(path.join(this.basePath(), this.manifest.dir!, 'recovery'));
    this.htmlRecovery = new RecoveryStore(path.join(this.recovery.directory, 'html'));
    this.settings = {
      shelfPath: typeof data?.shelfPath === 'string' ? data.shelfPath : DEFAULT_SETTINGS.shelfPath,
      workspaceRoot: typeof data?.workspaceRoot === 'string' ? data.workspaceRoot : '',
      runHtmlScripts: typeof data?.runHtmlScripts === 'boolean' ? data.runHtmlScripts : true,
      vaultId: typeof data?.vaultId === 'string' ? data.vaultId : '',
    };
    this.registerDomEvent(window, 'storage', event => {
      if (event.storageArea === window.localStorage && event.key === this.readState?.key) void this.readAnnouncements();
      if (event.storageArea === window.localStorage && (event.key === null || (['document', 'folder', 'project'] as PinKind[]).some(kind => event.key === pinStorageKey(this.pinsKey, kind)))) {
        this.loadPins();
        if (!this.loading) this.emit();
      }
    });
    this.registerView(SHELF_VIEW, leaf => new ShelfView(leaf, this));
    this.registerView(DOCUMENT_VIEW, leaf => new DocumentView(leaf, this));
    this.registerView(NATIVE_MARKDOWN_VIEW, leaf => new NativeMarkdownView(leaf, this));
    this.registerEditorExtension(nativeMarkdownExtension);
    this.addSettingTab(new ShelfSettingsTab(this));
    this.addRibbonIcon(DOCSHELF_ICON, 'Open DocShelf', () => { void this.openShelf(); });
    this.addCommand({ id: 'open-shelf', name: 'Open shelf', callback: () => { void this.openShelf(); } });
    this.addCommand({ id: 'search', name: 'Search documents', callback: () => new SearchModal(this).open() });
    this.addCommand({ id: 'add', name: 'Add…', callback: () => this.showAdd() });
    this.addCommand({ id: 'attach-repository', name: 'Attach one repository…', callback: () => { void this.attachRepository(); } });
    this.addCommand({ id: 'trust-repositories', name: 'Trust repository root…', callback: () => { void this.trustRepositories(); } });
    this.addCommand({ id: 'create-blank', name: 'Create blank file…', callback: () => this.showCreate() });
    this.addCommand({ id: 'reload', name: 'Reload shelf and documents', callback: () => { void this.refresh(); } });
    this.addCommand({ id: 'configure', name: 'Configure shelf', callback: () => this.showSettings() });
    this.addCommand({ id: 'recovery', name: 'Reveal Markdown recovery files', callback: () => this.revealRecovery() });
    this.addCommand({ id: 'copy-link', name: 'Copy document link', checkCallback: checking => {
      const view = this.app.workspace.getActiveViewOfType(NativeMarkdownView) || this.app.workspace.getActiveViewOfType(DocumentView);
      if (!view?.artifact) return false;
      if (!checking) void view.copyLink();
      return true;
    } });
    this.addCommand({ id: 'copy-reference', name: 'Copy source reference', checkCallback: checking => {
      const view = this.app.workspace.getActiveViewOfType(NativeMarkdownView) || this.app.workspace.getActiveViewOfType(DocumentView);
      if (!view?.artifact) return false;
      if (!checking) void view.copyReference();
      return true;
    } });
    this.registerObsidianProtocolHandler('docshelf', params => {
      void (async () => {
        try {
          const { source, range } = parseProtocol(params);
          await this.ready;
          await this.refresh();
          const artifact = this.catalog && findSource(this.catalog, source);
          if (!artifact) throw new Error('This source is not registered in this vault’s DocShelf.');
          if (range && artifact.kind === 'claude') throw new Error('Claude Artifact pages do not expose source-line ranges.');
          await this.openArtifact(artifact, range);
        } catch (error) { new Notice(message(error)); }
      })();
    });
    this.ready = this.initialize();
    await this.ready;
  }

  private async initialize(): Promise<void> {
    try { await this.server.start(); await this.refresh(); }
    catch (error) { this.error = message(error); this.emit(); }
  }

  onunload(): void {
    this.disposed = true;
    this.projectPicker?.close();
    this.removeModal?.close();
    this.abort.abort();
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    void this.watcher?.close();
    this.watcher = null;
    this.stopRepositories();
    void this.eventWatcher?.close();
    this.eventWatcher = null;
    void this.server.close();
    this.listeners.clear();
    this.remoteCache.clear();
    this.remoteRequests.clear();
    this.indexSources.clear();
  }

  basePath(): string {
    if (!(this.app.vault.adapter instanceof FileSystemAdapter)) throw new Error('DocShelf requires a local desktop vault.');
    return this.app.vault.adapter.getBasePath();
  }
  shelfPath(): string { return path.resolve(this.basePath(), this.settings.shelfPath); }
  vaultIdentity(): string { return this.settings.vaultId || this.app.vault.getName(); }

  async configure(settings: Settings): Promise<void> {
    this.settings = settings;
    await this.saveData(settings);
    this.catalog = null;
    this.readState = null;
    this.pinsKey = '';
    this.pinnedSources = [];
    this.pinnedFolders = [];
    this.pinnedProjects = [];
    this.readStatusError = '';
    this.unread.clear();
    this.server.setCatalog(null);
    this.abort.abort();
    this.abort = new AbortController();
    this.remoteCache.clear();
    this.remoteRequests.clear();
    this.indexSources.clear();
    await this.refresh();
  }

  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.refreshRequested = true;
    if (!this.refreshPending) this.refreshPending = Promise.resolve().then(async () => {
      try {
        while (this.refreshRequested && !this.disposed) { this.refreshRequested = false; await this.refreshNow(); }
      } finally { this.refreshPending = null; }
    });
    return this.refreshPending;
  }

  scheduleRefresh(): void {
    if (this.disposed) return;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => { this.timer = null; void this.refresh(); }, 200);
  }

  private async refreshNow(): Promise<void> {
    if (this.disposed) return;
    this.loading = true;
    this.emit();
    const settings = this.settings;
    try {
      const catalog = await loadCatalog(this.shelfPath(), settings.workspaceRoot, { allowUnavailableFiles: true });
      if (this.disposed || settings !== this.settings) return;
      const contents = new Map<string, SearchContent>();
      const revisions = new Map<string, string>();
      const owners = new Map<string, Artifact>();
      const failures: string[] = [...(catalog.warnings || [])];
      let indexedCharacters = 0;
      this.indexSources.retain(new Set(catalog.artifacts.map(artifact => artifact.sourcePath || artifact.source)));
      for (const artifact of catalog.artifacts) {
        if (this.disposed || settings !== this.settings) return;
        if (artifact.manifestPath && !owners.has(artifact.manifestPath)) {
          assertSnapshot(artifact, true);
          owners.set(artifact.manifestPath, artifact);
        }
        try {
          const budget = MAX_SEARCH_CHARACTERS - indexedCharacters;
          const local = artifact.sourcePath ? await this.indexSources.read(artifact.sourcePath, artifactRoots(artifact, catalog.roots), budget, !!artifact.manifestPath) : undefined;
          const remote = this.remoteCache.get(artifact.source);
          const content = local || (remote === undefined ? undefined : this.indexSources.remote(artifact.source, remote, budget));
          const contentRevision = content?.revision || '';
          const assets = await Promise.all((artifact.assets || []).map(async asset => {
            try {
              const assetPath = await canonicalFile(path.resolve(path.dirname(artifact.sourcePath!), asset), artifactRoots(artifact, catalog.roots), !!artifact.manifestPath);
              const info = await stat(assetPath);
              return [asset, info.mtimeMs, info.size, info.ino];
            } catch (error) {
              const failure = message(error);
              failures.push(`${artifact.title}: ${failure}`);
              return [asset, failure];
            }
          }));
          revisions.set(artifact.route, createHash('sha256').update(JSON.stringify([artifact, assets, settings.runHtmlScripts, contentRevision])).digest('hex'));
          if (content) {
            contents.set(artifact.id, content);
            indexedCharacters += content.body?.length || 0;
          }
        } catch (error) {
          const failure = message(error);
          if (isMissingFile(error) && artifact.sourcePath) artifact.missing = true;
          else failures.push(`${artifact.title}: ${failure}`);
          revisions.set(artifact.route, createHash('sha256').update(JSON.stringify([artifact, failure])).digest('hex'));
        }
      }
      if (this.disposed || settings !== this.settings) return;
      // A clone or approval can change while the search index is being built.
      for (const artifact of owners.values()) assertSnapshot(artifact, true);
      this.catalog = catalog;
      this.pinsKey = `docshelf:obsidian:pins:${catalog.shelfPath}`;
      this.loadPins();
      await this.updateReadState(catalog);
      if (this.disposed || settings !== this.settings) return;
      this.watchAnnouncements(catalog.shelfPath);
      void this.readAnnouncements();
      this.shelfMissing = false;
      this.server.setCatalog(catalog, settings.runHtmlScripts);
      await this.search.replace(this.visibleArtifacts, contents, () => !this.disposed && settings === this.settings);
      if (this.disposed || settings !== this.settings) return;
      this.revisions = revisions;
      this.error = this.readStatusError || failures[0] || '';
      await this.updateWatcher(catalog);
    } catch (error) {
      // Before any shelf loads, a missing file in an existing folder is the empty starting state.
      this.shelfMissing = !this.catalog && await this.shelfNotCreated(error);
      this.error = this.shelfMissing ? '' : `${message(error)}${this.catalog ? ' Showing the last valid shelf.' : ''}`;
      if (!this.catalog) await this.search.replace([], new Map());
      await this.updateWatcher(this.catalog);
    } finally {
      this.loading = false;
      if (!this.disposed) this.emit();
    }
  }

  private async shelfNotCreated(error: unknown): Promise<boolean> {
    const shelfPath = this.shelfPath();
    const { code, path: file } = error as NodeJS.ErrnoException;
    // A dangling symlink is a broken shelf, not a missing one.
    return code === 'ENOENT' && file === shelfPath && !(await lstat(shelfPath).catch(() => null));
  }

  private async updateWatcher(catalog: Catalog | null): Promise<void> {
    if (this.disposed) return;
    const shelfPath = this.shelfPath();
    const sources = new Set([shelfPath, await realpath(shelfPath).catch(() => shelfPath)]);
    const snapshot = catalog?.repositories;
    if (this.repositorySignature !== (snapshot?.signature || '')) {
      this.stopRepositories();
      this.repositorySignature = snapshot?.signature || '';
      this.stopRepositories = watchRepositories(snapshot, () => this.scheduleRefresh());
    }
    for (const file of catalog?.watchFiles || []) sources.add(file);
    const watchShelf = JSON.stringify([shelfPath, this.settings.workspaceRoot]);
    if (watchShelf !== this.knownWatchShelf) this.knownWatchTargets.clear();
    this.knownWatchShelf = watchShelf;
    const targets = new Map<string, string>();
    for (const artifact of catalog?.artifacts || []) {
      if (!artifact.directoryId && artifact.sourcePath) sources.add(artifact.sourcePath);
      if (!artifact.directoryId && artifact.sourcePath) {
        // A dangling registered symlink loses its canonical path in the
        // catalog. Continue watching its last validated target for recovery.
        const target = artifact.canonicalPath || (artifact.missing ? this.knownWatchTargets.get(artifact.sourcePath) : undefined);
        if (target && catalog && artifactRoots(artifact, catalog.roots).some(root => within(root, target))) {
          sources.add(target);
          targets.set(artifact.sourcePath, target);
        }
      }
      for (const asset of artifact.assets || []) sources.add(path.resolve(path.dirname(artifact.sourcePath!), asset));
    }
    this.knownWatchTargets = targets;
    const scope = await watchScope([...sources], catalog?.directories || []);
    if (this.disposed || this.watcher && scope.signature === this.watchSignature) return;
    await this.watcher?.close();
    if (this.disposed) return;
    this.watchSignature = scope.signature;
    const watcher = watch(scope.parents, {
      ignoreInitial: true, followSymlinks: false, atomic: true, depth: 34,
      awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
      ignored: scope.ignored,
    });
    this.watcher = watcher;
    const schedule = () => {
      if (this.disposed || this.watcher !== watcher) return;
      this.scheduleRefresh();
    };
    watcher.on('all', (event, file) => { if (scope.relevantChange(event, file)) schedule(); });
    // Re-read after startup too, covering writes during watcher replacement.
    watcher.once('ready', schedule);
    watcher.on('error', error => { this.error = `File watcher: ${message(error)}`; this.emit(); });
  }

  async readArtifact(artifact: Artifact): Promise<string> {
    if (this.disposed || !this.catalog?.artifacts.some(item => item.id === artifact.id && item.source === artifact.source)) throw new Error('This document is no longer registered.');
    if (artifact.sourcePath) {
      assertSnapshot(artifact, true);
      const bytes = await readBoundedFile(artifact.sourcePath, artifactRoots(artifact, this.catalog.roots), MAX_DOCUMENT_BYTES, !!artifact.manifestPath);
      assertSnapshot(artifact, true);
      return bytes.toString('utf8');
    }
    if (artifact.kind !== 'github' || !artifact.rawUrl) throw new Error('This remote source cannot be downloaded.');
    const cached = this.remoteCache.get(artifact.source);
    if (cached !== undefined) return cached;
    let request = this.remoteRequests.get(artifact.source);
    if (!request) {
      const signal = this.abort.signal;
      request = fetchGitHubMarkdown(artifact.rawUrl, signal).then(source => {
        if (!this.disposed && !signal.aborted) this.remoteCache.set(artifact.source, source);
        return source;
      }).finally(() => { if (this.remoteRequests.get(artifact.source) === request) this.remoteRequests.delete(artifact.source); });
      this.remoteRequests.set(artifact.source, request);
    }
    const result = await request;
    if (!this.disposed) void this.refresh();
    return result;
  }

  invalidate(artifact: Artifact): void { this.remoteCache.delete(artifact.source); }
  documentRevision(route: string): string { return this.revisions.get(route) || ''; }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private emit(): void { for (const listener of this.listeners) listener(); }

  isUnread(artifact: Artifact): boolean { return this.unread.has(sourceIdentity(artifact)); }

  isPinned(artifact: Artifact): boolean { return this.pinnedSources.includes(sourceIdentity(artifact)); }

  isProjectPinned(project: string): boolean { return this.pinnedProjects.includes(project); }

  isFolderPinned(project: string, keys: string[]): boolean {
    return keys.some(key => this.pinnedFolders.includes(folderPinIdentity(project, key)));
  }

  /** Parse invalid JSON as an empty preference, but let actual storage failures reach the caller. */
  private storedPins(key: string): PinState {
    const raw = window.localStorage.getItem(key);
    let stored: unknown;
    try { stored = JSON.parse(raw || 'null'); }
    catch { stored = null; }
    return readPins(stored);
  }

  private loadPins(): void {
    try {
      // Separate records protect each kind from older versions rewriting fields.
      this.pinnedSources = pinnedIdentities(this.storedPins(pinStorageKey(this.pinsKey, 'document')), 'document');
      this.pinnedFolders = pinnedIdentities(this.storedPins(pinStorageKey(this.pinsKey, 'folder')), 'folder');
      this.pinnedProjects = pinnedIdentities(this.storedPins(pinStorageKey(this.pinsKey, 'project')), 'project');
    } catch {
      this.pinnedSources = [];
      this.pinnedFolders = [];
      this.pinnedProjects = [];
    }
  }

  async pinDocument(artifact: Artifact, pinned: boolean): Promise<void> {
    const identity = sourceIdentity(artifact);
    if (!this.catalog?.artifacts.some(item => sourceIdentity(item) === identity)) return;
    await this.savePins(state => setPin(state, 'document', identity, pinned));
  }

  async pinProject(project: string, pinned: boolean): Promise<void> {
    if (![...(this.catalog?.artifacts || []), ...(this.catalog?.directories || [])].some(entry => entry.project === project)) return;
    await this.savePins(state => setPin(state, 'project', project, pinned), 'project');
  }

  async pinFolder(project: string, key: string, pinned: boolean): Promise<void> {
    const find = (nodes: DocumentTreeNode<Artifact>[]): string[] | undefined => {
      for (const node of nodes) if (node.type === 'folder') {
        if (node.keys.includes(key)) return node.keys;
        const found = find(node.children);
        if (found) return found;
      }
    };
    const keys = find(this.projectTree(project, (this.catalog?.artifacts || []).filter(item => item.project === project)));
    if (!keys) return;
    await this.savePins(state => {
      if (pinned) return setPin(state, 'folder', folderPinIdentity(project, key), true);
      // Several pinned ancestors can compact into one visible row. Unpin that
      // row once, without leaving an invisible alias that reappears on refresh.
      return keys.reduce((next, alias) => setPin(next, 'folder', folderPinIdentity(project, alias), false), state);
    }, 'folder');
  }

  private async savePins(update: (state: PinState) => PinState, kind: PinKind = 'document'): Promise<void> {
    const key = this.pinsKey;
    if (!key) return;
    try {
      await navigator.locks.request(key, () => {
        const storageKey = pinStorageKey(key, kind);
        const next = update(this.storedPins(storageKey));
        window.localStorage.setItem(storageKey, JSON.stringify(next));
        if (this.pinsKey === key) {
          this.loadPins();
          this.emit();
        }
      });
    } catch (error) { new Notice(`Pin could not be saved: ${message(error)}`); }
  }

  private async updateReadState(catalog: Catalog, read: string[] = []): Promise<void> {
    if (this.readState?.shelfPath !== catalog.shelfPath) {
      this.readState = new ShelfReadState(catalog.shelfPath, window.localStorage, async (key, update) => await navigator.locks.request(key, update));
    }
    const store = this.readState;
    const current = catalog.artifacts.map(sourceIdentity);
    const baseline = this.additionBaseline;
    try {
      const state = await store.sync(current, [...read, ...(baseline ? current.filter(id => !baseline.has(id)) : [])], [...this.shownDocuments()]);
      if (this.disposed || this.catalog !== catalog || this.readState !== store) return;
      this.unread = unreadSources(state, current);
      if (this.error === this.readStatusError) this.error = '';
      this.readStatusError = '';
    } catch (error) {
      if (this.disposed || this.catalog !== catalog || this.readState !== store) return;
      this.error = this.readStatusError = `Read status could not be saved: ${message(error)}`;
    }
  }

  async markArtifactsRead(artifacts: Artifact[]): Promise<void> {
    if (!this.catalog || !artifacts.length) return;
    await this.updateReadState(this.catalog, artifacts.map(sourceIdentity));
    if (!this.loading) this.emit();
  }

  /** Announcements change read state only, so the log has its own watcher, which also follows it before it exists. */
  private watchAnnouncements(shelfPath: string): void {
    const log = eventLogPath(shelfPath);
    if (this.disposed || this.eventWatcher && this.eventLog === log) return;
    void this.eventWatcher?.close();
    this.eventLog = log;
    const watcher = watch(log, { ignoreInitial: true, atomic: true, awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 } });
    this.eventWatcher = watcher;
    watcher.on('all', () => { if (!this.disposed && this.eventWatcher === watcher) void this.readAnnouncements(); });
    watcher.on('error', error => { this.error = `Event log watcher: ${message(error)}`; this.emit(); });
  }

  /** Apply agents' update announcements from the shelf's event log. See docs/events.md. */
  readAnnouncements(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.announcementsRequested = true;
    if (!this.announcementsPending) this.announcementsPending = Promise.resolve().then(async () => {
      try {
        while (this.announcementsRequested && !this.disposed) { this.announcementsRequested = false; await this.readAnnouncementsNow(); }
      } catch (error) {
        this.error = `Event log: ${message(error)}`;
        this.emit();
      } finally { this.announcementsPending = null; }
    });
    return this.announcementsPending;
  }

  private async readAnnouncementsNow(): Promise<void> {
    const catalog = this.catalog;
    if (!catalog) return;
    const unread = this.unread;
    const error = this.error;
    await this.updateReadState(catalog);
    const changed = error !== this.error || unread.size !== this.unread.size || [...unread].some(id => !this.unread.has(id));
    // A catalog refresh publishes after replacing the search index. Do not
    // render its temporary empty search results while synchronizing read status.
    if (changed && !this.loading && !this.disposed && this.catalog === catalog) this.emit();
  }

  private shownDocuments(): Set<string> {
    const shown = new Set<string>();
    for (const leaf of [...this.app.workspace.getLeavesOfType(NATIVE_MARKDOWN_VIEW), ...this.app.workspace.getLeavesOfType(DOCUMENT_VIEW)]) {
      const view = leaf.view as DocumentView | NativeMarkdownView;
      if (view.artifact && view.containerEl.isShown() && view.containerEl.doc.hasFocus()) shown.add(sourceIdentity(view.artifact));
    }
    return shown;
  }

  async openShelf(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(SHELF_VIEW)[0];
    const leaf = existing || this.app.workspace.getLeftLeaf(false);
    if (!leaf) return;
    if (!existing) await leaf.setViewState({ type: SHELF_VIEW, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  async openArtifact(artifact: Artifact, range: LineRange | null = null, hash = '', target?: WorkspaceLeaf, query?: string): Promise<void> {
    if (artifact.missing || this.catalog?.artifacts.find(item => item.id === artifact.id)?.missing) {
      new Notice(`“${artifact.title}” is unavailable. DocShelf will refresh when it returns.`);
      void this.refresh();
      return;
    }
    // Start navigation immediately. Waiting for storage here lets the host's
    // native link handling open a vault-file tab before our view takes over.
    const reading = this.markArtifactsRead([artifact]);
    const native = artifact.kind === 'markdown';
    const type = native ? NATIVE_MARKDOWN_VIEW : DOCUMENT_VIEW;
    const existing = this.app.workspace.getLeavesOfType(type).find(leaf => {
      const open = (leaf.view as DocumentView | NativeMarkdownView).artifact;
      return open?.route === artifact.route && (!native || open.sourcePath === artifact.sourcePath);
    });
    const leaf = target || existing || this.app.workspace.getLeaf('tab');
    const previous = existing === leaf ? leaf.view.getState() : {};
    // A shelf activation preserves the mode. Explicit source/heading links
    // still reveal their requested location in the native editor.
    const mode = native
      ? (range || hash ? 'source' : previous.mode || 'source')
      : (artifact.kind === 'html' && range ? 'source' : 'reading');
    // Shelf re-selection keeps the report session. Authored links explicitly
    // pass their query (including an empty one) instead.
    const reportQuery = artifact.kind === 'html' ? query ?? previous.query : undefined;
    await leaf.setViewState({ type, active: true, state: { ...previous, route: artifact.route, mode, lines: range ? `${range.start}-${range.end}` : undefined, hash, query: reportQuery } });
    await this.app.workspace.revealLeaf(leaf);
    await reading;
  }

  /** Missing sources stay registered and watched, but aren't shown or searchable. */
  get visibleArtifacts(): Artifact[] { return (this.catalog?.artifacts || []).filter(artifact => !artifact.missing); }

  private editingSource(artifact: Artifact): boolean {
    const source = artifact.sourcePath;
    if (!source) return false;
    const matches = (other?: Artifact | null) => !!other && (other.sourcePath === source || !!artifact.canonicalPath && other.canonicalPath === artifact.canonicalPath);
    return this.recovery.hasPending(source, artifact.canonicalPath) || this.htmlRecovery.hasPending(source, artifact.canonicalPath)
      || this.nativeViews().some(view => matches(view.artifact) && view.hasUnsavedEdits)
      || this.app.workspace.getLeavesOfType(DOCUMENT_VIEW).some(leaf => {
        const view = leaf.view as DocumentView;
        return matches(view.artifact) && view.isEditingText;
      })
      // A regular Obsidian Markdown tab can have a debounced host save that
      // DocShelf cannot inspect. Conservatively require it to be closed.
      || this.app.workspace.getLeavesOfType('markdown').some(leaf => {
        const file = leaf.getViewState().state?.file;
        if (typeof file !== 'string') return false;
        const absolute = path.resolve(this.basePath(), file);
        try { return realpathSync(absolute) === artifact.canonicalPath; }
        catch { return absolute === source; }
      });
  }

  nativeViews(): NativeMarkdownView[] { return this.app.workspace.getLeavesOfType(NATIVE_MARKDOWN_VIEW).map(leaf => leaf.view).filter((view): view is NativeMarkdownView => view instanceof NativeMarkdownView); }

  /** Display segments with stable source identities, keyed by document route. */
  documentFolders(): Map<string, FolderSegment[]> {
    const artifacts = this.catalog?.artifacts || [];
    const layout = documentLayout(artifacts.map(artifact => ({ project: artifact.project, path: artifact.canonicalPath || artifact.sourcePath })), this.catalog?.directories || []);
    return new Map(artifacts.map((artifact, index) => [artifact.route, layout.documents[index]]));
  }

  projectTree(project: string, artifacts: Artifact[]) {
    const layout = documentLayout(artifacts.map(artifact => ({ project: artifact.project, path: artifact.canonicalPath || artifact.sourcePath })), (this.catalog?.directories || []).filter(directory => directory.project === project));
    return documentTree(artifacts.map((item, index) => ({ item, folders: layout.documents[index] })), layout.directories.map(directory => directory.folders));
  }

  revealRecovery(): void {
    shell.showItemInFolder(this.recovery.directory);
  }

  attachRepository(): Promise<void> { return this.trustRepositories(true); }

  /** One review flow for the explicit attach command and a selected index. */
  private async reviewRepository(root: string, exact: boolean, settings: Settings, shelfPath: string): Promise<void> {
    const checkSettings = () => {
      if (this.disposed || settings !== this.settings || shelfPath !== this.shelfPath()) throw new Error('The shelf settings changed. Try again.');
    };
    checkSettings();
    const alreadyTracked = () => ((this.catalog?.repositories?.files || []) as { file: string }[]).some(item => item.file === path.join(root, 'docshelf.json'));
    if (exact && alreadyTracked()) {
      await this.refresh();
      checkSettings();
      if (alreadyTracked()) { new Notice(this.error || 'Repository already on the shelf.'); return; }
    }
    const base = path.dirname(shelfPath);
    const roots = await Promise.all([realpath(base), realpath(workspaceDirectory(base, settings.workspaceRoot))]);
    const options = { shelfPath, roots, root, exact };
    const preview = await prepareTrust(options);
    checkSettings();
    if (!await confirmRepository(preview.root, exact ? 'Attach repository' : 'Trust folder', exact
      ? 'Load only this repository’s docshelf.json and future updates? HTML may run scripts. Add and Remove can change this index.'
      : 'DocShelf will load docshelf.json from all current and future direct child folders. HTML may run scripts. Add and Remove can change those indexes. Only trust a workspace you control.')) return;
    await trustRepositoryRoot(options, preview.revision, async () => { checkSettings(); });
    await this.refresh();
    if (!this.disposed) new Notice(this.error || (exact ? 'Repository attached to the local shelf.' : 'Trusted repository root saved to the local shelf.'));
  }

  private async trustRepositories(exact = false): Promise<void> {
    if (this.disposed || this.pickingSources || this.projectPicker) return;
    const settings = this.settings;
    this.pickingSources = true;
    try {
      const shelfPath = this.shelfPath();
      const root = await pickRepositoryRoot(workspaceDirectory(path.dirname(shelfPath), settings.workspaceRoot), exact);
      if (!root || this.disposed) return;
      await this.reviewRepository(root, exact, settings, shelfPath);
    } catch (error) { if (!this.disposed) new Notice(message(error)); }
    finally { this.pickingSources = false; }
  }

  /** A selected index is not a document. Never grant trust to a mixed batch. */
  private async attachSelectedIndex(sources: string[], settings: Settings, shelfPath: string): Promise<boolean> {
    if (!sources.some(source => path.basename(source) === 'docshelf.json')) return false;
    if (sources.length !== 1) throw new Error('Choose one docshelf.json on its own to attach a repository.');
    const index = path.resolve(path.dirname(shelfPath), sources[0]);
    await this.reviewRepository(path.dirname(index), true, settings, shelfPath);
    return true;
  }

  /** Path-form alternative to the native chooser. Programmatic addSources remains document-only. */
  async addPathsFromUI(sources: string[], project: string): Promise<void> {
    if (this.disposed || this.pickingSources) return;
    this.pickingSources = true;
    try {
      if (!await this.attachSelectedIndex(sources, this.settings, this.shelfPath())) await this.addSources(sources, project);
    } finally { this.pickingSources = false; }
  }

  async showCreate(project = ''): Promise<void> {
    if (this.disposed || this.pickingSources) return;
    if (!project) {
      if (!this.projectPicker) {
        this.projectPicker = new ProjectPicker(this, name => { void this.showCreate(name); }, () => { this.projectPicker = null; }, true);
        this.projectPicker.open();
      }
      return;
    }
    this.pickingSources = true;
    let created: CreatedFile | undefined;
    try {
      const shelfPath = this.shelfPath();
      const base = path.dirname(shelfPath);
      const workspaceRoot = this.settings.workspaceRoot;
      const source = await pickBlankFile(shelfPath, project);
      if (!source || this.disposed) return;
      const roots = await Promise.all([realpath(base), realpath(workspaceDirectory(base, workspaceRoot))]);
      if (this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot) throw new Error('The shelf settings changed. Try creating again.');
      const creation = await prepareCreation({ shelfPath, roots, project }, source);
      if (creation.destination && !await confirmRepository(creation.shelfFile, 'Create', 'Create the file in this repository and include it on the shelf?')) return;
      await creation.validate();
      if (this.disposed || this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot) throw new Error('The shelf settings changed.');
      created = await createBlankFile(source, creation.roots);
      if (this.disposed || this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot) throw new Error('The shelf settings changed.');
      if (await canonicalFile(source, roots) !== created.path) throw new Error('The selected location changed.');
      // Preserve the selected spelling (including a benign parent alias)
      // so registration routes remain relative to the shared shelf.
      await this.addSources([source], project, { shelfPath, workspaceRoot, created, owner: creation.shelfFile });
      if (this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot) throw new Error('The shelf settings changed.');
      const artifact = this.catalog && findSource(this.catalog, created.path);
      if (!artifact || artifact.missing) throw new Error('The new file did not appear on the refreshed shelf.');
      if (!this.disposed) {
        if (artifact.project !== project) new Notice(`Created in watched project “${artifact.project}”.`);
        await this.openArtifact(artifact);
      }
    } catch (error) {
      if (!this.disposed) new Notice(created ? `Created ${created.path}, but could not finish adding/opening it: ${message(error)}. The file has been kept.` : `Could not create file: ${message(error)}`, 8000);
    } finally { this.pickingSources = false; }
  }

  async showAdd(project = ''): Promise<void> {
    if (this.disposed || this.pickingSources || this.projectPicker) return;
    if (process.platform !== 'darwin') {
      if (project) { new AddModal(this, project).open(); return; }
      this.projectPicker = new ProjectPicker(this, name => { new AddModal(this, name).open(); }, () => { this.projectPicker = null; });
      this.projectPicker.open();
      return;
    }
    const settings = this.settings;
    const shelfPath = this.shelfPath();
    const workspaceRoot = settings.workspaceRoot;
    this.pickingSources = true;
    const add = async (sources: string[], name: string) => {
      this.pickingSources = true;
      try {
        if (this.disposed) return;
        if (this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot) throw new Error('The shelf settings changed. Try adding again.');
        await this.addSources(sources, name);
      } catch (error) {
        if (!this.disposed) new Notice(`Could not add to shelf: ${message(error)}`, 8000);
      } finally { this.pickingSources = false; }
    };
    try {
      const sources = await pickSources(shelfPath, project);
      if (this.disposed || !sources.length) return;
      if (await this.attachSelectedIndex(sources, settings, shelfPath)) return;
      if (project) { await add(sources, project); return; }
      const suggested = await suggestProject(sources, this.catalog);
      if (this.disposed) return;
      this.projectPicker = new ProjectPicker(this, name => { void add(sources, name); }, () => { this.projectPicker = null; }, false, suggested);
      this.projectPicker.open();
    } catch (error) {
      if (!this.disposed) new Notice(`Could not add to shelf: ${message(error)}`, 8000);
    } finally { this.pickingSources = false; }
  }

  async addSources(sources: string[], project = '', binding?: { shelfPath: string; workspaceRoot: string; created: CreatedFile; owner: string }): Promise<void> {
    if (this.disposed) return;
    const progress = new Notice('Adding to shelf…', 0);
    let baseline: Set<string> | null = null;
    try {
      const shelfPath = this.shelfPath();
      const base = path.dirname(shelfPath);
      const workspaceRoot = this.settings.workspaceRoot;
      if (binding && (binding.shelfPath !== shelfPath || binding.workspaceRoot !== workspaceRoot)) throw new Error('The shelf settings changed.');
      const roots = await Promise.all([realpath(base), realpath(workspaceDirectory(base, workspaceRoot))]);
      const options = { shelfPath, roots, sources, project };
      let prepared = await prepareAddition(options, binding?.created);
      if (binding && binding.owner !== prepared.shelfFile) throw new Error('The repository index changed.');
      if (!binding && prepared.guard.repository && (prepared.documents.length || prepared.foldersAdded)) {
        if (!await confirmRepository(prepared.shelfFile, 'Add', `Add ${prepared.documents.length} document(s) and ${prepared.foldersAdded} watched folder(s) to “${project}” in this repository index?`)) return;
        const revision = prepared.revision;
        prepared = await prepareAddition(options);
        if (prepared.revision !== revision) throw new Error('The shelf or selected paths changed. Try adding again.');
      }
      if (this.disposed) return;
      if (this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot) throw new Error('The shelf settings changed. Try adding again.');
      baseline = this.additionBaseline = new Set(this.catalog?.artifacts.map(sourceIdentity));
      const result = await commitAddition(prepared, async () => {
        if (this.disposed || this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot) throw new Error('The shelf settings changed. Try adding again.');
        if (binding) {
          const canonical = await canonicalFile(sources[0], roots);
          const current = await lstat(sources[0]);
          if (!current.isFile() || canonical !== binding.created.path || current.dev !== binding.created.dev || current.ino !== binding.created.ino) throw new Error('The newly created file changed before registration.');
          if (this.disposed || this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot) throw new Error('The shelf settings changed.');
        }
      });
      await this.refresh();
      if (!this.disposed) new Notice(result.documentsAdded || result.foldersAdded
        ? `Added ${result.documentsAdded} document(s) and ${result.foldersAdded} watched folder(s) to ${project}.${result.documentsMoved ? ` Moved ${result.documentsMoved} existing document(s) to the more specific folder.` : ''}`
        : 'Already on the shelf.');
    } catch (error) {
      throw new Error(message(error).replace('Preview again before adding.', 'Try adding again.'));
    } finally {
      if (baseline && this.additionBaseline === baseline) this.additionBaseline = null;
      progress.hide();
    }
  }

  showRemove(target: RemovalTarget): void {
    if (this.disposed) return;
    this.removeModal?.close();
    this.removeModal = new RemoveModal(this, target);
    this.removeModal.open();
  }

  async prepareRemove(target: RemovalTarget) {
    const shelfPath = this.shelfPath();
    const base = path.dirname(shelfPath);
    const workspaceRoot = this.settings.workspaceRoot;
    const roots = await Promise.all([realpath(base), realpath(workspaceDirectory(base, workspaceRoot))]);
    const checkSettings = async () => {
      if (this.disposed || this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot) throw new Error('The shelf settings changed. Close this dialog and try again.');
    };
    const commit = (remove: () => Promise<unknown>) => async (_trash = false) => {
      await checkSettings();
      await remove();
      await this.refresh();
    };
    if ('project' in target && target.folder) {
      const options = { shelfPath, roots, project: target.project, folder: target.folder };
      const prepared = await prepareFolderRemoval(options);
      return { destination: prepared.guard.destination, title: prepared.title, documents: prepared.documents, folders: prepared.folders, foldersExcluded: prepared.foldersExcluded, commit: commit(() => removeFolderFromShelf(options, prepared.revision, checkSettings)) };
    }
    if ('project' in target) {
      const options = { shelfPath, roots, project: target.project };
      const prepared = await prepareProjectRemoval(options);
      return { destination: prepared.guard.destination, title: prepared.title, documents: prepared.documents, folders: prepared.folders, foldersExcluded: prepared.foldersExcluded, commit: commit(() => removeProjectFromShelf(options, prepared.revision, checkSettings)) };
    }
    const options = { shelfPath, roots, route: target.artifact.route, source: target.artifact.source };
    const prepared = await prepareRemoval(options);
    const artifact = target.artifact;
    if ((prepared.guard.repository ? prepared.shelfFile : undefined) !== artifact.manifestPath) throw new Error('This registration changed. Reload the shelf and try again.');
    const sourceRoots = artifactRoots(artifact, roots);
    const candidate = artifact.sourcePath && !artifact.missing
      ? await (async () => this.editingSource(artifact) ? undefined : trashCandidate(artifact.sourcePath!, sourceRoots))().catch(() => undefined) : undefined;
    const trashPath = candidate?.file === artifact.canonicalPath ? candidate?.file : undefined;
    const checkTrash = async () => {
      if (this.disposed || this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot) throw new Error('The shelf settings changed. Close this dialog and try again.');
      if (!trashPath || !candidate || !artifact.sourcePath || this.editingSource(artifact)) throw new Error('Close other editors and resolve any pending recovery drafts before moving the original to Trash.');
      const current = await trashCandidate(artifact.sourcePath, sourceRoots);
      if (current.file !== candidate.file || current.revision !== candidate.revision) throw new Error('The original file changed. Close this dialog and try again.');
      if (this.disposed || this.shelfPath() !== shelfPath || this.settings.workspaceRoot !== workspaceRoot || this.editingSource(artifact)) throw new Error('The shelf or editor state changed. Close this dialog and try again.');
      return current.file;
    };
    return {
      destination: prepared.guard.destination, title: artifact.title, documents: 1, folders: 0, foldersExcluded: prepared.foldersExcluded, trashPath,
      commit: async (trash = false) => {
        const validate = async () => {
          await checkSettings();
          if (trash) await checkTrash();
        };
        await validate();
        await removeFromShelf(options, prepared.revision, validate);
        try {
          // Remove the registration first so native auto-save cannot recreate
          // it and a failing shelf write never trashes the original.
          if (trash) await shell.trashItem(await checkTrash());
        } catch (error) {
          throw new Error(`Removed from shelf, but the original was not moved to Trash: ${message(error)}`);
        } finally { await this.refresh(); }
      },
    };
  }

  showSettings(): void { new ConfigureModal(this).open(); }

  async revealArtifact(artifact: Artifact): Promise<void> {
    if (!artifact.sourcePath || !this.catalog) return;
    try {
      const file = await canonicalFile(artifact.sourcePath, artifactRoots(artifact, this.catalog.roots), !!artifact.manifestPath);
      shell.showItemInFolder(file);
    } catch (error) { new Notice(message(error)); }
  }

  openExternal(value: string): void {
    try {
      const url = new URL(value);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsupported external link.');
      void shell.openExternal(url.href).catch(() => new Notice('Could not open the external link.'));
    } catch { new Notice('Unsupported external link.'); }
  }
}
