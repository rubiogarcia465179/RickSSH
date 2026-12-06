import type { App } from '../app';
import { h, icon } from '../dom';
import type { Profile } from '../types';

/**
 * Quick open (Ctrl+Shift+P, or "+" on a pane / the tab bar): type a few letters of a session
 * name, host or folder, Enter to open. Sessions of the current tab are listed first.
 */
export function openQuickOpen(app: App, onOpened?: (profileId: string) => void, near?: { after: import('../terminals').TermView }, onCancel?: () => void): void {
  document.querySelector('.quick-open')?.remove();
  const input = h('input', { class: 'input', placeholder: 'Open a session: type a name, host or folder…', spellcheck: 'false' });
  const list = h('div', { class: 'qo-list', role: 'listbox' });
  let items: Profile[] = [];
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
    items = app.doc.sessions
      .map((s) => ({ s, sc: score(s, q) + (space && s.spaceId === space ? 0.5 : 0) + (s.lastConnected ? 0.1 : 0) }))
      .filter((x) => x.sc >= 1)
      .sort((a, b) => b.sc - a.sc || a.s.name.localeCompare(b.s.name))
      .slice(0, 50)
      .map((x) => x.s);
    index = Math.min(index, Math.max(0, items.length - 1));
    list.replaceChildren(...items.map((s, i) => h('div', {
      class: 'qo-item' + (i === index ? ' on' : ''),
      role: 'option',
      onMousedown: (e: MouseEvent) => {
        e.preventDefault();
        pick(i, e.shiftKey);
      },
    }, icon('server', 14), h('span', { class: 'qo-name' }, s.name), h('span', { class: 'qo-sub' }, `${s.username ? s.username + '@' : ''}${s.host}${s.port !== 22 ? ':' + s.port : ''}`), h('span', { class: 'qo-folder' }, [app.doc.spaces.find((x) => x.id === s.spaceId)?.name, folderPath(s.folderId)].filter(Boolean).join(' · ')))),
      h('div', { class: 'qo-item new', onMousedown: (e: MouseEvent) => {
        e.preventDefault();
        close();
        void app.newSession();
      } }, icon('plus', 14), h('span', { class: 'qo-name' }, 'New session…')));
  };
  let picked = false;
  const close = () => {
    overlay.remove();
    if (!picked) onCancel?.();
    app.active?.focus();
  };
  const pick = (i: number, fresh = false) => {
    const s = items[i];
    picked = !!s;
    close();
    if (!s) return;
    if (near) app.setPlacement({ after: near.after });
    void app.open(s.id, fresh, true).then(() => onOpened?.(s.id));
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
    h('div', { class: 'qo-box' }, input, list, h('div', { class: 'qo-hint' }, 'Enter open · Shift+Enter open on a new connection · Esc close')));
  document.body.append(overlay);
  render();
  input.focus();
}
