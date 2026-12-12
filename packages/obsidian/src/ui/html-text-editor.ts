import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { Notice } from 'obsidian';
import { assertRegisteredSource } from '../../../local/shelf.mjs';
import type DocShelfPlugin from '../main';
import { readEditableFile, saveEditableBytes, type FileSnapshot, type Recovery } from '../core/editing';
import { copyHtmlDraft, encodeHtmlDraft, HTML_EDIT_TARGET, htmlTextPreview, replaceHtmlText, restoreHtmlDraft, type HtmlTextPreview } from '../core/html-edit';
import { workspaceDirectory } from '../core/catalog';
import { within } from '../core/files';
import { message, type Artifact } from '../core/types';

const openDrafts = new Set<string>();

export class HtmlTextEditor {
  private id = randomUUID() as string;
  private changes = new Map<number, string>();
  private editable?: { snapshot: FileSnapshot; preview: HtmlTextPreview };
  private copyOnly?: Recovery;
  private status: HTMLElement;
  private save: HTMLButtonElement;
  private keep: HTMLButtonElement;
  private discard: HTMLButtonElement;
  private retry: HTMLButtonElement;
  private copy: HTMLButtonElement;
  private wording: HTMLTextAreaElement;
  private persisted = false;
  private disposed = false;
  private composing = false;
  private checkpointTimer?: number;

  constructor(private host: HTMLElement, private plugin: DocShelfPlugin, private artifact: Artifact, private finish: (saved: boolean) => void) {
    const { source, roots, canonicalPath } = this.registered();
    const draft = plugin.htmlRecovery.pending(source, openDrafts);
    let problem = '';
    try {
      const snapshot = readEditableFile(source, roots, canonicalPath ?? null);
      this.editable = { snapshot, preview: htmlTextPreview(snapshot.bytes) };
    } catch (error) {
      if (!draft) throw error;
      problem = message(error);
    }
    if (draft) {
      plugin.htmlRecovery.adopt(draft);
      this.id = draft.id;
      this.persisted = true;
      const snapshot = this.editable?.snapshot;
      const sameBaseline = snapshot && draft.canonicalPath === snapshot.canonicalPath && draft.baseline === snapshot.bytes.toString('base64');
      const changes = sameBaseline && this.editable && restoreHtmlDraft(this.editable.preview, draft.text);
      if (changes) {
        this.changes = changes;
        problem = 'Recovered draft. Review the wording before saving.';
      } else {
        this.copyOnly = draft;
        problem = (problem || (sameBaseline ? 'The draft cannot be matched to this preview.' : 'The source changed.'))
          + ' You can copy the recovered wording or discard the draft to start again.';
      }
    } else {
      problem = this.editable?.preview.targets.length
        ? 'Click outlined wording or focus it and press Enter.' : 'No editable wording in the headings, paragraphs, or captions.';
    }
    const bar = host.createDiv({ cls: 'docshelf-toolbar docshelf-html-edit-toolbar' });
    bar.createSpan({ text: 'Edit text · static preview', cls: 'docshelf-html-edit-title' });
    this.status = bar.createSpan({ text: problem, attr: { role: 'status', 'aria-live': 'polite' } });
    this.retry = bar.createEl('button', { text: 'Retry draft storage' });
    this.retry.hide();
    this.retry.onclick = () => { this.preserve(); };
    this.copy = bar.createEl('button', { text: 'Copy draft wording' });
    this.copy.onclick = () => { void this.copyWording(); };
    this.keep = bar.createEl('button');
    this.keep.onclick = () => { if (this.preserve()) this.finish(false); };
    this.discard = bar.createEl('button', { text: 'Discard draft' });
    this.discard.onclick = () => this.discardDraft();
    this.save = bar.createEl('button', { text: 'Save', cls: 'mod-cta' });
    this.save.onclick = () => this.commit();
    this.wording = host.createEl('textarea', { cls: 'docshelf-html-edit-recovered', attr: { 'aria-label': 'Recovered wording' } });
    this.wording.readOnly = true;
    if (this.copyOnly) this.wording.value = copyHtmlDraft(this.copyOnly.text);
    else this.wording.hide();
    this.updateControls();
    if (!this.copyOnly && this.editable) {
      const { preview } = this.editable;
      const frame = host.createEl('iframe', { cls: 'docshelf-html-edit-frame', attr: { title: 'Static report text editor' } });
      // The frame runs neither live report code nor network loads. Same-origin
      // permits host-owned form fields, but scripts and navigation remain blocked.
      frame.setAttribute('sandbox', 'allow-same-origin');
      frame.addEventListener('load', () => this.bind(frame, preview), { once: true });
      frame.setAttribute('srcdoc', preview.markup);
    }
    openDrafts.add(this.id);
  }

  private registered(): { source: string; roots: string[]; canonicalPath?: string } {
    const catalog = this.plugin.catalog;
    const current = catalog?.artifacts.find(item => item.route === this.artifact.route);
    if (!catalog || !current || current.kind !== 'html' || !current.sourcePath || current.sourcePath !== this.artifact.sourcePath
        || current.canonicalPath !== this.artifact.canonicalPath || current.discoveryRoot !== this.artifact.discoveryRoot
        || current.directoryId !== this.artifact.directoryId) {
      throw new Error('This report is no longer registered at its original location.');
    }
    const shelfPath = this.plugin.shelfPath();
    const shelfDirectory = path.dirname(shelfPath);
    const roots = [realpathSync(shelfDirectory), realpathSync(workspaceDirectory(shelfDirectory, this.plugin.settings.workspaceRoot))];
    if (roots.some(root => !statSync(root).isDirectory())) throw new Error('Workspace must be a directory.');
    if (current.discoveryRoot && !roots.some(root => within(root, current.discoveryRoot!))) {
      throw new Error('This report folder is outside the configured workspace.');
    }
    assertRegisteredSource(shelfPath, current, roots);
    return { source: current.sourcePath, roots: current.discoveryRoot ? [current.discoveryRoot] : roots, canonicalPath: current.canonicalPath };
  }

  private bind(frame: HTMLIFrameElement, preview: HtmlTextPreview): void {
    const doc = frame.contentDocument;
    if (this.disposed || !doc) return;
    for (const element of doc.querySelectorAll<HTMLElement>('[' + HTML_EDIT_TARGET + ']')) {
      const index = Number(element.getAttribute(HTML_EDIT_TARGET));
      const target = preview.targets[index];
      if (!target) continue;
      element.tabIndex = 0;
      if (this.changes.has(index)) element.textContent = this.changes.get(index)!;
      const edit = () => {
        const existing = element.querySelector('textarea');
        if (existing) { existing.focus(); return; }
        if (this.composing) return;
        const field = doc.adoptNode(createEl('textarea'));
        field.setAttribute('aria-label', 'Edit wording');
        field.value = this.changes.get(index) ?? target.text;
        const inline = element.tagName === 'SPAN';
        if (inline) field.cols = Math.min(55, Math.max(12, field.value.length));
        field.rows = Math.max(1, Math.min(7, Math.ceil(field.value.length / (inline ? field.cols : 85))));
        const original = target.text.replace(/\r\n?/g, '\n');
        let previous = field.value;
        let blurredWhileComposing = false;
        const update = () => {
          if (this.disposed || field.value === previous) return;
          previous = field.value;
          if (previous === original) this.changes.delete(index);
          else this.changes.set(index, previous);
          this.updateControls();
          this.scheduleCheckpoint();
        };
        const closeField = () => {
          update();
          element.textContent = this.changes.get(index) ?? target.text;
        };
        field.addEventListener('compositionstart', () => { this.composing = true; this.updateControls(); });
        field.addEventListener('compositionend', () => {
          this.composing = false;
          update();
          this.updateControls();
          // A scheduled checkpoint may have elapsed while the composition was active.
          if (this.hasDraft) this.scheduleCheckpoint();
          if (blurredWhileComposing) this.host.win.setTimeout(() => {
            if (!this.disposed && !this.composing && field.parentElement === element && !field.matches(':focus')) closeField();
          }, 0);
          blurredWhileComposing = false;
        });
        field.oninput = update;
        field.onblur = () => {
          // Let compositionend and the final input reach the live field even if focus leaves it.
          if (this.composing) blurredWhileComposing = true;
          else closeField();
        };
        field.onkeydown = event => {
          if (!event.isComposing && !this.composing && event.key === 'Escape') { event.preventDefault(); field.blur(); element.focus(); }
        };
        element.replaceChildren(field);
        field.focus();
        field.select();
      };
      element.onclick = edit;
      element.onkeydown = event => {
        if (event.target === element && !event.isComposing && !this.composing && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          edit();
        }
      };
    }
  }

  private get hasDraft(): boolean { return !!this.changes.size || this.persisted; }

  private updateControls(): void {
    this.keep.setText(this.hasDraft ? 'Keep draft and close' : 'Close');
    this.copy.toggle(this.hasDraft);
    this.discard.toggle(this.hasDraft);
    this.discard.disabled = this.composing;
    this.save.disabled = !this.changes.size || !!this.copyOnly || this.composing;
  }

  private async copyWording(): Promise<void> {
    const words = this.copyOnly ? copyHtmlDraft(this.copyOnly.text) : [...this.changes.values()].join('\n\n');
    try { await this.host.win.navigator.clipboard.writeText(words); new Notice('Draft wording copied.'); }
    catch {
      if (this.disposed) return;
      this.wording.value = words;
      this.wording.show();
      this.wording.focus();
      this.wording.select();
      new Notice('Could not access the clipboard. Copy the selected draft wording.');
    }
  }

  private scheduleCheckpoint(): void {
    if (this.checkpointTimer !== undefined) return;
    this.checkpointTimer = this.host.win.setTimeout(() => {
      this.checkpointTimer = undefined;
      if (!this.composing) this.preserve();
    }, 300);
  }

  private checkpoint(pending: boolean): void {
    const store = this.plugin.htmlRecovery;
    const source = this.artifact.sourcePath!;
    const snapshot = this.copyOnly
      ? { canonicalPath: this.copyOnly.canonicalPath, bytes: Buffer.from(this.copyOnly.baseline, 'base64') }
      : this.editable!.snapshot;
    const text = this.copyOnly?.text ?? encodeHtmlDraft(this.editable!.preview, this.changes);
    // A copy-only draft already exists on disk. Never rewrite it to "keep" it.
    if (!this.copyOnly || !pending) store.record(this.id, source, this.artifact.route, snapshot, text, pending);
    this.persisted = true;
    if (pending && !store.hasPendingCheckpoint(this.id, source, snapshot, text)) {
      store.record(this.id, source, this.artifact.route, snapshot, text, true, { rebuild: true });
      if (!store.hasPendingCheckpoint(this.id, source, snapshot, text)) throw new Error('The latest draft could not be verified on disk.');
    }
  }

  /** Checkpoint before any transition that can still leave the editor in place. */
  preserve(): boolean {
    if (this.composing) {
      this.status.setText('Finish composing the current wording first.');
      return false;
    }
    if (!this.hasDraft) return true;
    try {
      if (this.copyOnly || this.changes.size) this.checkpoint(true);
      else {
        this.checkpoint(false);
        this.persisted = false;
        this.updateControls();
      }
      if (this.retry.isShown()) this.status.setText('Draft stored. You can keep editing or close the editor.');
      this.retry.hide();
      return true;
    } catch (error) {
      this.status.setText('Could not store the draft. Your wording is still in the editor. ' + message(error));
      this.retry.show();
      return false;
    }
  }

  private discardDraft(): void {
    if (this.composing) return;
    try {
      if (this.persisted) this.checkpoint(false);
      this.finish(false);
    } catch (error) { this.status.setText('Could not discard the draft. ' + message(error)); }
  }

  private commit(): void {
    if (this.composing || this.copyOnly || !this.changes.size || !this.editable || !this.preserve()) return;
    try {
      const bytes = replaceHtmlText(this.editable.preview, this.changes);
      const { source, roots } = this.registered();
      saveEditableBytes(source, roots, this.editable.snapshot, bytes, true);
    } catch (error) { this.status.setText('Could not save the report. Your draft is kept. ' + message(error)); return; }
    try { this.checkpoint(false); } catch (error) { new Notice('Saved the report, but could not archive its recovery draft: ' + message(error)); }
    this.finish(true);
  }

  dispose(forced = false): void {
    this.disposed = true;
    if (this.checkpointTimer !== undefined) this.host.win.clearTimeout(this.checkpointTimer);
    if (forced && this.hasDraft) {
      try { this.checkpoint(!!this.copyOnly || !!this.changes.size); }
      catch (error) {
        new Notice('The HTML editor closed before the latest draft could be verified. Some wording may be missing from recovery. ' + message(error), 8000);
      }
    }
    openDrafts.delete(this.id);
    this.plugin.htmlRecovery.release(this.id);
  }
}
