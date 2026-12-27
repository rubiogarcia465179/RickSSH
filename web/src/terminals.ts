import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { ImageAddon } from '@xterm/addon-image';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { sendAck, sendResize } from './bridge';
import { h, icon, iconButton } from './dom';
import { droppedImage } from './drop';
import { KeyboardProtocol } from './keyboard';
import { LocalEcho } from './localEcho';
import { KeywordHighlighter } from './highlight';
import { groupColor } from './layout';
import { themeFor, type Settings } from './settings';
import { newId, type Profile, type ServerStats, type TerminalInfo } from './types';

export const PANE_MIME = 'application/x-rickssh-pane';

/** "/var/www/site/public" -> "…/site/public": enough to recognise, short enough for a title bar. */
export function shortPath(p: string): string {
  const parts = p.split('/').filter(Boolean);
  return parts.length <= 2 ? p : '…/' + parts.slice(-2).join('/');
}

/** Browsers cap live WebGL contexts (~16). Beyond this many terminals, use the DOM renderer. */
const MAX_WEBGL = 12;
let webglInUse = 0;

export type TermState = 'connecting' | 'open' | 'closed';

export interface TermHooks {
  input(view: TermView, data: string): void;
  /** Return false when the app handled the key (xterm then ignores it). */
  key(view: TermView, e: KeyboardEvent): boolean;
  /** Keys go to several terminals: only the encoding every program understands. */
  plainKeys(view: TermView): boolean;
  focus(view: TermView): void;
  contextMenu(view: TermView, e: MouseEvent): void;
  drop(view: TermView, data: DataTransfer): void;
  /** The shell printed its prompt (OSC 7, from shell integration): the last command finished. */
  prompt?(view: TermView): void;
  /** The bell rang, or a program sent a notification (OSC 9, OSC 777). */
  attention(view: TermView, text: string): void;
  /** An image dragged out of a web page: a data: URL or an http(s) address. */
  dropImage(view: TermView, src: string): void;
  selectionChanged(view: TermView): void;
  reconnect(view: TermView): void;
  close(view: TermView): void;
  toggleMaximize(view: TermView): void;
  openSftp(view: TermView): void;
  duplicate(view: TermView): void;
  addPane(view: TermView): void;
  vscode(view: TermView): void;
  osc52(text: string): void;
}

/**
 * One terminal: an xterm.js instance plus its pane frame. The frame is created once and only
 * ever re-parented by the workspace, so adding or removing panes in split view never recreates
 * a terminal, loses scrollback, or drops output.
 */
export class TermView {
  /** The terminal being dragged (tab or title bar): drag events only tell types, not values, until the drop. */
  static dragging: string | null = null;
  readonly key = newId();
  readonly frame: HTMLDivElement;
  readonly body: HTMLDivElement;
  readonly term: Terminal;
  readonly fit = new FitAddon();
  readonly search = new SearchAddon();
  info: TerminalInfo | null = null;
  state: TermState = 'connecting';
  /** When this terminal last connected, for the status bar. */
  title: string;
  customTitle = false;
  remoteTitle = '';
  cwd: string | null = null;
  selected = false;
  /** Something happened while it was off screen: new output, or a long command finished. */
  alert: '' | 'activity' | 'done' | 'attention' = '';
  lastAttention = 0;
  /** Which terminal of its session it is (1, 2...): a persistent one finds its shell again by it. */
  slot = 1;
  /** When Enter was last pressed (0: no command running). */
  commandStart = 0;
  /** Output until then is not news: the echo of what you typed, the prompt redrawn after a resize. */
  quietUntil = 0;
  closedByUser = false;
  /** The last close was a lost connection (not `exit`), so the app may reconnect by itself. */
  lost = false;
  reconnectAttempts = 0;
  private reconnectTimer = 0;
  /** Asks a persistent terminal's folder a moment after Enter. */
  folderTimer = 0;
  /** Position chosen by the user (drag and drop); new panes go last. */
  order = 0;

  private readonly titleEl = h('span', { class: 'pane-title' });
  private readonly metaEl = h('span', { class: 'pane-meta' });
  private readonly dotEl = h('span', { class: 'dot' });
  private searchBar: HTMLDivElement | null = null;
  private opened = false;
  private webgl: WebglAddon | null = null;
  private fitFrame = 0;
  private resizeTimer = 0;
  private sentSize = '';
  private readonly resizeObserver: ResizeObserver;

  /** CPU, memory and disk of the server (status bar); null when the server has no /proc. */
  stats: ServerStats | null | undefined = undefined;
  private highlighter!: KeywordHighlighter;
  /** Letters shown before the server echoes them (slow connections). */
  readonly echo: LocalEcho;
  private readonly keyboard: KeyboardProtocol;
  private settings: Settings;

  constructor(public profile: Profile, settings: Settings, hooks: TermHooks) {
    this.settings = settings;
    this.title = profile.name;
    this.body = h('div', { class: 'pane-body' });
    // The title bar is the drag handle for arranging panes; buttons give one-click actions.
    const header = h('div', { class: 'pane-header', draggable: 'true', title: 'Drag to move it (edges and corners snap) · double-click to maximize · right-click for more', onDblclick: (e: MouseEvent) => !(e.target as HTMLElement).closest('button') && hooks.toggleMaximize(this) },
      h('span', { class: 'grip' }, icon('grip', 12)), this.dotEl, this.titleEl, this.metaEl,
      h('span', { class: 'spacer' }),
      // Title and close only, like a window; everything else is on the right-click menu.
      iconButton('close', 'Close', () => hooks.close(this)));
    header.addEventListener('dragstart', (e) => {
      e.dataTransfer!.setData(PANE_MIME, this.key);
      e.dataTransfer!.effectAllowed = 'move';
      this.frame.classList.add('dragging');
      TermView.dragging = this.key;
    });
    header.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      hooks.focus(this);
      hooks.contextMenu(this, e);
    });
    header.addEventListener('dragend', () => {
      this.frame.classList.remove('dragging');
      TermView.dragging = null;
      document.querySelector('.snap-preview')?.setAttribute('hidden', '');
    });
    this.frame = h('div', { class: 'pane', 'data-key': this.key }, header, this.body);

    this.term = new Terminal({
      fontFamily: settings.fontFamily,
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      cursorStyle: settings.cursorStyle,
      cursorBlink: settings.cursorBlink,
      scrollback: settings.scrollback,
      theme: themeFor(settings),
      allowProposedApi: true,
      drawBoldTextInBrightColors: true,
      rightClickSelectsWord: false,
      smoothScrollDuration: 0,
    });
    // The few pixels below the last row show the pane, not xterm's default black.
    this.body.style.backgroundColor = String(themeFor(settings).background);
    this.highlighter = new KeywordHighlighter(this.term, () => this.settings.highlightKeywords, () => {
      const t = themeFor(this.settings);
      const hex = (c: unknown, fallback: string) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback);
      return { error: hex(t.brightRed ?? t.red, '#f14c4c'), warn: hex(t.brightYellow ?? t.yellow, '#e5c07b') };
    });
    this.echo = new LocalEcho(this.term, () => this.settings.localEcho);
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    const unicode = new Unicode11Addon();
    this.term.loadAddon(unicode);
    this.term.unicode.activeVersion = '11';
    this.term.loadAddon(new WebLinksAddon((e, uri) => {
      if (e.ctrlKey) window.open(uri, '_blank'); // host opens it in the default browser
    }));

    // At most 32 MB of pictures per terminal; the oldest go first.
    if (settings.inlineImages) this.term.loadAddon(new ImageAddon({ storageLimit: 32 }));
    this.keyboard = new KeyboardProtocol(this.term);

    this.term.onData((d) => {
      if (this.state === 'closed') {
        if (d === '\r') hooks.reconnect(this);
        return;
      }
      if (this.state !== 'open') return;
      hooks.input(this, d);
      this.echo.input(d);
    });
    this.term.onResize(({ cols, rows }) => this.scheduleResize(cols, rows));
    this.term.onSelectionChange(() => hooks.selectionChanged(this));
    this.term.onTitleChange((t) => {
      this.remoteTitle = t;
      this.updateHeader();
    });
    this.term.onBell(() => {
      this.frame.classList.add('bell');
      setTimeout(() => this.frame.classList.remove('bell'), 200);
      hooks.attention(this, 'Needs your attention');
    });
    // Notifications of programs: iTerm2 style (9;text, where 9;4;… is a progress bar) and rxvt style.
    this.term.parser.registerOscHandler(9, (data) => {
      if (data && !/^\d+(;|$)/.test(data)) hooks.attention(this, data);
      return true;
    });
    this.term.parser.registerOscHandler(777, (data) => {
      const [kind, title, ...text] = data.split(';');
      if (kind === 'notify') hooks.attention(this, [title, text.join(';')].filter(Boolean).join(': '));
      return true;
    });
    const mac = navigator.platform.startsWith('Mac');
    this.term.attachCustomKeyEventHandler((e) => {
      if (!hooks.key(this, e)) return false;
      const sequence = this.state === 'open' && !hooks.plainKeys(this) ? this.keyboard.encode(e, mac) : null;
      if (sequence === null) return true;
      e.preventDefault(); // no keypress after it, which would type the key again
      this.term.input(sequence);
      return false;
    });
    this.term.parser.registerOscHandler(7, () => {
      this.keyboard.reset();
      hooks.prompt?.(this);
      return false;
    });
    // OSC 52: let remote programs (tmux, vim, ...) put text on the Windows clipboard.
    this.term.parser.registerOscHandler(52, (data) => {
      const b64 = data.slice(data.indexOf(';') + 1);
      if (b64 && b64 !== '?' && b64.length < 4_000_000) {
        try {
          hooks.osc52(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
        } catch {
          /* not base64 */
        }
      }
      return true;
    });

    this.body.addEventListener('mousedown', () => hooks.focus(this));
    this.body.addEventListener('focusin', () => hooks.focus(this));
    this.body.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      hooks.contextMenu(this, e);
    });
    // Files and photos are uploaded to the shell's folder; an image dragged out of a web page is
    // fetched and uploaded too; plain text is typed, like in a local terminal.
    const external = (dt: DataTransfer | null) => !!dt && !dt.types.includes(PANE_MIME) && !dt.types.includes('application/x-rickssh')
      && !dt.types.includes('application/x-rickssh-group') && ['Files', 'text/uri-list', 'text/html', 'text/plain'].some((t) => dt.types.includes(t));
    this.body.addEventListener('dragover', (e) => {
      if (!external(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = 'copy';
      this.frame.classList.add('drop-target');
    });
    this.body.addEventListener('dragleave', (e) => {
      if (!this.body.contains(e.relatedTarget as Node)) this.frame.classList.remove('drop-target');
    });
    this.body.addEventListener('drop', (e) => {
      if (!external(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      this.frame.classList.remove('drop-target');
      const dt = e.dataTransfer!;
      if (dt.files.length) return hooks.drop(this, dt);
      const image = droppedImage(dt);
      if (image) return hooks.dropImage(this, image);
      const text = dt.getData('text/plain');
      if (text && this.state === 'open') {
        this.term.paste(text);
        this.term.focus();
      }
    });

    this.resizeObserver = new ResizeObserver(() => this.scheduleFit());
    this.resizeObserver.observe(this.body);
    this.updateHeader();
  }

  get group(): string {
    return this.info?.groupAddress ?? this.profile.host;
  }

  /** xterm needs a laid-out element to measure fonts, so open lazily once the pane is placed. */
  ensureOpened(useWebgl: boolean): void {
    if (this.opened || !this.body.isConnected) return;
    this.opened = true;
    this.term.open(this.body);
    this.useWebgl = useWebgl;
    if (useWebgl) this.loadWebgl();
    if (this.parked) this.setParked(true); // opened in the background (restored at start-up)
    this.scheduleFit();
  }

  /**
   * Returns how long this terminal should wait before feeding xterm.js more output (0 = now).
   * The app uses it for input priority: while you type in one pane, the others pause briefly.
   */
  static gate: (view: TermView) => number = () => 0;

  /** Chunk size for feeding xterm.js: big for throughput, small for background panes while you type. */
  static chunkFor: (view: TermView) => number = () => 256 * 1024;

  private queue: string[] = [];
  private writing = false;
  private pumpTimer = 0;
  private unacked = 0;

  /**
   * Output is fed to xterm.js in small chunks, the next only after the previous is parsed. So
   * xterm never holds a big backlog: the gate can let another pane's echo through at once, and
   * the host's flow control (acks) tracks what is really on screen.
   */
  write(data: string): void {
    this.queue.push(data);
    this.pump();
  }

  private pump(): void {
    if (this.writing || this.queue.length === 0) return;
    const wait = TermView.gate(this);
    if (wait > 0) {
      this.pumpTimer ||= window.setTimeout(() => {
        this.pumpTimer = 0;
        this.pump();
      }, wait);
      return;
    }
    const CHUNK = TermView.chunkFor(this);
    let chunk = this.queue.shift()!;
    if (chunk.length > CHUNK) {
      let cut = CHUNK;
      const c = chunk.charCodeAt(cut - 1);
      if (c >= 0xd800 && c <= 0xdbff) cut--; // keep surrogate pairs together
      this.queue.unshift(chunk.slice(cut));
      chunk = chunk.slice(0, cut);
    } else {
      while (this.queue.length && chunk.length + this.queue[0].length <= CHUNK) chunk += this.queue.shift();
    }
    this.writing = true;
    const id = this.info?.id;
    this.term.write(chunk, () => {
      this.writing = false;
      this.unacked += chunk.length;
      this.echo.output();
      // Acks are batched: one message per 128K rendered, or when the queue runs dry.
      if (id && (this.unacked >= 128 * 1024 || this.queue.length === 0)) {
        sendAck(id, this.unacked);
        this.unacked = 0;
      }
      this.pump();
    });
  }

  writeNotice(text: string): void {
    const b = this.term.buffer.active;
    const atStart = b.baseY + b.cursorY === 0 && b.cursorX === 0;
    // Erase what is below: a program that had moved the cursor up (or a long wrapped line) would
    // otherwise leave old text glued to the end of the notice.
    this.term.write(`${atStart ? '' : '\r\n'}\x1b[J\x1b[2m${text}\x1b[0m\r\n`);
  }

  /**
   * A new shell starts from a clean terminal. Modes the previous session left on (mouse tracking,
   * focus reports, application cursor keys, alternate screen...) would otherwise survive a dropped
   * connection, and focusing the window or moving the mouse would type "[I", "[O" or "[<35;..M"
   * into the new shell. Scrollback stays.
   */
  resetModes(): void {
    this.echo.reset();
    this.keyboard.reset();
    // Leave the alternate screen only when in it: xterm.js also restores the saved cursor on
    // ?1049l, which would send the cursor to the top-left and let new output overwrite old text.
    if (this.term.buffer.active.type === 'alternate') this.term.write('\x1b[?1049l');
    this.term.write('\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1005l\x1b[?1006l\x1b[?1015l\x1b[?1016l\x1b[?1004l\x1b[?2004l\x1b[?1l\x1b>\x1b[!p\x1b[0 q\x1b[?25h');
  }

  /** One pending reconnect at most; <paramref name="fn"/> null cancels it. */
  retryIn(ms: number, fn: (() => void) | null): void {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = fn ? window.setTimeout(fn, ms) : 0;
  }

  /** After sleep the GPU can hand back a stale glyph atlas without a context-loss event: redraw it. */
  refreshGlyphs(): void {
    if (!this.opened) return;
    try {
      this.term.clearTextureAtlas();
    } catch {
      /* DOM renderer */
    }
    this.term.refresh(0, this.term.rows - 1);
  }

  setState(state: TermState, message?: string): void {
    this.state = state;
    this.frame.dataset.state = state;
    if (state === 'closed' && message) this.writeNotice(`[${message}] Press Enter to reconnect.`);
    this.updateHeader();
  }

  setCwd(cwd: string): void {
    this.cwd = cwd;
    this.updateHeader();
  }

  /** Title as shown (the app numbers duplicates). */
  displayTitle: string | null = null;

  updateHeader(): void {
    this.titleEl.textContent = this.displayTitle ?? this.title;
    // Name and folder; the address is in the status bar (and in this tooltip).
    const addr = this.info?.groupAddress ?? this.profile.host;
    this.metaEl.textContent = this.cwd ? shortPath(this.cwd) : '';
    this.metaEl.title = [addr, this.cwd].filter(Boolean).join('\n');
    this.frame.title = this.remoteTitle || (this.profile.localShell ? this.profile.name : `${this.profile.username}@${this.profile.host}`);
    this.dotEl.style.background = groupColor(this.group);
    this.frame.style.setProperty('--accent', groupColor(this.group));
  }

  scheduleFit(): void {
    if (this.fitFrame) return;
    this.fitFrame = requestAnimationFrame(() => {
      this.fitFrame = 0;
      this.fitNow();
    });
  }

  fitNow(): void {
    if (!this.opened || this.body.clientWidth < 20 || this.body.clientHeight < 20) return;
    try {
      this.fit.fit();
    } catch {
      /* renderer not ready yet */
    }
  }

  /** Remote resizes are debounced: dragging a window must not flood the server with SIGWINCH. */
  private scheduleResize(cols: number, rows: number): void {
    clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => this.sendSize(cols, rows), 60);
  }

  sendSize(cols = this.term.cols, rows = this.term.rows): void {
    const key = `${cols}x${rows}`;
    if (!this.info || this.state !== 'open' || key === this.sentSize) return;
    this.sentSize = key;
    this.quietUntil = performance.now() + 1500;
    sendResize(this.info.id, cols, rows);
  }

  resetSentSize(): void {
    this.sentSize = '';
  }

  applySettings(s: Settings): void {
    this.settings = s;
    const o = this.term.options;
    o.fontFamily = s.fontFamily;
    o.fontSize = s.fontSize;
    o.lineHeight = s.lineHeight;
    o.cursorStyle = s.cursorStyle;
    o.cursorBlink = s.cursorBlink;
    o.scrollback = this.trimmed ? Math.min(TermView.trimmedLines, s.scrollback) : s.scrollback;
    o.theme = themeFor(s);
    this.body.style.backgroundColor = String(o.theme.background);
    this.scheduleFit();
    if (s.highlightKeywords) this.highlighter.refresh();
    else this.highlighter.clear();
  }

  focus(): void {
    this.term.focus();
  }

  openSearch(): void {
    if (this.searchBar) {
      (this.searchBar.querySelector('input') as HTMLInputElement).select();
      return;
    }
    const input = h('input', { class: 'input', placeholder: 'Find', spellcheck: 'false' });
    const caseBox = h('input', { type: 'checkbox', title: 'Match case' });
    const regexBox = h('input', { type: 'checkbox', title: 'Regular expression' });
    const opts = () => ({
      caseSensitive: caseBox.checked,
      regex: regexBox.checked,
      decorations: { matchOverviewRuler: '#e5c07b', activeMatchColorOverviewRuler: '#40c4a0', matchBackground: '#5a4a1a', activeMatchBackground: '#1f6f5a' },
    });
    const next = () => this.search.findNext(input.value, opts());
    const prev = () => this.search.findPrevious(input.value, opts());
    const close = () => {
      this.search.clearDecorations();
      this.searchBar?.remove();
      this.searchBar = null;
      this.term.focus();
    };
    input.addEventListener('input', next);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') (e.shiftKey ? prev : next)();
      if (e.key === 'Escape') close();
      e.stopPropagation();
    });
    this.searchBar = h('div', { class: 'search-bar' },
      icon('search', 14), input,
      h('label', { class: 'mini' }, caseBox, 'Aa'),
      h('label', { class: 'mini' }, regexBox, '.*'),
      iconButton('up', 'Previous (Shift+Enter)', prev),
      iconButton('chevronDown', 'Next (Enter)', next),
      iconButton('close', 'Close (Esc)', close));
    this.body.append(this.searchBar);
    input.focus();
  }

  private dropWebgl(): void {
    if (!this.webgl) return;
    this.webgl.dispose();
    this.webgl = null;
    webglInUse--;
  }

  private useWebgl = false;
  private parked = false;
  private parkTimer = 0;

  private loadWebgl(): void {
    if (this.webgl || webglInUse >= MAX_WEBGL) return;
    try {
      const gl = new WebglAddon();
      gl.onContextLoss(() => this.dropWebgl());
      this.term.loadAddon(gl);
      this.webgl = gl;
      webglInUse++;
    } catch {
      this.webgl = null; // no GPU: DOM renderer
    }
  }

  /**
   * Not on screen (another tab, minimized): after a while its GPU renderer is released (canvas
   * memory, a WebGL context) and comes back when it is shown again.
   */
  setParked(parked: boolean): void {
    this.parked = parked;
    clearTimeout(this.parkTimer);
    if (!parked) {
      clearTimeout(this.trimTimer);
      this.trimTimer = 0;
      if (this.trimmed) {
        this.trimmed = false;
        this.term.options.scrollback = this.settings.scrollback;
      }
    } else {
      // Not restarted while it stays off screen. The setting is read when the time comes.
      this.trimTimer ||= window.setTimeout(() => {
        if (!this.settings.trimHidden) return;
        this.trimmed = true;
        this.term.options.scrollback = Math.min(TermView.trimmedLines, this.settings.scrollback);
      }, TermView.trimAfter);
    }
    if (parked) {
      if (this.webgl) this.parkTimer = window.setTimeout(() => this.dropWebgl(), TermView.parkRelease);
    } else if (this.useWebgl && this.opened && !this.webgl) {
      this.loadWebgl();
      this.term.refresh(0, this.term.rows - 1);
    }
  }

  static parkRelease = 30_000;
  static trimAfter = 600_000;
  static readonly trimmedLines = 1000;
  private trimTimer = 0;
  private trimmed = false;

  /** E2E: whether the GPU renderer is in use. */
  get gpu(): boolean {
    return !!this.webgl;
  }

  dispose(): void {
    clearTimeout(this.reconnectTimer);
    this.resizeObserver.disconnect();
    clearTimeout(this.trimTimer);
    this.echo.dispose();
    clearTimeout(this.parkTimer);
    this.dropWebgl();
    this.term.dispose();
    this.frame.remove();
  }
}
