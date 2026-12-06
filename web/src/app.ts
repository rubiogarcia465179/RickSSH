import { isDev, on, onAsk, onOutput, rpc, sendDrop, sendFiles, sendInput, sendInputMany } from './bridge';
import { append, clear, formatBytes, h, icon, iconButton } from './dom';
import { autoLayout, groupColor } from './layout';
import { parseSettings, type Settings } from './settings';
import { comboFromEvent, findAction, type ActionId } from './shortcuts';
import { PANE_MIME, shortPath, TermView, type TermHooks } from './terminals';
import type { LocalAddress, Profile, ProfileDoc, TerminalInfo, TransferProgress } from './types';
import { applyAppTheme, findAppTheme, isDark } from './appThemes';
import { contextMenu, hostKeyDialog, promptDialog, secretDialog, setOsName, toast } from './ui/dialogs';
import { MultiExecBar } from './ui/multiexec';
import { openSessionEditor } from './ui/sessionEditor';
import { openSettingsDialog } from './ui/settingsDialog';
import { SftpPanel } from './ui/sftp';
import { Sidebar } from './ui/sidebar';
import { openTunnelsDialog } from './ui/tunnels';
import { openQuickOpen } from './ui/quickOpen';
import { isEmptySlot, leaf, prune, removeLeaf, replaceLeaf, signature as tileSignature, snap, tileViews, zoneAt, zoneRect, type Tile, type Zone } from './tiles';

const GROUP_MIME = 'application/x-rickssh-group';
const SESSION_MIME = 'application/x-rickssh';

export interface InitData {
  os?: 'windows' | 'linux' | 'macos';
  doc: ProfileDoc;
  settings: string | null;
  version: string;
}

/** "45 s", "12 min", "3 h 05 min". */
function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export class App {
  doc: ProfileDoc;
  settings: Settings;
  readonly version: string;
  views: TermView[] = [];
  active: TermView | null = null;
  viewMode: 'tabs' | 'split';
  groupFilter: string | null = null;
  maximized: TermView | null = null;
  multiExecOpen = false;
  broadcast = false;
  readonly transfers = new Map<string, TransferProgress>();

  private readonly byTermId = new Map<string, TermView>();
  /** Output that raced ahead of the term.open reply. */
  private readonly early = new Map<string, string[]>();
  private readonly tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  private readonly tabTools = h('div', { class: 'tab-tools' });
  private readonly ipsEl = h('button', { class: 'my-ips', title: "This PC's IP addresses (click for all, and to copy)" });
  private addresses: LocalAddress[] = [];
  private publicIp: string | null = null;
  private filesDismissed = false;
  /** The panel was opened automatically (not by the user), so it may also close automatically. */
  private filesAuto = false;
  private readonly workspace = h('div', { class: 'workspace' });
  private readonly center = h('div', { class: 'center' });
  /** Side-by-side layouts (Windows Snap style), one per session tab. */
  private readonly tiles = new Map<string, Tile>();
  /** Translucent outline of where a dragged terminal will land, shown before you let go. */
  private readonly snapPreview = h('div', { class: 'snap-preview', hidden: true });
  /** An empty snap slot the next opened session fills. */
  private fillSlot: string | null = null;
  /** A saved session dropped on a snap zone: where its new terminal goes. */
  private pendingSnap: { base: Tile | null; key: string; zone: Zone } | null = null;
  /** Rebuild the workspace with a short animation (panes glide to their new places). */
  private animateNext = false;
  private readonly leftCol = h('div', { class: 'leftcol' });
  private readonly filesResizer: HTMLElement;
  private readonly stage = h('div', { class: 'stage' });
  private readonly parking = h('div', { class: 'parking', 'aria-hidden': 'true' });
  private readonly status = h('div', { class: 'statusbar' });
  private readonly empty: HTMLElement;
  readonly sidebar: Sidebar;
  readonly sftp: SftpPanel;
  readonly multi: MultiExecBar;
  private layoutSignature = '';
  private typingIn: TermView | null = null;
  private typingUntil = 0;

  private orderSeq = 0;
  /** Server groups in the order the user dragged them (split view, group-by-IP layout). */
  private groupOrder: string[] = [];
  /** Where the next opened pane should go (drop position / "+" on a pane). */
  private placeNext: { after: TermView | null; before: TermView | null } | null = null;
  private saveTimer = 0;

  constructor(root: HTMLElement, init: InitData) {
    this.doc = init.doc;
    this.settings = parseSettings(init.settings);
    this.version = init.version;
    this.viewMode = this.settings.viewMode;

    this.sidebar = new Sidebar(this);
    this.sftp = new SftpPanel(this);
    this.multi = new MultiExecBar(this);
    this.empty = h('div', { class: 'empty' },
      h('div', { class: 'empty-card' },
        h('h1', {}, 'RickSSH'),
        h('p', {}, 'Double-click a saved session to connect, or create one.'),
        h('button', { class: 'btn primary', onClick: () => void this.newSession() }, 'New session'),
        h('p', { class: 'hint' }, 'Tip: right-click a folder and choose "Open all in split view".')));

    this.workspace.append(this.parking, this.stage, this.snapPreview);
    this.filesResizer = h('div', { class: 'resizer files-resizer', title: 'Drag to resize the files panel (double-click to reset)', onMousedown: (e: MouseEvent) => this.dragFiles(e), onDblclick: () => this.setFilesWidth(380) });
    this.center.append(this.workspace, this.filesResizer, this.sftp.el, this.sftp.rail);
    this.leftCol.append(this.sftp.leftBar, this.sidebar.el);
    const main = h('div', { class: 'main' },
      h('div', { class: 'tabbar' }, this.tabsEl, this.tabTools, this.ipsEl),
      this.center,
      this.multi.el,
      this.status);
    root.append(h('div', { class: 'shell' }, this.leftCol, h('div', { class: 'resizer', title: 'Drag to resize the sessions panel (double-click to reset)', onMousedown: (e: MouseEvent) => this.dragSidebar(e), onDblclick: () => { this.settings.sidebarWidth = 260; document.querySelector<HTMLElement>('#app')!.style.setProperty('--sidebar-w', '260px'); this.saveSettingsSoon(); } }), main));
    root.style.setProperty('--sidebar-w', this.settings.sidebarWidth + 'px');
    root.style.setProperty('--sftp-w', this.settings.sftpWidth + 'px');

    this.applyTheme();
    this.applyFilesSide();
    setOsName(init.os ?? 'windows');
    this.wireBridge();
    this.wireKeys();
    this.wireArrange();
    this.tabsEl.addEventListener('wheel', (e) => {
      if (this.tabsEl.scrollWidth > this.tabsEl.clientWidth) {
        this.tabsEl.scrollLeft += e.deltaY || e.deltaX;
        e.preventDefault();
      }
    }, { passive: false });
    // Input priority: while you type in one pane, the others wait up to 50 ms so your echo
    // is parsed and drawn first (they catch up right after).
    TermView.gate = (v) => (v !== this.typingIn && performance.now() < this.typingUntil ? this.typingUntil - performance.now() : 0);
    // Right after typing, background panes parse in small slices so the next keystroke never
    // waits behind a big chunk; otherwise big chunks for full throughput.
    TermView.chunkFor = (v) => (v !== this.typingIn && performance.now() < this.typingUntil + 1000 ? 32 * 1024 : 256 * 1024);
    new ResizeObserver(() => this.viewMode === 'split' && this.renderWorkspace()).observe(this.workspace);
    // A stray drop outside a terminal or the SFTP list must never navigate the WebView.
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());

    this.ipsEl.addEventListener('click', (e) => this.ipMenu(e));
    void rpc<LocalAddress[]>('net.addresses').then((a) => this.setAddresses(a ?? [])).catch(() => {});
    on('net', ({ addresses }) => this.setAddresses(addresses));
    if (this.settings.activeSpace && !this.doc.spaces.some((s) => s.id === this.settings.activeSpace)) this.settings.activeSpace = null;

    this.renderAll();
    setInterval(() => this.active?.state === 'open' && this.renderStatus(), 30_000); // Keeps "Up" current
    if (this.settings.restoreSessions && !isDev) {
      for (const id of this.settings.openProfiles) {
        if (this.doc.sessions.some((s) => s.id === id)) void this.open(id, false, false);
      }
    }
  }

  // ---------------------------------------------------------------- bridge wiring

  private wireBridge(): void {
    onOutput((id, data) => {
      const view = this.byTermId.get(id);
      if (!view) {
        (this.early.get(id) ?? this.early.set(id, []).get(id)!).push(data);
      } else {
        view.write(data);
      }
    });
    on('termClosed', ({ id, reason }) => {
      const view = this.byTermId.get(id);
      this.byTermId.delete(id);
      if (!view || view.info?.id !== id) return;
      view.setState('closed', reason);
      this.renderTabs();
      this.renderStatus();
      view.lost = typeof reason === 'string' && reason.startsWith('Connection lost');
      this.scheduleReconnect(view);
    });
    // Back from sleep or a network change: reconnect dropped sessions at once, and redraw glyphs
    // (the GPU may return a stale atlas after sleep, which shows as garbled characters).
    const wake = () => {
      for (const v of this.views) {
        v.refreshGlyphs();
        if (v.state === 'closed' && v.lost && v.profile.advanced.autoReconnect && !v.closedByUser) void this.reconnect(v);
      }
    };
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && wake());
    on('net', () => setTimeout(wake, 1500));
    on('cwd', ({ id, cwd }) => {
      const view = this.byTermId.get(id);
      if (!view) return;
      view.setCwd(cwd);
      if (view === this.active) {
        this.renderStatus();
        this.sftp.terminalCwdChanged(view);
      }
    });
    on('xfer', (p: TransferProgress) => {
      this.transfers.set(p.id, p);
      this.sftp.noteTransfer(p);
      if (p.state === 'failed') toast(`${p.direction} of ${p.label} failed: ${p.error}`, 'error', 6000);
      if (p.state === 'done') {
        const where = p.destination.split(/[\\/]/).filter(Boolean).slice(-2).join('/');
        const speed = p.bytesTotal >= 4 << 20 ? ` at ${formatBytes(p.bytesPerSecond)}/s` : '';
        toast(`${p.direction === 'Upload' ? 'Uploaded' : 'Downloaded'} ${p.label} (${formatBytes(p.bytesTotal)}) → …/${where}${speed}`, 'success');
        setTimeout(() => {
          this.transfers.delete(p.id);
          this.sftp.renderTransfers();
          this.renderStatus();
        }, 8000);
        if (p.direction === 'Upload') this.sftp.refreshIfShowing(p.destination);
      }
      this.sftp.renderTransfers();
      this.renderStatus();
    });
    on('toast', ({ level, text }) => toast(text, level));
    on('profiles', ({ doc }) => {
      this.doc = doc;
      for (const v of this.views) {
        const p = doc.sessions.find((s: Profile) => s.id === v.profile.id);
        if (p) {
          v.profile = p;
          if (!v.customTitle) v.title = p.name;
          v.updateHeader();
        }
      }
      if (this.settings.activeSpace && !doc.spaces.some((s: { id: string }) => s.id === this.settings.activeSpace)) this.settings.activeSpace = null;
      this.sidebar.render();
      this.renderAll();
      this.sftp.renderSessions();
    });
    onAsk(async (kind, data) => {
      if (kind === 'hostkey') return hostKeyDialog(data);
      if (kind === 'secret') return secretDialog(data);
      return null;
    });
  }

  // ---------------------------------------------------------------- sessions

  /** Opens a terminal. <paramref name="reveal"/> switches to "All" if the session is in another tab. */
  async open(profileId: string, forceNew = false, reveal = true): Promise<TermView | null> {
    const profile = this.doc.sessions.find((s) => s.id === profileId);
    if (!profile) return null;
    const space = this.settings.activeSpace;
    if (reveal && space !== null && profile.spaceId !== space) this.setSpace(null);
    const view = new TermView(profile, this.settings, this.hooks);
    view.order = ++this.orderSeq;
    this.views.push(view);
    if (this.placeNext) {
      const { after, before } = this.placeNext;
      this.placeNext = null;
      if (after || before) this.moveView(view, (after ?? before)!, after ? 'after' : 'before', true);
    }
    if (this.fillSlot) {
      const t = this.tiles.get(this.tileKey);
      if (t) this.tiles.set(this.tileKey, replaceLeaf(t, this.fillSlot, leaf(view.key)));
      this.fillSlot = null;
      this.animateNext = true;
    } else if (this.pendingSnap) {
      const { base, key, zone } = this.pendingSnap;
      this.pendingSnap = null;
      this.applySnap(base, key, view, zone);
    }
    this.active = view;
    this.renderAll();
    this.persistOpen();
    await this.connect(view, forceNew);
    return view;
  }

  /** Opens every session of a folder (and subfolders) together; split view groups them by IP. */
  async openFolder(folderId: string): Promise<void> {
    const ids = new Set([folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of this.doc.folders) if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) (ids.add(f.id), (grew = true));
    }
    const sessions = this.doc.sessions.filter((s) => s.folderId && ids.has(s.folderId));
    if (sessions.length === 0) return;
    this.setViewMode('split');
    await Promise.all(sessions.map((s) => this.open(s.id)));
  }

  /** Opens every session of a session tab; split view groups them by IP. */
  async openSpace(spaceId: string): Promise<void> {
    const sessions = this.doc.sessions.filter((s) => s.spaceId === spaceId);
    if (sessions.length === 0) return;
    this.setSpace(spaceId);
    this.setViewMode('split');
    await Promise.all(sessions.map((s) => this.open(s.id)));
  }

  /** Switches the session tab: the tree and the open terminals both show only that tab. */
  setSpace(spaceId: string | null): void {
    this.settings.activeSpace = spaceId;
    this.groupFilter = null;
    this.maximized = null;
    const visible = this.spaceViews();
    if (!this.active || !visible.includes(this.active)) this.active = visible[visible.length - 1] ?? null;
    this.saveSettingsSoon();
    this.sidebar.render();
    this.renderAll();
    this.active?.focus();
  }

  /** Terminals of the selected session tab (all of them under "All"). */
  spaceViews(): TermView[] {
    const s = this.settings.activeSpace;
    const list = s === null ? this.views : this.views.filter((v) => v.profile.spaceId === s);
    return [...list].sort((a, b) => a.order - b.order);
  }

  async connect(view: TermView, forceNew = false): Promise<void> {
    const p = view.profile;
    view.setState('connecting');
    view.resetSentSize();
    view.resetModes();
    view.writeNotice(`Connecting to ${p.username ? p.username + '@' : ''}${p.host}:${p.port}${p.jumpSessionId ? ' via gateway' : ''}...`);
    try {
      const info = await rpc<TerminalInfo>('term.open', { profileId: p.id, cols: view.term.cols, rows: view.term.rows, forceNew, colorPrompt: this.settings.colorPrompt });
      if (!this.views.includes(view)) {
        void rpc('term.close', { id: info.id });
        return;
      }
      view.info = info;
      view.reconnectAttempts = 0;
      view.lost = false;
      this.byTermId.set(info.id, view);
      view.setState('open');
      for (const chunk of this.early.get(info.id) ?? []) view.write(chunk);
      this.early.delete(info.id);
      view.updateHeader();
      view.fitNow();
      view.sendSize();
      this.renderAll(); // the IP is known now, so split view can put it in the right group
      this.sidebar.render();
      if (this.settings.filesSide === 'left') {
        // Like MobaXterm: connecting shows that server's files where the session list was.
        if (this.settings.autoOpenFiles && view === this.active) this.sftp.show(true, 'files');
      } else if (this.settings.autoOpenFiles && !this.filesDismissed && !this.sftp.visible && this.roomForFiles()) {
        this.sftp.show(true, 'files');
        this.filesAuto = true;
      } else if (this.sftp.visible && this.sftp.mode === 'sessions' && view === this.active) {
        this.sftp.setMode('files'); // you just opened it from the list: show its files
      }
      this.sftp.renderSessions();
      if (view === this.active) view.focus();
    } catch (e) {
      view.setState('closed', (e as Error).message);
      this.renderTabs();
      this.scheduleReconnect(view); // still offline (e.g. just woke up): keep trying
    }
  }

  /** Auto-reconnect after a lost connection: 1, 2, 5, 10, 30 s; failed attempts continue the ladder. */
  private scheduleReconnect(view: TermView): void {
    if (!view.lost || !view.profile.advanced.autoReconnect || view.closedByUser || view.reconnectAttempts >= 5) return;
    const delay = [1000, 2000, 5000, 10000, 30000][view.reconnectAttempts++];
    view.writeNotice(`Reconnecting in ${delay / 1000}s...`);
    view.retryIn(delay, () => view.state === 'closed' && this.views.includes(view) && void this.connect(view));
  }

  close(view: TermView): void {
    view.closedByUser = true;
    if (view.info) {
      this.byTermId.delete(view.info.id);
      void rpc('term.close', { id: view.info.id });
    }
    const i = this.views.indexOf(view);
    this.views.splice(i, 1);
    if (this.maximized === view) this.maximized = null;
    this.untile(view, false);
    if (this.active === view) {
      const visible = this.spaceViews();
      this.active = visible[Math.min(i, visible.length - 1)] ?? null;
    }
    view.dispose();
    this.renderAll();
    this.sidebar.render();
    this.persistOpen();
    this.active?.focus();
  }

  async reconnect(view: TermView): Promise<void> {
    if (view.state === 'connecting') return;
    view.reconnectAttempts = 0;
    view.retryIn(0, null);
    await this.connect(view);
  }

  setActive(view: TermView | null, focus = false): void {
    if (this.active !== view) {
      this.active = view;
      if (this.viewMode === 'tabs' || this.maximized) {
        if (this.maximized && view) this.maximized = view;
        this.renderWorkspace();
      }
      this.renderTabs();
      this.renderStatus();
      this.sftp.bind(view);
      this.markActivePane();
    }
    if (focus) view?.focus();
  }

  setViewMode(mode: 'tabs' | 'split'): void {
    this.viewMode = mode;
    this.maximized = null;
    this.settings.viewMode = mode;
    this.saveSettingsSoon();
    this.renderAll();
    this.active?.focus();
  }

  async newSession(folderId: string | null = null): Promise<void> {
    const saved = await openSessionEditor(this, null, folderId);
    if (saved?.connect) void this.open(saved.profile.id);
  }

  async editSession(id: string): Promise<void> {
    const profile = this.doc.sessions.find((s) => s.id === id);
    if (!profile) return;
    const saved = await openSessionEditor(this, profile, profile.folderId ?? null);
    if (saved?.connect) void this.open(saved.profile.id);
  }

  // ---------------------------------------------------------------- input, clipboard, drop

  private readonly hooks: TermHooks = {
    input: (view, data) => {
      if (!view.info) return;
      this.typingIn = view;
      this.typingUntil = performance.now() + 50;
      if (this.broadcast && view.selected) {
        const ids = this.views.filter((v) => v.selected && v.state === 'open' && v.info).map((v) => v.info!.id);
        sendInputMany(ids, data);
      } else {
        sendInput(view.info.id, data);
      }
    },
    key: (view, e) => this.terminalKey(view, e),
    focus: (view) => this.setActive(view),
    contextMenu: (view, e) => this.terminalMenu(view, e),
    drop: (view, data) => {
      if (!view.info || view.state !== 'open') return toast('Connect first, then drop files.', 'error');
      sendDrop({ term: view.info.id, fallbackDir: this.sftp.dirFor(view) }, data);
    },
    dropImage: (view, src) => {
      if (!view.info || view.state !== 'open') return toast('Connect first, then drop files.', 'error');
      const meta = { term: view.info.id, fallbackDir: this.sftp.dirFor(view) };
      if (src.startsWith('data:')) {
        void fetch(src).then((r) => r.blob()).then((b) => {
          const ext = (b.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg').replace(/\+.*/, '');
          sendFiles(meta, [new File([b], `image-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.${ext}`, { type: b.type })]);
        }).catch(() => toast('Could not read the dropped image.', 'error'));
        return;
      }
      toast('Downloading the image…');
      void rpc('drop.url', { ...meta, url: src }).catch((e) => toast((e as Error).message, 'error', 6000));
    },
    selectionChanged: (view) => {
      if (this.settings.copyOnSelect && view.term.hasSelection()) void rpc('clip.writeText', { text: view.term.getSelection() });
    },
    reconnect: (view) => void this.reconnect(view),
    close: (view) => this.close(view),
    toggleMaximize: (view) => this.toggleMaximize(view),
    openSftp: (view) => {
      this.setActive(view);
      this.sftp.show(true);
    },
    osc52: (text) => void rpc('clip.writeText', { text }),
    duplicate: (view) => {
      this.placeNext = { after: view, before: null };
      void this.open(view.profile.id, false, false);
    },
    addPane: (view) => openQuickOpen(this, undefined, { after: view }),
    vscode: (view) => void this.openVsCode(view),
    untile: (view) => this.untile(view),
  };

  /** VS Code Remote-SSH on the terminal's server, in <paramref name="folder"/> (default: the folder you are in). */
  async openVsCode(view: TermView | null = this.active, folder?: string): Promise<void> {
    if (!view?.info || view.state !== 'open') return toast('Connect first, then open VS Code.', 'error');
    try {
      const r = await rpc<{ folder: string }>('vscode.open', { term: view.info.id, folder: folder ?? this.sftp.dirFor(view) ?? null, codePath: this.settings.codePath || null });
      toast(`Opening ${r.folder} on ${view.profile.host} in VS Code…`, 'success');
    } catch (e) {
      toast((e as Error).message, 'error', 7000);
    }
  }

  /** Terminals currently visible on screen (all panes in split view, otherwise the one shown). */
  panesOnScreen(): TermView[] {
    if (this.viewMode === 'split' && !this.maximized) return this.visibleViews();
    const tiled = this.showingTiles();
    if (tiled) return tileViews(tiled).map((k) => this.views.find((v) => v.key === k)!).filter(Boolean);
    return this.active ? [this.active] : [];
  }

  /** From the sessions list: jump to the session if it is open (and show its files), else connect. */
  async focusOrOpen(profileId: string): Promise<void> {
    const open = this.views.filter((v) => v.profile.id === profileId);
    const view = open.find((v) => v.state === 'open') ?? open[0];
    if (view) {
      if (this.settings.activeSpace !== null && view.profile.spaceId !== this.settings.activeSpace) this.setSpace(null);
      this.setActive(view, true);
      this.sftp.setMode('files');
      return;
    }
    await this.open(profileId);
  }

  /** Opens the quick switcher; the chosen session lands next to <paramref name="near"/>. */
  quickOpen(near: TermView | null = this.active): void {
    openQuickOpen(this, undefined, near ? { after: near } : undefined);
  }

  setPlacement(p: { after?: TermView | null; before?: TermView | null } | null): void {
    this.placeNext = p ? { after: p.after ?? null, before: p.before ?? null } : null;
  }

  // ---------------------------------------------------------------- arranging panes (drag and drop)

  /** Moves a pane before/after another one. In group-by-IP layout, a pane dropped on another server's pane moves its whole group. */
  moveView(view: TermView, target: TermView, side: 'before' | 'after', quiet = false): void {
    if (view === target) return;
    const free = this.settings.splitLayout === 'free' || this.viewMode === 'tabs';
    if (!free && view.group !== target.group && !quiet) {
      this.moveGroup(view.group, target.group, side);
      return;
    }
    const list = [...this.views].sort((a, b) => a.order - b.order).filter((v) => v !== view);
    list.splice(list.indexOf(target) + (side === 'after' ? 1 : 0), 0, view);
    list.forEach((v, i) => (v.order = i + 1));
    this.orderSeq = list.length;
    if (!quiet) this.renderAll();
  }

  moveGroup(group: string, target: string, side: 'before' | 'after'): void {
    if (group === target) return;
    const shown = [...new Set(this.visibleViews().map((v) => v.group))];
    const current = autoLayout(shown.map((g) => ({ id: g, group: g })), 1600, 900, { groupOrder: this.groupOrder }).rows.flat().map((g) => g.key);
    const list = current.filter((g) => g !== group);
    list.splice(list.indexOf(target) + (side === 'after' ? 1 : 0), 0, group);
    this.groupOrder = list;
    this.renderAll();
  }

  private wireArrange(): void {
    const clearMarks = () => this.stage.querySelectorAll('.drop-before,.drop-after,.drop-into').forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-into'));
    const sideOf = (el: HTMLElement, e: DragEvent): 'before' | 'after' => {
      const r = el.getBoundingClientRect();
      const dx = (e.clientX - r.left) / r.width - 0.5;
      const dy = (e.clientY - r.top) / r.height - 0.5;
      return (Math.abs(dx) > Math.abs(dy) ? dx : dy) < 0 ? 'before' : 'after';
    };
    const accepts = (e: DragEvent) => !!e.dataTransfer && [PANE_MIME, GROUP_MIME, SESSION_MIME].some((t) => e.dataTransfer!.types.includes(t));

    this.workspace.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      const snapAt = this.snapTarget(e);
      if (snapAt) {
        e.preventDefault();
        e.dataTransfer!.dropEffect = e.dataTransfer!.types.includes(SESSION_MIME) ? 'copy' : 'move';
        clearMarks();
        this.showSnapPreview(snapAt);
        return;
      }
      this.hideSnapPreview();
      e.preventDefault();
      e.dataTransfer!.dropEffect = e.dataTransfer!.types.includes(SESSION_MIME) ? 'copy' : 'move';
      clearMarks();
      const types = e.dataTransfer!.types;
      const target = types.includes(GROUP_MIME)
        ? (e.target as HTMLElement).closest('.group') as HTMLElement | null
        : (e.target as HTMLElement).closest('.pane') as HTMLElement | null;
      if (target && this.stage.contains(target)) target.classList.add(sideOf(target, e) === 'before' ? 'drop-before' : 'drop-after');
      else this.stage.firstElementChild?.classList.add('drop-into');
    });
    this.workspace.addEventListener('dragleave', (e) => {
      if (!this.workspace.contains(e.relatedTarget as Node)) {
        clearMarks();
        this.hideSnapPreview();
      }
    });
    this.workspace.addEventListener('drop', (e) => {
      if (!accepts(e)) return;
      const snapAt = this.snapTarget(e);
      this.hideSnapPreview();
      if (snapAt) {
        e.preventDefault();
        clearMarks();
        this.dropSnap(e.dataTransfer!, snapAt);
        return;
      }
      e.preventDefault();
      clearMarks();
      const dt = e.dataTransfer!;
      const paneEl = (e.target as HTMLElement).closest('.pane') as HTMLElement | null;
      const targetView = paneEl ? this.views.find((v) => v.key === paneEl.dataset.key) ?? null : null;
      if (dt.types.includes(PANE_MIME)) {
        const dragged = this.views.find((v) => v.key === dt.getData(PANE_MIME));
        if (dragged && targetView) this.moveView(dragged, targetView, sideOf(paneEl!, e));
      } else if (dt.types.includes(GROUP_MIME)) {
        const groupEl = (e.target as HTMLElement).closest('.group') as HTMLElement | null;
        if (groupEl?.dataset.group !== undefined) this.moveGroup(dt.getData(GROUP_MIME), groupEl.dataset.group, sideOf(groupEl, e));
      } else {
        // Sessions dragged from the session manager open right where they are dropped.
        const items = JSON.parse(dt.getData(SESSION_MIME) || '[]') as { type: string; id: string }[];
        const ids = items.filter((i) => i.type === 'session').map((i) => i.id);
        if (ids.length > 1 || this.views.length > 0) this.setViewMode('split');
        const side = targetView ? sideOf(paneEl!, e) : 'after';
        let anchor = targetView;
        void (async () => {
          for (const id of ids) {
            this.setPlacement(anchor ? (side === 'after' ? { after: anchor } : { before: anchor }) : null);
            const v = await this.openPlaced(id);
            if (v && side === 'after') anchor = v;
          }
        })();
      }
    });
  }

  // ---------------------------------------------------------------- side by side (Windows Snap style)

  private get tileKey(): string {
    return this.settings.activeSpace ?? '*';
  }

  /** The current tab's side-by-side layout, without terminals that are gone. */
  private layoutTiles(): Tile | null {
    const keys = new Set(this.spaceViews().map((v) => v.key));
    const t = prune(this.tiles.get(this.tileKey) ?? null, (k) => keys.has(k));
    if (t) this.tiles.set(this.tileKey, t);
    else this.tiles.delete(this.tileKey);
    return t;
  }

  /** The layout on screen: tabs view, and the selected terminal is part of it. */
  private showingTiles(): Tile | null {
    if (this.viewMode !== 'tabs' || this.maximized || !this.active) return null;
    const t = this.layoutTiles();
    return t && tileViews(t).includes(this.active.key) ? t : null;
  }

  isTiled(view: TermView): boolean {
    return tileViews(this.tiles.get(this.tileKey) ?? null).includes(view.key);
  }

  /** Takes a terminal out of side by side; it stays open as a tab. */
  untile(view: TermView, render = true): void {
    for (const [k, t] of this.tiles) {
      const rest = removeLeaf(t, view.key);
      if (rest && rest !== t && tileViews(rest).length > 1) this.tiles.set(k, rest);
      else if (rest !== t) this.tiles.delete(k);
    }
    if (render) {
      // The rest of the layout stays on screen; the terminal taken out waits in its tab.
      const rest = tileViews(this.tiles.get(this.tileKey) ?? null);
      if (this.active === view && rest.length) this.active = this.views.find((v) => v.key === rest[0]) ?? this.active;
      this.animateNext = true;
      this.renderAll();
      this.active?.focus();
    }
  }

  /** In tabs view, a drag over a terminal (or an empty slot) snaps: which one, which zone. */
  private snapTarget(e: DragEvent): { key: string; zone: Zone; el: HTMLElement } | null {
    if (this.viewMode !== 'tabs' || !e.dataTransfer) return null;
    const types = e.dataTransfer.types;
    const fromPane = types.includes(PANE_MIME);
    if (!fromPane && !types.includes(SESSION_MIME)) return null;
    const el = (e.target as HTMLElement).closest('.pane, .tile-empty') as HTMLElement | null;
    if (!el || !this.stage.contains(el)) return null;
    const key = el.dataset.key ?? el.dataset.slot!;
    if (el.classList.contains('tile-empty')) return { key, zone: 'center', el };
    const r = el.getBoundingClientRect();
    const zone = zoneAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    if (fromPane && TermView.dragging === key) return null; // onto itself
    return { key, zone, el };
  }

  private showSnapPreview(at: { zone: Zone; el: HTMLElement }): void {
    const ws = this.workspace.getBoundingClientRect();
    const r = at.el.getBoundingClientRect();
    const z = zoneRect(at.zone);
    const p = this.snapPreview;
    const box = { left: r.left - ws.left + r.width * z.x, top: r.top - ws.top + r.height * z.y, width: r.width * z.w, height: r.height * z.h };
    if (p.hidden) {
      // Grow out of the pointer's zone, like Windows' snap outline.
      Object.assign(p.style, { left: `${box.left + box.width / 2}px`, top: `${box.top + box.height / 2}px`, width: '0px', height: '0px', opacity: '0' });
      p.hidden = false;
      void p.offsetWidth;
    }
    p.dataset.zone = at.zone;
    Object.assign(p.style, { left: `${box.left + 6}px`, top: `${box.top + 6}px`, width: `${Math.max(0, box.width - 12)}px`, height: `${Math.max(0, box.height - 12)}px`, opacity: '1' });
  }

  private hideSnapPreview(): void {
    this.snapPreview.hidden = true;
  }

  /** Lets go of a dragged tab, pane or saved session over a snap zone. */
  private dropSnap(dt: DataTransfer, at: { key: string; zone: Zone }): void {
    const base = this.showingTiles();
    const dragged = dt.types.includes(PANE_MIME) ? this.views.find((v) => v.key === dt.getData(PANE_MIME)) ?? null : null;
    if (dragged) {
      this.applySnap(base, at.key, dragged, at.zone);
      this.renderAll();
      dragged.focus();
      return;
    }
    // Saved sessions from the list: the first one lands in the zone, any others open as tabs.
    const items = JSON.parse(dt.getData(SESSION_MIME) || '[]') as { type: string; id: string }[];
    const ids = items.filter((i) => i.type === 'session').map((i) => i.id);
    if (ids.length === 0) return;
    this.pendingSnap = { base, key: at.key, zone: at.zone };
    void this.open(ids[0], false, false);
    for (const id of ids.slice(1)) void this.open(id, false, false);
  }

  /** Puts <paramref name="dragged"/> in the zone of the target; the caller renders. */
  private applySnap(base: Tile | null, target: string, dragged: TermView, zone: Zone): void {
    const next = prune(snap(base, target, dragged.key, zone), () => true);
    if (next) this.tiles.set(this.tileKey, next);
    else if (base) this.tiles.delete(this.tileKey); // a layout that is down to one terminal ends
    this.maximized = null;
    this.active = dragged;
    this.animateNext = true;
  }

  /** An empty slot left by a corner snap: offers the other open terminals, like Windows' snap assist. */
  private snapAssist(slot: string): HTMLElement {
    const placed = new Set(tileViews(this.tiles.get(this.tileKey) ?? null));
    const others = this.spaceViews().filter((v) => !placed.has(v.key));
    const fill = (v: TermView) => {
      const t = this.tiles.get(this.tileKey);
      if (t) this.tiles.set(this.tileKey, replaceLeaf(t, slot, leaf(v.key)));
      this.active = v;
      this.animateNext = true;
      this.renderAll();
      v.focus();
    };
    const closeSlot = () => {
      const t = this.tiles.get(this.tileKey);
      const rest = t ? removeLeaf(t, slot) : null;
      if (rest && tileViews(rest).length > 1) this.tiles.set(this.tileKey, rest);
      else this.tiles.delete(this.tileKey);
      this.animateNext = true;
      this.renderAll();
      this.active?.focus();
    };
    return h('div', { class: 'tile-empty', 'data-slot': slot },
      h('div', { class: 'snap-assist' },
        h('div', { class: 'snap-assist-title' }, 'Put a terminal here', iconButton('close', 'Close this space (the others take it)', closeSlot, 'mini')),
        others.length
          ? h('div', { class: 'snap-assist-list' }, ...others.map((v) => h('button', { class: 'snap-assist-item', title: `${v.profile.username ? v.profile.username + '@' : ''}${v.profile.host}`, onClick: () => fill(v) },
              h('span', { class: 'dot', style: { background: groupColor(v.group) } }), h('span', { class: 'tab-title' }, this.numberedTitle(v)), h('span', { class: 'muted' }, v.group))))
          : h('p', { class: 'hint' }, 'Drag a tab or a saved session here.'),
        h('button', { class: 'btn plain small', onClick: () => {
          this.fillSlot = slot;
          openQuickOpen(this, undefined, undefined, () => (this.fillSlot = null));
        } }, icon('plus', 14), 'Open a saved session…')));
  }

  /** Builds the DOM for a layout; the gaps between parts can be dragged to resize. */
  private buildTile(t: Tile): HTMLElement {
    if (t.t === 'leaf') return isEmptySlot(t.key) ? this.snapAssist(t.key) : this.views.find((v) => v.key === t.key)!.frame;
    const node = t;
    const a = h('div', { class: 'tile-part', style: { flex: `${node.ratio} 1 0` } }, this.buildTile(node.a));
    const b = h('div', { class: 'tile-part', style: { flex: `${1 - node.ratio} 1 0` } }, this.buildTile(node.b));
    const setRatio = (r: number) => {
      node.ratio = Math.min(0.85, Math.max(0.15, r));
      a.style.flex = `${node.ratio} 1 0`;
      b.style.flex = `${1 - node.ratio} 1 0`;
    };
    const el = h('div', { class: 'tile-split tile-' + node.dir });
    const gap = h('div', { class: 'tile-gap', title: 'Drag to resize · double-click to even out', onDblclick: () => setRatio(0.5), onMousedown: (e: MouseEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      document.body.classList.add('resizing');
      const move = (m: MouseEvent) => setRatio(node.dir === 'row' ? (m.clientX - r.left) / r.width : (m.clientY - r.top) / r.height);
      const up = () => {
        document.body.classList.remove('resizing');
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    } });
    el.append(a, gap, b);
    return el;
  }

  /** Like open(), but returns as soon as the pane exists (connecting continues in the background). */
  private openPlaced(profileId: string): Promise<TermView | null> {
    const before = new Set(this.views);
    const opening = this.open(profileId, false, false);
    const created = this.views.find((v) => !before.has(v)) ?? null;
    void opening;
    return Promise.resolve(created);
  }

  /** Paste: text goes to the shell (bracketed paste); files and screenshots are uploaded to the shell's folder. */
  async paste(view: TermView | null = this.active): Promise<void> {
    if (!view?.info || view.state !== 'open') return;
    try {
      const r = await rpc<{ kind: string; text?: string; count?: number }>('clip.paste', { term: view.info.id, fallbackDir: this.sftp.dirFor(view) });
      if (r.kind === 'text' && r.text) view.term.paste(r.text);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }

  copy(view: TermView | null = this.active): void {
    if (view?.term.hasSelection()) void rpc('clip.writeText', { text: view.term.getSelection() });
  }

  private terminalKey(view: TermView, e: KeyboardEvent): boolean {
    if (e.type !== 'keydown' || !this.settings.smartCopyPaste) return true;
    const combo = comboFromEvent(e);
    if (combo === 'Ctrl+C' && view.term.hasSelection()) {
      e.preventDefault();
      this.copy(view);
      view.term.clearSelection();
      return false;
    }
    if (combo === 'Ctrl+V' || combo === 'Shift+Insert') {
      e.preventDefault();
      void this.paste(view);
      return false;
    }
    return true;
  }

  private terminalMenu(view: TermView, e: MouseEvent): void {
    if (this.settings.rightClick === 'paste') {
      if (view.term.hasSelection()) {
        this.copy(view);
        view.term.clearSelection();
      } else void this.paste(view);
      return;
    }
    const sc = this.settings.shortcuts;
    contextMenu(e.clientX, e.clientY, [
      { label: 'Copy', hint: sc.copy, disabled: !view.term.hasSelection(), action: () => (this.copy(view), view.term.clearSelection()) },
      { label: 'Paste', hint: sc.paste, action: () => void this.paste(view) },
      { label: 'Select all', action: () => view.term.selectAll() },
      { label: 'Find...', hint: sc.find, action: () => view.openSearch() },
      { label: 'Clear scrollback', action: () => view.term.clear() },
      { separator: true, label: '' },
      { label: 'SFTP browser here', hint: sc.toggleSftp, action: () => this.hooks.openSftp(view) },
      { label: 'Tunnels...', hint: sc.tunnels, disabled: !view.info, action: () => void openTunnelsDialog(this, view) },
      { label: 'Duplicate (same server, instant)', hint: sc.duplicateTab, action: () => this.hooks.duplicate(view) },
      { label: 'Open another session here…', hint: sc.quickOpen, action: () => this.quickOpen(view) },
      { label: 'Open folder in VS Code', hint: sc.openVsCode, disabled: !view.info, action: () => void this.openVsCode(view) },
      { label: 'Rename tab...', hint: sc.renameTab, action: () => void this.renameTab(view) },
      { label: view === this.maximized ? 'Restore pane' : 'Maximize pane', hint: sc.maximizePane, action: () => this.toggleMaximize(view) },
      ...(this.isTiled(view) ? [{ label: 'Take out of side by side', action: () => this.untile(view) }] : []),
      { separator: true, label: '' },
      { label: 'Reconnect', disabled: view.state === 'connecting', action: () => void this.reconnect(view) },
      { label: 'Close', hint: sc.closeTab, danger: true, action: () => this.close(view) },
    ]);
  }

  // ---------------------------------------------------------------- keyboard shortcuts

  private wireKeys(): void {
    document.addEventListener('keydown', (e) => {
      const combo = comboFromEvent(e);
      if (!combo) return;
      const target = e.target as HTMLElement;
      if (target.closest('.overlay')) return; // dialogs own their keys
      const typing = (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && !target.classList.contains('xterm-helper-textarea');
      const action = findAction(this.settings.shortcuts, combo);
      if (!action || (typing && !combo.startsWith('Ctrl+Shift') && !/^F\d+$/.test(combo))) return;
      e.preventDefault();
      e.stopPropagation();
      void this.run(action);
    }, true);
  }

  async run(action: ActionId): Promise<void> {
    const v = this.active;
    switch (action) {
      case 'newSession': return this.newSession();
      case 'copy': return this.copy();
      case 'paste': return this.paste();
      case 'find': return v?.openSearch();
      case 'toggleSplit': return this.setViewMode(this.viewMode === 'split' ? 'tabs' : 'split');
      case 'toggleSftp': return this.toggleFiles();
      case 'toggleMultiExec': return this.toggleMultiExec();
      case 'closeTab': return v ? this.close(v) : undefined;
      case 'duplicateTab': return v ? this.hooks.duplicate(v) : undefined;
      case 'renameTab': return v ? this.renameTab(v) : undefined;
      case 'nextTab': return this.cycle(1, false);
      case 'prevTab': return this.cycle(-1, false);
      case 'nextPane': return this.cycle(1, true);
      case 'prevPane': return this.cycle(-1, true);
      case 'maximizePane': return v ? this.toggleMaximize(v) : undefined;
      case 'zoomIn': return this.zoom(1);
      case 'zoomOut': return this.zoom(-1);
      case 'zoomReset': return this.zoom(0);
      case 'tunnels': return v ? openTunnelsDialog(this, v) : undefined;
      case 'settings': return openSettingsDialog(this);
      case 'focusSessions': return this.sidebar.focusSearch();
      case 'quickOpen': return this.quickOpen();
      case 'openVsCode': return this.openVsCode();
      case 'toggleFreeLayout': return this.toggleFreeLayout();
      case 'nextSpace': return this.cycleSpace(1);
      case 'prevSpace': return this.cycleSpace(-1);
    }
  }

  toggleFreeLayout(): void {
    this.settings.splitLayout = this.settings.splitLayout === 'free' ? 'ip' : 'free';
    if (this.viewMode !== 'split') this.viewMode = 'split';
    this.saveSettingsSoon();
    this.renderAll();
    toast(this.settings.splitLayout === 'free' ? 'Free layout: drag panes anywhere.' : 'Grouped by server IP.');
  }

  /**
   * Files on the left: the explorer takes the session list's place while you are connected (like
   * MobaXterm), so the terminal keeps the whole right side. Or on the right, next to the terminal.
   */
  applyFilesSide(): void {
    const left = this.settings.filesSide === 'left';
    document.querySelector<HTMLElement>('#app')?.setAttribute('data-files-side', this.settings.filesSide);
    if (left && this.sftp.el.parentElement !== this.leftCol) {
      this.leftCol.append(this.sftp.el);
      if (this.sftp.mode === 'sessions') this.sftp.mode = 'files';
    } else if (!left && this.sftp.el.parentElement !== this.center) {
      this.center.insertBefore(this.sftp.el, this.sftp.rail);
    }
    this.sftp.show(this.sftp.visible);
  }

  toggleFiles(): void {
    this.filesDismissed = this.sftp.visible;
    this.filesAuto = false;
    this.sftp.show(!this.sftp.visible);
  }

  /** Terminals keep at least ~80 columns: the file panel only opens by itself when it fits. */
  private roomForFiles(): boolean {
    if (this.settings.filesSide === 'left') return true; // it takes the session list's place, not the terminal's
    // With several sessions on screen the panel stays too (it shows the selected one's files);
    // it only steps aside when the window is too narrow for the terminals.
    const panel = this.settings.sftpWidth;
    const withPanel = this.workspace.clientWidth - (this.sftp.visible ? 0 : panel);
    return withPanel > 520;
  }

  private cycleSpace(dir: number): void {
    const ids: (string | null)[] = [null, ...this.doc.spaces.map((s) => s.id)];
    const i = ids.indexOf(this.settings.activeSpace);
    this.setSpace(ids[(i + dir + ids.length) % ids.length]);
  }

  private cycle(dir: number, visibleOnly: boolean): void {
    const list = visibleOnly && this.viewMode === 'split' ? this.visibleViews() : this.spaceViews();
    if (list.length === 0) return;
    const i = this.active ? list.indexOf(this.active) : -1;
    this.setActive(list[(i + dir + list.length) % list.length], true);
  }

  private zoom(step: number): void {
    this.settings.fontSize = step === 0 ? 14 : Math.min(32, Math.max(8, this.settings.fontSize + step));
    this.applySettings();
  }

  async renameTab(view: TermView): Promise<void> {
    const name = await promptDialog('Rename tab', 'Tab name', view.title);
    if (name === null) return;
    view.customTitle = name.trim() !== '';
    view.title = view.customTitle ? name.trim() : view.profile.name;
    view.updateHeader();
    this.renderTabs();
  }

  toggleMaximize(view: TermView): void {
    this.maximized = this.maximized === view ? null : view;
    this.active = view;
    this.renderAll();
    view.focus();
  }

  toggleMultiExec(): void {
    this.multiExecOpen = !this.multiExecOpen;
    if (!this.multiExecOpen) this.broadcast = false;
    this.multi.render();
    this.renderTabs();
  }

  applySettings(): void {
    this.applyTheme();
    this.applyFilesSide();
    for (const v of this.views) v.applySettings(this.settings);
    this.saveSettingsSoon();
  }

  /** Window colours (app theme) and a matching title bar. */
  applyTheme(): void {
    const t = findAppTheme(this.settings.appTheme, this.settings.customThemes);
    applyAppTheme(t);
    if (!isDev) void rpc('app.titleBar', { dark: isDark(t) }).catch(() => {});
  }

  saveSettingsSoon(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void rpc('settings.save', { json: JSON.stringify(this.settings, null, 2) }), 400);
  }

  private persistOpen(): void {
    this.settings.openProfiles = this.views.map((v) => v.profile.id);
    this.saveSettingsSoon();
  }

  // ---------------------------------------------------------------- rendering

  renderAll(): void {
    this.renderTabs();
    this.renderWorkspace();
    this.renderStatus();
    this.sftp.bind(this.active);
    this.sftp.renderChrome();
    this.multi.render();
  }

  private visibleViews(): TermView[] {
    const views = this.spaceViews();
    return this.groupFilter ? views.filter((v) => v.group === this.groupFilter) : views;
  }

  /**
   * Places terminal frames into the current arrangement. Frames are moved, never rebuilt, and
   * the DOM is only touched when the arrangement actually changes. Hidden terminals stay alive
   * in an invisible "parking" layer of the same size, so they keep their correct remote size.
   */
  renderWorkspace(): void {
    // Split view grew: give the space back to the terminals if the panel opened by itself,
    // and bring it back when there is room again (unless the user closed it).
    if (this.workspace.clientWidth > 0 && this.settings.filesSide === 'right') {
      if (this.filesAuto && this.sftp.visible && !this.roomForFiles()) {
        this.sftp.show(false);
      } else if (this.filesAuto && !this.sftp.visible && !this.filesDismissed && this.settings.autoOpenFiles && this.active?.state === 'open' && this.roomForFiles()) {
        this.sftp.show(true);
      }
    }
    if (this.groupFilter && !this.spaceViews().some((v) => v.group === this.groupFilter)) this.groupFilter = null;
    const shown = this.spaceViews();
    if (this.active && !shown.includes(this.active)) this.active = shown[shown.length - 1] ?? null;
    const w = this.workspace.clientWidth || 1600;
    const hgt = this.workspace.clientHeight || 900;
    let signature: string;
    let build: () => HTMLElement;

    if (shown.length === 0) {
      signature = 'empty:' + (this.settings.activeSpace ?? '');
      const spaceName = this.doc.spaces.find((s) => s.id === this.settings.activeSpace)?.name;
      build = () => {
        const sub = this.empty.querySelector('p');
        if (sub) sub.textContent = spaceName ? `No open connections in "${spaceName}". Double-click a session to connect.` : 'Double-click a saved session to connect, or create one.';
        return this.empty;
      };
    } else if (this.showingTiles()) {
      const tiled = this.showingTiles()!;
      signature = 'tiles:' + tileSignature(tiled);
      build = () => h('div', { class: 'tiles' }, this.buildTile(tiled));
    } else if (this.viewMode === 'tabs' || this.maximized) {
      const v = this.maximized ?? this.active ?? shown[0];
      signature = 'single:' + v.key;
      build = () => h('div', { class: 'single' }, v.frame);
    } else {
      const panes = this.visibleViews();
      const free = this.settings.splitLayout === 'free';
      const layout = autoLayout(panes.map((v) => ({ id: v.key, group: v.group })), w, hgt, { groupOrder: this.groupOrder, free });
      signature = 'split:' + (free ? 'free:' : '') + layout.signature;
      const byKey = new Map(panes.map((v) => [v.key, v]));
      build = () => h('div', { class: 'split' },
        ...layout.rows.map((row) => h('div', { class: 'split-row' },
          ...row.map((g) => h('div', { class: 'group' + (free ? ' free' : ''), 'data-group': g.key, style: { '--accent': groupColor(g.key) } },
            free ? null : this.groupHeader(g.key, g.rows.flat().map((k) => byKey.get(k)!)),
            h('div', { class: 'group-body' },
              ...g.rows.map((r) => h('div', { class: 'pane-row' }, ...r.map((key) => byKey.get(key)!.frame)))))))));
    }

    const mode = shown.length === 0 ? 'empty' : this.viewMode === 'split' && !this.maximized ? 'split' : signature.startsWith('tiles:') ? 'tiles' : 'single';
    if (signature !== this.layoutSignature) {
      this.layoutSignature = signature;
      const swap = () => {
        this.workspace.dataset.mode = mode;
        const hadFocus = this.views.find((v) => v.frame.contains(document.activeElement));
        const next = build();
        // Park every frame that is not part of the new arrangement.
        for (const v of this.views) if (!next.contains(v.frame)) this.parking.append(v.frame);
        this.stage.replaceChildren(next);
        hadFocus?.focus();
      };
      if (this.animateNext) this.animated(swap);
      else swap();
    } else this.workspace.dataset.mode = mode;
    this.animateNext = false;

    for (const v of this.views) {
      v.ensureOpened(this.settings.renderer === 'webgl');
      v.scheduleFit();
    }
    this.markActivePane();
  }

  /**
   * Runs a workspace change as a View Transition: each terminal glides from where it was to where
   * it goes (180 ms). Skipped when the system asks for reduced motion.
   */
  private animated(change: () => void): void {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
    if (!doc.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return change();
    const name = (v: TermView, on: boolean) => (v.frame.style.viewTransitionName = on ? 'rk-' + v.key.replace(/[^\w-]/g, '') : '');
    for (const v of this.views) name(v, this.stage.contains(v.frame));
    const t = doc.startViewTransition(() => {
      change();
      for (const v of this.views) name(v, this.stage.contains(v.frame));
    });
    void t.finished.finally(() => this.views.forEach((v) => name(v, false)));
  }

  private markActivePane(): void {
    for (const v of this.views) {
      v.frame.classList.toggle('active', v === this.active);
      const t = this.numberedTitle(v);
      if (v.displayTitle !== t) {
        v.displayTitle = t;
        v.updateHeader();
      }
    }
  }

  renderTabs(): void {
    clear(this.tabsEl);
    for (const v of this.spaceViews()) {
      const check = this.multiExecOpen
        ? h('input', { type: 'checkbox', class: 'tab-check', title: 'Include in multi-execution', checked: v.selected, onClick: (e: Event) => e.stopPropagation(), onChange: (e: Event) => {
            v.selected = (e.target as HTMLInputElement).checked;
            this.multi.render();
          } })
        : null;
      const tab = h('div', {
        class: `tab ${v === this.active ? 'active' : ''} state-${v.state}${this.isTiled(v) ? ' tiled' : ''}`,
        role: 'tab',
        draggable: 'true',
        onDragstart: (e: DragEvent) => {
          e.dataTransfer!.setData(PANE_MIME, v.key);
          e.dataTransfer!.effectAllowed = 'move';
          TermView.dragging = v.key;
        },
        onDragend: () => {
          TermView.dragging = null;
          this.hideSnapPreview();
        },
        onDragover: (e: DragEvent) => {
          if (!e.dataTransfer?.types.includes(PANE_MIME)) return;
          e.preventDefault();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          (e.currentTarget as HTMLElement).classList.toggle('drop-before', e.clientX < r.left + r.width / 2);
          (e.currentTarget as HTMLElement).classList.toggle('drop-after', e.clientX >= r.left + r.width / 2);
        },
        onDragleave: (e: DragEvent) => (e.currentTarget as HTMLElement).classList.remove('drop-before', 'drop-after'),
        onDrop: (e: DragEvent) => {
          const dragged = this.views.find((x) => x.key === e.dataTransfer?.getData(PANE_MIME));
          if (!dragged) return;
          e.preventDefault();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          this.moveView(dragged, v, e.clientX < r.left + r.width / 2 ? 'before' : 'after', false);
        },
        'aria-selected': String(v === this.active),
        title: `${v.profile.username}@${v.profile.host} (${v.group})`,
        onClick: () => this.setActive(v, true),
        onDblclick: () => void this.renameTab(v),
        onAuxclick: (e: MouseEvent) => e.button === 1 && this.close(v),
        onContextmenu: (e: MouseEvent) => {
          e.preventDefault();
          this.terminalMenu(v, e);
        },
      },
        check,
        h('span', { class: 'dot', style: { background: groupColor(v.group) } }),
        h('span', { class: 'tab-title' }, this.numberedTitle(v)),
        iconButton('close', 'Close tab', (e) => {
          e.stopPropagation();
          this.close(v);
        }, 'tab-close'));
      this.tabsEl.append(tab);
    }
    this.tabsEl.append(iconButton('plus', `Open a session (${this.settings.shortcuts.quickOpen})`, () => this.quickOpen(), 'tab-new'));

    clear(this.tabTools);
    const inSpace = this.spaceViews();
    if (this.viewMode === 'split' && inSpace.length > 0) {
      const groups = [...new Set(inSpace.map((v) => v.group))];
      if (groups.length > 1) {
        const chip = (label: string, value: string | null, color?: string) => h('button', {
          class: 'chip' + (this.groupFilter === value ? ' on' : ''),
          onClick: () => {
            this.groupFilter = value;
            this.renderAll();
          },
        }, color ? h('span', { class: 'dot', style: { background: color } }) : null, label);
        this.tabTools.append(chip('All', null), ...groups.map((g) => chip(`${g} (${inSpace.filter((v) => v.group === g).length})`, g, groupColor(g))));
      }
    }
    if (this.viewMode === 'split' && inSpace.length > 1) {
      this.tabTools.append(iconButton('grid', this.settings.splitLayout === 'free' ? `Free layout: drag panes anywhere (${this.settings.shortcuts.toggleFreeLayout} to group by IP)` : `Grouped by server IP (${this.settings.shortcuts.toggleFreeLayout} for free layout)`, () => this.toggleFreeLayout(), this.settings.splitLayout === 'free' ? 'on' : ''));
    }
    this.tabTools.append(
      iconButton(this.viewMode === 'split' ? 'tabs' : 'split', this.viewMode === 'split' ? `Tabs (${this.settings.shortcuts.toggleSplit})` : `Split view, grouped by IP (${this.settings.shortcuts.toggleSplit})`, () => this.setViewMode(this.viewMode === 'split' ? 'tabs' : 'split'), this.viewMode === 'split' ? 'on' : ''),
      iconButton('broadcast', `Multi-execution (${this.settings.shortcuts.toggleMultiExec})`, () => this.toggleMultiExec(), this.multiExecOpen ? 'on' : ''),
      iconButton('code', `Open the current folder in Visual Studio Code (${this.settings.shortcuts.openVsCode})`, () => void this.openVsCode(), this.active?.state === 'open' ? '' : 'dim'),
      iconButton('files', `Files and sessions panel (${this.settings.shortcuts.toggleSftp})`, () => this.toggleFiles(), this.sftp.visible ? 'on' : ''));
  }

  // ---------------------------------------------------------------- this PC's IPs (top right)

  private setAddresses(list: LocalAddress[]): void {
    this.addresses = list;
    clear(this.ipsEl);
    const label: Record<string, string> = { ethernet: 'LAN', wifi: 'Wi-Fi', vpn: 'VPN', virtual: 'virtual', other: 'net' };
    const shown = list.filter((a) => !a.iPv6 && a.kind !== 'virtual').slice(0, 3);
    if (shown.length === 0 && list.length) shown.push(list[0]);
    for (const a of shown) {
      this.ipsEl.append(h('span', { class: 'ip ' + a.kind }, h('span', { class: 'ip-kind' }, label[a.kind]), a.address));
    }
    if (shown.length === 0) this.ipsEl.append(h('span', { class: 'ip' }, 'offline'));
  }

  private ipMenu(e: MouseEvent): void {
    const r = this.ipsEl.getBoundingClientRect();
    const copy = (text: string) => void rpc('clip.writeText', { text }).then(() => toast(`Copied ${text}`));
    contextMenu(r.right - 300, r.bottom + 4, [
      ...this.addresses.map((a) => ({ label: `${a.address}`, hint: `${a.adapter}${a.kind === 'vpn' ? ' (VPN)' : ''}`, action: () => copy(a.address) })),
      { separator: true, label: '' },
      this.publicIp
        ? { label: this.publicIp, hint: 'public IP', action: () => copy(this.publicIp!) }
        : { label: 'Show public IP', hint: 'asks api.ipify.org', action: () => void rpc<string>('net.publicIp').then((ip) => {
            this.publicIp = ip;
            toast(`Public IP: ${ip}`);
          }).catch(() => toast('Could not determine the public IP.', 'error')) },
    ]);
    e.stopPropagation();
  }

  /** "web-01", "web-01 (2)", ... when the same session is open more than once. */
  numberedTitle(v: TermView): string {
    if (v.customTitle) return v.title;
    const same = this.views.filter((x) => x.profile.id === v.profile.id && !x.customTitle).sort((a, b) => a.order - b.order);
    return same.length > 1 ? `${v.title} (${same.indexOf(v) + 1})` : v.title;
  }

  private groupHeader(key: string, views: TermView[]): HTMLElement {
    const header = h('div', { class: 'group-header', draggable: 'true', title: 'Drag to move this server\'s panes' },
      h('span', { class: 'grip' }, icon('grip', 11)),
      h('span', { class: 'dot', style: { background: groupColor(key) } }), h('span', { class: 'group-name' }, key),
      h('span', { class: 'count' }, String(views.length)),
      h('span', { class: 'spacer' }),
      iconButton('plus', 'Another terminal on this server (instant)', () => views[views.length - 1] && this.hooks.duplicate(views[views.length - 1]), 'mini'));
    header.addEventListener('dragstart', (e) => {
      e.dataTransfer!.setData(GROUP_MIME, key);
      e.dataTransfer!.effectAllowed = 'move';
    });
    return header;
  }

  renderStatus(): void {
    clear(this.status);
    const v = this.active;
    if (v) {
      const stateText = { connecting: 'Connecting', open: 'Connected', closed: 'Disconnected' }[v.state];
      const p = v.profile, info = v.info;
      // The resolved address only adds something when the session uses a name, not an IP address.
      const resolved = info?.groupAddress && info.groupAddress !== p.host ? info.groupAddress : null;
      const server = info?.serverVersion?.replace(/^SSH-[\d.]+-/, '');
      const detail = (label: string, value: string, title: string, cls = '') =>
        h('span', { class: 'status-detail ' + cls, title }, h('span', { class: 'status-label' }, label), value);
      append(this.status,
        h('span', { class: 'status-state ' + v.state }, stateText),
        h('span', { title: 'User, server and port' }, `${p.username ? p.username + '@' : ''}${p.host}:${p.port}`),
        resolved ? h('span', { title: `${p.host} resolves to this address` }, '→ ' + resolved) : null,
        // Short names in the bar, the full story in the tooltip (incl. the server's verified host key type).
        info?.keyExchange ? detail('KEX', info.keyExchange.replace(/-sha\d+(@openssh\.com)?$/, '') + (info.postQuantum ? ' · PQ' : ''),
          `Key exchange: ${info.keyExchange}${info.postQuantum ? '\nHybrid post-quantum: ML-KEM / NTRU Prime combined with X25519' : ''}${info.hostKeyAlgorithm ? `\nServer identity verified with its ${info.hostKeyAlgorithm} host key (pinned)` : ''}`, info.postQuantum ? 'pq' : '') : null,
        info?.cipher ? detail('Cipher', info.cipher.replace(/@openssh\.com$/, ''), `Encryption: ${info.cipher}`) : null,
        server ? detail('Server', server, info!.serverVersion, 'low') : null,
        v.state === 'open' && v.openedAt ? detail('Up', formatDuration(Date.now() - v.openedAt), 'Connected for', 'low') : null,
        v.cwd ? h('span', { class: 'mono status-cwd', title: `Current folder: ${v.cwd}\nDropped and pasted files go here` }, shortPath(v.cwd)) : null);
    }
    this.status.append(h('span', { class: 'spacer' }));
    const running = [...this.transfers.values()].filter((t) => t.state === 'running');
    if (running.length) {
      const speed = running.reduce((s, t) => s + t.bytesPerSecond, 0);
      this.status.append(h('span', { class: 'status-xfer' }, icon('upload', 12), `${running.length} transfer(s) · ${formatBytes(speed)}/s`));
    }
  }

  /** The files panel's width, keeping at least 320 pixels for the terminal. */
  private setFilesWidth(width: number): void {
    const room = this.workspace.clientWidth + (this.sftp.visible ? this.settings.sftpWidth : 0) - 320;
    this.settings.sftpWidth = Math.round(Math.max(220, Math.min(width, Math.max(220, room))));
    document.querySelector<HTMLElement>('#app')!.style.setProperty('--sftp-w', this.settings.sftpWidth + 'px');
    this.saveSettingsSoon();
  }

  private dragFiles(e: MouseEvent): void {
    e.preventDefault();
    const right = this.sftp.el.getBoundingClientRect().right;
    document.body.classList.add('resizing');
    const move = (m: MouseEvent) => this.setFilesWidth(right - m.clientX);
    const up = () => {
      document.body.classList.remove('resizing');
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }

  private dragSidebar(e: MouseEvent): void {
    e.preventDefault();
    const root = document.documentElement.querySelector('#app') as HTMLElement;
    document.body.classList.add('resizing');
    document.addEventListener('mouseup', () => document.body.classList.remove('resizing'), { once: true });
    const move = (m: MouseEvent) => {
      this.settings.sidebarWidth = Math.min(600, Math.max(160, m.clientX));
      root.style.setProperty('--sidebar-w', this.settings.sidebarWidth + 'px');
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      this.saveSettingsSoon();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }
}
