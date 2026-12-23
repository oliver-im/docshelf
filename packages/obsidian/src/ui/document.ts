import { isMissingFile } from '../core/files';
import { ItemView, Menu, Notice, setIcon, setTooltip, type App, type WorkspaceLeaf, type ViewStateResult } from 'obsidian';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type DocShelfPlugin from '../main';
import type { Artifact, LineRange } from '../core/types';
import { message } from '../core/types';
import { parseLineFragment } from '@docshelf/core/line-permalinks';
import { checkRange, createAgentReference, createPermalink, parseRange } from '../core/protocol';
import { sourceLines } from '../core/markdown';
import { SOURCE_LINES_ATTRIBUTE } from '../core/server';
import { LineSelection } from './lines';
import { ReportPointer } from './report-pointer';
import { HtmlTextEditor } from './html-text-editor';
import { renderReading } from './render';
import { webFrame } from 'electron';
import { session, webContents } from '@electron/remote';

export const DOCUMENT_VIEW = 'docshelf-document';
interface DocumentState extends Record<string, unknown> { route?: string; mode?: 'reading' | 'source'; lines?: string; hash?: string; query?: string }
interface Webview extends HTMLElement { src: string; getURL(): string; reload(): void; executeJavaScript(script: string): Promise<unknown>; getWebContentsId(): number }

type ReportGuest = NonNullable<ReturnType<typeof webContents.fromId>>;
interface ReportReference { range: LineRange; spans: string[] }

declare global {
  interface HTMLElementTagNameMap { webview: Webview }
}

export class DocumentView extends ItemView {
  artifact: Artifact | null = null;
  range: LineRange | null = null;
  private mode: 'reading' | 'source' = 'reading';
  private source = '';
  private body!: HTMLElement;
  private status!: HTMLElement;
  private modeAction?: HTMLElement;
  private revealAction?: HTMLElement;
  private editAction?: HTMLElement;
  private textEditor?: HtmlTextEditor;
  get isEditingText(): boolean { return !!this.textEditor; }
  private historyCheckpointed = false;
  private referenceMenu: Menu | null = null;
  // A local report's text selection, which the header copy actions cite.
  private reportWebview: Webview | null = null;
  private reportSelection: ReportReference | null = null;
  private selectionCheck: Promise<void> | null = null;
  private selectionPending = false;
  private reportGeneration = 0;
  private selectionToken = `docshelf-selection-${randomBytes(16).toString('hex')}`;
  private highlightKey = '';
  private highlightGeneration = 0;
  private reportPointer: ReportPointer | null = null;
  private unsubscribe?: () => void;
  private generation = 0;
  private closed = false;
  private route = '';
  private page = 0;
  private hash = '';
  private query = '';
  private lastRevision = '';
  private releaseReportNavigation?: () => void;
  private localReportIdentity = '';
  private localPartition = `docshelf-local-${randomBytes(16).toString('hex')}`;
  private remotePartition = `docshelf-remote-${randomBytes(16).toString('hex')}`;

  constructor(leaf: WorkspaceLeaf, private plugin: DocShelfPlugin) { super(leaf); this.navigation = true; }
  getViewType(): string { return DOCUMENT_VIEW; }
  getDisplayText(): string { return this.artifact?.title || 'DocShelf document'; }
  getIcon(): string { return 'file-text'; }
  getState(): DocumentState { return { route: this.route, mode: this.mode, lines: this.range ? `${this.range.start}-${this.range.end}` : undefined, hash: this.hash || undefined, query: this.query || undefined }; }

  async setState(value: unknown, result: ViewStateResult): Promise<void> {
    const state = (value || {}) as DocumentState;
    const route = typeof state.route === 'string' ? state.route : '';
    const query = typeof state.query === 'string' ? state.query : '';
    if (this.textEditor) {
      if (route === this.route && query === this.query) return;
      if (!this.historyCheckpointed && !this.textEditor.preserve()) return;
      this.closeTextEditor();
    }
    // Obsidian records view-type changes itself; same-view document changes
    // must opt in. Report queries can select another session of the same file.
    // Reloads, modes and source selections do not create history entries.
    if (route !== this.route || query !== this.query) result.history = true;
    this.route = route;
    this.query = query;
    this.mode = state.mode === 'source' ? 'source' : 'reading';
    this.hash = typeof state.hash === 'string' ? state.hash : '';
    try { this.range = parseRange(state.lines); } catch { this.range = null; }
    await this.loadDocument();
    await super.setState(value, result);
  }

  async onOpen(): Promise<void> {
    this.closed = false;
    this.guardEditorNavigation();
    this.contentEl.addClass('docshelf-document');
    // Match the native Markdown view's actions and order so shared actions keep
    // their header positions across document types; later ones sit further left.
    this.addAction('settings', 'Configure DocShelf', () => this.plugin.showSettings());
    this.addAction('link', 'Copy DocShelf link', () => { void this.copyLink(); });
    this.addAction('quote', 'Copy source reference', () => { void this.copyReference(); });
    this.revealAction = this.addAction('folder-open', 'Reveal source', () => { if (this.artifact) void this.plugin.revealArtifact(this.artifact); });
    this.modeAction = this.addAction('code-2', 'Switch to source view', () => this.setMode(this.mode === 'source' ? 'reading' : 'source'));
    this.editAction = this.addAction('pencil', 'Edit text', () => this.startTextEditor());
    this.addAction('refresh-cw', 'Reload', () => { if (this.textEditor) return; if (this.artifact) this.plugin.invalidate(this.artifact); void this.loadDocument(); });
    this.updateActions(false);
    this.unsubscribe = this.plugin.subscribe(() => {
      if (!this.textEditor && !this.plugin.loading && this.lastRevision !== this.plugin.documentRevision(this.route)) void this.loadDocument();
    });
  }
  async onClose(): Promise<void> {
    this.closed = true;
    this.generation++;
    this.unsubscribe?.();
    this.closeTextEditor(true);
    this.clearContent();
  }

  private guardEditorNavigation(): void {
    const leaf = this.leaf;
    // A different view type closes this editor before setState runs.
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Retain the exact host method for restoration.
    const originalSetState = leaf.setViewState;
    const setState: typeof leaf.setViewState = async (state, ephemeral) => {
      if (leaf.view === this && state.type !== DOCUMENT_VIEW && !this.historyCheckpointed && !this.prepareEditorNavigation()) return;
      await originalSetState.call(leaf, state, ephemeral);
    };
    leaf.setViewState = setState;
    this.register(() => { if (leaf.setViewState === setState) leaf.setViewState = originalSetState; });

    // The host moves the Back/Forward stacks before calling setViewState.
    // Guard this leaf's history entry point, without changing either stack.
    const history = (leaf as WorkspaceLeaf & { history?: { go(steps: number): Promise<void> } }).history;
    if (typeof history?.go === 'function') {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- Retain the exact host method for restoration.
      const originalGo = history.go;
      const go = async (steps: number) => {
        if (leaf.view !== this || !this.textEditor) return originalGo.call(history, steps);
        if (!this.prepareEditorNavigation()) return;
        this.historyCheckpointed = true;
        // Obsidian calls setViewState synchronously before awaiting it.
        try { return originalGo.call(history, steps); } finally { this.historyCheckpointed = false; }
      };
      history.go = go;
      this.register(() => { if (history.go === go) history.go = originalGo; });
    }

    // Protect ordinary tab closes. On plugin disable the host unregisters our
    // view first. Let teardown proceed and make a last checkpoint in onClose.
    const registry = (this.app as App & { viewRegistry?: { getViewCreatorByType?(type: string): unknown } }).viewRegistry;
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Retain the exact host method for restoration.
    const originalDetach = leaf.detach;
    const detach = () => {
      if (leaf.view === this && registry?.getViewCreatorByType?.(DOCUMENT_VIEW) && !this.prepareEditorNavigation()) return;
      originalDetach.call(leaf);
    };
    leaf.detach = detach;
    this.register(() => { if (leaf.detach === detach) leaf.detach = originalDetach; });
  }

  private prepareEditorNavigation(): boolean {
    if (!this.textEditor || this.textEditor.preserve()) return true;
    new Notice('The HTML editor is still open. Finish composing or verify the draft before leaving.');
    return false;
  }

  private clearContent(): void {
    this.resetReportState();
    this.reportPointer = null;
    this.reportWebview = null;
    this.contentEl.removeClass('docshelf-html-editing');
    this.contentEl.empty();
    this.releaseReportNavigation?.();
    this.releaseReportNavigation = undefined;
  }

  private resetReportState(): void {
    this.reportGeneration++;
    this.highlightGeneration++;
    this.selectionToken = `docshelf-selection-${randomBytes(16).toString('hex')}`;
    this.reportPointer?.stop();
    // Disconnect the hide callback before dismissing a menu for an old page.
    const menu = this.referenceMenu;
    this.referenceMenu = null;
    menu?.hide();
    this.reportSelection = null;
    this.selectionCheck = null;
    this.selectionPending = false;
    this.highlightKey = '';
  }

  async loadDocument(): Promise<void> {
    if (this.textEditor) return;
    const generation = ++this.generation;
    await this.plugin.ready;
    if (this.closed || generation !== this.generation) return;
    const revision = this.plugin.documentRevision(this.route);
    this.artifact = this.plugin.catalog?.artifacts.find(item => item.route === this.route) || null;
    // The host titles an ItemView once, before this asynchronous state names
    // the document. Refresh both titles as its FileView does after a load.
    (this as this & { titleEl?: HTMLElement }).titleEl?.setText(this.getDisplayText());
    (this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
    const identity = this.artifact?.kind === 'html'
      ? JSON.stringify([this.artifact.route, this.artifact.sourcePath, this.artifact.canonicalPath]) : '';
    if (identity !== this.localReportIdentity) {
      // Reloads retain this report's state; navigating this leaf to another
      // source must not give it the previous report's storage or capabilities.
      this.localReportIdentity = identity;
      this.localPartition = `docshelf-local-${randomBytes(16).toString('hex')}`;
    }
    if (!this.artifact) {
      this.lastRevision = revision;
      this.clearContent();
      this.updateActions(false);
      this.contentEl.createDiv({ cls: 'docshelf-document-notice' }).createEl('p', { text: 'This document is no longer registered. Open DocShelf to choose another document.', cls: 'docshelf-empty' });
      return;
    }
    // Migrate existing workspace tabs from the old local Markdown reader.
    if (this.artifact.kind === 'markdown') {
      const artifact = this.artifact;
      this.lastRevision = revision;
      if (artifact.missing) {
        this.clearContent();
        this.updateActions(false);
        this.contentEl.createDiv({ cls: 'docshelf-document-notice' }).createEl('p', { text: 'This file is unavailable. DocShelf will refresh when it returns.', cls: 'docshelf-muted' });
        return;
      }
      // Finish the host's current setViewState before replacing this view.
      // Re-entering it here lets the outer transition overwrite the new view.
      this.contentEl.win.setTimeout(() => {
        if (!this.closed && generation === this.generation && this.leaf.view === this) void this.plugin.openArtifact(artifact, this.range, this.hash, this.leaf);
      }, 0);
      return;
    }
    try {
      this.source = this.artifact.kind === 'claude' ? '' : await this.plugin.readArtifact(this.artifact);
      if (this.closed || generation !== this.generation) return;
      this.render();
      this.lastRevision = revision;
    } catch (error) {
      if (this.closed || generation !== this.generation) return;
      this.lastRevision = revision;
      this.clearContent();
      this.updateActions(false);
      const notice = this.contentEl.createDiv({ cls: 'docshelf-document-notice' });
      notice.createEl('h2', { text: this.artifact.title });
      if (isMissingFile(error) && this.artifact.sourcePath) {
        notice.createEl('p', { text: 'This file is unavailable. DocShelf will refresh when it returns.', cls: 'docshelf-muted' });
        if (!this.artifact.missing) void this.plugin.refresh();
      } else notice.createEl('p', { text: message(error), cls: 'docshelf-error', attr: { role: 'alert' } });
      notice.createEl('button', { text: 'Try again' }).onclick = () => { void this.loadDocument(); };
    }
  }

  private render(): void {
    if (!this.artifact) return;
    const artifact = this.artifact;
    const lines = sourceLines(this.source);
    if ((this.range && artifact.kind === 'html') || lines.length > 20_000) this.mode = 'source';
    this.clearContent();
    this.updateActions(true);
    this.body = this.contentEl.createDiv({ cls: 'docshelf-document-body' });
    this.status = this.contentEl.createDiv({ cls: 'docshelf-editor-status', attr: { role: 'status', 'aria-live': 'polite' } });
    if (artifact.kind === 'claude') { this.renderWebview(artifact.source, true); return; }
    let rangeError = '';
    try { checkRange(this.range, lines.length); } catch (error) { rangeError = message(error); this.range = null; }
    if (this.mode === 'reading' && artifact.kind === 'html') {
      const url = new URL(this.plugin.server.documentUrl(artifact));
      url.search = this.query;
      url.hash = this.hash;
      this.renderWebview(url.href, false);
      this.showRangeStatus(null);
    } else {
      const selection = new LineSelection(this.range, range => { this.range = range; this.updateRangeStatus(selection); this.saveState(); });
      if (this.mode === 'source' || lines.length > 20_000) this.renderSource(lines, selection);
      else renderReading(this.body, this.source, artifact, this.plugin.server, selection, href => { void this.navigate(href); });
      this.updateRangeStatus(selection);
      this.contentEl.win.requestAnimationFrame(() => {
        if (this.closed) return;
        selection.scrollToSelection();
        if (this.hash && !this.range) this.scrollToHash(this.hash);
      });
    }
    if (rangeError) this.showProblem(rangeError);
  }

  private closeTextEditor(forced = false): void {
    if (!this.textEditor) return;
    this.textEditor.dispose(forced);
    this.textEditor = undefined;
    // Report loading is asynchronous. Do not leave the disposed controls
    // accepting input that would not reach the already-closed draft.
    this.clearContent();
  }

  private startTextEditor(): void {
    if (this.artifact?.kind !== 'html' || this.textEditor) return;
    this.generation++;
    const artifact = this.artifact;
    this.clearContent();
    // These actions operate on the live report; the editor has its own controls.
    this.contentEl.addClass('docshelf-html-editing');
    this.updateActions(false);
    const host = this.contentEl.createDiv({ cls: 'docshelf-html-edit-host' });
    try {
      this.textEditor = new HtmlTextEditor(host, this.plugin, artifact, saved => {
        this.closeTextEditor();
        if (saved) this.plugin.scheduleRefresh();
        void this.loadDocument();
      });
    } catch (err) {
      this.render();
      this.showProblem(message(err));
    }
  }

  private setMode(mode: 'reading' | 'source'): void {
    if (!this.artifact || this.textEditor) return;
    this.mode = mode;
    if (mode === 'reading' && this.artifact.kind === 'html') this.range = null;
    if (mode === 'source' && this.reportSelection) this.range = this.reportSelection.range;
    this.page = this.range ? Math.floor((this.range.start - 1) / 400) : 0;
    this.render();
    this.saveState();
  }

  private updateActions(rendered: boolean): void {
    this.revealAction?.toggle(!!this.artifact?.sourcePath);
    this.editAction?.toggle(rendered && this.artifact?.kind === 'html');
    if (!this.modeAction) return;
    this.modeAction.toggle(rendered && this.artifact?.kind !== 'claude');
    const source = this.mode === 'source';
    setIcon(this.modeAction, source ? 'book-open' : 'code-2');
    setTooltip(this.modeAction, !source ? 'Switch to source view' : this.artifact?.kind === 'html' ? 'Switch to report view' : 'Switch to reading view');
  }

  private showProblem(text: string): void {
    this.status.setText(text);
    this.status.addClass('docshelf-editor-problem');
  }

  private renderSource(lines: string[], selection: LineSelection): void {
    if (this.range && (this.range.start < this.page * 400 + 1 || this.range.start > (this.page + 1) * 400)) this.page = Math.floor((this.range.start - 1) / 400);
    this.page = Math.min(this.page, Math.max(0, Math.ceil(lines.length / 400) - 1));
    if (lines.length > 400) {
      const pager = this.body.createDiv({ cls: 'docshelf-source-pager docshelf-toolbar' });
      const previous = pager.createEl('button', { text: 'Previous lines' });
      previous.disabled = this.page === 0;
      previous.onclick = () => { this.page--; this.range = null; this.render(); };
      pager.createSpan({ text: `${this.page * 400 + 1}–${Math.min((this.page + 1) * 400, lines.length)} of ${lines.length}` });
      const next = pager.createEl('button', { text: 'Next lines' });
      next.disabled = (this.page + 1) * 400 >= lines.length;
      next.onclick = () => { this.page++; this.range = null; this.render(); };
    }
    const source = this.body.createDiv({ cls: 'docshelf-source-view' });
    for (let index = this.page * 400; index < Math.min((this.page + 1) * 400, lines.length); index++) {
      const row = source.createDiv({ cls: 'docshelf-source-row' });
      selection.addButton(row, index + 1);
      row.createEl('code', { text: lines[index] || ' ' });
    }
    if (!lines.length) source.createEl('p', { text: 'This document is empty.' });
  }

  private renderWebview(url: string, remote: boolean): void {
    // Keep the guest detached in this view's document until its guards are ready.
    const webview = this.body.ownerDocument.adoptNode(createEl('webview'));
    webview.addClass('docshelf-webview');
    webview.setAttribute('partition', remote ? this.remotePartition : this.localPartition);
    webview.setAttribute('webpreferences', 'contextIsolation=yes,sandbox=yes,nodeIntegration=no,webSecurity=yes');
    webview.setAttribute('src', url);
    webview.setAttribute('aria-label', this.artifact?.title || 'Document');
    if (!remote) {
      // DOM webview will-navigate events cannot cancel navigation. Guard this
      // view's private session before attaching the guest, using the async
      // request callback (also safe across Electron's remote bridge).
      const requests = session.fromPartition(this.localPartition).webRequest;
      const document = new URL(url);
      const filter = { urls: ['<all_urls>'] };
      requests.onBeforeRequest(filter, (details, callback) => {
        if (this.closed || !webview.isConnected) { callback({ cancel: true }); return; }
        if (details.resourceType !== 'mainFrame') { callback({ cancel: details.resourceType === 'subFrame' }); return; }
        let destination: URL;
        try { destination = new URL(details.url); } catch { callback({ cancel: true }); return; }
        if (destination.origin === document.origin && destination.pathname === document.pathname && !destination.username && !destination.password) {
          // location.search uses the report's read URL, bypassing rewritten
          // links. Route query changes through host state and native history.
          if (this.artifact && destination.search !== this.query) {
            callback({ cancel: true });
            void this.plugin.openArtifact(this.artifact, parseLineFragment(destination.hash), destination.hash, this.leaf, destination.search).catch(error => new Notice(message(error)));
            return;
          }
          callback({}); return;
        }
        callback({ cancel: true });
        const target = this.plugin.server.navigationTarget(details.url);
        if (target) {
          void this.plugin.openArtifact(target.artifact, parseLineFragment(target.hash), target.hash, this.leaf, target.query).catch(error => new Notice(message(error)));
        } else if (destination.origin !== document.origin && ['http:', 'https:'].includes(destination.protocol)) {
          this.plugin.openExternal(destination.href);
        }
      });
      this.releaseReportNavigation = () => requests.onBeforeRequest(filter, null);
    }
    if (!remote) {
      this.reportWebview = webview;
      const pointer = this.reportPointer = new ReportPointer(webview, () => reportGuest(webview));
      // Selection changes inside the report log this page's token from the
      // isolated world; report scripts can neither see nor forge it.
      webview.addEventListener('dom-ready', () => {
        if (this.closed || webview !== this.reportWebview) return;
        // The guest can reload itself without replacing the host's webview.
        this.resetReportState();
        this.showRangeStatus(null);
        const generation = this.reportGeneration;
        const guest = reportGuest(webview);
        if (!guest) return;
        // Obsidian's own menu for right-clicks in webviews would open beside the
        // reference menu. Obsidian's Web viewer opts out the same way.
        try { guest.noContextMenu = true; } catch { return; }
        void inReport(guest, reportWatchScript(this.selectionToken)).then(() => {
          if (generation === this.reportGeneration) void this.checkSelection(webview);
        }).catch(() => null);
      });
      webview.addEventListener('console-message', (event: Event) => {
        if (this.closed || webview !== this.reportWebview) return;
        const { message } = event as Event & { message: string };
        if (message === this.selectionToken) void this.checkSelection(webview);
        else if (message === `${this.selectionToken}:down`) pointer.down();
        else if (message === `${this.selectionToken}:copy`) {
          const generation = this.reportGeneration;
          void this.checkSelection(webview).then(() => {
            const range = this.reportSelection?.range;
            if (generation === this.reportGeneration && range) void this.copyReference(range);
          });
        }
        const up = message.startsWith(`${this.selectionToken}:up:`) && /^(-?\d{1,6}),(-?\d{1,6})$/.exec(message.slice(this.selectionToken.length + 4));
        if (up) pointer.up(Number(up[1]), Number(up[2]));
      });
      // Electron reports right-clicks inside the report. One that reaches this
      // element instead, before a new report accepts input, opens the same menu.
      webview.addEventListener('context-menu', (event: Event) => {
        // Electron reports window coordinates unscaled by Obsidian's zoom.
        const { x, y } = (event as Event & { params: { x: number; y: number } }).params;
        const zoom = webFrame.getZoomFactor();
        void this.showReportMenu(webview, x / zoom, y / zoom);
      });
      webview.addEventListener('contextmenu', event => { event.preventDefault(); void this.showReportMenu(webview, event.clientX, event.clientY); });
    }
    webview.addEventListener('did-fail-load', (event: Event) => {
      const failure = event as Event & { errorCode: number; isMainFrame: boolean };
      if (failure.errorCode === -3 || failure.isMainFrame === false || !remote && failure.errorCode === -20) return;
      this.showProblem(remote ? 'The published artifact could not load. Check the network connection and source URL.' : 'The HTML viewer could not load this document. Reload to try again.');
    });
    this.body.appendChild(webview);
  }

  // Opens the reference menu for a point in this document's CSS pixels.
  private async showReportMenu(webview: Webview, x: number, y: number): Promise<void> {
    const artifact = this.artifact;
    const generation = this.reportGeneration;
    if (!artifact || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const bounds = webview.getBoundingClientRect();
    let found: { text?: unknown; reference?: unknown } | null = null;
    try {
      const guest = reportGuest(webview);
      if (guest) {
        const scale = webFrame.getZoomFactor() / guest.getZoomFactor();
        found = await inReport(guest, reportPointScript(Math.round((x - bounds.left) * scale), Math.round((y - bounds.top) * scale))) as { text?: unknown; reference?: unknown } | null;
      }
    } catch { /* Cite the whole report. */ }
    if (this.closed || webview !== this.reportWebview || generation !== this.reportGeneration || !webview.isConnected || artifact !== this.artifact) return;
    const reference = this.readReference(found?.reference);
    const range = reference?.range || null;
    // Right-clicks inside the report never reach an open menu's close handler.
    this.referenceMenu?.hide();
    this.showRangeStatus(range);
    void this.highlightReport(webview, reference?.spans || []);
    // Clicks and keys inside the report never reach the host, so cover and focus
    // it while the menu is open: the menu closes on a click there or on Escape,
    // and a right-click moves it.
    const layer = this.body.createDiv({ cls: 'docshelf-report-layer', attr: { tabindex: '-1' } });
    layer.addEventListener('contextmenu', event => { event.preventDefault(); void this.showReportMenu(webview, event.clientX, event.clientY); });
    // Obsidian's own menu closes on clicks and keys that reach the layer. A
    // native menu that macOS never shows, such as a second one for the same
    // right-click, never reports closing and would leave the layer in place.
    const menu = new Menu().setUseNativeMenu(false);
    // This replaces Obsidian's menu, which offered Copy for selected text.
    if (found?.text === true) {
      menu.addItem(item => item.setTitle('Copy').setIcon('copy').onClick(() => { void this.copyReportText(webview); })).addSeparator();
    }
    menu
      .addItem(item => item.setTitle('Copy DocShelf link').setIcon('link').onClick(() => this.copyLink(range)))
      .addItem(item => item.setTitle('Copy source reference').setIcon('quote').onClick(() => this.copyReference(range)))
      .addItem(item => item.setTitle('Reveal source').setIcon('folder-open').onClick(() => { void this.plugin.revealArtifact(artifact); }));
    this.referenceMenu = menu;
    menu.onHide(() => {
      const focused = layer.contains(layer.doc.activeElement);
      layer.remove();
      if (focused) webview.focus();
      if (this.referenceMenu !== menu) return;
      this.referenceMenu = null;
      this.showReportSelection(webview);
    });
    menu.showAtPosition({ x, y }, webview.ownerDocument);
    layer.focus();
  }

  // Copies the report's selected text, with its markup for rich pastes.
  private async copyReportText(webview: Webview): Promise<void> {
    const guest = reportGuest(webview);
    const found = guest ? await inReport(guest, REPORT_COPY_SCRIPT).catch(() => null) : null;
    const { text, html } = (found || {}) as { text?: unknown; html?: unknown };
    if (typeof text !== 'string' || typeof html !== 'string') return;
    try { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]); }
    catch { new Notice('Could not access the clipboard.'); }
  }

  // Reads the report's selection again, repeating if it changed meanwhile.
  private async checkSelection(webview: Webview): Promise<void> {
    if (this.closed || webview !== this.reportWebview) return;
    if (this.selectionCheck) { this.selectionPending = true; return this.selectionCheck; }
    const generation = this.reportGeneration;
    const check = (async () => {
      do {
        this.selectionPending = false;
        const guest = reportGuest(webview);
        const found = guest ? await inReport(guest, REPORT_SELECTION_SCRIPT).catch(() => 'same') : 'same';
        if (this.closed || webview !== this.reportWebview || generation !== this.reportGeneration) return;
        if (found === 'same') continue;
        this.reportSelection = this.readReference(found);
        if (!this.referenceMenu) this.showReportSelection(webview);
      } while (this.selectionPending);
    })();
    this.selectionCheck = check;
    try { await check; } finally { if (this.selectionCheck === check) this.selectionCheck = null; }
  }

  private showReportSelection(webview: Webview): void {
    this.showRangeStatus(this.reportSelection?.range || null, () => { void this.clearReportSelection(webview); });
    void this.highlightReport(webview, this.reportSelection?.spans || []);
  }

  private async clearReportSelection(webview: Webview): Promise<void> {
    this.reportSelection = null;
    this.showReportSelection(webview);
    const guest = reportGuest(webview);
    if (guest) await inReport(guest, REPORT_CLEAR_SCRIPT).catch(() => null);
  }

  // The highlight is a stylesheet on the tagged spans, so it scrolls with the
  // report without changing its document.
  private async highlightReport(webview: Webview, spans: string[]): Promise<void> {
    const generation = ++this.highlightGeneration;
    const previous = this.highlightKey;
    this.highlightKey = '';
    const guest = reportGuest(webview);
    if (!guest) return;
    const accent = this.themeColor('--interactive-accent', 'rgb(127, 109, 242)');
    try {
      if (previous) await guest.removeInsertedCSS(previous);
      if (generation !== this.highlightGeneration) return;
      await inReport(guest, placeCopyScript(spans, accent, this.themeColor('--text-on-accent', 'rgb(255, 255, 255)')));
      if (!spans.length || generation !== this.highlightGeneration) return;
      const key = await guest.insertCSS(highlightCss(spans, accent));
      if (generation === this.highlightGeneration && webview === this.reportWebview) this.highlightKey = key;
      else await guest.removeInsertedCSS(key);
    } catch { /* The report navigated or closed. */ }
  }

  private themeColor(variable: string, fallback: string): string {
    const probe = this.contentEl.createDiv();
    probe.setCssStyles({ color: `var(${variable})` });
    const color = this.contentEl.win.getComputedStyle(probe).color;
    probe.remove();
    return /^rgba?\([\d.,\s%]+\)$/.test(color) ? color : fallback;
  }

  private readReference(found: unknown): ReportReference | null {
    const value = (found || {}) as { lines?: unknown; spans?: unknown };
    const [start, end] = Array.isArray(value.lines) ? value.lines as unknown[] : [];
    if (!Number.isInteger(start) || !Number.isInteger(end) || (start as number) < 1 || (end as number) < (start as number) || (end as number) > sourceLines(this.source).length) return null;
    const range = { start: start as number, end: end as number };
    const spans = (Array.isArray(value.spans) ? value.spans as unknown[] : []).filter((span): span is string => {
      const match = typeof span === 'string' ? /^(\d{1,7})-(\d{1,7})$/.exec(span) : null;
      return !!match && Number(match[1]) >= range.start && Number(match[2]) <= range.end;
    });
    return { range, spans: spans.slice(0, MAX_HIGHLIGHT_SPANS) };
  }

  private showRangeStatus(range: LineRange | null, clear?: () => void): void {
    this.status.empty();
    this.status.removeClass('docshelf-editor-problem');
    if (this.mode === 'reading' && this.artifact?.kind === 'html' && !this.plugin.settings.runHtmlScripts) this.status.createSpan({ text: 'Report scripts are disabled' });
    if (!range) return;
    this.status.createSpan({ text: range.start === range.end ? `Source line ${range.start}` : `Source lines ${range.start}–${range.end}`, cls: 'docshelf-reference-label' });
    if (clear) this.status.createEl('button', { text: 'Clear selection' }).onclick = clear;
  }

  private async currentRange(): Promise<LineRange | null> {
    if (this.mode !== 'reading' || this.artifact?.kind !== 'html') return this.range;
    if (this.reportWebview) await this.checkSelection(this.reportWebview);
    return this.reportSelection?.range || null;
  }

  private updateRangeStatus(selection: LineSelection): void {
    this.showRangeStatus(this.range, () => selection.clear());
  }
  private saveState(): void { this.app.workspace.requestSaveLayout(); }

  async copyLink(range?: LineRange | null): Promise<void> {
    if (range === undefined) range = await this.currentRange();
    if (!this.artifact) return;
    try { await navigator.clipboard.writeText(createPermalink(this.plugin.vaultIdentity(), this.artifact, range)); new Notice('DocShelf link copied.'); }
    catch { new Notice('Could not access the clipboard.'); }
  }
  async copyReference(range?: LineRange | null): Promise<void> {
    if (range === undefined) range = await this.currentRange();
    if (!this.artifact) return;
    try { await navigator.clipboard.writeText(createAgentReference(this.artifact, range)); new Notice('Source reference copied.'); }
    catch { new Notice('Could not access the clipboard.'); }
  }

  private scrollToHash(hash: string): void {
    try {
      const id = decodeURIComponent(hash.slice(1));
      this.body.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' });
    } catch { /* Invalid fragments do not navigate. */ }
  }

  private async navigate(href: string): Promise<void> {
    if (!this.artifact || !href) return;
    if (href.startsWith('#')) {
      const range = parseLineFragment(href);
      if (range) { this.range = range; this.render(); this.saveState(); } else this.scrollToHash(href);
      return;
    }
    if (/^https?:\/\//i.test(href)) { this.plugin.openExternal(href); return; }
    if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) { new Notice('This link type is not supported.'); return; }
    if (this.artifact.kind === 'github') {
      try { this.plugin.openExternal(new URL(href, this.artifact.linkBaseUrl).href); } catch { new Notice('Invalid link.'); }
      return;
    }
    try {
      const [beforeHash, fragment = ''] = href.split('#');
      const candidate = path.resolve(path.dirname(this.artifact.sourcePath!), decodeURIComponent(beforeHash.split('?')[0]));
      const target = this.plugin.catalog?.artifacts.find(item => item.sourcePath === candidate || item.canonicalPath === candidate);
      if (!target) { new Notice('Register this document in the shelf to open it here.'); return; }
      const hash = fragment ? `#${fragment}` : '';
      const query = new URL(href, 'https://docshelf.invalid/').search;
      await this.plugin.openArtifact(target, parseLineFragment(hash), hash, this.leaf, query);
    } catch { new Notice('Could not resolve this document link.'); }
  }
}

// Electron reserves world 0 for the page and 999 for preload scripts.
const REFERENCE_WORLD = 1001;
const MAX_HIGHLIGHT_SPANS = 500;

function reportGuest(webview: Webview): ReportGuest | null {
  try { return webContents.fromId(webview.getWebContentsId()) || null; } catch { return null; }
}

// Scripts run in an isolated world, which works with report scripts disabled
// and which report scripts cannot alter. Apart from the copy button beside a
// highlight, they only read the report and return JSON that the host validates.
async function inReport(guest: ReportGuest, script: string): Promise<unknown> {
  return JSON.parse(String(await guest.executeJavaScriptInIsolatedWorld(REFERENCE_WORLD, [{ code: `JSON.stringify((() => { ${REPORT_LIBRARY} ${script} })())` }])));
}

// A reference cites the lines from its first block to its last. It highlights
// the outermost block-level elements within those lines, or inline ones when a
// range has no blocks.
const REPORT_LIBRARY = `
  const name = ${JSON.stringify(SOURCE_LINES_ATTRIBUTE)};
  const spanOf = element => element.getAttribute(name).split('-').map(Number);
  const inline = element => ['inline', 'contents'].includes(getComputedStyle(element).display);
  const block = node => {
    let fallback = null;
    for (let element = node && node.nodeType === 1 ? node : node && node.parentElement; element; element = element.parentElement) {
      if (!element.hasAttribute(name)) continue;
      if (!inline(element)) return element;
      fallback = fallback || element;
    }
    return fallback;
  };
  const within = ([start, end], blocks) => {
    const chosen = [];
    for (const element of document.querySelectorAll('[' + name + ']')) {
      const [a, b] = spanOf(element);
      if (a < start || b > end || chosen.at(-1)?.contains(element) || blocks && inline(element)) continue;
      chosen.push(element);
    }
    return chosen;
  };
  const reference = (first, last) => {
    const [a, b] = spanOf(first), [c, d] = spanOf(last);
    const lines = [Math.min(a, c), Math.max(b, d)];
    const elements = within(lines, true);
    return { lines, spans: [...new Set((elements.length ? elements : within(lines, false)).map(element => element.getAttribute(name)))].slice(0, ${MAX_HIGHLIGHT_SPANS}) };
  };
  // The text a range actually covers: a triple-click ends at the start of the
  // next block, which it does not select.
  const covered = range => {
    const nodes = [];
    const root = range.commonAncestorContainer;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = root.nodeType === 3 ? root : walker.nextNode(); node; node = node === root ? null : walker.nextNode()) {
      if (!node.data.trim() || !range.intersectsNode(node)) continue;
      if (node === range.startContainer && range.startOffset >= node.data.length || node === range.endContainer && range.endOffset === 0) continue;
      nodes.push(node);
    }
    return nodes;
  };
  const selected = () => {
    const selection = getSelection();
    const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
    if (!range) return null;
    const nodes = covered(range);
    const first = block(nodes[0] || range.startContainer);
    const last = block(nodes.at(-1) || range.endContainer);
    return first && last ? { range, first, last } : null;
  };
`;

// Also reports whether there is selected text to copy.
function reportPointScript(x: number, y: number): string {
  return `
    const text = getSelection().toString().trim() !== '';
    const selection = selected();
    if (selection && [...selection.range.getClientRects()].some(r => ${x} >= r.left && ${x} <= r.right && ${y} >= r.top && ${y} <= r.bottom)) return { text, reference: reference(selection.first, selection.last) };
    const element = block(document.elementFromPoint(${x}, ${y}));
    return { text, reference: element && reference(element, element) };
  `;
}

function reportWatchScript(token: string): string {
  return `
    if (!window.docshelfWatching) {
      const token = ${JSON.stringify(token)};
      document.addEventListener('selectionchange', () => console.debug(token));
      // The copy button beside a highlighted reference. It is part of the report
      // so that it scrolls with it. The closed shadow protects its contents;
      // the shared host element still needs validation before a trusted click.
      const copyHost = document.createElement('docshelf-copy');
      const hostStyle = 'all: initial !important; position: absolute !important; z-index: 2147483647 !important; display: block !important;';
      let placedStyle = '', placedBox = null;
      const copyButton = document.createElement('button');
      copyButton.type = 'button';
      copyButton.title = 'Copy source reference';
      copyButton.setAttribute('aria-label', 'Copy source reference');
      const svg = 'http://www.w3.org/2000/svg';
      const icon = document.createElementNS(svg, 'svg');
      for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) icon.setAttribute(key, value);
      const rect = document.createElementNS(svg, 'rect');
      for (const [key, value] of Object.entries({ width: '14', height: '14', x: '8', y: '8', rx: '2' })) rect.setAttribute(key, value);
      const path = document.createElementNS(svg, 'path');
      path.setAttribute('d', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2');
      icon.append(rect, path);
      copyButton.append(icon);
      const copyStyle = document.createElement('style');
      copyStyle.textContent = 'button { all: initial; box-sizing: border-box; display: flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 4px; cursor: pointer; background: var(--accent); color: var(--on-accent); } button:hover { filter: brightness(1.12); } button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; } svg { width: 13px; height: 13px; }';
      copyHost.attachShadow({ mode: 'closed' }).append(copyStyle, copyButton);
      // Pressing it must not move the report's selection or focus.
      copyButton.addEventListener('mousedown', event => event.preventDefault());
      copyButton.addEventListener('click', event => {
        if (!event.isTrusted || !placedBox || copyHost.parentElement !== document.documentElement || copyHost.getAttribute('style') !== placedStyle) return;
        const box = copyHost.getBoundingClientRect();
        if (['x', 'y', 'width', 'height'].some(key => Math.abs(box[key] - placedBox[key]) > 1)) return;
        if (event.detail && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) return;
        // An ancestor can conceal or transform the otherwise isolated button.
        const rootStyle = getComputedStyle(document.documentElement);
        if (rootStyle.opacity !== '1' || rootStyle.visibility !== 'visible' || ['filter', 'transform', 'perspective', 'clipPath', 'maskImage'].some(key => rootStyle[key] !== 'none')) return;
        console.debug(token + ':copy');
      });
      let copied = [], copySpans = [];
      // Beside the first line, and while that scrolls away, at the top of the
      // view for as long as the reference is on screen.
      const placeCopy = () => {
        const first = copied[0], last = copied.at(-1);
        if (!first || !first.isConnected || !last.isConnected) { placedBox = null; copyHost.remove(); return; }
        const box = first.getBoundingClientRect(), end = last.getBoundingClientRect(), style = getComputedStyle(first);
        const size = 22;
        const line = Math.min(parseFloat(style.lineHeight) || 1.2 * parseFloat(style.fontSize) || size, box.height);
        const top = Math.min(Math.max(box.top + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0) + (line - size) / 2, 8), end.bottom - size);
        // Rebuild the whole style rather than accepting report-authored changes
        // when a later scroll or selection places the button again.
        copyHost.setAttribute('style', hostStyle + ' left: ' + (Math.max(box.left - size - 8, 2) + scrollX) + 'px !important; top: ' + (top + scrollY) + 'px !important;');
        if (copyHost.parentElement !== document.documentElement) document.documentElement.append(copyHost);
        placedStyle = copyHost.getAttribute('style');
        placedBox = copyHost.getBoundingClientRect();
      };
      const refreshCopy = () => {
        const elements = copySpans.length ? [...document.querySelectorAll(copySpans.map(span => '[' + name + '="' + span + '"]').join(', '))] : [];
        copied = elements.filter(element => !elements.some(other => other !== element && other.contains(element)));
        placeCopy();
      };
      window.docshelfPlaceCopy = (spans, accent, onAccent) => {
        copySpans = spans;
        copyButton.style.setProperty('--accent', accent);
        copyButton.style.setProperty('--on-accent', onAccent);
        refreshCopy();
      };
      addEventListener('scroll', placeCopy, { capture: true, passive: true });
      addEventListener('resize', placeCopy);
      // Selection endpoints alone do not identify their source blocks after a
      // report changes its DOM. Ignore our own host/placement mutations.
      new MutationObserver(records => {
        const changed = records.some(record => record.target !== copyHost && !(record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].every(node => node === copyHost)));
        if (!changed) return;
        if (window.docshelfSelection) window.docshelfSelection.bounds = null;
        refreshCopy();
        console.debug(token);
      }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [name, 'style', 'class', 'hidden'] });
      // Trusted primary-button presses and releases, for ReportPointer.
      const reportPress = event => event.isTrusted && event.button === 0 && event.target !== copyHost;
      addEventListener('pointerdown', event => { if (reportPress(event)) console.debug(token + ':down'); }, true);
      addEventListener('pointerup', event => { if (reportPress(event)) console.debug(token + ':up:' + Math.round(event.clientX) + ',' + Math.round(event.clientY)); }, true);
      // A double- or triple-click that moves slightly selects whole words or
      // paragraphs up to the pointer, and the space below a block counts as
      // the next one. End such a selection in the last block the pointer
      // reached instead. The selection is final by the release, and the
      // report's sandbox blocks timers here.
      let clicks = 0;
      addEventListener('mousedown', event => { if (reportPress(event)) clicks = event.detail; }, true);
      addEventListener('mouseup', event => {
        const x = event.clientX, y = event.clientY;
        if (reportPress(event) && clicks > 1 && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight) endAbove(y);
      }, true);
      const endAbove = y => {
        const selection = getSelection();
        if (!selection || selection.isCollapsed || !selection.rangeCount) return;
        const range = selection.getRangeAt(0);
        if (selection.focusNode !== range.endContainer || selection.focusOffset !== range.endOffset) return;
        const top = node => {
          let element = node.parentElement;
          while (element && inline(element)) element = element.parentElement;
          return element ? element.getBoundingClientRect().top : -Infinity;
        };
        const nodes = covered(range);
        let index = nodes.length - 1;
        while (index >= 0 && top(nodes[index]) > y) index--;
        if (index < 0 || index === nodes.length - 1) return;
        selection.setBaseAndExtent(range.startContainer, range.startOffset, nodes[index], nodes[index].data.length);
      };
    }
    window.docshelfWatching = true;
    return null;
  `;
}

// Returns "same" while the selection's boundaries or lines are unchanged, so
// frequent checks stay cheap. The state lives in the isolated world, which
// report scripts cannot read or write.
const REPORT_SELECTION_SCRIPT = `
  const state = window.docshelfSelection || (window.docshelfSelection = { bounds: null, key: null });
  const current = getSelection();
  const range = current && current.rangeCount ? current.getRangeAt(0) : null;
  const bounds = range && !range.collapsed ? [range.startContainer, range.startOffset, range.endContainer, range.endOffset] : [];
  if (state.bounds && bounds.length === state.bounds.length && bounds.every((value, index) => value === state.bounds[index])) return 'same';
  state.bounds = bounds;
  const selection = selected();
  const result = selection && reference(selection.first, selection.last);
  const key = JSON.stringify(result);
  if (key === state.key) return 'same';
  state.key = key;
  return result;
`;

const REPORT_COPY_SCRIPT = `
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const holder = document.createElement('div');
  holder.append(selection.getRangeAt(0).cloneContents());
  for (const element of holder.querySelectorAll('[' + name + ']')) element.removeAttribute(name);
  return { text: selection.toString(), html: holder.innerHTML };
`;

const REPORT_CLEAR_SCRIPT = `
  getSelection().removeAllRanges();
  window.docshelfSelection = { bounds: [], key: 'null' };
  return null;
`;

// A faint tint, as in Markdown views, and a thin bar along the left edge.
function highlightCss(spans: string[], color: string): string {
  const targets = spans.map(span => `[${SOURCE_LINES_ATTRIBUTE}="${span}"]`).join(', ');
  return `:is(${targets}):not(:is(${targets}) *) { box-shadow: -3px 0 0 0 color-mix(in srgb, ${color} 80%, transparent), inset 0 0 0 100vmax color-mix(in srgb, ${color} 12%, transparent) !important; }`;
}

// Shows the copy button beside the outermost elements of these spans, or
// removes it when there are none.
function placeCopyScript(spans: string[], accent: string, onAccent: string): string {
  return `if (window.docshelfPlaceCopy) window.docshelfPlaceCopy(${JSON.stringify(spans)}, ${JSON.stringify(accent)}, ${JSON.stringify(onAccent)}); return null;`;
}
