import type { App } from '../app';
import { h, icon } from '../dom';
import type { Profile } from '../types';

/** Looks like what you would type after `ssh`: user@host, host:port, an IP, a dotted name, or `ssh …`. */
export function looksLikeTarget(q: string): boolean {
  const t = q.trim();
  return /^ssh\s+\S/.test(t) || /^[^\s@]+@\[?[\w.:%-]+\]?(:\d+)?$/.test(t) || /^[\w.-]+:\d{1,5}$/.test(t) || /^\d{1,3}(\.\d{1,3}){3}$/.test(t) || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(t);
}

/** How many recently opened sessions are listed at the top. */
const RECENT = 6;

/**
 * Quick open (Ctrl+Shift+P, the ⚡ button, or "+" in the tab bar): type a few letters of a
 * session name, host or folder, Enter to open. Sessions of the current tab are listed first.
 * Typing user@host (or a pasted ssh command) offers to connect right away, without saving.
 * With nothing typed, the most recently opened sessions are listed first, under "Recent".
 */
export function openQuickOpen(app: App, onOpened?: (profileId: string) => void, near?: { after: import('../terminals').TermView }, onCancel?: () => void): void {
  document.querySelector('.quick-open')?.remove();
  const input = h('input', { class: 'input', placeholder: 'user@host, or the name of a saved session', 'aria-label': 'New SSH session', spellcheck: 'false', title: 'Shift+Enter opens a saved session on a new connection' });
  const list = h('div', { class: 'qo-list', role: 'listbox' });
  type Item = { kind: 'session'; s: Profile } | { kind: 'connect'; target: string };
  let items: Item[] = [];
  let index = 0;

  const folderPath = (id: string | null | undefined): string => {
    const f = app.doc.folders.find((x) => x.id === id);
    return f ? (f.parentId ? folderPath(f.parentId) + ' / ' : '') + f.name : '';
  };
  const space = app.settings.activeSpace;
  const score = (s: Profile, q: string): number => {
    const hay = `${s.name} ${s.host} ${s.username} ${folderPath(s.folderId)}`.toLowerCase();
    if (!q) return 1;
    if (s.name.toLowerCase().startsWith(q)) return 4;
    if (hay.includes(q)) return 3;
    // fuzzy: all letters in order
    let i = 0;
    for (const ch of hay) if (ch === q[i]) i++;
    return i === q.length ? 2 : 0;
  };

  const render = () => {
    const q = input.value.trim().toLowerCase();
    // Nothing typed yet: the sessions you opened last come first, under "Recent".
    const recent: Profile[] = q ? [] : app.doc.sessions
      .filter((s) => s.lastConnected)
      .sort((a, b) => Date.parse(b.lastConnected!) - Date.parse(a.lastConnected!))
      .slice(0, RECENT);
    const sessions: Item[] = [
      ...recent.map((s): Item => ({ kind: 'session', s })),
      ...app.doc.sessions
        .filter((s) => !recent.includes(s))
        .map((s) => ({ s, sc: score(s, q) + (space && s.spaceId === space ? 0.5 : 0) + (s.lastConnected ? 0.1 : 0) }))
        .filter((x) => x.sc >= 1)
        .sort((a, b) => b.sc - a.sc || a.s.name.localeCompare(b.s.name))
        .slice(0, 50)
        .map((x): Item => ({ kind: 'session', s: x.s })),
    ];
    // user@host, an IP or `ssh …` goes first; a plain word that is also a host name, after the sessions.
    const raw = input.value.trim();
    const connect: Item[] = looksLikeTarget(raw) ? [{ kind: 'connect', target: raw }] : [];
    const first = /@|^ssh\s|^\d{1,3}(\.\d{1,3}){3}/.test(raw) || sessions.length === 0;
    items = first ? [...connect, ...sessions] : [...sessions, ...connect];
    index = Math.min(index, Math.max(0, items.length - 1));
    const row = (it: Item, i: number) => h('div', {
      class: 'qo-item' + (it.kind === 'connect' ? ' connect' : '') + (i === index ? ' on' : ''),
      role: 'option',
      onMousedown: (e: MouseEvent) => {
        e.preventDefault();
        pick(i, e.shiftKey);
      },
    }, ...(it.kind === 'connect'
      ? [icon('bolt', 14), h('span', { class: 'qo-name' }, `Connect to ${it.target.replace(/^ssh\s+/, '')}`), h('span', { class: 'qo-sub' }, 'without saving a session'), h('span', { class: 'qo-folder' }, 'Enter')]
      : [icon('server', 14), h('span', { class: 'qo-name' }, it.s.name), h('span', { class: 'qo-sub' }, `${it.s.username ? it.s.username + '@' : ''}${it.s.host}${it.s.port !== 22 ? ':' + it.s.port : ''}`), h('span', { class: 'qo-folder' }, [app.doc.spaces.find((x) => x.id === it.s.spaceId)?.name, folderPath(it.s.folderId)].filter(Boolean).join(' · '))]));
    const rows: HTMLElement[] = items.map(row);
    if (recent.length) {
      rows.splice(0, 0, h('div', { class: 'qo-section' }, 'Recent'));
      if (items.length > recent.length) rows.splice(recent.length + 1, 0, h('div', { class: 'qo-section' }, 'All sessions'));
    }
    list.replaceChildren(...rows,
      h('div', { class: 'qo-item new', onMousedown: (e: MouseEvent) => {
        e.preventDefault();
        close();
        void app.newSession();
      } }, icon('plus', 14), h('span', { class: 'qo-name' }, 'Create a saved session…'), h('span', { class: 'qo-sub' }, 'name, folder, key, tunnels')));
  };
  let picked = false;
  const close = () => {
    overlay.remove();
    if (!picked) onCancel?.();
    app.active?.focus();
  };
  const pick = (i: number, fresh = false) => {
    const it = items[i];
    picked = !!it;
    close();
    if (!it) return;
    if (it.kind === 'connect') return void app.quickConnect(it.target, near?.after);
    if (near) app.setPlacement({ after: near.after });
    void app.open(it.s.id, fresh, true).then(() => onOpened?.(it.s.id));
  };

  input.addEventListener('input', () => {
    index = 0;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') index = Math.min(items.length - 1, index + 1);
    else if (e.key === 'ArrowUp') index = Math.max(0, index - 1);
    else if (e.key === 'Enter') return pick(index, e.shiftKey);
    else if (e.key === 'Escape') return close();
    else return;
    e.preventDefault();
    render();
  });
  const overlay = h('div', { class: 'quick-open', onMousedown: (e: MouseEvent) => e.target === overlay && close() },
    h('div', { class: 'qo-box', role: 'dialog', 'aria-label': 'New SSH session' },
      h('div', { class: 'qo-title' }, 'New SSH session'),
      input, list, h('div', { class: 'qo-hint' }, 'Enter connects · Esc closes')));
  document.body.append(overlay);
  render();
  input.focus();
}
