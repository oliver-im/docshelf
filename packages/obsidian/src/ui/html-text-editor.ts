import { randomUUID } from 'node:crypto';
import { Notice } from 'obsidian';
import type DocShelfPlugin from '../main';
import { readEditableFile, saveEditableBytes, type FileSnapshot } from '../core/editing';
import { HTML_EDIT_TARGET, htmlTextPreview, replaceHtmlText, type HtmlTextPreview } from '../core/html-edit';
import { artifactRoots, message, type Artifact } from '../core/types';

const openDrafts = new Set<string>();

export class HtmlTextEditor {
  private id = randomUUID() as string;
  private changes = new Map<number, string>();
  private snapshot: FileSnapshot;
  private preview: HtmlTextPreview;
  private status: HTMLElement;
  private save: HTMLButtonElement;
  private cancel: HTMLButtonElement;
  private persisted = false;
  private saved = false;
  private conflict = false;
  private composing = false;
  private checkpointTimer?: number;

  constructor(private host: HTMLElement, private plugin: DocShelfPlugin, private artifact: Artifact, private finish: (saved: boolean) => void) {
    const current = this.registered();
    this.snapshot = readEditableFile(current.sourcePath!, artifactRoots(current, plugin.catalog!.roots));
    if (this.snapshot.canonicalPath !== current.canonicalPath) throw new Error('The source target changed. Reload it before editing.');
    this.preview = htmlTextPreview(this.snapshot.bytes);
    const bar = host.createDiv({ cls: 'docshelf-toolbar docshelf-html-edit-toolbar' });
    bar.createSpan({ text: 'Edit text · static preview', cls: 'docshelf-html-edit-title' });
    this.status = bar.createSpan({ attr: { role: 'status', 'aria-live': 'polite' } });
    this.cancel = bar.createEl('button', { text: 'Cancel' });
    this.cancel.onclick = () => {
      try {
        if (this.persisted) this.checkpoint(false);
        this.saved = true;
        this.finish(false);
      } catch (err) { this.status.setText(message(err)); }
    };
    this.save = bar.createEl('button', { text: 'Save', cls: 'mod-cta' });
    this.save.onclick = () => this.commit();
    const draft = plugin.htmlRecovery.pending(current.sourcePath!, openDrafts);
    if (draft) {
      plugin.htmlRecovery.adopt(draft);
      this.id = draft.id;
      this.persisted = true;
      try {
        const entries = JSON.parse(draft.text) as [number, string][];
        if (!Array.isArray(entries) || entries.some(([index, value]) => !Number.isSafeInteger(index) || typeof value !== 'string')) throw new Error('This draft could not be read.');
        if (draft.canonicalPath !== this.snapshot.canonicalPath || draft.baseline !== this.snapshot.bytes.toString('base64')) {
          this.conflict = true;
          this.status.setText('The source changed. Copy your recovered wording before closing.');
          const recover = host.createEl('textarea', { cls: 'docshelf-html-edit-recovered', attr: { 'aria-label': 'Recovered wording' } });
          recover.readOnly = true;
          recover.value = entries.map(([, value]) => value).join('\n\n');
          this.cancel.setText('Keep draft and close');
          this.cancel.onclick = () => { this.saved = true; this.finish(false); };
          const discard = bar.createEl('button', { text: 'Discard draft' });
          discard.onclick = () => {
            try {
              plugin.htmlRecovery.record(this.id, current.sourcePath!, current.route,
                { canonicalPath: draft.canonicalPath, bytes: Buffer.from(draft.baseline, 'base64') }, draft.text, false);
              this.saved = true;
              this.finish(false);
            } catch (err) { this.status.setText(message(err)); }
          };
        } else {
          if (entries.some(([index]) => !this.preview.targets[index])) throw new Error('This draft could not be matched.');
          this.changes = new Map(entries);
          this.status.setText('Recovered draft. Review the wording before saving.');
        }
      } catch (err) {
        this.conflict = true;
        this.status.setText(message(err));
        this.cancel.setText('Keep draft and close');
        this.cancel.onclick = () => { this.saved = true; this.finish(false); };
      }
    } else {
      this.status.setText(this.preview.targets.length ? 'Click an outlined passage to edit it.' : 'No editable plain-text headings, paragraphs, or captions.');
    }
    openDrafts.add(this.id);
    this.updateSave();
    if (this.conflict) return;
    const frame = host.createEl('iframe', { cls: 'docshelf-html-edit-frame', attr: { title: 'Static report text editor' } });
    // The frame runs neither live report code nor network loads. Same-origin
    // permits host-owned form fields, but scripts and navigation remain blocked.
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.addEventListener('load', () => this.bind(frame), { once: true });
    frame.setAttribute('srcdoc', this.preview.markup);
  }

  private registered(): Artifact {
    const current = this.plugin.catalog?.artifacts.find(item => item.route === this.artifact.route);
    if (!current || current.kind !== 'html' || !current.sourcePath || current.sourcePath !== this.artifact.sourcePath
        || current.canonicalPath !== this.artifact.canonicalPath || current.discoveryRoot !== this.artifact.discoveryRoot) {
      throw new Error('This report is no longer registered at its original location. Your edits have been kept.');
    }
    return current;
  }

  private bind(frame: HTMLIFrameElement): void {
    const doc = frame.contentDocument;
    if (!doc) return;
    for (const element of doc.querySelectorAll<HTMLElement>('[' + HTML_EDIT_TARGET + ']')) {
      const index = Number(element.getAttribute(HTML_EDIT_TARGET));
      const target = this.preview.targets[index];
      if (!target) continue;
      element.tabIndex = 0;
      if (this.changes.has(index)) element.textContent = this.changes.get(index)!;
      const edit = () => {
        if (element.querySelector('textarea')) return;
        const field = doc.adoptNode(this.host.win.createEl('textarea'));
        field.rows = Math.max(1, Math.min(7, Math.ceil((this.changes.get(index) ?? target.text).length / 85)));
        field.setAttribute('aria-label', 'Edit wording');
        field.value = this.changes.get(index) ?? target.text;
        const update = () => {
          if (field.value === target.text) this.changes.delete(index);
          else this.changes.set(index, field.value);
          this.updateSave();
          this.scheduleCheckpoint();
        };
        field.addEventListener('compositionstart', () => { this.composing = true; this.updateSave(); });
        field.addEventListener('compositionend', () => { this.composing = false; update(); });
        field.oninput = update;
        field.onblur = () => {
          this.composing = false;
          update();
          element.textContent = this.changes.get(index) ?? target.text;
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
        if (event.target === element && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); edit(); }
      };
    }
  }

  private updateSave(): void { this.save.disabled = !this.changes.size || this.conflict || this.composing; }

  private scheduleCheckpoint(): void {
    if (this.saved || this.checkpointTimer !== undefined) return;
    this.checkpointTimer = this.host.win.setTimeout(() => {
      this.checkpointTimer = undefined;
      try {
        if (this.changes.size || this.persisted) this.checkpoint(!!this.changes.size);
      } catch (err) { this.status.setText('Could not store draft: ' + message(err)); }
    }, 300);
  }

  private checkpoint(pending: boolean): void {
    this.plugin.htmlRecovery.record(this.id, this.artifact.sourcePath!, this.artifact.route,
      this.snapshot, JSON.stringify([...this.changes]), pending);
    this.persisted = true;
  }

  private commit(): void {
    if (this.composing || this.conflict || !this.changes.size) return;
    try {
      const bytes = replaceHtmlText(this.preview, this.changes);
      this.checkpoint(true);
      const artifact = this.registered();
      saveEditableBytes(artifact.sourcePath!, artifactRoots(artifact, this.plugin.catalog!.roots), this.snapshot, bytes, true);
    } catch (err) { this.status.setText(message(err)); return; }
    this.saved = true;
    try { this.checkpoint(false); } catch (err) { new Notice('Saved the report, but could not archive its recovery draft: ' + message(err)); }
    this.finish(true);
  }

  dispose(): void {
    if (this.checkpointTimer !== undefined) this.host.win.clearTimeout(this.checkpointTimer);
    if (!this.saved && !this.conflict && (this.changes.size || this.persisted)) {
      try { this.checkpoint(!!this.changes.size); } catch (err) { new Notice('Could not store the HTML draft: ' + message(err)); }
    }
    this.saved = true;
    openDrafts.delete(this.id);
    this.plugin.htmlRecovery.release(this.id);
  }
}
