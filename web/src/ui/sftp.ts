import type { App } from '../app';
import { rpc, sendDrop, sendInput } from '../bridge';
import { clear, formatBytes, h, icon, iconButton } from '../dom';
import type { TermView } from '../terminals';
import type { RemoteEntry } from '../types';
import { confirmDialog, contextMenu, promptDialog, toast } from './dialogs';

const quote = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;
const join = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : dir + '/' + name);
const parent = (p: string) => (p === '/' ? '/' : p.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/');

/**
 * The SFTP browser for the active terminal's server. It uses the connection's pre-warmed SFTP
 * channel, can follow the shell's current folder, and accepts files dragged from Explorer.
 */
export class SftpPanel {
  readonly el = h('section', { class: 'sftp', hidden: true, 'aria-label': 'SFTP browser' });
  visible = false;
  private view: TermView | null = null;
  private path: string | null = null;
  private entries: RemoteEntry[] = [];
  private readonly selected = new Set<string>();
  private lastClicked = -1;
  private follow = true;
  private loading = false;
  private error = '';
  /** Remembered folder per terminal, also used as the fallback target for drops and pastes. */
  private readonly dirs = new Map<string, string>();
  private readonly pathInput = h('input', { class: 'input mono path', spellcheck: 'false' });
  private readonly list = h('div', { class: 'file-list', tabindex: '0', role: 'listbox', 'aria-multiselectable': 'true' });
  private readonly transfersEl = h('div', { class: 'transfers' });

  constructor(private readonly app: App) {
    this.pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.navigate(this.pathInput.value.trim());
      e.stopPropagation();
    });
    const followBox = h('input', { type: 'checkbox', checked: this.follow, onChange: (e: Event) => {
      this.follow = (e.target as HTMLInputElement).checked;
      if (this.follow && this.view?.cwd) void this.navigate(this.view.cwd);
    } });
    this.el.append(
      h('div', { class: 'sftp-toolbar' },
        iconButton('up', 'Parent folder (Backspace)', () => this.path && void this.navigate(parent(this.path))),
        iconButton('home', 'Home folder', () => void this.navigate('~')),
        iconButton('refresh', 'Refresh', () => void this.refresh()),
        iconButton('folderPlus', 'New folder', () => void this.mkdir()),
        iconButton('upload', 'Upload files...', () => void this.uploadDialog()),
        h('label', { class: 'check mini', title: 'Follow the terminal\'s current folder' }, followBox, 'follow'),
        h('span', { class: 'spacer' }),
        iconButton('close', 'Close file browser', () => this.app.toggleFiles())),
      h('div', { class: 'sftp-path' }, this.pathInput),
      this.list,
      this.transfersEl);

    this.list.addEventListener('keydown', (e) => this.onKey(e));
    this.list.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      this.list.classList.add('drop-target');
    });
    this.list.addEventListener('dragleave', (e) => {
      if (!this.list.contains(e.relatedTarget as Node)) this.list.classList.remove('drop-target');
    });
    this.list.addEventListener('drop', (e) => {
      e.preventDefault();
      this.list.classList.remove('drop-target');
      const row = (e.target as HTMLElement).closest('.file-row') as HTMLElement | null;
      const entry = row ? this.entries[Number(row.dataset.index)] : null;
      const dir = entry?.isDirectory ? entry.path : this.path;
      if (e.dataTransfer?.files.length && this.view?.info && dir) sendDrop({ term: this.view.info.id, dir }, e.dataTransfer);
    });
  }

  dirFor(view: TermView): string | null {
    return this.dirs.get(view.key) ?? null;
  }

  show(visible: boolean): void {
    this.visible = visible;
    this.el.hidden = !visible;
    this.app.renderTabs();
    if (visible) {
      this.view = null;
      this.bind(this.app.active);
    }
    // Terminals next to the panel change width; their ResizeObservers refit them.
  }

  bind(view: TermView | null): void {
    if (!this.visible || view === this.view) return;
    this.view = view;
    this.selected.clear();
    if (!view?.info || view.state !== 'open') {
      this.path = null;
      this.entries = [];
      this.error = view ? 'Waiting for the connection...' : 'No terminal selected.';
      this.render();
      return;
    }
    void this.navigate(this.dirs.get(view.key) ?? (this.follow ? view.cwd : null) ?? '~');
  }

  terminalCwdChanged(view: TermView): void {
    if (this.visible && this.follow && view === this.view && view.cwd && view.cwd !== this.path) void this.navigate(view.cwd);
  }

  refreshIfShowing(destination: string): void {
    if (this.visible && this.path && (destination === this.path || parent(destination) === this.path)) void this.refresh();
  }

  async navigate(path: string): Promise<void> {
    const view = this.view;
    if (!view?.info) return;
    this.loading = true;
    this.render();
    try {
      const r = await rpc<{ path: string; entries: RemoteEntry[] }>('sftp.list', { term: view.info.id, path });
      if (view !== this.view) return;
      this.path = r.path;
      this.entries = r.entries;
      this.error = '';
      this.selected.clear();
      this.lastClicked = -1;
      this.dirs.set(view.key, r.path);
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      this.loading = false;
      this.render();
    }
  }

  refresh(): Promise<void> {
    return this.path ? this.navigate(this.path) : Promise.resolve();
  }

  private render(): void {
    this.pathInput.value = this.path ?? '';
    // Long paths: show the end (the folder you are in), not the start.
    requestAnimationFrame(() => (this.pathInput.scrollLeft = this.pathInput.scrollWidth));
    clear(this.list);
    this.list.classList.toggle('loading', this.loading);
    if (this.error) {
      this.list.append(h('div', { class: 'file-empty' }, this.error));
      return;
    }
    if (!this.loading && this.entries.length === 0 && this.path) {
      this.list.append(h('div', { class: 'file-empty' }, 'Empty folder. Drop files here to upload.'));
    }
    this.entries.forEach((e, i) => {
      const row = h('div', {
        class: 'file-row' + (this.selected.has(e.path) ? ' selected' : '') + (e.isDirectory ? ' dir' : ''),
        role: 'option',
        'aria-selected': String(this.selected.has(e.path)),
        'data-index': String(i),
        title: `${e.permissions}  ${e.path}`,
        onClick: (ev: MouseEvent) => this.click(i, ev),
        onDblclick: () => void this.open(e),
        onContextmenu: (ev: MouseEvent) => {
          ev.preventDefault();
          if (!this.selected.has(e.path)) this.click(i, ev);
          this.menu(ev);
        },
      },
        icon(e.isDirectory ? 'folder' : e.isLink ? 'link' : 'files', 14),
        h('span', { class: 'file-name' }, e.name),
        h('span', { class: 'file-size' }, e.isDirectory ? '' : formatBytes(e.size)),
        h('span', { class: 'file-date' }, new Date(e.modified).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })));
      this.list.append(row);
    });
  }

  renderTransfers(): void {
    clear(this.transfersEl);
    for (const t of this.app.transfers.values()) {
      const pct = t.bytesTotal ? Math.round((t.bytesDone / t.bytesTotal) * 100) : t.state === 'done' ? 100 : 0;
      this.transfersEl.append(h('div', { class: 'xfer ' + t.state },
        icon(t.direction === 'Upload' ? 'upload' : 'download', 12),
        h('span', { class: 'xfer-label', title: t.destination }, t.label),
        h('span', { class: 'xfer-bar' }, h('span', { style: { width: pct + '%' } })),
        h('span', { class: 'xfer-info' }, t.state === 'running' ? `${pct}% · ${formatBytes(t.bytesPerSecond)}/s` : t.state),
        t.state === 'running' ? iconButton('close', 'Cancel', () => void rpc('xfer.cancel', { id: t.id })) : null));
    }
  }

  private click(i: number, e: MouseEvent): void {
    const path = this.entries[i].path;
    if (e.shiftKey && this.lastClicked >= 0) {
      const [a, b] = [Math.min(i, this.lastClicked), Math.max(i, this.lastClicked)];
      if (!e.ctrlKey) this.selected.clear();
      for (let k = a; k <= b; k++) this.selected.add(this.entries[k].path);
    } else if (e.ctrlKey) {
      if (this.selected.has(path)) this.selected.delete(path);
      else this.selected.add(path);
      this.lastClicked = i;
    } else {
      this.selected.clear();
      this.selected.add(path);
      this.lastClicked = i;
    }
    this.render();
    this.list.focus();
  }

  private selection(): RemoteEntry[] {
    return this.entries.filter((e) => this.selected.has(e.path));
  }

  private async open(e: RemoteEntry): Promise<void> {
    if (e.isDirectory) return this.navigate(e.path);
    await this.download([e.path]);
  }

  private async download(paths: string[], chooseFolder = false): Promise<void> {
    if (!this.view?.info || paths.length === 0) return;
    let dir: string | null = null;
    if (chooseFolder) {
      dir = await rpc<string | null>('dialog.openFolder', { title: 'Download to' });
      if (!dir) return;
    }
    await rpc('sftp.download', { term: this.view.info.id, paths, dir });
  }

  private async uploadDialog(): Promise<void> {
    if (!this.view?.info || !this.path) return;
    const paths = await rpc<string[]>('dialog.openFiles', { multi: true, title: 'Upload to ' + this.path });
    if (paths.length) await rpc('sftp.upload', { term: this.view.info.id, paths, dir: this.path });
  }

  private async mkdir(): Promise<void> {
    if (!this.view?.info || !this.path) return;
    const name = await promptDialog('New folder', 'Folder name');
    if (!name?.trim()) return;
    await this.safe(() => rpc('sftp.mkdir', { term: this.view!.info!.id, path: join(this.path!, name.trim()) }));
    await this.refresh();
  }

  private async rename(e: RemoteEntry): Promise<void> {
    const name = await promptDialog('Rename', 'New name', e.name);
    if (!name?.trim() || name === e.name || !this.view?.info) return;
    await this.safe(() => rpc('sftp.rename', { term: this.view!.info!.id, from: e.path, to: join(parent(e.path), name.trim()) }));
    await this.refresh();
  }

  private async remove(items: RemoteEntry[]): Promise<void> {
    if (!this.view?.info || items.length === 0) return;
    const what = items.length === 1 ? `"${items[0].name}"${items[0].isDirectory ? ' and everything in it' : ''}` : `${items.length} items`;
    if (!(await confirmDialog('Delete on server', `Permanently delete ${what}?`, 'Delete', true))) return;
    await this.safe(() => rpc('sftp.delete', { term: this.view!.info!.id, paths: items.map((i) => i.path) }));
    await this.refresh();
  }

  private copyToClipboard(items: RemoteEntry[]): void {
    if (!this.view?.info || items.length === 0) return;
    void rpc('sftp.copyToClipboard', { term: this.view.info.id, paths: items.map((i) => i.path) });
  }

  private menu(e: MouseEvent): void {
    const items = this.selection();
    const one = items.length === 1 ? items[0] : null;
    contextMenu(e.clientX, e.clientY, [
      { label: one?.isDirectory ? 'Open' : 'Download to Downloads', action: () => (one?.isDirectory ? void this.navigate(one.path) : void this.download(items.map((i) => i.path))) },
      { label: 'Download to...', action: () => void this.download(items.map((i) => i.path), true) },
      { label: 'Copy to Windows clipboard', hint: 'Ctrl+C', action: () => this.copyToClipboard(items) },
      { label: 'Copy path', disabled: !one, action: () => void rpc('clip.writeText', { text: one!.path }) },
      { label: 'cd here in the terminal', disabled: !one?.isDirectory, action: () => this.view?.info && sendInput(this.view.info.id, `cd ${quote(one!.path)}\r`) },
      { separator: true, label: '' },
      { label: 'Rename...', hint: 'F2', disabled: !one, action: () => void this.rename(one!) },
      { label: 'Delete...', hint: 'Del', danger: true, action: () => void this.remove(items) },
    ]);
  }

  private onKey(e: KeyboardEvent): void {
    const items = this.selection();
    if (e.key === 'Backspace' && this.path) void this.navigate(parent(this.path));
    else if (e.key === 'Enter' && items.length === 1) void this.open(items[0]);
    else if (e.key === 'Delete') void this.remove(items);
    else if (e.key === 'F2' && items.length === 1) void this.rename(items[0]);
    else if (e.key === 'c' && e.ctrlKey && !e.shiftKey) this.copyToClipboard(items);
    else if (e.key === 'a' && e.ctrlKey) {
      this.entries.forEach((x) => this.selected.add(x.path));
      this.render();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const i = Math.max(0, Math.min(this.entries.length - 1, this.lastClicked + (e.key === 'ArrowDown' ? 1 : -1)));
      if (this.entries[i]) this.click(i, new MouseEvent('click', { shiftKey: e.shiftKey }));
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  private async safe(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }
}
