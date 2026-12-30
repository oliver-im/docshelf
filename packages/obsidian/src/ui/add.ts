import { Modal, SuggestModal } from 'obsidian';
import path from 'node:path';
import { stat } from 'node:fs/promises';
import { within } from '../core/files';
import type { Catalog } from '../core/types';
import type DocShelfPlugin from '../main';
import { message } from '../core/types';
import { dialog } from '@electron/remote';

export async function pickRepositoryRoot(defaultPath: string, exact: boolean): Promise<string | undefined> {
  const result = await dialog.showOpenDialog({ title: exact ? 'Choose the repository containing docshelf.json' : 'Choose the parent of your trusted repositories', buttonLabel: 'Review', properties: ['openDirectory'], defaultPath });
  return result.canceled ? undefined : result.filePaths[0];
}

export async function confirmRepository(location: string, action: string, message: string, note?: string): Promise<boolean> {
  const result = await dialog.showMessageBox({ type: 'question', title: 'DocShelf', message, detail: note ? `${location}\n\n${note}` : location, buttons: ['Cancel', action], defaultId: 0, cancelId: 0 });
  return result.response === 1;
}

export async function pickSources(shelfPath: string, project: string): Promise<string[]> {
  const result = await dialog.showOpenDialog({ title: project ? `Add to DocShelf: ${project}` : 'Choose files or folders for DocShelf', buttonLabel: project ? 'Add' : 'Choose', properties: ['openFile', 'openDirectory', 'multiSelections', 'showHiddenFiles'], defaultPath: path.dirname(shelfPath) });
  return result.canceled ? [] : result.filePaths;
}

export async function pickBlankFile(shelfPath: string, project: string): Promise<string | undefined> {
  const result = await dialog.showSaveDialog({ title: `Create in DocShelf: ${project}`, buttonLabel: 'Create', defaultPath: path.join(path.dirname(shelfPath), 'Untitled.md'), filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }, { name: 'HTML', extensions: ['html', 'htm'] }] });
  return result.canceled ? undefined : result.filePath;
}

/** A suggestion only: registration still validates the selected paths and index. */
export async function suggestProject(sources: string[], catalog: Catalog | null): Promise<string> {
  const folders = await Promise.all(sources.map(async source => {
    const info = await stat(source).catch(() => undefined);
    return info?.isDirectory() ? source : path.dirname(source);
  }));
  const matches = sources.map((source, index) => {
    const watched = (catalog?.directories || []).filter(directory => within(directory.sourcePath, source));
    if (watched.length) return new Set(watched.map(directory => directory.project));
    return new Set((catalog?.artifacts || []).filter(artifact => artifact.sourcePath && path.dirname(artifact.sourcePath) === folders[index]).map(artifact => artifact.project));
  });
  const first = matches[0];
  if (first?.size === 1 && matches.every(match => match.size === 1 && match.has([...first][0]))) return [...first][0];
  const repositories = (catalog?.repositories?.files || []) as { file: string }[];
  const repository = repositories.find(entry => sources.every(source => within(path.dirname(entry.file), source)));
  const common = folders[0] && folders.every(folder => folder === folders[0]) ? folders[0] :
    sources[0] && sources.every(source => path.dirname(source) === path.dirname(sources[0])) ? path.dirname(sources[0]) : '';
  return path.basename(repository ? path.dirname(repository.file) : common).trim() || 'Documents';
}

interface ProjectChoice { name: string; create: boolean; suggested?: boolean }

export class ProjectPicker extends SuggestModal<ProjectChoice> {
  constructor(private plugin: DocShelfPlugin, private choose: (project: string) => void, private dismiss: () => void, private creating = false, private suggested = '') {
    super(plugin.app);
    this.modalEl.addClass('docshelf-project-picker');
    this.setPlaceholder(this.suggested ? 'Choose a project for your selection or type a new name…' : 'Choose a project or type a new name…');
    this.inputEl.setAttribute('aria-label', 'Project');
    this.inputEl.maxLength = 300;
    this.emptyStateText = 'Type a name to create a project.';
    this.setInstructions([{ command: '↑↓', purpose: 'Choose project' }, { command: '↵', purpose: this.creating ? 'Choose new file location' : this.suggested ? 'Add to project' : 'Choose files and folders' }, { command: 'esc', purpose: 'Cancel' }]);
  }

  getSuggestions(query: string): ProjectChoice[] {
    const name = query.trim();
    const projects = [...new Set([
      ...(this.plugin.catalog?.artifacts || []).map(artifact => artifact.project),
      ...(this.plugin.catalog?.directories || []).map(directory => directory.project),
    ])].sort((a, b) => a.localeCompare(b));
    const matches = projects.filter(project => project.toLocaleLowerCase().includes(name.toLocaleLowerCase())).map(project => ({ name: project, create: false }));
    if (name && name.length <= 300 && !projects.includes(name)) matches.unshift({ name, create: true });
    if (!name && this.suggested) {
      return [{ name: this.suggested, create: !projects.includes(this.suggested), suggested: true }, ...matches.filter(choice => choice.name !== this.suggested)];
    }
    return matches;
  }

  renderSuggestion(choice: ProjectChoice, el: HTMLElement): void {
    el.dataset.docshelfProject = choice.name;
    el.setText((choice.create ? `Create project “${choice.name}”` : choice.name) + (choice.suggested ? ' · suggested' : ''));
  }

  onChooseSuggestion(choice: ProjectChoice): void { this.choose(choice.name); }
  onClose(): void { super.onClose(); this.dismiss(); }
}

/** Path entry for platforms without a combined native file/folder picker. */
export class AddModal extends Modal {
  constructor(private plugin: DocShelfPlugin, private project: string) { super(plugin.app); }

  onOpen(): void {
    this.titleEl.setText('Add to shelf');
    this.contentEl.addClass('docshelf-add');
    this.contentEl.createEl('p', { text: 'Choose files, folders, or a mixture. Folders include their subfolders and update automatically. Enter a single docshelf.json path to attach a repository.' });
    this.contentEl.createEl('label', { text: 'Files or folders', attr: { for: 'docshelf-add-sources' } });
    const sources = this.contentEl.createEl('textarea', { attr: { id: 'docshelf-add-sources', rows: '5', placeholder: 'One path per line, absolute or relative to the shelf file', 'aria-label': 'Files or folders' } });
    let pending = false;
    this.scope.register([], 'Escape', () => { if (!pending) this.close(); return false; });
    this.contentEl.createEl('p', { text: `Project: ${this.project}` });
    this.contentEl.createEl('p', { cls: 'docshelf-muted', text: 'Hidden descendants, dependencies, and generated folders are skipped. You can select a hidden folder directly.' });
    const error = this.contentEl.createDiv({ cls: 'docshelf-error', attr: { role: 'alert' } });
    const actions = this.contentEl.createDiv({ cls: 'docshelf-add-actions' });
    actions.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    const action = actions.createEl('button', { text: 'Add', cls: 'mod-cta' });
    action.onclick = async () => {
      if (pending) return;
      pending = true; action.disabled = true; action.setText('Adding…'); error.setText('');
      try {
        await this.plugin.addPathsFromUI(sources.value.split('\n').map(value => value.trim()).filter(Boolean), this.project);
        this.close();
      } catch (caught) { error.setText(message(caught)); }
      finally { pending = false; action.disabled = false; action.setText('Add'); }
    };
    this.onClose = () => this.contentEl.empty();
    sources.focus();
  }
}
