import type { App } from '../app';
import { rpc, sendDrop, sendInput } from '../bridge';
import { append, clear, formatBytes, h, icon, iconButton } from '../dom';
import { groupColor } from '../layout';
import type { TermView } from '../terminals';
import type { Profile, RemoteEntry, TransferProgress } from '../types';
import { confirmDialog, contextMenu, promptDialog, toast } from './dialogs';

const quote = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;
const join = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : dir + '/' + name);
const parent = (p: string) => (p === '/' ? '/' : p.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/');

export type PanelMode = 'files' | 'sessions' | 'transfers';

/**
 * The right-hand panel. Three views:
 * - Files: the files of the selected terminal's server, following its current folder. With
 *   several terminals on screen, a row of chips (one per terminal, in the panes' colours)
 *   picks which one; clicking a pane does the same. Each terminal keeps its own folder.
 * - Sessions: every saved session; click to jump to it, or to connect.
 * - Transfers: uploads and downloads, running and recent.
 * When hidden, a slim rail with the same three icons stays on the right edge.
 */
export class SftpPanel {
  readonly el = h('section', { class: 'sftp', hidden: true, 'aria-label': 'Files and sessions' });
  /** Shown instead of the panel when it is hidden. */
  readonly rail = h('nav', { class: 'side-rail', 'aria-label': 'Open the side panel' });
  /** Files on the left (like MobaXterm): Sessions / Files / Transfers on top of the left column. */
  readonly leftBar = h('div', { class: 'panel-modes left-modes', role: 'tablist', hidden: true });
  visible = false;
  mode: PanelMode = 'files';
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
  private readonly history: TransferProgress[] = [];
  private sessionFilter = '';

  private readonly modeBar = h('div', { class: 'panel-modes', role: 'tablist' });
  private readonly filesView = h('div', { class: 'panel-view files-view' });
  private readonly sessionsView = h('div', { class: 'panel-view sessions-view' });
  private readonly transfersView = h('div', { class: 'panel-view transfers-view' });
  private readonly switcher = h('div', { class: 'session-switcher' });
  private readonly crumbs = h('div', { class: 'crumbs', title: 'Click a folder to go there · click empty space to type a path' });
  private readonly pathInput = h('input', { class: 'input mono path', spellcheck: 'false', hidden: true });
  private readonly list = h('div', { class: 'file-list', tabindex: '0', role: 'listbox', 'aria-multiselectable': 'true' });
  private readonly actions = h('div', { class: 'file-actions' });
  private readonly transfersEl = h('div', { class: 'transfers' });
  private readonly sessionList = h('div', { class: 'panel-sessions' });

  constructor(private readonly app: App) {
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
      this.switcher,
      h('div', { class: 'sftp-toolbar' },
        iconButton('up', 'Parent folder (Backspace)', () => this.path && void this.navigate(parent(this.path))),
        iconButton('home', 'Home folder', () => void this.navigate('~')),
        iconButton('refresh', 'Refresh', () => void this.refresh()),
        iconButton('folderPlus', 'New folder', () => void this.mkdir()),
        iconButton('upload', 'Upload files…', () => void this.uploadDialog()),
        h('span', { class: 'spacer' }),
        h('label', { class: 'check mini', title: "Follow the terminal's current folder" }, followBox, 'follow terminal')),
      h('div', { class: 'sftp-path' }, this.crumbs, this.pathInput),
      this.list,
      this.actions);

    const search = h('input', { class: 'input', placeholder: 'Search saved sessions', spellcheck: 'false', onInput: (e: Event) => {
      this.sessionFilter = (e.target as HTMLInputElement).value.trim().toLowerCase();
      this.renderSessions();
    } });
    this.sessionsView.append(
      h('div', { class: 'panel-search' }, icon('search', 14), search),
      this.sessionList,
      h('div', { class: 'panel-footer' }, h('button', { class: 'btn plain small', onClick: () => void app.newSession() }, icon('plus', 14), 'New session')));
    this.transfersView.append(this.transfersEl);

    this.el.append(this.modeBar, this.filesView, this.sessionsView, this.transfersView);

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

  /** The explorer sits on the left, in place of the session list (Sessions = the session list). */
  get left(): boolean {
    return this.app.settings.filesSide === 'left';
  }

  /** Shows the panel or hides it; on the left, hiding it shows the session list instead. */
  private applyVisible(): void {
    this.el.hidden = !this.visible;
    if (this.left) {
      this.app.sidebar.el.hidden = this.visible;
      this.rail.hidden = true;
    } else {
      this.app.sidebar.el.hidden = false;
      this.rail.hidden = this.visible;
    }
  }

  dirFor(view: TermView): string | null {
    return this.dirs.get(view.key) ?? null;
  }

  // ---------------------------------------------------------------- visibility and modes

  show(visible: boolean, mode?: PanelMode): void {
    if (mode === 'sessions' && this.left) visible = false; // the session list is the left column itself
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
    if (mode === 'sessions' && this.left) return this.show(false);
    this.mode = mode;
    if (!this.visible) this.show(true);
    this.renderChrome();
    if (mode === 'files' && this.view && !this.path) void this.navigate(this.dirs.get(this.view.key) ?? (this.follow ? this.view.cwd : null) ?? '~');
  }

  renderChrome(): void {
    const running = [...this.app.transfers.values()].filter((t) => t.state === 'running').length;
    const tab = (mode: PanelMode, ic: string, label: string, badge?: number) => h('button', {
      class: 'panel-mode' + (this.mode === mode ? ' on' : ''),
      role: 'tab',
      'aria-selected': String(this.mode === mode),
      onClick: () => this.setMode(mode),
    }, icon(ic, 14), h('span', {}, label), badge ? h('span', { class: 'badge-count' }, String(badge)) : null);
    this.modeBar.replaceChildren(
      tab('files', 'folder', 'Files'),
      tab('sessions', 'server', 'Sessions'),
      tab('transfers', 'upload', 'Transfers', running),
      h('span', { class: 'spacer' }),
      iconButton('close', `Hide panel (${this.app.settings.shortcuts.toggleSftp})`, () => this.app.toggleFiles()));
    // On the left the same three views are tabs on top of the column, shown once a terminal is open.
    const leftTab = (mode: PanelMode, ic: string, label: string, on: boolean, badge?: number) => h('button', {
      class: 'panel-mode' + (on ? ' on' : ''),
      role: 'tab',
      'aria-selected': String(on),
      onClick: () => (mode === 'sessions' ? this.show(false) : this.show(true, mode)),
    }, icon(ic, 14), h('span', {}, label), badge ? h('span', { class: 'badge-count' }, String(badge)) : null);
    this.leftBar.replaceChildren(
      leftTab('sessions', 'server', 'Sessions', !this.visible),
      leftTab('files', 'folder', 'Files', this.visible && this.mode === 'files'),
      leftTab('transfers', 'upload', 'Transfers', this.visible && this.mode === 'transfers', running));
    this.leftBar.hidden = !this.left || this.app.views.length === 0;
    this.modeBar.hidden = this.left;
    this.filesView.hidden = this.mode !== 'files';
    this.sessionsView.hidden = this.mode !== 'sessions';
    this.transfersView.hidden = this.mode !== 'transfers';

    const railBtn = (mode: PanelMode, ic: string, title: string, badge?: number) =>
      h('button', { class: 'rail-btn', title, onClick: () => this.show(true, mode) }, icon(ic, 18), badge ? h('span', { class: 'badge-count' }, String(badge)) : null);
    this.rail.replaceChildren(
      railBtn('files', 'folder', `Files (${this.app.settings.shortcuts.toggleSftp})`),
      railBtn('sessions', 'server', 'Saved sessions'),
      railBtn('transfers', 'upload', 'Transfers', running));
    this.rail.hidden = this.visible || this.left;
    if (this.mode === 'sessions') this.renderSessions();
    if (this.mode === 'transfers') this.renderTransfers();
  }

  // ---------------------------------------------------------------- which terminal the files belong to

  /** Called whenever the active terminal or the set of terminals on screen changes. */
  bind(view: TermView | null): void {
    this.renderSwitcher();
    if (!this.visible || view === this.view) return;
    this.view = view;
    this.selected.clear();
    if (!view) {
      this.path = null;
      this.entries = [];
      this.error = '';
      // Nothing to browse: the saved sessions are the useful view.
      if (this.mode === 'files') {
        if (this.left) {
          this.visible = false;
          this.applyVisible();
        } else this.mode = 'sessions';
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

  /** Chips for every terminal on screen; the selected one is the one whose files are shown. */
  renderSwitcher(): void {
    const onScreen = this.app.panesOnScreen();
    clear(this.switcher);
    if (onScreen.length <= 1) {
      const v = onScreen[0] ?? this.view;
      this.switcher.className = 'session-switcher solo';
      append(this.switcher,
        h('button', { class: 'back-link', title: 'All saved sessions', onClick: () => this.setMode('sessions') }, '‹ Sessions'),
        v ? h('span', { class: 'switch-current' }, h('span', { class: 'dot', style: { background: groupColor(v.group) } }), h('b', {}, this.app.numberedTitle(v)), h('span', { class: 'muted' }, v.profile.host)) : null);
      return;
    }
    this.switcher.className = 'session-switcher';
    this.switcher.append(h('span', { class: 'switch-label' }, 'Files of'));
    for (const v of onScreen) {
      this.switcher.append(h('button', {
        class: 'switch-chip' + (v === this.app.active ? ' on' : '') + (v.state !== 'open' ? ' off' : ''),
        title: `${v.profile.username ? v.profile.username + '@' : ''}${v.profile.host}${v.cwd ? '\n' + v.cwd : ''}`,
        style: { '--chip': groupColor(v.group) },
        onClick: () => this.app.setActive(v, true),
      }, h('span', { class: 'dot', style: { background: groupColor(v.group) } }), this.app.numberedTitle(v)));
    }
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
    const go = (p: string) => h('button', { class: 'crumb', onClick: () => void this.navigate(p) });
    const root = go('/');
    root.textContent = '/';
    this.crumbs.append(root);
    let acc = '';
    parts.forEach((part, i) => {
      acc += '/' + part;
      const b = go(acc);
      b.textContent = part;
      if (i === parts.length - 1) b.classList.add('current');
      if (i > 0) this.crumbs.append(h('span', { class: 'crumb-sep' }, '/'));
      this.crumbs.append(b);
    });
    // Long paths: keep the end (where you are) in view.
    requestAnimationFrame(() => (this.crumbs.scrollLeft = this.crumbs.scrollWidth));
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
    this.renderActions();
  }

  /** The folder an action applies to: the selected folder, or the folder being shown. */
  private targetFolder(): { path: string; name: string; selected: boolean } | null {
    const sel = this.selection();
    if (sel.length === 1 && sel[0].isDirectory) return { path: sel[0].path, name: sel[0].name, selected: true };
    if (!this.path) return null;
    return { path: this.path, name: this.path === '/' ? '/' : this.path.split('/').filter(Boolean).pop() ?? this.path, selected: false };
  }

  /** Bottom bar: the main things to do with the selection or the current folder. */
  private renderActions(): void {
    clear(this.actions);
    const folder = this.targetFolder();
    if (!this.view?.info || !folder) return;
    const files = this.selection().filter((e) => !e.isDirectory || this.selection().length > 1);
    this.actions.append(
      h('button', {
        class: 'btn vscode-btn',
        title: `Open ${folder.path} in Visual Studio Code (Remote-SSH)`,
        onClick: () => void this.app.openVsCode(this.view, folder.path),
      }, icon('code', 15), h('span', {}, 'Open in Visual Studio Code'), h('span', { class: 'vscode-folder' }, folder.name)),
      h('div', { class: 'file-actions-row' },
        files.length
          ? h('button', { class: 'btn plain small', onClick: () => void this.download(this.selection().map((e) => e.path)) }, icon('download', 13), `Download ${files.length > 1 ? files.length + ' items' : ''}`.trim())
          : null,
        h('button', { class: 'btn plain small', title: 'cd to this folder in the terminal', onClick: () => this.view?.info && sendInput(this.view.info.id, `cd ${quote(folder.path)}\r`) }, 'cd here'),
        h('button', { class: 'btn plain small', title: 'Copy the folder path', onClick: () => void rpc('clip.writeText', { text: folder.path }).then(() => toast('Path copied')) }, 'Copy path')));
  }

  // ---------------------------------------------------------------- sessions view

  renderSessions(): void {
    if (this.mode !== 'sessions' || !this.visible) return;
    clear(this.sessionList);
    const { sessions, folders, spaces } = this.app.doc;
    const folderPath = (id: string | null | undefined): string => {
      const f = folders.find((x) => x.id === id);
      return f ? (f.parentId ? folderPath(f.parentId) + ' / ' : '') + f.name : '';
    };
    const q = this.sessionFilter;
    const space = this.app.settings.activeSpace;
    const list = sessions
      .filter((s) => space === null || s.spaceId === space)
      .filter((s) => !q || `${s.name} ${s.host} ${s.username} ${folderPath(s.folderId)}`.toLowerCase().includes(q));
    // Group under "Tab · Folder" headings, open sessions first within each group.
    const groups = new Map<string, Profile[]>();
    for (const s of list) {
      const key = [space === null ? spaces.find((x) => x.id === s.spaceId)?.name : null, folderPath(s.folderId)].filter(Boolean).join(' · ') || 'Top level';
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(s);
    }
    if (list.length === 0) this.sessionList.append(h('div', { class: 'file-empty' }, q ? 'No matching sessions.' : 'No saved sessions in this tab yet.'));
    for (const [key, items] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
      this.sessionList.append(h('div', { class: 'panel-group' }, key));
      for (const s of items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
        const open = this.app.views.filter((v) => v.profile.id === s.id);
        const live = open.some((v) => v.state === 'open');
        this.sessionList.append(h('button', {
          class: 'panel-session' + (live ? ' live' : ''),
          title: live ? 'Show this session and its files' : 'Connect',
          onClick: () => void this.app.focusOrOpen(s.id),
        },
          h('span', { class: 'live-dot' }),
          icon('server', 14),
          h('span', { class: 'ps-name' }, s.name),
          h('span', { class: 'ps-host' }, `${s.username ? s.username + '@' : ''}${s.host}`),
          h('span', { class: 'ps-action' }, live ? (open.length > 1 ? `${open.length} open` : 'open') : 'connect')));
      }
    }
  }

  // ---------------------------------------------------------------- transfers view

  noteTransfer(p: TransferProgress): void {
    if (p.state !== 'running' && !this.history.some((h) => h.id === p.id)) {
      this.history.unshift(p);
      this.history.length = Math.min(this.history.length, 50);
    }
    this.renderChrome();
  }

  renderTransfers(): void {
    clear(this.transfersEl);
    const running = [...this.app.transfers.values()].filter((t) => t.state === 'running');
    const items = [...running, ...this.history.filter((x) => !running.some((r) => r.id === x.id))];
    if (items.length === 0) this.transfersEl.append(h('div', { class: 'file-empty' }, 'No transfers yet. Drop files on a terminal or on the file list to upload them.'));
    for (const t of items) {
      const pct = t.bytesTotal ? Math.round((t.bytesDone / t.bytesTotal) * 100) : t.state === 'done' ? 100 : 0;
      this.transfersEl.append(h('div', { class: 'xfer ' + t.state, title: t.destination },
        icon(t.direction === 'Upload' ? 'upload' : 'download', 12),
        h('span', { class: 'xfer-label' }, t.label),
        h('span', { class: 'xfer-bar' }, h('span', { style: { width: pct + '%' } })),
        h('span', { class: 'xfer-info' }, t.state === 'running' ? `${pct}% · ${formatBytes(t.bytesPerSecond)}/s` : t.state === 'failed' ? 'failed' : formatBytes(t.bytesTotal)),
        t.state === 'running' ? iconButton('close', 'Cancel', () => void rpc('xfer.cancel', { id: t.id })) : h('span')));
    }
    if (this.history.length) {
      this.transfersEl.append(h('div', { class: 'panel-footer' }, h('button', { class: 'btn plain small', onClick: () => {
        this.history.length = 0;
        this.renderTransfers();
      } }, 'Clear finished')));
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
