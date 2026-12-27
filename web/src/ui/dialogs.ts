import { h, icon } from '../dom';

export interface ModalButton {
  label: string;
  kind?: 'primary' | 'danger' | 'plain';
  /** Return false to keep the dialog open (e.g. validation failed). */
  onClick?: () => boolean | void | Promise<boolean | void>;
}

/** A modal dialog. Resolves with the index of the button that closed it (-1 for Esc). */
export function modal(title: string, body: Node, buttons: ModalButton[], opts: { wide?: boolean } = {}): Promise<number> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const close = (i: number) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      previousFocus?.focus();
      resolve(i);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close(-1);
      } else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) {
        const primary = buttons.findIndex((b) => b.kind === 'primary');
        if (primary >= 0) {
          e.preventDefault();
          e.stopPropagation();
          void click(primary);
        }
      }
    };
    const click = async (i: number) => {
      const keep = (await buttons[i].onClick?.()) === false;
      if (!keep) close(i);
    };
    const footer = h('div', { class: 'modal-footer' }, ...buttons.map((b, i) => h('button', { class: 'btn ' + (b.kind ?? 'plain'), onClick: () => void click(i) }, b.label)));
    const dialog = h('div', { class: 'modal' + (opts.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'modal-header' }, h('h2', {}, title)),
      h('div', { class: 'modal-body' }, body),
      footer);
    const overlay = h('div', { class: 'overlay', onMousedown: (e: MouseEvent) => e.target === overlay && close(-1) }, dialog);
    document.body.append(overlay);
    document.addEventListener('keydown', onKey, true);
    requestAnimationFrame(() => (dialog.querySelector('input:not([type=checkbox]),select,textarea') as HTMLElement | null ?? footer.lastElementChild as HTMLElement)?.focus());
  });
}

export async function confirmDialog(title: string, message: string, confirmLabel = 'OK', danger = false): Promise<boolean> {
  return (await modal(title, h('p', {}, message), [{ label: 'Cancel' }, { label: confirmLabel, kind: danger ? 'danger' : 'primary' }])) === 1;
}

export async function promptDialog(title: string, label: string, value = '', type = 'text'): Promise<string | null> {
  const input = h('input', { type, value, class: 'input', spellcheck: 'false' });
  const r = await modal(title, h('label', { class: 'field' }, h('span', {}, label), input), [{ label: 'Cancel' }, { label: 'OK', kind: 'primary' }]);
  return r === 1 ? input.value : null;
}

export async function hostKeyDialog(d: { host: string; port: number; algorithm: string; sha256: string; bits: number; status: string; previous?: string | null }): Promise<boolean> {
  const changed = d.status === 'Changed';
  const body = h('div', { class: 'hostkey' + (changed ? ' danger' : '') },
    changed
      ? h('p', { class: 'warn' }, 'WARNING: the host key of this server has CHANGED. This can mean the server was reinstalled, or that someone is intercepting the connection. Only continue if you know why it changed.')
      : h('p', {}, `First connection to ${d.host}:${d.port}. Check that the fingerprint matches the server before trusting it.`),
    h('dl', {},
      h('dt', {}, 'Host'), h('dd', {}, `${d.host}:${d.port}`),
      h('dt', {}, 'Key type'), h('dd', {}, `${d.algorithm} (${d.bits} bits)`),
      h('dt', {}, 'Fingerprint'), h('dd', { class: 'mono' }, 'SHA256:' + d.sha256),
      changed && d.previous ? h('dt', {}, 'Previously') : null,
      changed && d.previous ? h('dd', { class: 'mono' }, 'SHA256:' + d.previous) : null),
    h('p', { class: 'hint' }, 'On the server, `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` prints its fingerprint.'));
  const r = await modal(changed ? 'Host key changed' : 'Trust this server?', body, [
    { label: 'Cancel' },
    { label: changed ? 'Accept new key' : 'Trust and connect', kind: changed ? 'danger' : 'primary' },
  ]);
  return r === 1;
}

let osName: 'windows' | 'linux' | 'macos' = 'windows';
export const setOsName = (os: 'windows' | 'linux' | 'macos') => (osName = os);
const keystoreName = () => ({ windows: 'your Windows account', macos: 'your macOS Keychain', linux: 'your desktop keyring' })[osName];

export async function secretDialog(d: { session: string; prompt: string; offerSave: boolean }): Promise<{ value: string; save: boolean } | null> {
  const input = h('input', { type: 'password', class: 'input', autocomplete: 'off' });
  // Off by default: typing the password each time is the safer choice, and saving should be deliberate.
  const save = h('input', { type: 'checkbox', checked: false });
  const body = h('div', {},
    h('label', { class: 'field' }, h('span', {}, d.prompt), input),
    d.offerSave ? h('label', { class: 'check' }, save, h('span', {}, `Save it (encrypted for ${keystoreName()}) so I'm not asked next time`)) : null);
  const r = await modal(d.session, body, [{ label: 'Cancel' }, { label: 'Log in', kind: 'primary' }]);
  return r === 1 ? { value: input.value, save: d.offerSave && save.checked } : null;
}

// ---------------------------------------------------------------- toasts

let toastHost: HTMLElement | null = null;

export function toast(text: string, level: 'info' | 'error' | 'success' = 'info', ms = level === 'error' ? 6000 : 2500): void {
  toastHost ??= document.body.appendChild(h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  // One message at a time, in the corner: the newest replaces the last (an error stays until
  // something more important arrives: it is not replaced by plain information).
  const current = toastHost.lastElementChild;
  if (current?.classList.contains('error') && level !== 'error' && !current.classList.contains('out')) return void setTimeout(() => toast(text, level, ms), 600);
  toastHost.replaceChildren();
  const t = h('div', { class: 'toast ' + level, onClick: () => t.remove() }, text);
  toastHost.append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 300);
}

// ---------------------------------------------------------------- context menu

export interface MenuItem {
  label: string;
  action?: () => void;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
  separator?: boolean;
}

export function contextMenu(x: number, y: number, items: MenuItem[]): void {
  document.querySelector('.context-menu')?.remove();
  // The menu takes the keyboard focus while open; give it back afterwards (the terminal you
  // right-clicked keeps receiving keys) unless the chosen action moved it somewhere else.
  const prev = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const restoreFocus = () => requestAnimationFrame(() => {
    const now = document.activeElement;
    if ((!now || now === document.body || menu.contains(now)) && prev?.isConnected) prev.focus();
  });
  const menu = h('div', { class: 'context-menu', role: 'menu' },
    ...items.map((it) => it.separator
      ? h('div', { class: 'menu-sep' })
      : h('button', {
          class: 'menu-item' + (it.danger ? ' danger' : ''),
          role: 'menuitem',
          disabled: it.disabled,
          onClick: () => {
            close();
            it.action?.();
            restoreFocus();
          },
        }, h('span', {}, it.label), it.hint ? h('kbd', {}, it.hint) : null)));
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - r.width - 4) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - r.height - 4) + 'px';
  function close(): void {
    menu.remove();
    document.removeEventListener('mousedown', dismiss, true);
    document.removeEventListener('keydown', dismiss, true);
    window.removeEventListener('blur', dismiss);
  }
  function dismiss(e: Event): void {
    if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
    if (e.type === 'mousedown' && menu.contains(e.target as Node)) return;
    close();
    if (e.type !== 'blur') restoreFocus();
  }
  setTimeout(() => {
    document.addEventListener('mousedown', dismiss, true);
    document.addEventListener('keydown', dismiss, true);
    window.addEventListener('blur', dismiss);
  });
  (menu.querySelector('button:not([disabled])') as HTMLElement | null)?.focus();
}

export { icon };

/** Several lines about to be pasted where each one would run at once. Enter cancels: the paste must be deliberate. */
export async function riskyPasteDialog(text: string, terminals: number): Promise<boolean> {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  const body = h('div', {},
    h('p', {}, `${lines.length === 1 ? 'This text ends with Enter, so it runs' : `These ${lines.length} lines run one after another`} as soon as you paste${terminals > 1 ? `, on ${terminals} terminals` : ''}:`),
    h('pre', { class: 'paste-preview' }, lines.slice(0, 50).join('\n') + (lines.length > 50 ? `\n… ${lines.length - 50} more` : '')));
  return (await modal('Paste and run?', body, [{ label: 'Paste and run', kind: 'danger' }, { label: 'Cancel', kind: 'primary' }])) === 0;
}

/** Before uploading node_modules, .git and the like: leave them out (the usual choice), send all, or stop. */
export async function heavyUploadDialog(d: { folders: { name: string; files: number; bytes: number; partial: boolean }[] }): Promise<'skip' | 'all' | null> {
  const size = (b: number) => (b >= 1 << 30 ? (b / (1 << 30)).toFixed(1) + ' GB' : b >= 1 << 20 ? Math.round(b / (1 << 20)) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  const body = h('div', {},
    h('p', {}, 'This upload contains folders that are usually rebuilt on the server, not copied:'),
    h('ul', { class: 'heavy-list' }, ...d.folders.map((f) => h('li', {}, h('b', {}, f.name), ` — ${f.partial ? 'at least ' : ''}${f.files.toLocaleString()} files, ${size(f.bytes)}`))),
    h('p', { class: 'muted' }, 'Leaving them out makes the upload much faster.'));
  const r = await modal('Leave out big folders?', body, [{ label: 'Cancel' }, { label: 'Upload everything' }, { label: 'Leave them out', kind: 'primary' }]);
  return r === 2 ? 'skip' : r === 1 ? 'all' : null;
}
