import type { App } from '../app';
import { rpc, sendDrop, sendInput } from '../bridge';
import { clear, formatBytes, h, icon, iconButton } from '../dom';
import { groupColor } from '../layout';
import type { TermView } from '../terminals';
import type { RemoteEntry, TransferProgress } from '../types';
import { confirmDialog, contextMenu, promptDialog, toast } from './dialogs';

const quote = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;
const join = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : dir + '/' + name);
const parent = (p: string) => (p === '/' ? '/' : p.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/');

export type PanelMode = 'files' | 'sessions';

/**
 * The left column while connected, like MobaXterm. Two tabs on top: Sessions (the session list
 * itself, shown when this panel is hidden) and Files: the files of the selected terminal's
 * server, following its current folder; click a terminal to see its files. Each terminal keeps
 * its own folder. Uploads and downloads show at the bottom of Files only while there are some.
 */
export class SftpPanel {
  readonly el = h('section', { class: 'sftp', hidden: true, 'aria-label': 'Files' });
  /** Sessions / Files on top of the left column. */
  readonly leftBar = h('div', { class: 'panel-modes left-modes', role: 'tablist', hidden: true });
  visible = false;
  mode: PanelMode = 'files';
  private view: TermView | null = null;
  private path: string | null = null;
  private entries: RemoteEntry[] = [];
  /** Everything in the folder, hidden files included; `entries` is what is shown. */
  private all: RemoteEntry[] = [];
  private readonly hiddenBtn: HTMLButtonElement;
  private readonly selected = new Set<string>();
  private lastClicked = -1;
  private follow = true;
  private loading = false;
  private error = '';
  /** Remembered folder per terminal, also used as the fallback target for drops and pastes. */
  private readonly dirs = new Map<string, string>();
  /** Failed transfers stay listed until dismissed (finished ones go after a few seconds). */
  private readonly failed: TransferProgress[] = [];

  private readonly filesView = h('div', { class: 'panel-view files-view' });
  /** Whose files these are: the server's colour, like its tab and title bar (name in the tooltip). */
  private readonly serverDot = h('span', { class: 'dot path-dot' });
  private readonly crumbs = h('div', { class: 'crumbs', title: 'Click a folder to go there · click empty space to type a path' });
  private readonly pathInput = h('input', { class: 'input mono path', spellcheck: 'false', hidden: true });
  private readonly list = h('div', { class: 'file-list', tabindex: '0', role: 'listbox', 'aria-multiselectable': 'true' });
  private readonly transfersEl = h('div', { class: 'transfers' });
  private crumbsToken = 0;

  constructor(private readonly app: App) {
    this.hiddenBtn = iconButton('eye', 'Show hidden files (Ctrl+H)', () => this.toggleHidden(), this.app.settings.showHidden ? 'on' : '');
    const followBox = h('input', { type: 'checkbox', checked: this.follow, onChange: (e: Event) => {
      this.follow = (e.target as HTMLInputElement).checked;
      if (this.follow && this.view?.cwd) void this.navigate(this.view.cwd);
    } });
    this.pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.navigate(this.pathInput.value.trim());
      if (e.key === 'Escape' || e.key === 'Enter') this.editPath(false);
      e.stopPropagation();
    });
    this.pathInput.addEventListener('blur', () => this.editPath(false));
    this.crumbs.addEventListener('click', (e) => e.target === this.crumbs && this.editPath(true));

    this.filesView.append(
      h('div', { class: 'sftp-toolbar' },
        iconButton('up', 'Parent folder (Backspace)', () => this.path && void this.navigate(parent(this.path))),
        iconButton('home', 'Home folder', () => void this.navigate('~')),
        iconButton('refresh', 'Refresh', () => void this.refresh()),
        iconButton('folderPlus', 'New folder', () => void this.mkdir()),
        iconButton('upload', 'Upload files…', () => void this.uploadDialog()),
        this.hiddenBtn,
        h('span', { class: 'spacer' }),
        h('label', { class: 'check mini', title: "Follow the terminal's current folder (cd in the terminal, the files follow)" }, followBox, 'Follow')),
      h('div', { class: 'sftp-path' }, this.serverDot, this.crumbs, this.pathInput),
      this.list,
      this.transfersEl);

    this.el.append(this.filesView);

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
    this.list.addEventListener('click', (e) => {
      if (e.target === this.list) {
        this.selected.clear();
        this.render();
      }
    });
    this.renderChrome();
  }

  /** Shows the panel or hides it; hiding it shows the session list in its place. */
  private applyVisible(): void {
    this.el.hidden = !this.visible;
    this.app.sidebar.el.hidden = this.visible;
  }

  private shownEntries(): RemoteEntry[] {
    return this.app.settings.showHidden ? this.all : this.all.filter((e) => !e.name.startsWith('.'));
  }

  /** Dot files (.cache, .config...) are hidden by default, like in a file manager; Ctrl+H shows them. */
  toggleHidden(): void {
    this.app.settings.showHidden = !this.app.settings.showHidden;
    this.app.saveSettingsSoon();
    this.hiddenBtn.classList.toggle('on', this.app.settings.showHidden);
    this.hiddenBtn.title = this.app.settings.showHidden ? 'Hide hidden files (Ctrl+H)' : 'Show hidden files (Ctrl+H)';
    this.entries = this.shownEntries();
    this.selected.clear();
    this.lastClicked = -1;
    this.render();
  }

  dirFor(view: TermView): string | null {
    return this.dirs.get(view.key) ?? null;
  }

  // ---------------------------------------------------------------- visibility and modes

  show(visible: boolean, mode?: PanelMode): void {
    if (mode === 'sessions') visible = false; // the session list is the left column itself
    else if (mode) this.mode = mode;
    this.visible = visible;
    this.applyVisible();
    this.app.renderTabs();
    if (visible) {
      const v = this.view;
      this.view = null;
      this.bind(this.app.active ?? v);
    }
    this.renderChrome();
    // Terminals next to the panel change width; their ResizeObservers refit them.
  }

  setMode(mode: PanelMode): void {
    if (mode === 'sessions') return this.show(false);
    this.mode = mode;
    if (!this.visible) this.show(true);
    this.renderChrome();
    if (mode === 'files' && this.view && !this.path) void this.navigate(this.dirs.get(this.view.key) ?? (this.follow ? this.view.cwd : null) ?? '~');
  }

  renderChrome(): void {
    const running = [...this.app.transfers.values()].filter((t) => t.state === 'running').length;
    // Shown once a terminal is open; before that the left column is simply the session list.
    const leftTab = (mode: PanelMode, ic: string, label: string, on: boolean, badge?: number) => h('button', {
      class: 'panel-mode' + (on ? ' on' : ''),
      role: 'tab',
      'aria-selected': String(on),
      title: `${label} (${this.app.settings.shortcuts.toggleSftp} switches)`,
      onClick: () => (mode === 'sessions' ? this.show(false) : this.show(true, mode)),
    }, icon(ic, 14), h('span', {}, label), badge ? h('span', { class: 'badge-count', title: `${badge} transfer(s) running` }, String(badge)) : null);
    this.leftBar.replaceChildren(
      leftTab('sessions', 'server', 'Sessions', !this.visible),
      leftTab('files', 'folder', 'Files', this.visible, running));
    this.leftBar.hidden = this.app.views.length === 0;
    this.renderTransfers();
  }

  // ---------------------------------------------------------------- which terminal the files belong to

  /** Called whenever the active terminal or the set of terminals on screen changes. */
  bind(view: TermView | null): void {
    this.renderServerDot(view);
    if (!this.visible || view === this.view) return;
    this.view = view;
    this.selected.clear();
    if (!view) {
      this.path = null;
      this.entries = [];
      this.error = '';
      // Nothing to browse: the saved sessions are the useful view.
      if (this.mode === 'files') {
        this.visible = false;
        this.applyVisible();
      }
      this.renderChrome();
      this.render();
      return;
    }
    // The view the user picked (Files / Sessions / Transfers) is kept; only connecting a session
    // from the Sessions list switches to its files (App.connect).
    this.renderChrome();
    if (!view.info || view.state !== 'open') {
      this.path = null;
      this.entries = [];
      this.error = view.state === 'closed' ? 'Disconnected. Press Enter in the terminal to reconnect.' : 'Connecting…';
      this.render();
      return;
    }
    void this.navigate(this.dirs.get(view.key) ?? (this.follow ? view.cwd : null) ?? '~');
  }


  private renderServerDot(view: TermView | null): void {
    this.serverDot.hidden = !view;
    if (!view) return;
    this.serverDot.style.background = groupColor(view.group);
    this.serverDot.title = `Files of ${this.app.numberedTitle(view)} (${view.profile.username ? view.profile.username + '@' : ''}${view.profile.host})`;
  }

  terminalCwdChanged(view: TermView): void {
    if (this.visible && this.follow && view === this.view && view.cwd && view.cwd !== this.path) void this.navigate(view.cwd);
  }

  refreshIfShowing(destination: string): void {
    if (this.visible && this.path && (destination === this.path || parent(destination) === this.path)) void this.refresh();
  }

  // ---------------------------------------------------------------- files

  async navigate(path: string): Promise<void> {
    const view = this.view;
    if (!view?.info) return;
    this.loading = true;
    this.render();
    try {
      const r = await rpc<{ path: string; entries: RemoteEntry[] }>('sftp.list', { term: view.info.id, path });
      if (view !== this.view) return;
      this.path = r.path;
      this.all = r.entries;
      this.entries = this.shownEntries();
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

  private editPath(on: boolean): void {
    this.pathInput.hidden = !on;
    this.crumbs.hidden = on;
    if (on) {
      this.pathInput.value = this.path ?? '';
      this.pathInput.focus();
      this.pathInput.select();
    }
  }

  private renderCrumbs(): void {
    clear(this.crumbs);
    if (!this.path) return;
    const parts = this.path.split('/').filter(Boolean);
    const paths = parts.map((_, i) => '/' + parts.slice(0, i + 1).join('/'));
    const go = (p: string, label: string, title?: string) => h('button', { class: 'crumb', title, onClick: () => void this.navigate(p) }, label);
    // Long paths lose whole folders from the left ("… / demo-home / projects"), never half a name.
    const draw = (skip: number) => {
      clear(this.crumbs);
      this.crumbs.append(skip ? go(paths[skip - 1], '…', paths[skip - 1]) : go('/', '/'));
      for (let i = skip; i < parts.length; i++) {
        if (i > skip || skip) this.crumbs.append(h('span', { class: 'crumb-sep' }, '/'));
        const b = go(paths[i], parts[i]);
        if (i === parts.length - 1) b.classList.add('current');
        this.crumbs.append(b);
      }
    };
    draw(0);
    const token = ++this.crumbsToken;
    requestAnimationFrame(() => {
      // A newer folder may have been drawn meanwhile; not on screen: drawn again when shown.
      if (token !== this.crumbsToken || !this.crumbs.clientWidth) return;
      for (let skip = 1; skip < parts.length && this.crumbs.scrollWidth > this.crumbs.clientWidth; skip++) draw(skip);
      this.crumbs.scrollLeft = this.crumbs.scrollWidth;
    });
  }

  private render(): void {
    this.renderCrumbs();
    clear(this.list);
    this.list.classList.toggle('loading', this.loading);
    if (!this.view) {
      this.list.append(h('div', { class: 'file-empty' }, 'Open a session to see its files.', h('br'), h('button', { class: 'btn plain small', onClick: () => this.setMode('sessions') }, 'Saved sessions')));
    } else if (this.error) {
      this.list.append(h('div', { class: 'file-empty' }, this.error));
    } else if (!this.loading && this.entries.length === 0 && this.path) {
      this.list.append(h('div', { class: 'file-empty' }, this.all.length ? `Only hidden files here (${this.all.length}). Ctrl+H shows them.` : 'Empty folder. Drop files here to upload.'));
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

  /** The folder an action applies to: the selected folder, or the folder being shown. */
  private targetFolder(): { path: string; name: string; selected: boolean } | null {
    const sel = this.selection();
    if (sel.length === 1 && sel[0].isDirectory) return { path: sel[0].path, name: sel[0].name, selected: true };
    if (!this.path) return null;
    return { path: this.path, name: this.path === '/' ? '/' : this.path.split('/').filter(Boolean).pop() ?? this.path, selected: false };
  }

  /** The folder VS Code opens: the selected folder, else the one shown (for this terminal). */
  folderFor(view: TermView): string | null {
    if (this.visible && view === this.view) return this.targetFolder()?.path ?? null;
    return this.dirFor(view);
  }



  // ---------------------------------------------------------------- transfers (bottom of Files)

  noteTransfer(p: TransferProgress): void {
    if (p.state === 'failed' && !this.failed.some((x) => x.id === p.id)) {
      this.failed.unshift(p);
      this.failed.length = Math.min(this.failed.length, 20);
    }
    this.renderChrome();
  }

  /** Running and just-finished transfers, and failed ones until dismissed; nothing otherwise. */
  renderTransfers(): void {
    clear(this.transfersEl);
    const live = [...this.app.transfers.values()].filter((t) => t.state !== 'failed');
    const items = [...live, ...this.failed];
    for (const t of items) {
      const pct = t.bytesTotal ? Math.round((t.bytesDone / t.bytesTotal) * 100) : t.state === 'done' ? 100 : 0;
      this.transfersEl.append(h('div', { class: 'xfer ' + t.state, title: t.destination },
        icon(t.direction === 'Upload' ? 'upload' : 'download', 12),
        h('span', { class: 'xfer-label' }, t.label),
        h('span', { class: 'xfer-bar' }, h('span', { style: { width: pct + '%' } })),
        h('span', { class: 'xfer-info' }, t.state === 'running' ? `${pct}% · ${formatBytes(t.bytesPerSecond)}/s` : t.state === 'failed' ? 'failed' : formatBytes(t.bytesTotal)),
        t.state === 'running' ? iconButton('close', 'Cancel', () => void rpc('xfer.cancel', { id: t.id }))
          : t.state === 'failed' ? iconButton('close', 'Dismiss', () => {
            this.failed.splice(this.failed.indexOf(t), 1);
            this.renderTransfers();
          }) : h('span')));
    }
  }

  // ---------------------------------------------------------------- selection and file actions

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

  /** Full paths, file name included; several items go one per line. */
  private copyPaths(items: RemoteEntry[]): void {
    if (items.length === 0) return;
    const text = items.map((i) => i.path).join('\n');
    void rpc('clip.writeText', { text }).then(() => toast(items.length === 1 ? `Copied ${text}` : `Copied ${items.length} paths`));
  }

  private menu(e: MouseEvent): void {
    const items = this.selection();
    const one = items.length === 1 ? items[0] : null;
    contextMenu(e.clientX, e.clientY, [
      ...(one?.isDirectory ? [{ label: 'Open in Visual Studio Code', hint: this.app.settings.shortcuts.openVsCode, action: () => void this.app.openVsCode(this.view, one.path) }, { separator: true, label: '' }] : []),
      { label: one?.isDirectory ? 'Open' : 'Download to Downloads', action: () => (one?.isDirectory ? void this.navigate(one.path) : void this.download(items.map((i) => i.path))) },
      { label: 'Download to…', action: () => void this.download(items.map((i) => i.path), true) },
      { label: 'Copy to clipboard (paste in your file manager)', hint: 'Ctrl+C', action: () => this.copyToClipboard(items) },
      { label: items.length > 1 ? `Copy full paths (${items.length})` : 'Copy full path', disabled: items.length === 0, action: () => this.copyPaths(items) },
      { label: 'Copy name', disabled: !one, action: () => void rpc('clip.writeText', { text: one!.name }).then(() => toast(`Copied ${one!.name}`)) },
      { label: 'cd here in the terminal', disabled: !one?.isDirectory, action: () => this.view?.info && sendInput(this.view.info.id, `cd ${quote(one!.path)}\r`) },
      { separator: true, label: '' },
      { label: 'Rename…', hint: 'F2', disabled: !one, action: () => void this.rename(one!) },
      { label: 'Delete…', hint: 'Del', danger: true, action: () => void this.remove(items) },
    ]);
  }

  private onKey(e: KeyboardEvent): void {
    const items = this.selection();
    if (e.key === 'Backspace' && this.path) void this.navigate(parent(this.path));
    else if (e.key === 'Enter' && items.length === 1) void this.open(items[0]);
    else if (e.key === 'Delete') void this.remove(items);
    else if (e.key === 'F2' && items.length === 1) void this.rename(items[0]);
    else if (e.key === 'Escape') {
      this.selected.clear();
      this.render();
    } else if (e.key === 'c' && e.ctrlKey && !e.shiftKey) this.copyToClipboard(items);
    else if (e.key.toLowerCase() === 'h' && e.ctrlKey && !e.shiftKey) this.toggleHidden();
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
