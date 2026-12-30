import { ItemView, FuzzySuggestModal, Menu, setIcon, setTooltip, type FuzzyMatch, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import type DocShelfPlugin from '../main';
import type { SearchHit } from '../core/search';
import type { Artifact, Catalog } from '../core/types';
import { DOCSHELF_ICON } from './icon';
import { documentLabel, sourceIdentity } from '../core/catalog';
import { compareDocumentNames, modifiedDocumentOrder } from '../core/document-order';
import type { DocumentTreeNode, FolderSegment } from '@docshelf/core/directories';
import { folderPinIdentity, type PinKind } from '@docshelf/core/pins';
import { homedir } from 'node:os';
import path from 'node:path';
import { MAX_SEARCH_DOCUMENT_CHARACTERS } from '../core/search-text';

function searchCoverageDetails(plugin: DocShelfPlugin): string {
  const { limited, partial, total, indexed } = plugin.search.coverage;
  const unavailable = total - indexed - limited;
  if (!limited && !partial && !unavailable) return '';
  return [
    partial ? `${partial} long document${partial === 1 ? '' : 's'}: only the first ${MAX_SEARCH_DOCUMENT_CHARACTERS.toLocaleString()} text characters are searched.` : '',
    limited ? `${limited} document${limited === 1 ? '' : 's'}: text exceeds the remaining shelf search limit.` : '',
    unavailable ? `${unavailable} document${unavailable === 1 ? '' : 's'}: content is unavailable to search.` : '',
    'Titles, filenames, projects, and descriptions are always searched.',
  ].filter(Boolean).join(' ');
}

export const SHELF_VIEW = 'docshelf-shelf';
const PROJECT_DRAG_TYPE = 'application/x-docshelf-project';
const DOCUMENT_DRAG_TYPE = 'application/x-docshelf-document';
const FOLDER_DRAG_TYPE = 'application/x-docshelf-folder';
const ROOT_FOLDER = JSON.stringify([]);
const stringList = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === 'string'))] : [];
const orderMap = (value: unknown): Map<string, string[]> => new Map(value && typeof value === 'object' && !Array.isArray(value)
  ? Object.entries(value).map(([key, names]) => [key, stringList(names)]) : []);
type FolderNode = Extract<DocumentTreeNode<Artifact>, { type: 'folder' }>;
const documentSortLabels = { manual: 'Manual', alphabetical: 'Alphabetical', 'last-modified': 'Last modified' } as const;
type DocumentSort = keyof typeof documentSortLabels;
const parseDocumentSort = (value: unknown): DocumentSort =>
  value === 'alphabetical' || value === 'last-modified' ? value : 'manual';
/** Keep the first folder's identity as its ordering key when single-folder rows merge or split. */
const childKey = (node: FolderNode): string => node.orderKey;
const siblingsKey = (project: string, parent: string): string => JSON.stringify([project, parent]);
const displayPath = (file: string): string => file.startsWith(homedir() + path.sep) ? `~${file.slice(homedir().length)}` : file;

export class ShelfView extends ItemView {
  private query = '';
  private pinsCollapsed = false;
  private emptyAdvancedOpen = false;
  private collapsedProjects = new Set<string>();
  private collapsedFolders = new Set<string>();
  private projectOrder: string[] = [];
  private documentOrder = new Map<string, string[]>();
  private folderOrder = new Map<string, string[]>();
  private documentSort: DocumentSort = 'manual';
  private sortSelect?: HTMLSelectElement;
  private modifiedOrder?: { catalog: Catalog; projects: Map<string, Artifact[]>; key: string };
  private draggedProject: string | null = null;
  private draggedDocument: { project: string; folder: string; route: string } | null = null;
  private draggedFolder: { siblings: string; name: string; key: string } | null = null;
  private dropMarker?: HTMLElement;
  private renderAfterDrag = false;
  private orderMenu?: Menu;
  private results!: HTMLElement;
  private status!: HTMLElement;
  private renderedResults = '';
  private unsubscribe?: () => void;

  constructor(leaf: WorkspaceLeaf, private plugin: DocShelfPlugin) { super(leaf); }
  getViewType(): string { return SHELF_VIEW; }
  getDisplayText(): string { return 'DocShelf'; }
  getIcon(): string { return DOCSHELF_ICON; }
  getState(): Record<string, unknown> { return { pinsCollapsed: this.pinsCollapsed, collapsedProjects: [...this.collapsedProjects], collapsedFolders: [...this.collapsedFolders], projectOrder: this.projectOrder, documentOrder: Object.fromEntries(this.documentOrder), folderOrder: Object.fromEntries(this.folderOrder), documentSort: this.documentSort }; }

  async setState(value: unknown, result: ViewStateResult): Promise<void> {
    this.renderedResults = '';
    const state = value as { pinsCollapsed?: unknown; collapsedProjects?: unknown; collapsedFolders?: unknown; projectOrder?: unknown; documentOrder?: unknown; folderOrder?: unknown; documentSort?: unknown } | null;
    this.pinsCollapsed = state?.pinsCollapsed === true;
    this.collapsedProjects = new Set(stringList(state?.collapsedProjects));
    this.collapsedFolders = new Set(stringList(state?.collapsedFolders));
    this.projectOrder = stringList(state?.projectOrder);
    this.documentOrder = orderMap(state?.documentOrder);
    this.folderOrder = orderMap(state?.folderOrder);
    this.documentSort = parseDocumentSort(state?.documentSort);
    if (this.documentSort !== 'last-modified') this.modifiedOrder = undefined;
    this.updateSortControl();
    this.renderResults();
    await super.setState(value, result);
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.renderedResults = '';
    this.contentEl.addClass('docshelf-shelf');
    this.registerDomEvent(this.contentEl, 'contextmenu', event => {
      if (event.defaultPrevented || (event.target as HTMLElement).closest('input, textarea, select')) return;
      event.preventDefault();
      const menu = new Menu();
      this.addCreationActions(menu, '');
      menu.showAtMouseEvent(event);
    });
    const tools = this.contentEl.createDiv({ cls: 'docshelf-shelf-tools' });
    const input = tools.createEl('input', { cls: 'docshelf-search', type: 'search', attr: { placeholder: 'Search documents…', 'aria-label': 'Search DocShelf' } });
    const sortControl = tools.createDiv({ cls: 'clickable-icon docshelf-sort-control' });
    const sortIcon = sortControl.createSpan({ attr: { 'aria-hidden': 'true' } });
    setIcon(sortIcon, 'arrow-down-wide-narrow');
    const sort = this.sortSelect = sortControl.createEl('select', { attr: {
      'aria-label': 'Sort documents', 'aria-description': 'Search results stay in relevance order.',
    } });
    for (const [value, text] of Object.entries(documentSortLabels)) sort.createEl('option', { value, text });
    this.updateSortControl();
    sort.onchange = () => {
      this.documentSort = parseDocumentSort(sort.value);
      if (this.documentSort !== 'last-modified') this.modifiedOrder = undefined;
      this.updateSortControl();
      this.orderMenu?.hide();
      this.endDrag();
      this.app.workspace.requestSaveLayout();
      this.renderResults();
    };
    const add = tools.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Add…', title: 'Add…', type: 'button' } });
    setIcon(add, 'plus');
    add.onclick = () => this.plugin.showAdd();
    const create = tools.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Create blank file…', title: 'Create blank file…', type: 'button' } });
    setIcon(create, 'file-plus');
    create.onclick = () => this.plugin.showCreate();
    input.value = this.query;
    input.addEventListener('input', () => { this.query = input.value; this.renderResults(); });
    input.addEventListener('keydown', event => { if (event.key === 'ArrowDown') { event.preventDefault(); this.results.querySelector<HTMLButtonElement>('button')?.focus(); } });
    this.status = this.contentEl.createDiv({ cls: 'docshelf-status', attr: { role: 'status', 'aria-live': 'polite' } });
    this.results = this.contentEl.createDiv({ cls: 'docshelf-results' });
    this.unsubscribe = this.plugin.subscribe(() => this.renderResults());
    this.renderResults();
  }

  async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.orderMenu?.hide();
    this.modifiedOrder = undefined;
    this.renderAfterDrag = false;
    this.endDrag();
  }

  private updateSortControl(): void {
    const select = this.sortSelect;
    if (!select) return;
    select.value = this.documentSort;
    select.title = `Sort documents: ${documentSortLabels[this.documentSort]}`;
    if (select.parentElement) select.parentElement.dataset.sort = this.documentSort;
  }

  private get canReorder(): boolean { return this.documentSort === 'manual'; }

  private browseModifiedOrder(folders: Map<string, FolderSegment[]>) {
    const catalog = this.plugin.catalog;
    if (!catalog) { this.modifiedOrder = undefined; return; }
    if (this.modifiedOrder?.catalog !== catalog) {
      const projects = modifiedDocumentOrder({ ...catalog, artifacts: this.plugin.visibleArtifacts }, folders);
      // Compare actual sibling order, not timestamps. A touch that does not
      // move a row should not recreate the shelf or disturb focus.
      this.modifiedOrder = { catalog, projects, key: JSON.stringify([...projects.values()].map(documents => documents.map(artifact => artifact.route))) };
    }
    return this.modifiedOrder;
  }

  private renderResults(): void {
    if (!this.results) return;
    // A file watcher refresh must not remove the element being dragged.
    if (this.draggedProject !== null || this.draggedDocument !== null || this.draggedFolder !== null) { this.renderAfterDrag = true; return; }
    const artifacts = this.plugin.visibleArtifacts;
    const missing = (this.plugin.catalog?.artifacts || []).filter(artifact => artifact.missing);
    const searching = !!this.query.trim();
    const hits = searching ? this.plugin.search.search(this.query) : artifacts.map(artifact => ({ artifact, excerpt: '' }));
    const folders = this.plugin.documentFolders();
    const modified = !searching && this.documentSort === 'last-modified' ? this.browseModifiedOrder(folders) : undefined;
    const searchStatus = searching ? (hits.length ? `${hits.length} result${hits.length === 1 ? '' : 's'}` : 'No matching documents.') : '';
    // Background refreshes must not shift the rows under a pointer or drag.
    this.status.setText(this.plugin.error || (this.plugin.loading && !this.plugin.catalog ? 'Loading documents…' : searchStatus));
    this.status.classList.toggle('docshelf-error', !!this.plugin.error);
    const details = searchCoverageDetails(this.plugin);
    if (searching && !this.plugin.error && details) {
      this.status.createSpan({ text: ' · Limited text search', cls: 'docshelf-search-coverage', attr: { title: details, role: 'note', 'aria-label': details } });
    }
    // Collapsing a project updates its existing DOM directly. Include order
    // here, while setState explicitly invalidates restored collapse state.
    const unread = artifacts.filter(artifact => this.plugin.isUnread(artifact)).map(artifact => artifact.route);
    const key = JSON.stringify([this.query, this.documentSort, this.projectOrder, [...this.documentOrder], [...this.folderOrder], hits, artifacts.length, missing, [...folders], this.plugin.catalog?.directories, this.plugin.shelfMissing && this.plugin.shelfPath(), unread, this.plugin.pinnedSources, this.plugin.pinnedFolders, this.plugin.pinnedProjects, modified?.key]);
    if (key === this.renderedResults) return;
    this.renderedResults = key;
    const advanced = this.results.querySelector<HTMLDetailsElement>('.docshelf-empty-advanced');
    if (advanced) this.emptyAdvancedOpen = advanced.open;
    this.results.empty();
    if (!artifacts.length && !missing.length && !this.plugin.catalog?.directories?.length) { this.renderEmptyShelf(); return; }
    if (searching && !hits.length) { this.results.createEl('p', { text: 'Try a title, project, or phrase from the content.', cls: 'docshelf-empty' }); return; }
    if (searching) {
      for (const hit of hits) this.renderItem(this.results, hit, true, folders.get(hit.artifact.route) || []);
      return;
    }
    const bySource = new Map(hits.map(hit => [sourceIdentity(hit.artifact), hit]));
    const pinned = this.plugin.pinnedSources.flatMap(id => bySource.has(id) ? [bySource.get(id)!] : []);
    const byFolder = new Map<string, { project: string; node: FolderNode }>();
    const collect = (project: string, nodes: DocumentTreeNode<Artifact>[]) => {
      for (const node of nodes) if (node.type === 'folder') {
        const entry = { project, node };
        for (const key of node.keys) byFolder.set(folderPinIdentity(project, key), entry);
        collect(project, node.children);
      }
    };
    for (const project of this.orderedProjects()) collect(project, this.plugin.projectTree(project, this.orderedDocuments(project)));
    const pinnedFolders = [...new Set(this.plugin.pinnedFolders.flatMap(id => byFolder.has(id) ? [byFolder.get(id)!] : []))];
    const projects = new Set(this.orderedProjects());
    const pinnedProjects = this.plugin.pinnedProjects.filter(project => projects.has(project));
    if (pinned.length || pinnedFolders.length || pinnedProjects.length) {
      const section = this.results.createDiv({ cls: 'docshelf-pinned' });
      const heading = section.createEl('h3', { cls: 'docshelf-project-heading' });
      const toggle = heading.createEl('button', { cls: 'docshelf-pinned-toggle', attr: { type: 'button', 'aria-expanded': String(!this.pinsCollapsed) } });
      setIcon(toggle.createSpan({ cls: 'docshelf-project-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
      toggle.createSpan({ text: 'Pinned' });
      const items = section.createDiv({ cls: 'docshelf-project-items' });
      items.hidden = this.pinsCollapsed;
      toggle.onclick = () => {
        this.pinsCollapsed = !this.pinsCollapsed;
        items.hidden = this.pinsCollapsed;
        toggle.setAttribute('aria-expanded', String(!this.pinsCollapsed));
        this.app.workspace.requestSaveLayout();
      };
      for (const project of pinnedProjects) this.renderPinnedProject(items, project);
      for (const { project, node } of pinnedFolders) this.renderPinnedFolder(items, project, node);
      for (const hit of pinned) this.renderItem(items, hit, false, folders.get(hit.artifact.route) || [], true);
    }
    const groups = new Map<string, SearchHit[]>();
    const ordered = [...hits].sort((a, b) => a.artifact.project.localeCompare(b.artifact.project) || a.artifact.title.localeCompare(b.artifact.title));
    for (const hit of ordered) {
      const project = hit.artifact.project;
      if (!groups.has(project)) groups.set(project, []);
      groups.get(project)!.push(hit);
    }
    for (const entry of [...missing, ...(this.plugin.catalog?.directories || [])]) if (!groups.has(entry.project)) groups.set(entry.project, []);
    for (const project of this.orderedProjects(groups.keys())) {
      const documents = groups.get(project)!;
      const group = this.results.createDiv({ cls: 'docshelf-project' });
      const heading = group.createEl('h3', { cls: 'docshelf-project-heading' });
      const toggle = heading.createEl('button', { cls: 'docshelf-project-toggle', attr: { type: 'button', 'aria-expanded': String(!this.collapsedProjects.has(project)) } });
      const chevron = toggle.createSpan({ cls: 'docshelf-project-chevron', attr: { 'aria-hidden': 'true' } });
      setIcon(chevron, 'chevron-right');
      toggle.createSpan({ text: project, cls: 'docshelf-project-name' });
      const projectPinned = this.plugin.isProjectPinned(project);
      if (projectPinned) {
        toggle.dataset.pinned = 'true';
        setIcon(toggle.createSpan({ cls: 'docshelf-pin-icon', attr: { 'aria-label': 'Pinned', role: 'img' } }), 'pin');
      }
      const projectUnread = documents.some(hit => this.plugin.isUnread(hit.artifact));
      if (projectUnread) toggle.createSpan({ cls: 'docshelf-unread-dot', attr: { 'aria-hidden': 'true' } });
      toggle.createSpan({ text: String(documents.length), cls: 'docshelf-project-count', attr: { 'aria-label': `${documents.length} document${documents.length === 1 ? '' : 's'}` } });
      toggle.dataset.project = project;
      toggle.setAttribute('aria-description', `${projectPinned ? 'Pinned. ' : ''}${projectUnread ? 'Contains unread documents. ' : ''}${this.canReorder ? 'Drag to reorder projects. ' : ''}Press Shift+F10 for project actions.`);
      if (this.canReorder) toggle.draggable = true;
      toggle.addEventListener('dragstart', event => {
        if (!this.canReorder || !event.dataTransfer) { event.preventDefault(); return; }
        event.stopPropagation();
        this.draggedProject = project;
        event.dataTransfer.setData(PROJECT_DRAG_TYPE, project);
        event.dataTransfer.effectAllowed = 'move';
        toggle.addClass('is-dragging');
      });
      toggle.addEventListener('dragend', () => this.endDrag());
      group.addEventListener('dragover', event => {
        if (this.draggedProject === null || !event.dataTransfer?.types.includes(PROJECT_DRAG_TYPE)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        this.clearDropMarker();
        if (this.draggedProject === project) return;
        const bounds = group.getBoundingClientRect();
        group.addClass(event.clientY < bounds.top + bounds.height / 2 ? 'docshelf-drop-before' : 'docshelf-drop-after');
        this.dropMarker = group;
      });
      group.addEventListener('dragleave', event => {
        if (!event.relatedTarget || !group.contains(event.relatedTarget as Node)) this.clearDropMarker();
      });
      group.addEventListener('drop', event => {
        const source = this.draggedProject;
        if (source === null || event.dataTransfer?.getData(PROJECT_DRAG_TYPE) !== source) return;
        event.preventDefault();
        event.stopPropagation();
        const bounds = group.getBoundingClientRect();
        const after = event.clientY >= bounds.top + bounds.height / 2;
        this.endDrag();
        if (source === project) return;
        const order = this.orderedProjects();
        if (!order.includes(source) || !order.includes(project)) return;
        order.splice(order.indexOf(source), 1);
        order.splice(order.indexOf(project) + (after ? 1 : 0), 0, source);
        this.saveProjectOrder(order, source);
      });
      toggle.addEventListener('contextmenu', event => {
        event.preventDefault();
        event.stopPropagation();
        this.showProjectMenu(project, toggle);
      });
      toggle.addEventListener('keydown', event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          event.stopPropagation();
          this.showProjectMenu(project, toggle);
        }
      });
      const items = group.createDiv({ cls: 'docshelf-project-items' });
      items.hidden = this.collapsedProjects.has(project);
      toggle.onclick = () => {
        items.hidden = !items.hidden;
        toggle.setAttribute('aria-expanded', String(!items.hidden));
        if (items.hidden) this.collapsedProjects.add(project);
        else this.collapsedProjects.delete(project);
        this.app.workspace.requestSaveLayout();
      };
      const ordered = modified?.projects.get(project) || this.orderedDocuments(project, documents.map(hit => hit.artifact), this.documentSort === 'alphabetical');
      this.renderTree(items, project, this.plugin.projectTree(project, ordered), folders);
      const unavailable = missing.filter(artifact => artifact.project === project);
      if (unavailable.length) {
        const details = items.createEl('details', { cls: 'docshelf-unavailable' });
        details.createEl('summary', { cls: 'docshelf-muted', text: `${unavailable.length} unavailable` });
        for (const artifact of unavailable) {
          const row = details.createDiv({ cls: 'docshelf-unavailable-row' });
          row.createSpan({ text: artifact.title, cls: 'docshelf-muted' });
          const remove = row.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': `Remove unavailable ${artifact.title} from shelf`, title: 'Remove from shelf…' } });
          setIcon(remove, 'x');
          remove.onclick = () => this.plugin.showRemove({ artifact });
        }
      }
    }
  }

  private renderEmptyShelf(): void {
    const empty = this.results.createDiv({ cls: 'docshelf-empty-shelf' });
    empty.createEl('h3', { text: 'Your shelf is empty' });
    const add = empty.createEl('button', { cls: 'mod-cta', attr: { type: 'button' } });
    setIcon(add.createSpan({ cls: 'docshelf-button-icon', attr: { 'aria-hidden': 'true' } }), 'plus');
    add.createSpan({ text: 'Add files or folders' });
    add.onclick = () => this.plugin.showAdd();
    const advanced = empty.createEl('details', { cls: 'docshelf-empty-advanced' });
    advanced.open = this.emptyAdvancedOpen;
    advanced.createEl('summary', { text: 'Advanced options' });
    const actions = advanced.createDiv({ cls: 'docshelf-empty-advanced-actions' });
    actions.createEl('button', { text: 'Create blank file…', cls: 'docshelf-empty-link', attr: { type: 'button' } }).onclick = () => this.plugin.showCreate();
    actions.createEl('button', { text: 'Attach repository…', cls: 'docshelf-empty-link', attr: { type: 'button' } }).onclick = () => { void this.plugin.attachRepository(); };
    actions.createEl('button', { text: 'Use an existing shelf…', cls: 'docshelf-empty-link', attr: { type: 'button' } }).onclick = () => this.plugin.showSettings();
    if (this.plugin.shelfMissing) actions.createEl('p', { text: `Adding creates ${displayPath(this.plugin.shelfPath())}`, cls: 'docshelf-empty-note' });
  }

  private renderTree(parent: HTMLElement, project: string, nodes: DocumentTreeNode<Artifact>[], folders: Map<string, FolderSegment[]>, parentKey = ROOT_FOLDER): void {
    for (const node of this.orderedFolders(project, parentKey, nodes)) {
      const collapseKey = JSON.stringify([project, node.key]);
      const folder = parent.createDiv({ cls: 'docshelf-folder' });
      const folderUnread = this.containsUnread(node.children);
      const pinned = this.plugin.isFolderPinned(project, node.keys);
      const toggle = folder.createEl('button', { cls: 'docshelf-folder-toggle', attr: { type: 'button', 'aria-expanded': String(!this.collapsedFolders.has(collapseKey)), 'aria-description': `${pinned ? 'Pinned. ' : ''}${folderUnread ? 'Contains unread documents. ' : ''}${this.canReorder ? 'Drag to reorder folders. ' : ''}Press Shift+F10 for folder actions.` } });
      setIcon(toggle.createSpan({ cls: 'docshelf-project-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
      setIcon(toggle.createSpan({ cls: 'docshelf-item-icon', attr: { 'aria-hidden': 'true' } }), 'folder');
      toggle.createSpan({ text: node.name, cls: 'docshelf-folder-name' });
      if (pinned) {
        toggle.dataset.pinned = 'true';
        setIcon(toggle.createSpan({ cls: 'docshelf-pin-icon', attr: { 'aria-label': 'Pinned', role: 'img' } }), 'pin');
      }
      if (folderUnread) toggle.createSpan({ cls: 'docshelf-unread-dot', attr: { 'aria-hidden': 'true' } });
      if (node.registered && !node.count) toggle.createSpan({ text: 'No documents', cls: 'docshelf-folder-empty' });
      toggle.dataset.project = project;
      toggle.dataset.folder = node.key;
      setTooltip(toggle, node.name, { placement: 'right' });
      const items = folder.createDiv({ cls: 'docshelf-folder-items' });
      items.hidden = this.collapsedFolders.has(collapseKey);
      toggle.onclick = () => {
        items.hidden = !items.hidden;
        toggle.setAttribute('aria-expanded', String(!items.hidden));
        if (items.hidden) this.collapsedFolders.add(collapseKey);
        else this.collapsedFolders.delete(collapseKey);
        this.app.workspace.requestSaveLayout();
      };
      if (this.canReorder) this.makeFolderSortable(folder, toggle, project, parentKey, node);
      const showMenu = () => this.showFolderMenu(project, parentKey, node, toggle);
      toggle.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); showMenu(); });
      toggle.addEventListener('keydown', event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); event.stopPropagation(); showMenu(); }
      });
      this.renderTree(items, project, node.children, folders, node.key);
    }
    // Folders stay above the documents beside them.
    for (const node of nodes) if (node.type === 'document') this.renderItem(parent, { artifact: node.item, excerpt: '' }, false, folders.get(node.item.route) || []);
  }

  private containsUnread(nodes: DocumentTreeNode<Artifact>[]): boolean {
    return nodes.some(node => node.type === 'document' ? this.plugin.isUnread(node.item) : this.containsUnread(node.children));
  }

  /** Folder rows under one parent: saved order first, then the rest alphabetically as the tree lists them. */
  private orderedFolders(project: string, parent: string, nodes: DocumentTreeNode<Artifact>[]): FolderNode[] {
    const folders = nodes.filter((node): node is FolderNode => node.type === 'folder');
    const order = this.folderOrder.get(siblingsKey(project, parent)) || [];
    const byKey = new Map(folders.map(node => [childKey(node), node]));
    const saved = new Set(order);
    return [...order.flatMap(name => byKey.has(name) ? [byKey.get(name)!] : []), ...folders.filter(node => !saved.has(childKey(node)))];
  }

  /** Stable ordering keys of the folder rows under one parent, read from the live catalog in display order. */
  private siblingFolders(project: string, parent: string): string[] {
    const key = parent;
    const find = (nodes: DocumentTreeNode<Artifact>[]): DocumentTreeNode<Artifact>[] | undefined => {
      for (const node of nodes) if (node.type === 'folder') {
        if (node.key === key) return node.children;
        const found = find(node.children);
        if (found) return found;
      }
    };
    const tree = this.plugin.projectTree(project, this.orderedDocuments(project));
    const children = parent === ROOT_FOLDER ? tree : find(tree);
    return children ? this.orderedFolders(project, parent, children).map(node => childKey(node)) : [];
  }

  private saveSiblingFolders(project: string, parent: string, order: string[], focusKey: string): void {
    if (!this.canReorder) return;
    const key = siblingsKey(project, parent);
    if (order.length) this.folderOrder.set(key, order);
    else this.folderOrder.delete(key);
    this.app.workspace.requestSaveLayout();
    this.renderResults();
    Array.from(this.results.querySelectorAll<HTMLButtonElement>('.docshelf-folder-toggle')).find(button => button.dataset.project === project && button.dataset.folder === focusKey)?.focus();
  }

  private showFolderMenu(project: string, parent: string, node: FolderNode, toggle: HTMLButtonElement): void {
    const menu = this.createMenu(project);
    this.addFolderPinAction(menu, project, node);
    this.addMoveActions(menu, childKey(node), () => this.siblingFolders(project, parent), order => this.saveSiblingFolders(project, parent, order, node.key));
    menu.addSeparator();
    this.addMarkAllReadAction(menu, project, node.key);
    menu.addItem(item => item.setTitle('Remove from shelf…').setIcon('list-minus').onClick(() => this.plugin.showRemove({ project, folder: node.key, name: node.path.join('/') })));
    this.showMenu(menu, toggle);
  }

  private addPinAction(menu: Menu, kind: PinKind, pinned: boolean, action: () => Promise<void>): void {
    menu.addItem(item => item.setTitle(`${pinned ? 'Unpin' : 'Pin'} ${kind}`).setIcon(pinned ? 'pin-off' : 'pin').onClick(action));
  }

  private addProjectPinAction(menu: Menu, project: string): void {
    const pinned = this.plugin.isProjectPinned(project);
    this.addPinAction(menu, 'project', pinned, async () => {
      await this.plugin.pinProject(project, !pinned);
      this.revealProject(project);
    });
  }

  private revealProject(project: string): void {
    const target = Array.from(this.results.querySelectorAll<HTMLButtonElement>('.docshelf-project-toggle')).find(button => button.dataset.project === project);
    if (!target) return;
    if (target.getAttribute('aria-expanded') === 'false') target.click();
    target.focus();
    target.scrollIntoView({ block: 'nearest' });
  }

  private renderPinnedProject(parent: HTMLElement, project: string): void {
    const unread = this.orderedDocuments(project).some(artifact => this.plugin.isUnread(artifact));
    const button = parent.createEl('button', { cls: 'docshelf-pinned-project', attr: { type: 'button', 'aria-label': project, 'aria-description': `Pinned project. ${unread ? 'Contains unread documents. ' : ''}Open project. Press Shift+F10 for project actions.` } });
    button.dataset.project = project;
    const heading = button.createDiv({ cls: 'docshelf-item-heading' });
    setIcon(heading.createSpan({ cls: 'docshelf-item-icon', attr: { 'aria-hidden': 'true' } }), 'layers');
    heading.createSpan({ text: project, cls: 'docshelf-item-title' });
    setIcon(heading.createSpan({ cls: 'docshelf-pin-icon', attr: { 'aria-label': 'Pinned', role: 'img' } }), 'pin');
    if (unread) heading.createSpan({ cls: 'docshelf-unread-dot', attr: { 'aria-hidden': 'true' } });
    button.createSpan({ text: 'Project', cls: 'docshelf-item-project' });
    setTooltip(button, project, { placement: 'right' });
    button.onclick = () => this.revealProject(project);
    const showMenu = () => {
      const menu = this.createMenu(project);
      this.addProjectPinAction(menu, project);
      this.showMenu(menu, button);
    };
    button.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); showMenu(); });
    button.addEventListener('keydown', event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); event.stopPropagation(); showMenu(); }
    });
  }

  private addFolderPinAction(menu: Menu, project: string, node: FolderNode): void {
    const pinned = this.plugin.isFolderPinned(project, node.keys);
    this.addPinAction(menu, 'folder', pinned, async () => {
      await this.plugin.pinFolder(project, node.key, !pinned);
      this.revealFolder(project, node.keys);
    });
  }

  private revealFolder(project: string, keys: string[]): void {
    const target = Array.from(this.results.querySelectorAll<HTMLButtonElement>('.docshelf-folder-toggle'))
      .find(button => button.dataset.project === project && keys.includes(button.dataset.folder || ''));
    if (!target) return;
    for (let parent = target.parentElement; parent && parent !== this.results; parent = parent.parentElement) {
      if (parent.hidden) parent.parentElement?.querySelector<HTMLButtonElement>(':scope > .docshelf-folder-toggle, :scope > h3 > button')?.click();
    }
    if (target.getAttribute('aria-expanded') === 'false') target.click();
    target.focus();
    target.scrollIntoView({ block: 'nearest' });
  }

  private renderPinnedFolder(parent: HTMLElement, project: string, node: FolderNode): void {
    const button = parent.createEl('button', { cls: 'docshelf-pinned-folder', attr: { type: 'button', 'aria-label': node.path.join('/'), 'aria-description': `Pinned folder. ${project}. Open folder in project. Press Shift+F10 for folder actions.` } });
    button.dataset.project = project;
    button.dataset.folder = node.key;
    const heading = button.createDiv({ cls: 'docshelf-item-heading' });
    setIcon(heading.createSpan({ cls: 'docshelf-item-icon', attr: { 'aria-hidden': 'true' } }), 'folder');
    heading.createSpan({ text: node.path.join('/'), cls: 'docshelf-item-title' });
    setIcon(heading.createSpan({ cls: 'docshelf-pin-icon', attr: { 'aria-label': 'Pinned', role: 'img' } }), 'pin');
    if (this.containsUnread(node.children)) heading.createSpan({ cls: 'docshelf-unread-dot', attr: { 'aria-hidden': 'true' } });
    button.createSpan({ text: project, cls: 'docshelf-item-project' });
    setTooltip(button, `${project} › ${node.path.join('/')}`, { placement: 'right' });
    button.onclick = () => this.revealFolder(project, node.keys);
    const showMenu = () => {
      const menu = this.createMenu(project);
      this.addFolderPinAction(menu, project, node);
      this.showMenu(menu, button);
    };
    button.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); showMenu(); });
    button.addEventListener('keydown', event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); event.stopPropagation(); showMenu(); }
    });
  }

  private makeFolderSortable(folder: HTMLElement, toggle: HTMLButtonElement, project: string, parent: string, node: FolderNode): void {
    const siblings = siblingsKey(project, parent);
    const name = childKey(node);
    toggle.draggable = true;
    toggle.addEventListener('dragstart', event => {
      if (!this.canReorder || !event.dataTransfer) { event.preventDefault(); return; }
      event.stopPropagation();
      this.draggedFolder = { siblings, name, key: node.key };
      event.dataTransfer.setData(FOLDER_DRAG_TYPE, name);
      event.dataTransfer.effectAllowed = 'move';
      toggle.addClass('is-dragging');
    });
    toggle.addEventListener('dragend', () => this.endDrag());
    // Rows under another parent ignore the drag, so it reaches the sibling that contains them.
    folder.addEventListener('dragover', event => {
      if (this.draggedFolder?.siblings !== siblings || !event.dataTransfer?.types.includes(FOLDER_DRAG_TYPE)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
      this.clearDropMarker();
      if (this.draggedFolder.name === name) return;
      const bounds = folder.getBoundingClientRect();
      folder.addClass(event.clientY < bounds.top + bounds.height / 2 ? 'docshelf-drop-before' : 'docshelf-drop-after');
      this.dropMarker = folder;
    });
    folder.addEventListener('dragleave', event => {
      if (this.draggedFolder?.siblings === siblings && (!event.relatedTarget || !folder.contains(event.relatedTarget as Node))) this.clearDropMarker();
    });
    folder.addEventListener('drop', event => {
      const source = this.draggedFolder;
      if (source?.siblings !== siblings || event.dataTransfer?.getData(FOLDER_DRAG_TYPE) !== source.name) return;
      event.preventDefault();
      event.stopPropagation();
      const bounds = folder.getBoundingClientRect();
      const after = event.clientY >= bounds.top + bounds.height / 2;
      this.endDrag();
      if (source.name === name) return;
      // Check the live folder rows after any refresh during the drag.
      const order = this.siblingFolders(project, parent);
      if (!order.includes(source.name) || !order.includes(name)) return;
      order.splice(order.indexOf(source.name), 1);
      order.splice(order.indexOf(name) + (after ? 1 : 0), 0, source.name);
      this.saveSiblingFolders(project, parent, order, source.key);
    });
  }

  /** Documents directly inside one folder, in display order. */
  private folderDocuments(project: string, folder: string): string[] {
    const folders = this.plugin.documentFolders();
    return this.orderedDocuments(project).filter(artifact => (folders.get(artifact.route)?.at(-1)?.key || ROOT_FOLDER) === folder).map(artifact => artifact.route);
  }

  /** Reorder one folder's documents within the positions they already hold in the project order. */
  private saveFolderDocuments(project: string, folder: string, order: string[], focusRoute: string): void {
    if (!this.canReorder) return;
    const folders = this.plugin.documentFolders();
    const routes = this.orderedDocuments(project).map(artifact => artifact.route);
    const inFolder = (route: string) => (folders.get(route)?.at(-1)?.key || ROOT_FOLDER) === folder;
    if (routes.filter(inFolder).length !== order.length) return;
    const next = [...order];
    this.saveDocumentOrder(project, routes.map(route => inFolder(route) ? next.shift()! : route), focusRoute);
  }

  private orderedProjects(names: Iterable<string> = [...(this.plugin.catalog?.artifacts || []), ...(this.plugin.catalog?.directories || [])].map(entry => entry.project)): string[] {
    const projects = [...new Set(names)].sort((a, b) => a.localeCompare(b));
    const available = new Set(projects);
    const saved = new Set(this.projectOrder);
    return [...this.projectOrder.filter(project => available.has(project)), ...projects.filter(project => !saved.has(project))];
  }

  private saveProjectOrder(order: string[], focusProject: string): void {
    if (!this.canReorder) return;
    this.projectOrder = order;
    this.app.workspace.requestSaveLayout();
    this.renderResults();
    Array.from(this.results.querySelectorAll<HTMLButtonElement>('.docshelf-project-toggle')).find(button => button.dataset.project === focusProject)?.focus();
  }

  private showProjectMenu(project: string, toggle: HTMLButtonElement): void {
    const menu = this.createMenu(project);
    this.addProjectPinAction(menu, project);
    this.addMoveActions(menu, project, () => this.orderedProjects(), order => this.saveProjectOrder(order, project));
    menu.addSeparator();
    if (this.canReorder) {
      const folderOrders = [...this.folderOrder.keys()].filter(key => (JSON.parse(key) as string[])[0] === project);
      menu.addItem(item => item.setTitle('Reset to alphabetical').setIcon('list-restart').setDisabled(!this.documentOrder.get(project)?.length && !folderOrders.length).onClick(() => {
        if (!this.canReorder) return;
        this.documentOrder.delete(project);
        for (const key of folderOrders) this.folderOrder.delete(key);
        this.app.workspace.requestSaveLayout();
        this.renderResults();
        Array.from(this.results.querySelectorAll<HTMLButtonElement>('.docshelf-project-toggle')).find(button => button.dataset.project === project)?.focus();
      }));
      menu.addItem(item => item.setTitle('Reset project order').setIcon('list-restart').setDisabled(!this.projectOrder.length).onClick(() => this.saveProjectOrder([], project)));
      menu.addSeparator();
    }
    this.addMarkAllReadAction(menu, project);
    menu.addItem(item => item.setTitle('Remove from shelf…').setIcon('list-minus').onClick(() => this.plugin.showRemove({ project })));
    this.showMenu(menu, toggle);
  }

  private showDocumentMenu(artifact: Artifact, button: HTMLButtonElement, searching: boolean, folder: string): void {
    const { project, route } = artifact;
    const menu = this.createMenu(project);
    const pinned = this.plugin.isPinned(artifact);
    this.addPinAction(menu, 'document', pinned, async () => {
      await this.plugin.pinDocument(artifact, !pinned);
      const target = Array.from(this.results.querySelectorAll<HTMLButtonElement>('.docshelf-item')).find(item => item.dataset.route === route);
      for (let parent = target?.parentElement; parent && parent !== this.results; parent = parent.parentElement) {
        if (parent.hidden) parent.parentElement?.querySelector<HTMLButtonElement>(':scope > .docshelf-folder-toggle, :scope > h3 > button')?.click();
      }
      target?.focus();
    });
    if (!searching) this.addMoveActions(menu, route, () => this.folderDocuments(project, folder), order => this.saveFolderDocuments(project, folder, order, route));
    menu.addSeparator();
    menu.addItem(item => item.setTitle('Remove from shelf…').setIcon('list-minus').onClick(() => this.plugin.showRemove({ artifact })));
    this.showMenu(menu, button);
  }

  private createMenu(project: string): Menu {
    this.orderMenu?.hide();
    const menu = this.orderMenu = new Menu().setUseNativeMenu(false);
    this.addCreationActions(menu, project);
    menu.addSeparator();
    return menu;
  }

  private addCreationActions(menu: Menu, project: string): void {
    menu.addItem(item => item.setTitle('Add…').setIcon('plus').onClick(() => this.plugin.showAdd(project)));
    menu.addItem(item => item.setTitle('Create blank file…').setIcon('file-plus').onClick(() => this.plugin.showCreate(project)));
  }

  private addMarkAllReadAction(menu: Menu, project: string, folder?: string): void {
    const documents = () => {
      const folders = folder ? this.plugin.documentFolders() : undefined;
      return this.plugin.visibleArtifacts.filter(artifact => artifact.project === project
        && (!folder || folders?.get(artifact.route)?.some(segment => segment.key === folder)));
    };
    menu.addItem(item => item.setTitle('Mark all as read').setIcon('check-check')
      .setDisabled(!documents().some(artifact => this.plugin.isUnread(artifact)))
      .onClick(() => {
        void this.plugin.markArtifactsRead(documents()).then(() => {
          Array.from(this.results.querySelectorAll<HTMLButtonElement>(folder ? '.docshelf-folder-toggle' : '.docshelf-project-toggle'))
            .find(button => button.dataset.project === project && (!folder || button.dataset.folder === folder))?.focus();
        });
      }));
  }

  private addMoveActions(menu: Menu, key: string, getOrder: () => string[], saveOrder: (order: string[]) => void): void {
    if (!this.canReorder) return;
    const order = getOrder();
    const index = order.indexOf(key);
    for (const [title, icon, offset] of [['Move up', 'arrow-up', -1], ['Move down', 'arrow-down', 1]] as const) {
      menu.addItem(item => item.setTitle(title).setIcon(icon).setDisabled(index < 0 || index + offset < 0 || index + offset >= order.length).onClick(() => {
        // Read the current catalog in case it changed while the menu was open.
        const current = getOrder();
        const from = current.indexOf(key);
        const to = from + offset;
        if (from < 0 || to < 0 || to >= current.length) return;
        current.splice(from, 1);
        current.splice(to, 0, key);
        saveOrder(current);
      }));
    }
  }

  private showMenu(menu: Menu, anchor: HTMLButtonElement): void {
    // Keep keyboard dismissal local to this menu, including when a refresh has
    // replaced its trigger and Obsidian's active keyboard scope has changed.
    const doc = anchor.ownerDocument;
    const ownsFocus = () => {
      const focused = doc.activeElement;
      return !focused || focused === doc.body || this.contentEl.contains(focused) || Boolean(focused.closest('.menu'));
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !ownsFocus()) return;
      event.preventDefault();
      event.stopPropagation();
      menu.hide();
    };
    doc.addEventListener('keydown', escape, true);
    menu.onHide(() => {
      doc.removeEventListener('keydown', escape, true);
      if (this.orderMenu === menu) this.orderMenu = undefined;
      if (anchor.isConnected && ownsFocus()) anchor.focus();
    });
    const bounds = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: bounds.left, y: bounds.bottom }, anchor.ownerDocument);
  }

  private orderedDocuments(project: string, documents = this.plugin.visibleArtifacts.filter(artifact => artifact.project === project), alphabeticalOnly = false): Artifact[] {
    const alphabetical = [...documents].sort(compareDocumentNames);
    if (alphabeticalOnly) return alphabetical;
    const available = new Map(alphabetical.map(artifact => [artifact.route, artifact]));
    const order = this.documentOrder.get(project) || [];
    const saved = new Set(order);
    return [...order.flatMap(route => available.has(route) ? [available.get(route)!] : []), ...alphabetical.filter(artifact => !saved.has(artifact.route))];
  }

  private saveDocumentOrder(project: string, order: string[], focusRoute: string): void {
    // Replace visible slots only. Temporarily unavailable registrations retain
    // their positions in the complete manual order when they return.
    const all = this.orderedDocuments(project, (this.plugin.catalog?.artifacts || []).filter(artifact => artifact.project === project));
    const visible = all.filter(artifact => !artifact.missing).map(artifact => artifact.route);
    if (visible.length !== order.length || new Set(order).size !== order.length || visible.some(route => !order.includes(route))) return;
    const next = [...order];
    const merged = all.map(artifact => artifact.missing ? artifact.route : next.shift()!);
    if (merged.length) this.documentOrder.set(project, merged);
    else this.documentOrder.delete(project);
    this.app.workspace.requestSaveLayout();
    this.renderResults();
    Array.from(this.results.querySelectorAll<HTMLButtonElement>('.docshelf-item')).find(button => button.dataset.route === focusRoute)?.focus();
  }

  private makeDocumentSortable(button: HTMLButtonElement, { project, route }: Artifact, folder: string): void {
    button.draggable = true;
    button.setAttribute('aria-description', `${button.hasAttribute('data-pinned') ? 'Pinned. ' : ''}Drag to reorder within this ${folder === ROOT_FOLDER ? 'project' : 'folder'}. Press Shift+F10 for document actions.`);
    button.addEventListener('dragstart', event => {
      if (!this.canReorder || !event.dataTransfer) { event.preventDefault(); return; }
      event.stopPropagation();
      this.draggedDocument = { project, folder, route };
      event.dataTransfer.setData(DOCUMENT_DRAG_TYPE, route);
      event.dataTransfer.effectAllowed = 'move';
      button.addClass('is-dragging');
    });
    button.addEventListener('dragend', () => this.endDrag());
    button.addEventListener('dragover', event => {
      if (!this.draggedDocument) return; // Let project drags reach the group.
      event.stopPropagation();
      this.clearDropMarker();
      if (this.draggedDocument.project !== project || this.draggedDocument.folder !== folder || !event.dataTransfer?.types.includes(DOCUMENT_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (this.draggedDocument.route === route) return;
      const bounds = button.getBoundingClientRect();
      button.addClass(event.clientY < bounds.top + bounds.height / 2 ? 'docshelf-drop-before' : 'docshelf-drop-after');
      this.dropMarker = button;
    });
    button.addEventListener('dragleave', event => {
      if (!this.draggedDocument) return;
      event.stopPropagation();
      if (!event.relatedTarget || !button.contains(event.relatedTarget as Node)) this.clearDropMarker();
    });
    button.addEventListener('drop', event => {
      const source = this.draggedDocument;
      if (!source) return;
      event.stopPropagation();
      if (source.project !== project || source.folder !== folder || event.dataTransfer?.getData(DOCUMENT_DRAG_TYPE) !== source.route) return;
      event.preventDefault();
      const bounds = button.getBoundingClientRect();
      const after = event.clientY >= bounds.top + bounds.height / 2;
      this.endDrag();
      if (source.route === route) return;
      // Check the live folder membership after any refresh during the drag.
      const order = this.folderDocuments(project, folder);
      if (!order.includes(source.route) || !order.includes(route)) return;
      order.splice(order.indexOf(source.route), 1);
      order.splice(order.indexOf(route) + (after ? 1 : 0), 0, source.route);
      this.saveFolderDocuments(project, folder, order, source.route);
    });
  }

  private makeDocumentMenu(button: HTMLButtonElement, artifact: Artifact, searching: boolean, folder: string): void {
    const showMenu = () => this.showDocumentMenu(artifact, button, searching, folder);
    button.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      showMenu();
    });
    button.addEventListener('keydown', event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        event.stopPropagation();
        showMenu();
      }
    });
  }

  private clearDropMarker(): void {
    this.dropMarker?.removeClass('docshelf-drop-before', 'docshelf-drop-after');
    this.dropMarker = undefined;
  }

  private endDrag(): void {
    this.draggedProject = null;
    this.draggedDocument = null;
    this.draggedFolder = null;
    this.clearDropMarker();
    this.results?.querySelector('.is-dragging')?.removeClass('is-dragging');
    if (this.renderAfterDrag) { this.renderAfterDrag = false; this.renderResults(); }
  }

  private renderItem(parent: HTMLElement, { artifact, excerpt }: SearchHit, searching: boolean, folders: FolderSegment[], pinnedShortcut = false): void {
    const kind = { markdown: 'Markdown', html: 'HTML', github: 'GitHub Markdown', claude: 'Claude artifact' }[artifact.kind];
    const icon = { markdown: 'file-text', html: 'file-code', github: 'github', claude: 'globe' }[artifact.kind];
    const label = documentLabel(artifact);
    const folder = folders.at(-1)?.key || ROOT_FOLDER;
    const location = [artifact.project, ...folders.length ? [folders.map(folder => folder.name).join('/')] : []].join(' › ');
    const unread = this.plugin.isUnread(artifact);
    const pinned = this.plugin.isPinned(artifact);
    const button = parent.createEl('button', { cls: 'docshelf-item', attr: { type: 'button', 'aria-label': label.name, 'aria-description': [pinned ? 'Pinned' : '', unread ? 'Unread' : '', label.title, kind, searching || pinnedShortcut ? location : '', searching ? excerpt : ''].filter(Boolean).join('. ') } });
    button.toggleClass('docshelf-search-result', searching);
    button.toggleClass('docshelf-unread', unread);
    button.toggleClass('docshelf-pinned-item', pinnedShortcut);
    if (pinned) button.setAttribute('data-pinned', 'true');
    button.dataset.route = artifact.route;
    setTooltip(button, [label.title, `${label.name} (${kind})`].filter(Boolean).join('\n'), { placement: 'right' });
    const heading = button.createDiv({ cls: 'docshelf-item-heading' });
    setIcon(heading.createSpan({ cls: 'docshelf-item-icon', attr: { 'aria-hidden': 'true' } }), icon);
    heading.createSpan({ text: label.name, cls: 'docshelf-item-title' });
    if (pinned) setIcon(heading.createSpan({ cls: 'docshelf-pin-icon', attr: { 'aria-label': 'Pinned', role: 'img' } }), 'pin');
    if (unread) heading.createSpan({ cls: 'docshelf-unread-dot', attr: { 'aria-hidden': 'true' } });
    if (label.title) heading.createSpan({ text: label.title, cls: 'docshelf-item-subtitle' });
    if (searching || pinnedShortcut) {
      if (searching && excerpt) button.createSpan({ text: excerpt, cls: 'docshelf-item-description' });
      button.createSpan({ text: location, cls: 'docshelf-item-project' });
    } else if (this.canReorder) this.makeDocumentSortable(button, artifact, folder);
    this.makeDocumentMenu(button, artifact, searching || pinnedShortcut, folder);
    button.onclick = () => { void this.plugin.openArtifact(artifact); };
  }
}

export class SearchModal extends FuzzySuggestModal<SearchHit> {
  private coverage: HTMLElement;
  constructor(private plugin: DocShelfPlugin) {
    super(plugin.app);
    this.setPlaceholder('Search DocShelf…');
    this.coverage = this.modalEl.createDiv({ cls: 'docshelf-search-note docshelf-muted', attr: { role: 'note' } });
    this.coverage.hidden = true;
  }
  getItems(): SearchHit[] { return this.plugin.search.search(''); }
  getItemText(hit: SearchHit): string { return `${hit.artifact.title} — ${hit.artifact.project}`; }
  getSuggestions(query: string): FuzzyMatch<SearchHit>[] {
    const details = searchCoverageDetails(this.plugin);
    this.coverage.hidden = !query.trim() || !details;
    this.coverage.setText('Limited text search');
    this.coverage.setAttribute('title', details);
    this.coverage.setAttribute('aria-label', details);
    return this.plugin.search.search(query).map(item => ({ item, match: { score: 0, matches: [] } }));
  }
  renderSuggestion(value: FuzzyMatch<SearchHit>, el: HTMLElement): void {
    const hit = value.item;
    el.createDiv({ text: hit.artifact.title });
    el.createDiv({ text: [hit.artifact.project, hit.excerpt].filter(Boolean).join(' · '), cls: 'docshelf-muted' });
  }
  onChooseItem(hit: SearchHit): void { void this.plugin.openArtifact(hit.artifact); }
}
