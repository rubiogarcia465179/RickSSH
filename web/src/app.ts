import { isDev, on, onAsk, onOutput, rpc, sendDrop, sendFiles, sendInput, sendInputMany } from './bridge';
import { append, clear, formatBytes, h, icon, iconButton } from './dom';
import { imagePathsText, localPathsText } from './drop';
import { autoLayout, groupColor } from './layout';
import { asPaste, hasLineBreak } from './paste';
import { parseSettings, type SavedCommand, type Settings } from './settings';
import { comboFromEvent, findAction, type ActionId } from './shortcuts';
import { PANE_MIME, TermView, type TermHooks } from './terminals';
import { routeOf, type LocalAddress, type LocalShell, type Profile, type ProfileDoc, type ServerStats, type TerminalInfo, type TransferProgress } from './types';
import { applyAppTheme, findAppTheme, isDark } from './appThemes';
import { confirmDialog, contextMenu, hostKeyDialog, promptDialog, secretDialog, setOsName, toast, heavyUploadDialog, riskyPasteDialog } from './ui/dialogs';
import { MultiExecBar } from './ui/multiexec';
import { openSessionEditor } from './ui/sessionEditor';
import { openSettingsDialog } from './ui/settingsDialog';
import { SftpPanel } from './ui/sftp';
import { Sidebar } from './ui/sidebar';
import { openSavedCommands } from './ui/snippets';
import { openTunnelsDialog } from './ui/tunnels';
import { openQuickOpen } from './ui/quickOpen';
import { fromGroups, insertNear, isEmptySlot, leaf, leaves, removeBalanced, removeLeaf, replaceLeaf, signature as tileSignature, snap, tileViews, zoneAt, zoneRect, type Tile, type Zone } from './tiles';

const SESSION_MIME = 'application/x-rickssh';

export interface InitData {
  os?: 'windows' | 'linux' | 'macos';
  doc: ProfileDoc;
  settings: string | null;
  version: string;
}

export class App {
  doc: ProfileDoc;
  settings: Settings;
  readonly version: string;
  views: TermView[] = [];
  active: TermView | null = null;
  /** 'split': terminals side by side (snap layout); 'tabs': one at a time (the selected one, maximized). */
  viewMode: 'tabs' | 'split';
  multiExecOpen = false;
  broadcast = false;
  private readonly os: NonNullable<InitData['os']>;
  readonly transfers = new Map<string, TransferProgress>();

  private readonly byTermId = new Map<string, TermView>();
  /** Output that raced ahead of the term.open reply. */
  private readonly early = new Map<string, string[]>();
  private readonly tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  private readonly tabTools = h('div', { class: 'tab-tools' });
  private readonly emptyActions = h('div', { class: 'empty-actions' });
  private readonly ipsEl = h('button', { class: 'my-ips', title: "This PC's IP addresses (click for all, and to copy)" });
  private addresses: LocalAddress[] = [];
  private publicIp: string | null = null;
  private readonly workspace = h('div', { class: 'workspace' });
  private readonly center = h('div', { class: 'center' });
  /**
   * Terminals are arranged like windows on a desktop with Snap. By default each session tab is
   * arranged automatically, grouped by server IP; once you move or resize something, that tab
   * keeps your layout (manual) and new terminals open beside their siblings.
   */
  private readonly tiles = new Map<string, Tile>();
  private readonly manual = new Set<string>();
  /** Terminals taken out of the layout (still open, as a tab), like minimized windows. */
  private readonly minimized = new Set<string>();
  /** A terminal opened from another one ("+", duplicate) opens beside it. */
  private readonly nearFor = new Map<string, string>();
  /** The layout on screen, so dragging a gap can keep its proportions. */
  private renderedTree: Tile | null = null;
  /** Translucent outline of where a dragged terminal will land, shown before you let go. */
  private readonly snapPreview = h('div', { class: 'snap-preview', hidden: true });
  /** An empty snap slot the next opened session fills. */
  private fillSlot: string | null = null;
  /** A saved session dropped on a snap zone: where its new terminal goes. */
  private pendingSnap: { base: Tile | null; key: string; zone: Zone } | null = null;
  /** Rebuild the workspace with a short animation (panes glide to their new places). */
  private animateNext = false;
  private readonly leftCol = h('div', { class: 'leftcol' });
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
        h('h1', {}, 'No open connections'),
        h('p', {}, 'Double-click a saved session to connect, or create one.'),
        this.emptyActions,
        h('p', { class: 'hint' }, 'Tip: right-click a folder and choose "Open all side by side".')));

    this.workspace.append(this.parking, this.stage, this.snapPreview);
    this.center.append(this.workspace);
    // Like MobaXterm: once connected, the left column shows the server's files in place of the
    // session list (tabs Sessions · Files · Transfers on top), so the terminal keeps the right side.
    this.leftCol.append(this.sftp.leftBar, this.sidebar.el, this.sftp.el);
    root.setAttribute('data-files-side', 'left');
    const main = h('div', { class: 'main' },
      h('div', { class: 'tabbar' }, this.tabsEl, this.tabTools, this.ipsEl),
      this.center,
      this.multi.el,
      this.status);
    root.append(h('div', { class: 'shell' }, this.leftCol, h('div', { class: 'resizer', title: 'Drag to resize the sessions panel (double-click to reset)', onMousedown: (e: MouseEvent) => this.dragSidebar(e), onDblclick: () => { this.settings.sidebarWidth = 260; document.querySelector<HTMLElement>('#app')!.style.setProperty('--sidebar-w', '260px'); this.saveSettingsSoon(); } }), main));
    root.style.setProperty('--sidebar-w', this.settings.sidebarWidth + 'px');

    this.applyTheme();
    setOsName(init.os ?? 'windows');
    this.os = init.os ?? 'windows';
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
    // The automatic arrangement follows the window's shape; a layout you made yourself stays.
    new ResizeObserver(() => this.viewMode === 'split' && !this.manual.has(this.tileKey) && this.renderWorkspace()).observe(this.workspace);
    // A stray drop outside a terminal or the SFTP list must never navigate the WebView.
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());

    this.ipsEl.addEventListener('click', (e) => this.ipMenu(e));
    void rpc<LocalAddress[]>('net.addresses').then((a) => this.setAddresses(a ?? [])).catch(() => {});
    on('net', ({ addresses }) => this.setAddresses(addresses));
    if (this.settings.activeSpace && !this.doc.spaces.some((s) => s.id === this.settings.activeSpace)) this.settings.activeSpace = null;

    this.renderAll();
    document.addEventListener('visibilitychange', () => void this.pollStats());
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
        this.noteActivity(view);
      }
    });
    on('termClosed', ({ id, reason }) => {
      const view = this.byTermId.get(id);
      this.byTermId.delete(id);
      if (!view || view.info?.id !== id) return;
      view.setState('closed');
      this.renderTabs();
      this.renderStatus();
      view.lost = typeof reason === 'string' && reason.startsWith('Connection lost');
      this.closedNotice(view, reason);
    });
    // Back from sleep or a network change: reconnect dropped sessions at once, and redraw glyphs
    // (the GPU may return a stale atlas after sleep, which shows as garbled characters).
    // Only after a real absence: redrawing every glyph of every terminal is slow, and coming back
    // from copying something in another window must feel instant.
    let awaySince = 0;
    const away = () => (awaySince ||= Date.now());
    const wake = (redraw = awaySince > 0 && Date.now() - awaySince > 60_000) => {
      awaySince = 0;
      for (const v of this.views) {
        if (redraw) v.refreshGlyphs();
        if (v.state === 'closed' && v.lost && v.profile.advanced.autoReconnect && !v.closedByUser) void this.reconnect(v);
      }
    };
    window.addEventListener('blur', away);
    window.addEventListener('focus', () => wake());
    document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? wake() : away()));
    on('net', () => setTimeout(() => wake(true), 1500));
    on('cwd', ({ id, cwd }) => {
      const view = this.byTermId.get(id);
      if (!view) return;
      view.setCwd(cwd);
      if (view === this.active) {
        this.renderStatus();
        this.sftp.terminalCwdChanged(view);
      }
    });
    // Pictures dropped or pasted on a terminal are on the server now: paste their paths there, as a local terminal
    // does, so the program running in it (Claude Code, Codex...) sees them. Sent to this terminal only,
    // not through term.paste(): with multi-execution on, the other servers don't have the files.
    on('dropped', ({ term, paths, local }: { term: string; paths: string[]; local?: boolean }) => {
      const view = this.byTermId.get(term);
      const text = local ? localPathsText(paths, view?.profile.localShell ?? '') : imagePathsText(paths);
      if (!text || view?.state !== 'open') return;
      this.sendText(view, text, false);
    });
    on('xfer', (p: TransferProgress) => {
      // Progress of a transfer already shown: only its numbers change. Redrawing the rows ten times
      // a second would replace the ✕ buttons between mouse down and up, so clicks on them got lost.
      const known = this.transfers.get(p.id);
      if (known && known.state !== 'running') return; // finished already: a late report changes nothing
      if (known && p.state === 'running') {
        this.transfers.set(p.id, p);
        this.sftp.updateTransfer(p);
        this.updateStatusXfer();
        return;
      }
      this.transfers.set(p.id, p);
      this.sftp.noteTransfer(p);
      if (p.state === 'failed') toast(`${p.direction} of ${p.label} failed: ${p.error}`, 'error', 6000);
      if (p.state === 'done' && p.error) toast(`${p.direction === 'Upload' ? 'Uploaded' : 'Downloaded'} ${p.label}, but ${p.error}`, 'error', 12000);
      if (p.state === 'done') {
        const where = p.destination.split(/[\\/]/).filter(Boolean).slice(-2).join('/');
        const speed = p.bytesTotal >= 4 << 20 ? ` at ${formatBytes(p.bytesPerSecond)}/s` : '';
        if (!p.error) toast(`${p.direction === 'Upload' ? 'Uploaded' : 'Downloaded'} ${p.label} (${formatBytes(p.bytesTotal)}) → …/${where}${speed}`, 'success');
        setTimeout(() => {
          if (this.transfers.get(p.id) === p) this.transfers.delete(p.id);
          this.sftp.renderTransfers();
          this.renderStatus();
        }, 8000);
        if (p.direction === 'Upload') this.sftp.refreshIfShowing(p.destination);
      }
      if (p.state === 'cancelled') {
        toast(`Cancelled ${p.direction === 'Upload' ? 'upload' : 'download'} of ${p.label}${p.filesTotal ? ` (${p.filesDone} of ${p.filesTotal} files done)` : ''}`, 'info');
        this.transfers.delete(p.id);
        if (p.direction === 'Upload') this.sftp.refreshIfShowing(p.destination);
      }
      this.sftp.renderTransfers();
      this.renderStatus();
    });
    on('toast', ({ level, text }) => toast(text, level));
    on('profiles', ({ doc }) => {
      this.doc = doc;
      // A quick-connect session you saved is a normal one now.
      this.quickProfiles = this.quickProfiles.filter((q) => !doc.sessions.some((s: Profile) => s.id === q.id));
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
    });
    onAsk(async (kind, data) => {
      if (kind === 'hostkey') return hostKeyDialog(data);
      if (kind === 'secret') return secretDialog(data);
      if (kind === 'heavyUpload') return heavyUploadDialog(data);
      return null;
    });
  }

  // ---------------------------------------------------------------- sessions

  /** Opens a terminal. <paramref name="reveal"/> switches to "All" if the session is in another tab. */
  async open(profileId: string, forceNew = false, reveal = true): Promise<TermView | null> {
    const profile = this.profileById(profileId);
    if (!profile) return null;
    // Start connecting now; building the terminal below takes a moment and the connection is shared.
    if (!forceNew && !this.views.some((v) => v.profile.id === profileId && v.state !== 'closed')) void rpc('conn.prewarm', { profileId }).catch(() => {});
    const space = this.settings.activeSpace;
    if (reveal && space !== null && profile.spaceId !== space) this.setSpace(null);
    const view = new TermView(profile, this.settings, this.hooks);
    // The first number no open terminal of this session has.
    while (this.views.some((v) => v.profile.id === profileId && v.slot === view.slot)) view.slot++;
    view.order = ++this.orderSeq;
    this.views.push(view);
    if (this.placeNext) {
      const { after, before } = this.placeNext;
      this.placeNext = null;
      if (after || before) this.moveView(view, (after ?? before)!, after ? 'after' : 'before', true);
      if (after || before) this.nearFor.set(view.key, (after ?? before)!.key);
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
    this.animateNext ||= this.viewMode === 'split' && this.views.length > 1;
    this.renderAll();
    this.persistOpen();
    await this.connect(view, forceNew);
    return view;
  }

  /** Opens every session of a folder (and subfolders) together, side by side and grouped by IP. */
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

  /** Opens every session of a session tab, side by side and grouped by IP. */
  async openSpace(spaceId: string): Promise<void> {
    const sessions = this.doc.sessions.filter((s) => s.spaceId === spaceId);
    if (sessions.length === 0) return;
    this.setSpace(spaceId);
    this.setViewMode('split');
    await Promise.all(sessions.map((s) => this.open(s.id)));
  }

  /** Switches the session tab: the tree and the open terminals both show only that tab. */
  setSpace(spaceId: string | null): void {
    const from = this.tileKey;
    this.settings.activeSpace = spaceId;
    // Going to "All" (for example to open a session from another tab) keeps the layout you made;
    // the other terminals join it beside their servers.
    const to = this.tileKey;
    if (spaceId === null && this.manual.has(from) && !this.manual.has(to) && this.tiles.has(from)) {
      this.tiles.set(to, structuredClone(this.tiles.get(from)!));
      this.manual.add(to);
    }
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
    // A second terminal on a connected server opens at once (same connection): nothing to announce.
    const instant = !forceNew && this.views.some((x) => x !== view && x.profile.id === p.id && x.state === 'open');
    if (!instant && !p.localShell) view.writeNotice(`Connecting to ${p.username ? p.username + '@' : ''}${p.host}:${p.port}${routeOf(p).length ? ` via SSH bridge ${routeOf(p).map((b) => (b.sessionId ? this.doc.sessions.find((s: Profile) => s.id === b.sessionId)?.name : b.host)).join(' → ')}` : ''}...`);
    try {
      performance.mark('rickssh:term.open');
      const info = await rpc<TerminalInfo>('term.open', { profileId: p.id, cols: view.term.cols, rows: view.term.rows, forceNew, colorPrompt: this.settings.colorPrompt, slot: view.slot });
      if (!this.views.includes(view)) {
        void rpc('term.close', { id: info.id });
        return;
      }
      view.info = info;
      // Its console wraps lines in its own way; xterm.js has to know which one when the window is resized.
      if (info.localBuild) view.term.options.windowsPty = { backend: 'conpty', buildNumber: info.localBuild };
      view.reconnectAttempts = 0;
      view.lost = false;
      this.byTermId.set(info.id, view);
      view.setState('open');
      for (const chunk of this.early.get(info.id) ?? []) view.write(chunk);
      this.early.delete(info.id);
      view.updateHeader();
      view.fitNow();
      view.sendSize();
      this.renderAll(); // the IP is known now, so the automatic arrangement can put it with its server
      this.sidebar.render();
      void this.pollStats();
      // Like MobaXterm: connecting shows that server's files where the session list was.
      if (this.settings.autoOpenFiles && view === this.active && !p.localShell) this.sftp.show(true, 'files');
      if (view === this.active) view.focus();
    } catch (e) {
      view.setState('closed');
      this.renderTabs();
      this.closedNotice(view, (e as Error).message); // still offline (e.g. just woke up): keep trying
    }
  }

  /**
   * One line that says what happened and what comes next. After a lost connection it reconnects
   * by itself (1, 2, 5, 10, 30 s; failed attempts continue the ladder) and Enter does it now.
   */
  private closedNotice(view: TermView, reason: unknown): void {
    const what = String(reason ?? 'Disconnected').trim().replace(/\.$/, '');
    if (view.lost && view.profile.advanced.autoReconnect && !view.closedByUser && view.reconnectAttempts < 5) {
      const delay = [1000, 2000, 5000, 10000, 30000][view.reconnectAttempts++];
      view.writeNotice(`${what}. Reconnecting in ${delay / 1000} s… (Enter: now)`);
      view.retryIn(delay, () => view.state === 'closed' && this.views.includes(view) && void this.connect(view));
    } else {
      view.writeNotice(`${what}. ${view.lost && view.reconnectAttempts >= 5 ? 'Could not reconnect. ' : ''}Press Enter to reconnect.`);
    }
  }

  close(view: TermView): void {
    view.closedByUser = true;
    if (view.profile.advanced.persistent && view.state === 'open') toast(`${this.numberedTitle(view)} keeps running on the server. Open the session again to continue.`, 'info', 5000);
    if (view.info) {
      this.byTermId.delete(view.info.id);
      void rpc('term.close', { id: view.info.id });
    }
    const i = this.views.indexOf(view);
    this.views.splice(i, 1);
    this.minimized.delete(view.key);
    this.nearFor.delete(view.key);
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
    // Clicking the tab of a minimized terminal puts it back in the layout, like a taskbar button.
    if (view && this.minimized.delete(view.key)) {
      this.animateNext = true;
      this.layoutSignature = '';
    }
    if (this.active !== view || !this.layoutSignature) {
      this.active = view;
      this.renderWorkspace();
      this.renderTabs();
      this.renderStatus();
      this.sftp.bind(view);
      this.markActivePane();
      void this.pollStats();
    }
    if (focus) view?.focus();
  }

  setViewMode(mode: 'tabs' | 'split'): void {
    if (mode !== this.viewMode) this.animateNext = true;
    this.viewMode = mode;
    this.settings.viewMode = mode;
    this.saveSettingsSoon();
    this.renderAll();
    this.active?.focus();
  }

  /** Quick connect sessions (user@host typed in quick open): open until the app closes, not saved. */
  quickProfiles: Profile[] = [];

  profileById(id: string): Profile | undefined {
    return this.doc.sessions.find((s) => s.id === id) ?? this.quickProfiles.find((s) => s.id === id);
  }

  isQuick(view: TermView): boolean {
    return this.quickProfiles.some((q) => q.id === view.profile.id);
  }

  /** Connects to "user@host[:port]" (or a pasted ssh command) without a saved session. */
  async quickConnect(target: string, near?: TermView): Promise<void> {
    try {
      const profile = await rpc<Profile>('profiles.quick', { target });
      this.quickProfiles.push(profile);
      if (near) this.setPlacement({ after: near });
      await this.open(profile.id, false, false);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }

  /** The shells installed on this computer (none on Linux and macOS). */
  localShells(): Promise<LocalShell[]> {
    return rpc<LocalShell[]>('local.list').then((l) => l ?? []).catch(() => []);
  }

  /** Opens a shell of this computer (PowerShell, WSL...). */
  async openLocal(key: string, near?: TermView): Promise<void> {
    try {
      const profile = await rpc<Profile>('local.profile', { key });
      if (!this.quickProfiles.some((q) => q.id === profile.id)) this.quickProfiles.push(profile);
      if (near) this.setPlacement({ after: near });
      await this.open(profile.id);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }

  /** Keeps a quick-connect session: the session editor opens with it filled in. */
  async saveQuick(view: TermView): Promise<void> {
    const saved = await openSessionEditor(this, view.profile, null);
    if (saved) toast(`Saved "${saved.profile.name}" in your sessions.`, 'success');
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
      const now = performance.now();
      if (data.includes('\r')) view.commandStart = now;
      view.quietUntil = Math.max(view.quietUntil, now + 400);
      this.typingIn = view;
      this.typingUntil = performance.now() + 50;
      if (this.broadcast && view.selected) {
        const targets = this.views.filter((v) => v.selected && v.state === 'open' && v.info);
        for (const v of targets) {
          v.quietUntil = Math.max(v.quietUntil, performance.now() + 400);
          if (data.includes('\r')) v.commandStart = performance.now();
        }
        const ids = targets.map((v) => v.info!.id);
        sendInputMany(ids, data);
      } else {
        sendInput(view.info.id, data);
      }
      if (data.includes('\r')) this.askFolder(view);
    },
    key: (view, e) => this.terminalKey(view, e),
    plainKeys: (view) => this.broadcast && view.selected,
    prompt: (view) => this.commandFinished(view),
    attention: (view, text) => this.attention(view, text),
    focus: (view) => this.setActive(view),
    contextMenu: (view, e) => this.terminalMenu(view, e),
    drop: (view, data) => {
      if (!view.info || view.state !== 'open') return toast('Connect first, then drop files.', 'error');
      sendDrop({ term: view.info.id, fallbackDir: this.sftp.dirFor(view), announce: true }, data);
    },
    dropImage: (view, src) => {
      if (!view.info || view.state !== 'open') return toast('Connect first, then drop files.', 'error');
      const meta = { term: view.info.id, fallbackDir: this.sftp.dirFor(view), announce: true };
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
  };

  /** VS Code Remote-SSH on the terminal's server, in <paramref name="folder"/> (default: the folder you are in). */
  async openVsCode(view: TermView | null = this.active, folder?: string): Promise<void> {
    if (!view?.info || view.state !== 'open') return toast('Connect first, then open VS Code.', 'error');
    try {
      const r = await rpc<{ folder: string }>('vscode.open', { term: view.info.id, folder: folder ?? this.sftp.folderFor(view) ?? null, codePath: this.settings.codePath || null });
      toast(`Opening ${r.folder} on ${view.profile.host} in VS Code…`, 'success');
    } catch (e) {
      toast((e as Error).message, 'error', 7000);
    }
  }

  // ---------------------------------------------------------------- background tabs

  /** Output in a terminal that is not on screen: a dot on its tab (prompt redraws after a resize excepted). */
  private noteActivity(view: TermView): void {
    if (view.alert || view.state !== 'open' || performance.now() < view.quietUntil || this.onScreen(view)) return;
    view.alert = 'activity';
    this.renderTabs();
  }

  /** A command of 5 s or more finished off screen: a check on its tab, and a short notice. */
  private commandFinished(view: TermView): void {
    const took = view.commandStart ? performance.now() - view.commandStart : 0;
    view.commandStart = 0;
    if (took < 5000) return;
    const text = `Command finished (${Math.round(took / 1000)} s)`;
    if (took >= 10_000 && !document.hasFocus()) this.notify(view, text);
    if (this.onScreen(view)) return;
    view.alert = 'done';
    this.renderTabs();
    toast(`${this.numberedTitle(view)}: ${text[0].toLowerCase()}${text.slice(1)}`, 'success');
  }

  /** The bell, or a notification from a program (Claude Code waiting for an answer, for example). */
  private attention(view: TermView, text: string): void {
    const onScreen = this.onScreen(view), focused = document.hasFocus();
    if (view.state !== 'open' || (onScreen && focused)) return;
    if (!onScreen && view.alert !== 'attention') {
      view.alert = 'attention';
      this.renderTabs();
    }
    // A program can ring many times in a row: one message per 5 s and terminal.
    if (view.lastAttention && performance.now() - view.lastAttention < 5000) return;
    view.lastAttention = performance.now();
    const clean = text.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim().slice(0, 200);
    if (focused) toast(`${this.numberedTitle(view)}: ${clean}`, 'info', 5000);
    else this.notify(view, clean);
  }

  /** A desktop notification; clicking it (Windows) brings that terminal to the front. */
  private notify(view: TermView, text: string): void {
    if (!this.settings.notifications || isDev) return;
    const title = this.numberedTitle(view);
    void rpc('app.notify', { title, text }).catch(() => {});
    if (this.os !== 'windows' || typeof Notification === 'undefined') return; // elsewhere the host shows it
    void Notification.requestPermission().then((permission) => {
      if (permission !== 'granted') return;
      const n = new Notification(title, { body: text, tag: view.key });
      n.onclick = () => {
        n.close();
        void rpc('app.activate').catch(() => {});
        if (!this.views.includes(view)) return;
        if (this.settings.activeSpace !== null && view.profile.spaceId !== this.settings.activeSpace) this.setSpace(null);
        this.setActive(view, true);
      };
    }).catch(() => {});
  }

  /** In tmux the shell can't report its folder, so ask for it once a command has had time to run. */
  private askFolder(view: TermView): void {
    if (!view.profile.advanced.persistent) return;
    clearTimeout(view.folderTimer);
    view.folderTimer = window.setTimeout(() => view.info && view.state === 'open' && void rpc('term.cwd', { id: view.info.id }).catch(() => {}), 700);
  }

  // ---------------------------------------------------------------- text sent by the app

  private sendText(view: TermView, text: string, run: boolean): void {
    if (!view.info || view.state !== 'open') return;
    view.echo.reset();
    if (run) {
      view.commandStart = performance.now();
      this.askFolder(view);
    }
    sendInput(view.info.id, asPaste(text, view.term.modes.bracketedPasteMode) + (run ? '\r' : ''));
  }

  /** Where a saved command goes: the selected terminals while multi-execution is open, else the active one. */
  commandTargets(): TermView[] {
    const list = this.multiExecOpen ? this.views.filter((v) => v.selected) : this.active ? [this.active] : [];
    return list.filter((v) => v.state === 'open' && v.info);
  }

  async sendSaved(c: SavedCommand): Promise<void> {
    const targets = this.commandTargets();
    if (!targets.length) return toast(this.multiExecOpen ? 'Select the terminals first.' : 'Connect to a server first.', 'error');
    // Meant to wait for Enter, but some terminal would run its lines at once.
    if (!c.run && hasLineBreak(c.command) && targets.some((v) => !v.term.modes.bracketedPasteMode) && !(await riskyPasteDialog(c.command, targets.length))) return;
    for (const v of targets) this.sendText(v, c.command, c.run);
  }

  private onScreen(view: TermView): boolean {
    return this.spaceViews().includes(view) && this.panesOnScreen().includes(view);
  }

  /** What you can see is seen. */
  private clearAlerts(): boolean {
    let changed = false;
    for (const v of this.panesOnScreen()) {
      if (v.alert) {
        v.alert = '';
        changed = true;
      }
    }
    return changed;
  }

  /** Terminals currently visible on screen (the layout side by side, otherwise the one shown). */
  panesOnScreen(): TermView[] {
    if (this.viewMode === 'tabs' || !this.renderedTree) return this.active ? [this.active] : [];
    return tileViews(this.renderedTree).map((k) => this.views.find((v) => v.key === k)!).filter(Boolean);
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

  // ---------------------------------------------------------------- arranging terminals (Windows Snap style)

  /** Tab order (the tab bar is the taskbar). In the automatic arrangement it is also the order on screen. */
  moveView(view: TermView, target: TermView, side: 'before' | 'after', quiet = false): void {
    if (view === target) return;
    const list = [...this.views].sort((a, b) => a.order - b.order).filter((v) => v !== view);
    list.splice(list.indexOf(target) + (side === 'after' ? 1 : 0), 0, view);
    list.forEach((v, i) => (v.order = i + 1));
    this.orderSeq = list.length;
    if (!quiet) this.renderAll();
  }

  private wireArrange(): void {
    const accepts = (e: DragEvent) => !!e.dataTransfer && [PANE_MIME, SESSION_MIME].some((t) => e.dataTransfer!.types.includes(t));
    this.workspace.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = e.dataTransfer!.types.includes(SESSION_MIME) ? 'copy' : 'move';
      const at = this.snapTarget(e);
      if (at) this.showSnapPreview(at);
      else this.hideSnapPreview();
      this.stage.firstElementChild?.classList.toggle('drop-into', !at && e.dataTransfer!.types.includes(SESSION_MIME));
    });
    this.workspace.addEventListener('dragleave', (e) => {
      if (this.workspace.contains(e.relatedTarget as Node)) return;
      this.hideSnapPreview();
      this.stage.querySelector('.drop-into')?.classList.remove('drop-into');
    });
    this.workspace.addEventListener('drop', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      const at = this.snapTarget(e);
      this.hideSnapPreview();
      this.stage.querySelector('.drop-into')?.classList.remove('drop-into');
      if (at) return this.dropSnap(e.dataTransfer!, at);
      // Saved sessions dropped on an empty workspace simply open (and arrange themselves).
      const items = JSON.parse(e.dataTransfer!.getData(SESSION_MIME) || '[]') as { type: string; id: string }[];
      for (const i of items) if (i.type === 'session') void this.open(i.id, false, false);
    });
  }

  private get tileKey(): string {
    return this.settings.activeSpace ?? '*';
  }

  /**
   * The layout of the current session tab. Automatic (grouped by server IP, sized for the window)
   * until you move or resize something; then yours, with new terminals opening beside a terminal
   * on the same server (or the one they were opened from).
   */
  private currentTree(): Tile | null {
    const views = this.spaceViews().filter((v) => !this.minimized.has(v.key));
    const w = this.workspace.clientWidth || 1600, hgt = this.workspace.clientHeight || 900;
    const key = this.tileKey;
    if (!this.manual.has(key)) return fromGroups(autoLayout(views.map((v) => ({ id: v.key, group: v.group })), w, hgt).rows);
    const alive = new Set(views.map((v) => v.key));
    let t = this.tiles.get(key) ?? null;
    for (const k of tileViews(t)) if (!alive.has(k)) t = removeBalanced(t, k);
    for (const v of views) {
      const placed = tileViews(t);
      if (placed.includes(v.key)) continue;
      const from = this.nearFor.get(v.key);
      const sameServer = placed.filter((k) => this.views.find((x) => x.key === k)?.group === v.group);
      // Opened from a terminal ("Open another session here", duplicate, restore): right beside it.
      t = from && placed.includes(from) ? insertNear(t, v.key, from, w, hgt, undefined, true) : insertNear(t, v.key, [sameServer], w, hgt);
    }
    if (t && tileViews(t).length === 0) t = null;
    if (t) this.tiles.set(key, t);
    else this.tiles.delete(key);
    return t;
  }

  /** You moved or resized something: from now on this tab keeps your layout. */
  private pinLayout(tree: Tile | null = this.renderedTree): void {
    if (!tree) return;
    this.tiles.set(this.tileKey, tree);
    this.manual.add(this.tileKey);
  }

  isManual(): boolean {
    return this.manual.has(this.tileKey);
  }

  /** Back to the automatic arrangement: grouped by server IP, minimized terminals restored. */
  arrangeByServer(): void {
    this.manual.delete(this.tileKey);
    this.tiles.delete(this.tileKey);
    for (const v of this.spaceViews()) this.minimized.delete(v.key);
    this.animateNext = true;
    this.setViewMode('split');
  }

  isMinimized(view: TermView): boolean {
    return this.minimized.has(view.key);
  }

  /** Takes a terminal off the screen; it stays open as a tab (click the tab to bring it back). */
  minimize(view: TermView): void {
    if (this.viewMode === 'tabs') this.viewMode = this.settings.viewMode = 'split';
    // Remember a neighbour, so it comes back to the same place.
    const keys = tileViews(this.renderedTree);
    const at = keys.indexOf(view.key);
    const neighbour = keys[at - 1] ?? keys[at + 1];
    if (at >= 0 && neighbour) this.nearFor.set(view.key, neighbour);
    this.minimized.add(view.key);
    if (this.active === view) this.active = this.spaceViews().find((v) => !this.minimized.has(v.key)) ?? view;
    this.animateNext = true;
    this.renderAll();
    this.active?.focus();
  }

  /** A drag over a terminal (or an empty slot) snaps: which one, which zone. */
  private snapTarget(e: DragEvent): { key: string; zone: Zone; el: HTMLElement } | null {
    if (!e.dataTransfer) return null;
    const fromPane = e.dataTransfer.types.includes(PANE_MIME);
    const el = (e.target as HTMLElement).closest('.pane, .tile-empty') as HTMLElement | null;
    if (!el || !this.stage.contains(el)) return null;
    const key = el.dataset.key ?? el.dataset.slot!;
    if (el.classList.contains('tile-empty')) return { key, zone: 'center', el };
    if (fromPane && TermView.dragging === key) return null; // onto itself
    const r = el.getBoundingClientRect();
    return { key, zone: zoneAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height), el };
  }

  private showSnapPreview(at: { zone: Zone; el: HTMLElement }): void {
    const ws = this.workspace.getBoundingClientRect();
    const r = at.el.getBoundingClientRect();
    const z = zoneRect(at.zone);
    const p = this.snapPreview;
    const box = { left: r.left - ws.left + r.width * z.x, top: r.top - ws.top + r.height * z.y, width: r.width * z.w, height: r.height * z.h };
    if (p.hidden) {
      // Grow out of the zone under the pointer, like Windows' snap outline.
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

  /** Lets go of a dragged tab, title bar or saved session over a snap zone. */
  private dropSnap(dt: DataTransfer, at: { key: string; zone: Zone }): void {
    const dragged = dt.types.includes(PANE_MIME) ? this.views.find((v) => v.key === dt.getData(PANE_MIME)) ?? null : null;
    const base = this.snapBase(at.key, dragged?.key ?? null);
    if (dragged) {
      this.minimized.delete(dragged.key);
      this.applySnap(base, at.key, dragged, at.zone);
      this.renderAll();
      dragged.focus();
      return;
    }
    // Saved sessions from the list: the first one lands in the zone, any others arrange themselves.
    const items = JSON.parse(dt.getData(SESSION_MIME) || '[]') as { type: string; id: string }[];
    const ids = items.filter((i) => i.type === 'session').map((i) => i.id);
    if (ids.length === 0) return;
    this.pendingSnap = { base, key: at.key, zone: at.zone };
    void this.open(ids[0], false, false);
    for (const id of ids.slice(1)) void this.open(id, false, false);
  }

  /**
   * The layout a snap starts from. Side by side: the one on screen. One at a time (maximized):
   * like snapping a window over a maximized one, the two share the screen and the others step
   * aside (minimized, still tabs).
   */
  private snapBase(target: string, dragged: string | null): Tile | null {
    if (this.viewMode === 'split') return this.renderedTree ?? this.currentTree();
    for (const v of this.spaceViews()) if (v.key !== target && v.key !== dragged) this.minimized.add(v.key);
    return leaf(target);
  }

  /** Puts <paramref name="dragged"/> in the zone of the target; the caller renders. */
  private applySnap(base: Tile | null, target: string, dragged: TermView, zone: Zone): void {
    const next = snap(base, target, dragged.key, zone);
    // The terminal that was replaced (middle of a pane) is minimized: still open, as a tab.
    if (zone === 'center' && !isEmptySlot(target) && target !== dragged.key) this.minimized.add(target);
    this.pinLayout(next);
    if (this.viewMode === 'tabs') this.viewMode = this.settings.viewMode = 'split';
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
      this.minimized.delete(v.key);
      this.active = v;
      this.animateNext = true;
      this.renderAll();
      v.focus();
    };
    const closeSlot = () => {
      const t = this.tiles.get(this.tileKey);
      const rest = t ? removeLeaf(t, slot) : null;
      if (rest) this.tiles.set(this.tileKey, rest);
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
    // An animated change runs a moment later: a terminal closed meanwhile is gone (and its closing draws the layout again).
    if (t.t === 'leaf') return isEmptySlot(t.key) ? this.snapAssist(t.key) : this.views.find((v) => v.key === t.key)?.frame ?? h('div');
    const node = t;
    const a = h('div', { class: 'tile-part', style: { flex: `${node.ratio} 1 0` } }, this.buildTile(node.a));
    const b = h('div', { class: 'tile-part', style: { flex: `${1 - node.ratio} 1 0` } }, this.buildTile(node.b));
    const setRatio = (r: number) => {
      node.ratio = Math.min(0.85, Math.max(0.15, r));
      a.style.flex = `${node.ratio} 1 0`;
      b.style.flex = `${1 - node.ratio} 1 0`;
    };
    const el = h('div', { class: 'tile-split tile-' + node.dir });
    const gap = h('div', { class: 'tile-gap', title: 'Drag to resize · double-click to even out', onDblclick: () => (this.pinLayout(), setRatio(0.5)), onMousedown: (e: MouseEvent) => {
      e.preventDefault();
      this.pinLayout(); // a size you chose is kept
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

  /** Paste: text goes to the shell (bracketed paste); files and screenshots are uploaded to the shell's folder (a picture's path is then pasted: 'dropped'). */
  async paste(view: TermView | null = this.active): Promise<void> {
    if (!view?.info || view.state !== 'open') return;
    try {
      const r = await rpc<{ kind: string; text?: string; count?: number }>('clip.paste', { term: view.info.id, fallbackDir: this.sftp.dirFor(view) });
      if (r.kind !== 'text' || !r.text) return;
      const targets = this.broadcast && view.selected ? this.views.filter((v) => v.selected && v.state === 'open') : [view];
      if (this.settings.pasteWarning && hasLineBreak(r.text) && targets.some((v) => !v.term.modes.bracketedPasteMode) && !(await riskyPasteDialog(r.text, targets.length))) return;
      if (view.state === 'open') view.term.paste(r.text);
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
      { label: 'Saved commands…', hint: sc.savedCommands, action: () => {
        this.setActive(view);
        openSavedCommands(this);
      } },
      { label: 'Select all', action: () => view.term.selectAll() },
      { label: 'Find...', hint: sc.find, action: () => view.openSearch() },
      { label: 'Clear scrollback', action: () => view.term.clear() },
      { separator: true, label: '' },
      ...(view.profile.localShell ? [] : [
      { label: 'SFTP browser here', hint: sc.toggleSftp, action: () => this.hooks.openSftp(view) },
      { label: 'Tunnels...', hint: sc.tunnels, disabled: !view.info, action: () => void openTunnelsDialog(this, view) }]),
      { label: view.profile.localShell ? 'Duplicate' : 'Duplicate (same server, instant)', hint: sc.duplicateTab, action: () => this.hooks.duplicate(view) },
      { label: 'Open another session here…', hint: sc.quickOpen, action: () => this.quickOpen(view) },
      ...(view.profile.localShell ? [] : [{ label: 'Open folder in VS Code', hint: sc.openVsCode, disabled: !view.info, action: () => void this.openVsCode(view) }]),
      ...(this.isQuick(view) && !view.profile.localShell ? [{ label: 'Save as session…', action: () => void this.saveQuick(view) }] : []),
      { label: 'Rename tab...', hint: sc.renameTab, action: () => void this.renameTab(view) },
      { label: this.viewMode === 'tabs' ? 'Show side by side' : 'Maximize', hint: sc.maximizePane, action: () => this.toggleMaximize(view) },
      { label: 'Minimize (keep it as a tab)', disabled: this.viewMode === 'tabs' && this.spaceViews().length < 2, action: () => this.minimize(view) },
      { separator: true, label: '' },
      { label: 'Reconnect', disabled: view.state === 'connecting', action: () => void this.reconnect(view) },
      { label: 'Close', hint: sc.closeTab, danger: true, action: () => this.close(view) },
      ...(view.profile.advanced.persistent && view.state === 'open' ? [{ label: 'End it on the server…', danger: true, action: () => void this.endPersistent(view) }] : []),
    ]);
  }

  /** Closing a persistent terminal leaves its shell running; this stops it for good. */
  private async endPersistent(view: TermView): Promise<void> {
    if (!view.info || !(await confirmDialog('End it on the server', `Stop the shell of "${this.numberedTitle(view)}" and everything running in it?`, 'End it', true))) return;
    try {
      if (view.info) await rpc('term.endPersistent', { term: view.info.id });
      view.setState('closed');
      this.close(view);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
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
      case 'toggleLeft': return this.toggleLeft();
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
      case 'savedCommands': return openSavedCommands(this);
      case 'tunnels': return v ? openTunnelsDialog(this, v) : undefined;
      case 'settings': return openSettingsDialog(this);
      case 'focusSessions':
        if (this.settings.leftHidden) this.toggleLeft();
        return this.sidebar.focusSearch();
      case 'quickOpen': return this.quickOpen();
      case 'openVsCode': return this.openVsCode();
      case 'toggleFreeLayout': return this.arrangeByServer();
      case 'nextSpace': return this.cycleSpace(1);
      case 'prevSpace': return this.cycleSpace(-1);
    }
  }

  /** Files ⇄ Sessions in the left column (Ctrl+Shift+B); shows the column if it was hidden. */
  toggleFiles(): void {
    if (this.settings.leftHidden) this.toggleLeft();
    this.sftp.show(!this.sftp.visible);
  }

  /** Hides or shows the whole left column, like VS Code's side bar (Ctrl+B). The terminals take the room. */
  toggleLeft(): void {
    this.settings.leftHidden = !this.settings.leftHidden;
    this.saveSettingsSoon();
    this.applyLeftHidden();
    if (this.settings.leftHidden) toast(`${this.settings.shortcuts.toggleLeft} shows Sessions and Files again`, 'info', 2500);
    this.active?.focus();
  }

  /** Without terminals the left column is all there is, so it is always shown then. */
  private applyLeftHidden(): void {
    document.querySelector('#app')?.classList.toggle('left-hidden', this.settings.leftHidden && this.views.length > 0);
  }

  private cycleSpace(dir: number): void {
    const ids: (string | null)[] = [null, ...this.doc.spaces.map((s) => s.id)];
    const i = ids.indexOf(this.settings.activeSpace);
    this.setSpace(ids[(i + dir + ids.length) % ids.length]);
  }

  private cycle(dir: number, visibleOnly: boolean): void {
    const list = visibleOnly ? this.panesOnScreen() : this.spaceViews();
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

  /** One at a time (this terminal, maximized) or side by side, like maximizing a window. */
  toggleMaximize(view: TermView): void {
    this.active = view;
    this.minimized.delete(view.key);
    this.setViewMode(this.viewMode === 'tabs' ? 'split' : 'tabs');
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
    for (const v of this.views) v.applySettings(this.settings);
    void this.pollStats(); // starts or stops the status-bar numbers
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
    this.settings.openProfiles = this.views.filter((v) => !this.isQuick(v)).map((v) => v.profile.id);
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

  /**
   * Places terminal frames into the current arrangement. Frames are moved, never rebuilt, and
   * the DOM is only touched when the arrangement actually changes. Hidden terminals stay alive
   * in an invisible "parking" layer of the same size, so they keep their correct remote size.
   */
  renderWorkspace(): void {
    const shown = this.spaceViews();
    if (this.active && !shown.includes(this.active)) this.active = shown.find((v) => !this.minimized.has(v.key)) ?? shown[shown.length - 1] ?? null;
    let signature: string;
    let build: () => HTMLElement;
    const tree = shown.length && this.viewMode === 'split' ? this.currentTree() : null;
    this.renderedTree = tree;
    const emptyCard = (text: string, actions = false) => () => {
      const sub = this.empty.querySelector('p');
      if (sub) sub.textContent = text;
      // The first screen: the three ways in. Import only while there is nothing to import into yet.
      const first = this.doc.sessions.length === 0;
      this.emptyActions.replaceChildren(...(actions ? [
        h('button', { class: 'btn primary', onClick: () => void this.newSession() }, 'New session'),
        h('button', { class: 'btn plain', onClick: () => this.quickOpen(null) }, icon('bolt', 14), ' Quick connect'),
        first ? h('button', { class: 'btn plain', onClick: () => void this.sidebar.importMobaXterm() }, 'Import from MobaXterm') : null,
      ].filter((x): x is HTMLButtonElement => !!x) : []));
      const hint = this.empty.querySelector('.hint') as HTMLElement | null;
      if (hint) hint.hidden = first || !actions;
      return this.empty;
    };

    if (shown.length === 0) {
      signature = 'empty:' + (this.settings.activeSpace ?? '') + (this.doc.sessions.length ? '' : ':first');
      const spaceName = this.doc.spaces.find((s) => s.id === this.settings.activeSpace)?.name;
      build = emptyCard(this.doc.sessions.length === 0 ? 'Connect to a server to begin.' : spaceName ? `In "${spaceName}": double-click a saved session to connect.` : 'Double-click a saved session to connect, or create one.', true);
    } else if (this.viewMode === 'split' && !tree) {
      signature = 'minimized:' + this.tileKey;
      build = emptyCard('Every terminal is minimized. Click a tab to bring it back.');
    } else if (tree && leaves(tree).length > 1) {
      signature = 'tiles:' + tileSignature(tree);
      build = () => h('div', { class: 'tiles' }, this.buildTile(tree));
    } else {
      // One terminal, or one at a time: the selected terminal fills the space.
      const v = (tree ? this.views.find((x) => x.key === leaves(tree)[0]) : null) ?? this.active ?? shown[0];
      signature = 'single:' + v.key;
      build = () => h('div', { class: 'single' }, v.frame);
    }

    const mode = signature.split(':')[0] === 'tiles' ? 'tiles' : signature.startsWith('single') ? 'single' : 'empty';
    if (signature !== this.layoutSignature) {
      this.layoutSignature = signature;
      const swap = () => {
        this.workspace.dataset.mode = mode;
        const hadFocus = this.views.find((v) => v.frame.contains(document.activeElement));
        const next = build();
        // Park every frame that is not part of the new arrangement.
        for (const v of this.views) {
          const parked = !next.contains(v.frame);
          if (parked) this.parking.append(v.frame);
          v.setParked(parked);
        }
        this.stage.replaceChildren(next);
        // Keep the keyboard where it was, unless a newer terminal became the active one meanwhile
        // (an animated change runs a moment later).
        if (hadFocus) (this.active && next.contains(this.active.frame) ? this.active : hadFocus).focus();
      };
      if (this.animateNext) this.animated(swap);
      else swap();
    } else this.workspace.dataset.mode = mode;
    this.animateNext = false;
    if (this.clearAlerts()) this.renderTabs();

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
    const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void>; ready: Promise<void> } };
    if (!doc.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return change();
    const name = (v: TermView, on: boolean) => (v.frame.style.viewTransitionName = on ? 'rk-' + v.key.replace(/[^\w-]/g, '') : '');
    for (const v of this.views) name(v, this.stage.contains(v.frame));
    const t = doc.startViewTransition(() => {
      change();
      for (const v of this.views) name(v, this.stage.contains(v.frame));
    });
    // A newer change skips this animation (AbortError): that is fine, the newer one runs.
    t.ready.catch(() => undefined);
    t.finished.catch(() => undefined).finally(() => this.views.forEach((v) => name(v, false)));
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
    this.applyLeftHidden();
    clear(this.tabsEl);
    for (const v of this.spaceViews()) {
      const check = this.multiExecOpen
        ? h('input', { type: 'checkbox', class: 'tab-check', title: 'Include in multi-execution', checked: v.selected, onClick: (e: Event) => e.stopPropagation(), onChange: (e: Event) => {
            v.selected = (e.target as HTMLInputElement).checked;
            this.multi.render();
          } })
        : null;
      const tab = h('div', {
        'data-key': v.key,
        class: `tab ${v === this.active ? 'active' : ''} state-${v.state}${this.minimized.has(v.key) ? ' minimized' : ''}${v.alert ? ' alert-' + v.alert : ''}`,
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
        title: v.profile.localShell ? v.profile.name : `${v.profile.username}@${v.profile.host} (${v.group})`,
        onClick: () => this.setActive(v, true),
        // Double-click: another terminal on the same server, at once (rename: F2 or right-click).
        onDblclick: (e: MouseEvent) => !(e.target as HTMLElement).closest('button, input') && this.hooks.duplicate(v),
        onAuxclick: (e: MouseEvent) => e.button === 1 && this.close(v),
        onContextmenu: (e: MouseEvent) => {
          e.preventDefault();
          this.terminalMenu(v, e);
        },
      },
        check,
        h('span', { class: 'dot', style: { background: groupColor(v.group) } }),
        h('span', { class: 'tab-title' }, this.numberedTitle(v)),
        v.alert ? h('span', { class: 'tab-alert', title: v.alert === 'done' ? 'A command finished' : v.alert === 'attention' ? 'Needs your attention' : 'New output' }, v.alert === 'done' ? icon('check', 12) : v.alert === 'attention' ? icon('bell', 12) : null) : null,
        iconButton('close', 'Close tab', (e) => {
          e.stopPropagation();
          this.close(v);
        }, 'tab-close'));
      this.tabsEl.append(tab);
    }
    // Owner (2026-12-06): new sessions start here, so it is a big labelled button that is easy to find, and it stays
    // in view however many tabs there are.
    const newTitle = `Type user@host, or pick a saved session (${this.settings.shortcuts.quickOpen})`;
    this.tabsEl.append(h('button', { class: 'tab-new', title: newTitle, 'aria-label': 'New SSH session', onClick: () => this.quickOpen() },
      icon('plus', 15), 'New SSH session'));

    clear(this.tabTools);
    const inSpace = this.spaceViews();
    const sc = this.settings.shortcuts;
    // Only what helps right now: "arrange by server" once you have made your own layout, and
    // one-at-a-time / side by side once there is more than one terminal.
    if (this.viewMode === 'split' && inSpace.length > 1 && (this.isManual() || this.minimized.size)) {
      this.tabTools.append(iconButton('grid', `Arrange by server (${sc.toggleFreeLayout})`, () => this.arrangeByServer()));
    }
    if (inSpace.length > 1) {
      // One toggle, lit while the terminals are side by side (like Multi-execution while it is open).
      const split = this.viewMode === 'split';
      this.tabTools.append(iconButton('split', split ? `Side by side: on. Click to show one at a time (${sc.toggleSplit})` : `Side by side (${sc.toggleSplit})`, () => this.setViewMode(split ? 'tabs' : 'split'), split ? 'on' : ''));
    }
    this.tabTools.append(
      iconButton('commands', `Saved commands (${sc.savedCommands})`, () => openSavedCommands(this)),
      iconButton('broadcast', `Multi-execution (${this.settings.shortcuts.toggleMultiExec})`, () => this.toggleMultiExec(), this.multiExecOpen ? 'on' : ''),
      iconButton('code', `Open the current folder in Visual Studio Code (${this.settings.shortcuts.openVsCode})`, () => void this.openVsCode(), this.active?.state === 'open' ? '' : 'dim'));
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

  private statsBusy = false;

  /** The active server's CPU, memory and disk, every 5 s while the window is visible. */
  private statsTimer = 0;

  /**
   * Server numbers for the status bar, read every 5 s — only while they are shown: the window is
   * visible, an open terminal is active and the setting is on. Otherwise no timer runs at all.
   */
  async pollStats(): Promise<void> {
    const v = this.active;
    const wanted = this.settings.serverStats && !v?.profile.localShell && !!v?.info && v.state === 'open' && v.stats !== null && document.visibilityState === 'visible';
    clearTimeout(this.statsTimer);
    this.statsTimer = wanted ? window.setTimeout(() => void this.pollStats(), 5000) : 0;
    if (!wanted || !v?.info || this.statsBusy) return;
    this.statsBusy = true;
    try {
      const r = await rpc<ServerStats | null>('server.stats', { term: v.info.id });
      // Every terminal on that server shows the same numbers.
      for (const x of this.views) if (x.profile.id === v.profile.id) x.stats = r;
      if (this.active?.profile.id === v.profile.id) this.renderStatus();
    } catch {
      /* keep the last numbers */
    } finally {
      this.statsBusy = false;
    }
  }

  /** "CPU 12%  RAM 41%  Disk 66%", quiet until something runs high. */
  private statsView(s: ServerStats): HTMLElement {
    const pct = (used: number, total: number) => (total > 0 ? Math.round((100 * used) / total) : null);
    const gb = (kb: number) => formatBytes(kb * 1024);
    const cpu = s.cpuPercent === null ? null : Math.round(s.cpuPercent);
    const ram = pct(s.memUsedKb, s.memTotalKb);
    const disk = pct(s.diskUsedKb, s.diskTotalKb);
    const item = (label: string, p: number | null) => p === null ? null
      : h('span', { class: 'stat' + (p >= 90 ? ' hot' : p >= 75 ? ' warm' : '') }, h('span', { class: 'status-label' }, label), `${p}%`);
    const title = [
      cpu !== null ? `CPU ${cpu}% (${s.cores} core${s.cores === 1 ? '' : 's'}, load ${s.load1.toFixed(2)})` : null,
      s.memTotalKb ? `Memory: ${gb(s.memUsedKb)} of ${gb(s.memTotalKb)} in use` : null,
      s.diskTotalKb ? `Disk (/): ${gb(s.diskUsedKb)} of ${gb(s.diskTotalKb)} used` : null,
      'Read every 5 s over this connection. Nothing is installed on the server.',
    ].filter(Boolean).join('\n');
    return h('span', { class: 'status-stats', title }, item('CPU', cpu), item('RAM', ram), item('Disk', disk));
  }

  renderStatus(): void {
    clear(this.status);
    const v = this.active;
    if (v) {
      const stateText = { connecting: 'Connecting', open: 'Connected', closed: 'Disconnected' }[v.state];
      const p = v.profile, info = v.info;
      // The resolved address only adds something when the session uses a name, not an IP address.
      const resolved = info?.groupAddress && info.groupAddress !== p.host ? info.groupAddress : null;
      const detail = (label: string, value: string, title: string, cls = '') =>
        h('span', { class: 'status-detail ' + cls, title }, h('span', { class: 'status-label' }, label), value);
      append(this.status,
        h('span', { class: 'status-state ' + v.state }, stateText),
        p.localShell ? h('span', {}, p.name) : h('span', { title: 'User, server and port' }, `${p.username ? p.username + '@' : ''}${p.host}:${p.port}`),
        resolved ? h('span', { title: `${p.host} resolves to this address` }, '→ ' + resolved) : null,
        // Short names in the bar, the full story in the tooltip (incl. the server's verified host key type).
        info?.keyExchange ? detail('KEX', info.keyExchange.replace(/-sha\d+(@openssh\.com)?$/, '') + (info.postQuantum ? ' · PQ' : ''),
          `Key exchange: ${info.keyExchange}${info.serverVersion ? `\nServer: ${info.serverVersion.replace(/^SSH-[\d.]+-/, '')}` : ''}${info.postQuantum ? '\nHybrid post-quantum: ML-KEM / NTRU Prime combined with X25519' : ''}${info.hostKeyAlgorithm ? `\nServer identity verified with its ${info.hostKeyAlgorithm} host key (pinned)` : ''}`, info.postQuantum ? 'pq' : '') : null,
        info?.cipher ? detail('Cipher', info.cipher.replace(/@openssh\.com$/, ''), `Encryption: ${info.cipher}`) : null,
        // The folder is in the title bar and in Files; the server software in KEX's tooltip.
        null);
    }
    this.status.append(h('span', { class: 'spacer' }));
    if (v?.state === 'open' && v.stats && this.settings.serverStats) this.status.append(this.statsView(v.stats));
    const running = [...this.transfers.values()].filter((t) => t.state === 'running');
    this.statusXferText = null;
    if (running.length) {
      this.statusXferText = h('span', {}, this.statusXferLine());
      this.status.append(h('span', { class: 'status-xfer', title: 'Show them (bottom of Files)', onClick: () => {
        if (this.settings.leftHidden) this.toggleLeft();
        this.sftp.show(true, 'files');
      } }, icon('upload', 12), this.statusXferText),
      // Cancels what is running when clicked (not only what ran when the bar was drawn).
      iconButton('close', running.length === 1 ? `Cancel ${running[0].label}` : `Cancel all ${running.length} transfers`,
        () => [...this.transfers.values()].filter((t) => t.state === 'running').forEach((t) => void rpc('xfer.cancel', { id: t.id })), 'status-xfer-cancel'));
    }
  }

  /** The status bar's transfer text; progress updates only change this. */
  private statusXferText: HTMLElement | null = null;

  private statusXferLine(): string {
    const running = [...this.transfers.values()].filter((t) => t.state === 'running');
    const speed = running.reduce((s, t) => s + t.bytesPerSecond, 0);
    const done = running.reduce((s, t) => s + t.bytesDone, 0);
    const total = running.reduce((s, t) => s + t.bytesTotal, 0);
    return `${running.length} transfer(s)${total ? ` · ${Math.round((done / total) * 100)}%` : ''} · ${formatBytes(speed)}/s`;
  }

  private updateStatusXfer(): void {
    if (this.statusXferText?.isConnected) this.statusXferText.textContent = this.statusXferLine();
    else this.renderStatus();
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
