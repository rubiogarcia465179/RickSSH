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
/** Files dragged inside the panel (to another folder); the terminal and workspace ignore it. */
const FILES_MIME = 'application/x-rickssh-files';
/** Files up to this size open for editing on a double-click (as on the host, RemoteEditor.MaxBytes). */
const EDIT_MAX = 20 * 1024 * 1024;

/** Files copied (Ctrl+C) or cut (Ctrl+X) in the panel, waiting for Ctrl+V in another folder. */
type FileClip = { term: string; paths: string[]; move: boolean };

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
  /** Copied or cut files; kept when you switch terminals, so you can paste on another server. */
  private clip: FileClip | null = null;
  /** What is being dragged right now (drag events can't read the data until the drop). */
  private dragging: { term: string; paths: string[] } | null = null;
  /** Failed transfers stay listed until dismissed (finished ones go after a few seconds). */
  private readonly failed: TransferProgress[] = [];

  private readonly filesView = h('div', { class: 'panel-view files-view' });
  /** Whose files these are: the server's colour, like its tab and title bar (name in the tooltip). */
  private readonly serverDot = h('span', { class: 'dot path-dot' });
  private readonly crumbs = h('div', { class: 'crumbs', title: 'Click a folder to go there · click empty space to type a path' });
  private readonly pathInput = h('input', { class: 'input mono path', spellcheck: 'false', hidden: true });
  private readonly list = h('div', { class: 'file-list', tabindex: '0', role: 'listbox', 'aria-multiselectable': 'true' });
  private readonly sortHeader = h('div', { class: 'file-row file-head' });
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
        iconButton('filePlus', 'New file', () => void this.newFile()),
        iconButton('upload', 'Upload files…', () => void this.uploadDialog()),
        this.hiddenBtn,
        h('span', { class: 'spacer' }),
        h('label', { class: 'check mini', title: "Follow the terminal's current folder (cd in the terminal, the files follow)" }, followBox, 'Follow')),
      h('div', { class: 'sftp-path' }, this.serverDot, this.crumbs, this.pathInput),
      this.sortHeader,
      this.list,
      this.transfersEl);

    this.el.append(this.filesView);

    this.list.addEventListener('keydown', (e) => this.onKey(e));
    this.list.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes(FILES_MIME)) return this.dragOver(e, this.rowFolder(e));
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      this.list.classList.add('drop-target');
    });
    this.list.addEventListener('dragleave', (e) => {
      if (!this.list.contains(e.relatedTarget as Node)) this.list.classList.remove('drop-target');
    });
    this.list.addEventListener('drop', (e) => {
      if (e.dataTransfer?.types.includes(FILES_MIME)) return this.dropFiles(e, this.rowFolder(e));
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
    // Right-click on empty space: paste here, new folder.
    this.list.addEventListener('contextmenu', (e) => {
      if (e.target !== this.list && !(e.target as HTMLElement).classList.contains('file-empty')) return;
      e.preventDefault();
      this.selected.clear();
      this.render();
      contextMenu(e.clientX, e.clientY, [
        { label: this.pasteLabel(), hint: 'Ctrl+V', disabled: !this.clip || !this.path, action: () => void this.paste(this.path!) },
        { label: 'New folder…', hint: 'Ctrl+Shift+N', action: () => void this.mkdir() },
        { label: 'New file…', action: () => void this.newFile() },
        { label: 'Refresh', action: () => void this.refresh() },
      ]);
    });
    // The folders in the path bar take drops too: that's how files go up a level.
    this.crumbs.addEventListener('dragover', (e) => this.dragOver(e, this.crumbFolder(e)));
    this.crumbs.addEventListener('dragleave', () => this.clearDropMarks());
    this.crumbs.addEventListener('drop', (e) => this.dropFiles(e, this.crumbFolder(e)));
    this.renderChrome();
  }

  /** Shows the panel or hides it; hiding it shows the session list in its place. */
  private applyVisible(): void {
    this.el.hidden = !this.visible;
    this.app.sidebar.el.hidden = this.visible;
  }

  private shownEntries(): RemoteEntry[] {
    const shown = this.app.settings.showHidden ? this.all : this.all.filter((e) => !e.name.startsWith('.'));
    const { fileSort, fileSortDesc } = this.app.settings;
    const byName = (a: RemoteEntry, b: RemoteEntry) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    const by = fileSort === 'size' ? (a: RemoteEntry, b: RemoteEntry) => a.size - b.size || byName(a, b)
      : fileSort === 'date' ? (a: RemoteEntry, b: RemoteEntry) => Date.parse(a.modified) - Date.parse(b.modified) || byName(a, b)
      : byName;
    // Folders stay on top, like in Explorer; within each group the chosen order.
    return [...shown].sort((a, b) => a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : (fileSortDesc ? -by(a, b) : by(a, b)));
  }

  /** Click a column title: sort by it; click it again: the other way round. */
  private sortBy(key: 'name' | 'size' | 'date'): void {
    const s = this.app.settings;
    if (s.fileSort === key) s.fileSortDesc = !s.fileSortDesc;
    else {
      s.fileSort = key;
      s.fileSortDesc = key !== 'name'; // biggest and newest first
    }
    this.app.saveSettingsSoon();
    this.entries = this.shownEntries(); // the selection (by path) stays
    this.lastClicked = -1;
    this.render();
  }

  private renderSortHeader(): void {
    clear(this.sortHeader);
    const s = this.app.settings;
    const col = (key: 'name' | 'size' | 'date', label: string, cls: string) =>
      h('button', { class: 'file-sort ' + cls + (s.fileSort === key ? ' on' : ''), title: `Sort by ${label.toLowerCase()} (click again to reverse)`, onClick: () => this.sortBy(key) },
        label + (s.fileSort === key ? (s.fileSortDesc ? ' ↓' : ' ↑') : ''));
    this.sortHeader.append(h('span'), col('name', 'Name', 'file-name'), col('size', 'Size', 'file-size'), col('date', 'Modified', 'file-date'));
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
    if (view.profile.localShell || !view.info || view.state !== 'open') {
      this.path = null;
      this.entries = [];
      this.error = view.profile.localShell ? 'This terminal runs on your computer. The files of a server show here.' : view.state === 'closed' ? 'Disconnected. Press Enter in the terminal to reconnect.' : 'Connecting…';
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
    const go = (p: string, label: string, title?: string) => h('button', { class: 'crumb', title, 'data-path': p, onClick: () => void this.navigate(p) }, label);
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
    this.renderSortHeader();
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
      const cut = this.clip?.move && this.clip.term === this.view?.info?.id && this.clip.paths.includes(e.path);
      const row = h('div', {
        class: 'file-row' + (this.selected.has(e.path) ? ' selected' : '') + (e.isDirectory ? ' dir' : '') + (cut ? ' cut' : ''),
        role: 'option',
        draggable: 'true',
        onDragstart: (ev: DragEvent) => this.dragStart(i, ev),
        onDragend: () => {
          this.dragging = null;
          this.clearDropMarks();
        },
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
    this.xferRows.clear();
    const live = [...this.app.transfers.values()].filter((t) => t.state !== 'failed');
    const items = [...live, ...this.failed];
    for (const t of items) {
      const bar = h('span', { style: { width: xferPct(t) + '%' } });
      const info = h('span', { class: 'xfer-info' }, xferInfo(t));
      this.xferRows.set(t.id, { bar, info });
      this.transfersEl.append(h('div', { class: 'xfer ' + t.state, title: t.error ? `${t.destination}\n${t.error}` : t.destination },
        icon(t.direction === 'Upload' ? 'upload' : 'download', 12),
        h('span', { class: 'xfer-label' }, t.label),
        h('span', { class: 'xfer-bar' }, bar),
        info,
        t.state === 'running' ? iconButton('close', 'Cancel', () => void rpc('xfer.cancel', { id: t.id }))
          : t.state === 'failed' ? iconButton('close', 'Dismiss', () => {
            const i = this.failed.findIndex((x) => x.id === t.id);
            if (i >= 0) this.failed.splice(i, 1);
            this.app.transfers.delete(t.id);
            this.renderTransfers();
          }) : h('span')));
    }
  }

  /** New numbers for a row already shown: the row (and its ✕ button) stays, so clicks land. */
  updateTransfer(t: TransferProgress): void {
    const row = this.xferRows.get(t.id);
    if (!row) return this.renderTransfers();
    row.bar.style.width = xferPct(t) + '%';
    row.info.textContent = xferInfo(t);
  }

  private readonly xferRows = new Map<string, { bar: HTMLElement; info: HTMLElement }>();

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

  /** Folders open; files open for editing on this PC (VS Code) unless they are big (those download). */
  private async open(e: RemoteEntry): Promise<void> {
    if (e.isDirectory) return this.navigate(e.path);
    if (e.size > EDIT_MAX) return this.download([e.path]);
    await this.edit(e);
  }

  /** Copies the file to this PC, opens it in VS Code; each save is written back to the server. */
  private async edit(e: RemoteEntry): Promise<void> {
    if (!this.view?.info) return;
    toast(`Opening ${e.name}…`);
    try {
      const r = await rpc<{ vsCode: boolean }>('file.edit', { term: this.view.info.id, path: e.path, codePath: this.app.settings.codePath || null });
      toast(`${e.name} opened${r.vsCode ? ' in VS Code' : ''}: every save goes back to the server`, 'success', 4000);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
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

  /** An empty file in the folder shown; it is selected, so a double-click edits it. */
  private async newFile(): Promise<void> {
    if (!this.view?.info || !this.path) return;
    const name = (await promptDialog('New file', 'File name'))?.trim();
    if (!name) return;
    const path = join(this.path, name);
    let ok = false;
    await this.safe(async () => {
      await rpc('sftp.newfile', { term: this.view!.info!.id, path });
      ok = true;
    });
    await this.refresh();
    if (ok) {
      this.selected.clear();
      this.selected.add(path);
      this.render();
    }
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
    // Something to see while a big folder goes.
    const slow = setTimeout(() => toast(`Deleting ${what}…`, 'info', 60_000), 500);
    let ok = false;
    await this.safe(async () => {
      await rpc('sftp.delete', { term: this.view!.info!.id, paths: items.map((i) => i.path) });
      ok = true;
    });
    clearTimeout(slow);
    if (ok) toast(`Deleted ${what}`, 'success');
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
      ...(one && !one.isDirectory ? [{ label: 'Edit in VS Code (saves go to the server)', hint: 'double-click', disabled: one.size > EDIT_MAX, action: () => void this.edit(one) }] : []),
      { label: one?.isDirectory ? 'Open' : 'Download to Downloads', action: () => (one?.isDirectory ? void this.navigate(one.path) : void this.download(items.map((i) => i.path))) },
      { label: 'Download to…', action: () => void this.download(items.map((i) => i.path), true) },
      { label: 'Copy', hint: 'Ctrl+C', disabled: items.length === 0, action: () => this.setClip(items, false) },
      { label: 'Cut', hint: 'Ctrl+X', disabled: items.length === 0, action: () => this.setClip(items, true) },
      { label: 'Duplicate', hint: 'Ctrl+D', disabled: items.length === 0, action: () => void this.duplicate(items) },
      ...(one?.isDirectory && this.clip ? [{ label: this.pasteLabel() + ' into this folder', action: () => void this.paste(one.path) }] : []),
      { label: 'Copy to your computer (paste in your file manager)', action: () => this.copyToClipboard(items) },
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
    } else if (e.key.toLowerCase() === 'c' && e.ctrlKey && !e.shiftKey) this.setClip(items, false);
    else if (e.key.toLowerCase() === 'x' && e.ctrlKey && !e.shiftKey) this.setClip(items, true);
    else if (e.key.toLowerCase() === 'v' && e.ctrlKey && !e.shiftKey) void this.paste(this.path);
    else if (e.key.toLowerCase() === 'd' && e.ctrlKey && !e.shiftKey) void this.duplicate(items);
    else if (e.key.toLowerCase() === 'n' && e.ctrlKey && e.shiftKey) void this.mkdir();
    else if (e.key === 'F5') void this.refresh();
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

  // ---------------------------------------------------------------- copy, cut, paste, drag between folders

  private setClip(items: RemoteEntry[], move: boolean): void {
    if (!this.view?.info || items.length === 0) return;
    this.clip = { term: this.view.info.id, paths: items.map((i) => i.path), move };
    this.render();
    const what = items.length === 1 ? `"${items[0].name}"` : `${items.length} items`;
    toast(`${move ? 'Cut' : 'Copied'} ${what}: go to a folder and press Ctrl+V`);
  }

  private pasteLabel(): string {
    const n = this.clip?.paths.length ?? 0;
    return `Paste${n ? ` ${n} item${n > 1 ? 's' : ''}` : ''}`;
  }

  /** Pastes what was copied or cut into `dir` (on this terminal's server). */
  /** A copy next to the original, done by the server: "report (copy).txt", "src (copy)". */
  private async duplicate(items: RemoteEntry[]): Promise<void> {
    if (!this.view?.info || items.length === 0 || !this.path) return;
    await this.transfer({ term: this.view.info.id, paths: items.map((i) => i.path) }, this.path, false);
  }

  private async paste(dir: string | null): Promise<void> {
    const clip = this.clip;
    if (!clip || !dir) return;
    await this.transfer({ term: clip.term, paths: clip.paths }, dir, clip.move);
    if (clip.move) this.clip = null; // a cut pastes once, like in a file manager
  }

  /**
   * Copies or moves files into `dir`. Same server: the server does it itself, at once. Another
   * server: downloaded and uploaded, shown with the other transfers (always a copy).
   */
  private async transfer(from: { term: string; paths: string[] }, dir: string, move: boolean): Promise<void> {
    const to = this.view?.info?.id;
    if (!to) return;
    this.loading = true;
    this.render();
    try {
      const r = await rpc<{ done: number; errors: string[]; transfer: string | null }>('sftp.paste', { from: from.term, to, paths: from.paths, dir, move });
      if (r.transfer) toast(`Copying ${from.paths.length === 1 ? 'it' : from.paths.length + ' items'} from the other server…`);
      for (const err of r.errors) toast(err, 'error');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      this.loading = false;
      await this.refresh();
    }
  }

  private dragStart(i: number, e: DragEvent): void {
    const entry = this.entries[i];
    if (!this.view?.info || !e.dataTransfer) return;
    // Dragging an unselected row drags just that row (without redrawing: that would cancel the drag).
    if (!this.selected.has(entry.path)) {
      this.selected.clear();
      this.selected.add(entry.path);
      this.lastClicked = i;
      this.list.querySelectorAll('.file-row.selected').forEach((r) => r.classList.remove('selected'));
      (e.currentTarget as HTMLElement).classList.add('selected');
    }
    this.dragging = { term: this.view.info.id, paths: this.selection().map((x) => x.path) };
    e.dataTransfer.setData(FILES_MIME, JSON.stringify(this.dragging));
    e.dataTransfer.effectAllowed = 'copyMove';
  }

  /** The folder under the pointer in the list: a folder row, else the folder shown. */
  private rowFolder(e: DragEvent): { path: string; el: HTMLElement | null } | null {
    const row = (e.target as HTMLElement).closest('.file-row') as HTMLElement | null;
    const entry = row ? this.entries[Number(row.dataset.index)] : null;
    if (entry?.isDirectory) return { path: entry.path, el: row };
    return this.path ? { path: this.path, el: null } : null;
  }

  private crumbFolder(e: DragEvent): { path: string; el: HTMLElement | null } | null {
    const crumb = (e.target as HTMLElement).closest('.crumb') as HTMLElement | null;
    return crumb?.dataset.path ? { path: crumb.dataset.path, el: crumb } : null;
  }

  /** Can these files go into `dir`? Not into themselves; a move needs another folder. */
  private canDrop(dir: string, copy: boolean): boolean {
    const d = this.dragging;
    if (!d) return false;
    if (d.paths.some((p) => dir === p || dir.startsWith(p.replace(/\/+$/, '') + '/'))) return false;
    return copy || d.paths.some((p) => parent(p) !== dir);
  }

  private dragOver(e: DragEvent, target: { path: string; el: HTMLElement | null } | null): void {
    this.clearDropMarks();
    if (!e.dataTransfer?.types.includes(FILES_MIME) || !target || !this.canDrop(target.path, e.ctrlKey)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move'; // like Explorer: Ctrl copies
    (target.el ?? this.list).classList.add('drop-into');
  }

  private dropFiles(e: DragEvent, target: { path: string; el: HTMLElement | null } | null): void {
    this.clearDropMarks();
    if (!e.dataTransfer?.types.includes(FILES_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    const from = JSON.parse(e.dataTransfer.getData(FILES_MIME) || 'null') as { term: string; paths: string[] } | null;
    this.dragging = null;
    if (!from || !target) return;
    this.dragging = from;
    const ok = this.canDrop(target.path, e.ctrlKey);
    this.dragging = null;
    if (ok) void this.transfer(from, target.path, !e.ctrlKey);
  }

  private clearDropMarks(): void {
    this.el.querySelectorAll('.drop-into').forEach((x) => x.classList.remove('drop-into'));
  }

  private async safe(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }
}

function xferPct(t: TransferProgress): number {
  return t.bytesTotal ? Math.round((t.bytesDone / t.bytesTotal) * 100) : t.state === 'done' ? 100 : 0;
}

function xferInfo(t: TransferProgress): string {
  if (t.state === 'running') return `${t.bytesTotal ? xferPct(t) + '%' : formatBytes(t.bytesDone)} · ${formatBytes(t.bytesPerSecond)}/s`;
  return t.state === 'failed' ? 'failed' : formatBytes(t.bytesTotal);
}
