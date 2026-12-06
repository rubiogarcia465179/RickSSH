import type { App } from '../app';
import { rpc } from '../bridge';
import { append, clear, h, icon, iconButton } from '../dom';
import type { Folder, Profile, Space } from '../types';
import { confirmDialog, contextMenu, promptDialog, toast, type MenuItem } from './dialogs';
import { exportSessions, importSessions, openSettingsDialog } from './settingsDialog';

const DRAG_MIME = 'application/x-rickssh';

type Item = { type: 'session' | 'folder'; id: string };
const keyOf = (i: Item) => (i.type === 'session' ? 's:' : 'f:') + i.id;

/**
 * The session manager. Session tabs (Work, Home, Local, VPN, ...) on top; below, the selected
 * tab's folder tree. Works like File Explorer: create folders and subfolders, select with
 * Ctrl/Shift, drag sessions and folders into folders, onto another tab, or to empty space.
 */
export class Sidebar {
  readonly el: HTMLElement;
  private readonly spacesEl = h('div', { class: 'spaces', role: 'tablist', 'aria-label': 'Session tabs' });
  private readonly tree = h('div', { class: 'tree', role: 'tree', tabindex: '-1' });
  /** Shown when several rows are selected: classify them into a tab, connect, or clear. */
  private readonly selBar = h('div', { class: 'sel-bar', hidden: true });
  private readonly search: HTMLInputElement;
  private filter = '';
  private readonly selected = new Set<string>();
  private order: Item[] = [];
  private anchor = -1;

  constructor(private readonly app: App) {
    this.search = h('input', {
      class: 'input search',
      placeholder: 'Search sessions',
      spellcheck: 'false',
      onInput: () => {
        this.filter = this.search.value.trim().toLowerCase();
        this.render();
      },
      onKeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          const first = this.tree.querySelector('.row.session') as HTMLElement | null;
          if (first) void app.open(first.dataset.id!);
        }
        if (e.key === 'Escape') {
          this.search.value = '';
          this.filter = '';
          this.render();
        }
      },
    });
    this.el = h('aside', { class: 'sidebar' },
      h('div', { class: 'sidebar-header' },
        // The name is in the window's title bar already; here only the actions.
        h('span', { class: 'spacer' }),
        iconButton('bolt', `Quick connect: type user@host (${app.settings.shortcuts.quickOpen})`, () => app.quickOpen(null)),
        iconButton('plus', 'New session', () => void app.newSession()),
        iconButton('folderPlus', 'New folder', () => void this.newFolder(null)),
        iconButton('import', 'Import / export', (e) => this.importMenu(e)),
        this.sortButton),
      this.spacesEl,
      h('div', { class: 'sidebar-search' }, icon('search', 14), this.search),
      this.tree,
      this.selBar,
      h('div', { class: 'sidebar-footer' },
        h('button', { class: 'btn plain small', onClick: () => void openSettingsDialog(app) }, icon('gear', 14), 'Settings')));

    // Empty space = top level of the current tab.
    this.tree.addEventListener('dragover', (e) => this.allowDrop(e, this.tree));
    this.tree.addEventListener('dragleave', (e) => !this.tree.contains(e.relatedTarget as Node) && this.tree.classList.remove('drop-into'));
    this.tree.addEventListener('drop', (e) => void this.dropOnFolder(e, null));
    this.tree.addEventListener('mousedown', (e) => {
      if (e.target === this.tree) {
        this.selected.clear();
        this.render();
      }
    });
    this.tree.addEventListener('keydown', (e) => {
      if (e.key === 'Delete' && this.selected.size) void this.deleteSelected();
      if (e.key === 'Escape' && this.selected.size) {
        this.selected.clear();
        this.renderTree();
      }
      if (e.key === 'a' && e.ctrlKey) {
        e.preventDefault();
        this.order.forEach((i) => this.selected.add(keyOf(i)));
        this.render();
      }
    });
    this.render();
  }

  focusSearch(): void {
    this.search.focus();
    this.search.select();
  }

  private get space(): string | null {
    return this.app.settings.activeSpace;
  }

  render(): void {
    this.renderSpaces();
    this.renderTree();
  }

  // ---------------------------------------------------------------- tabs

  private renderSpaces(): void {
    clear(this.spacesEl);
    const tab = (space: Space | null) => {
      const id = space?.id ?? null;
      const open = this.app.views.filter((v) => id === null || v.profile.spaceId === id).length;
      const count = this.app.doc.sessions.filter((s) => id === null || s.spaceId === id).length;
      const el = h('button', {
        class: 'space' + (this.space === id ? ' on' : ''),
        role: 'tab',
        'aria-selected': String(this.space === id),
        title: `${space?.name ?? 'All sessions'}: ${count} session(s), ${open} open` + (space ? '' : '\nTo classify: select sessions (Ctrl/Shift+click), then right-click › Move to a tab'),
        onClick: () => this.app.setSpace(id),
        onContextmenu: (e: MouseEvent) => {
          e.preventDefault();
          if (space) this.spaceMenu(e, space);
        },
      }, h('span', {}, space?.name ?? 'All'), open && id !== null && this.space !== id ? h('span', { class: 'space-open', title: `${open} terminal(s) open in this tab` }, String(open)) : null);
      el.addEventListener('dragover', (e) => this.allowDrop(e, el));
      el.addEventListener('dragleave', () => el.classList.remove('drop-into'));
      el.addEventListener('drop', (e) => void this.dropOnSpace(e, id));
      return el;
    };
    this.spacesEl.append(tab(null), ...this.app.doc.spaces.map(tab), iconButton('plus', 'New session tab', () => void this.newSpace(), 'space-add'));
  }

  private spaceMenu(e: MouseEvent, s: Space): void {
    const i = this.app.doc.spaces.findIndex((x) => x.id === s.id);
    contextMenu(e.clientX, e.clientY, [
      { label: 'New session in this tab', action: () => {
        this.app.setSpace(s.id);
        void this.app.newSession();
      } },
      { label: 'Open all side by side', action: () => void this.app.openSpace(s.id) },
      { separator: true, label: '' },
      { label: 'Rename tab...', action: async () => {
        const name = await promptDialog('Rename tab', 'Tab name', s.name);
        if (name?.trim()) await rpc('spaces.rename', { id: s.id, name });
      } },
      { label: 'Move left', disabled: i === 0, action: () => void rpc('spaces.move', { id: s.id, index: i - 1 }) },
      { label: 'Move right', disabled: i === this.app.doc.spaces.length - 1, action: () => void rpc('spaces.move', { id: s.id, index: i + 1 }) },
      { separator: true, label: '' },
      { label: 'Delete tab...', danger: true, action: async () => {
        if (await confirmDialog('Delete tab', `Delete the tab "${s.name}"? Its folders and sessions are kept and stay visible under "All".`, 'Delete tab', true)) {
          if (this.space === s.id) this.app.setSpace(null);
          await rpc('spaces.delete', { id: s.id });
        }
      } },
    ]);
  }

  private async newSpace(): Promise<void> {
    const name = await promptDialog('New session tab', 'Tab name (e.g. Work, Home, Customer X)');
    if (!name?.trim()) return;
    const s = await rpc<Space>('spaces.add', { name });
    this.app.setSpace(s.id);
  }

  // ---------------------------------------------------------------- tree

  private renderTree(): void {
    clear(this.tree);
    this.order = [];
    const { folders, sessions } = this.app.doc;
    const space = this.space;
    const alpha = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    const manual = this.app.settings.sidebarSort === 'manual';
    const byName = (a: { name: string; sortOrder?: number }, b: { name: string; sortOrder?: number }) =>
      manual ? (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || alpha(a, b) : alpha(a, b);
    this.sortButton.classList.toggle('on', manual);
    this.sortButton.title = manual ? 'My own order: drag sessions and folders to arrange them (click to change)' : 'Sorted A–Z (click to change)';
    const inSpace = (x: { spaceId?: string | null }) => space === null || x.spaceId === space;
    const matches = (s: Profile) => inSpace(s) && (!this.filter || `${s.name} ${s.host} ${s.username}`.toLowerCase().includes(this.filter));
    const hasMatch = (folderId: string): boolean =>
      sessions.some((s) => s.folderId === folderId && matches(s)) || folders.some((f) => f.parentId === folderId && hasMatch(f.id));

    // Owner (2026-12-06): the list reads like the old Sessions panel. Every folder is a group heading with its
    // full path ("PRODUCTION / DATABASES"), sessions sit under it without indentation, and sessions outside any
    // folder are grouped by tab in "All" (HOME, WORK…) or under "Top level". A–Z sorts the groups by heading;
    // "my own order" keeps the folders in the order you dragged them.
    const spaceName = (id: string | null | undefined) => (space === null && id ? this.app.doc.spaces.find((x) => x.id === id)?.name ?? '' : '');
    type Block = { key: string; items: Item[]; rows: HTMLElement[] };
    const blocks: Block[] = [];
    const walk = (parentId: string | null, prefix: string) => {
      for (const f of folders.filter((x) => (x.parentId ?? null) === parentId && inSpace(x)).sort(byName)) {
        if (this.filter && !hasMatch(f.id)) continue;
        const groupSpace = spaceName(f.spaceId);
        const block: Block = { key: [groupSpace, prefix + f.name].filter(Boolean).join(' · '), items: [{ type: 'folder', id: f.id }], rows: [] };
        block.rows.push(this.folderRow(f, (groupSpace ? groupSpace + ' · ' : '') + prefix));
        const open = f.expanded || !!this.filter;
        if (open) for (const s of sessions.filter((x) => x.folderId === f.id && matches(x)).sort(byName)) {
          block.items.push({ type: 'session', id: s.id });
          block.rows.push(this.sessionRow(s, groupSpace));
        }
        blocks.push(block);
        if (open) walk(f.id, prefix + f.name + ' / ');
      }
    };
    walk(null, '');
    const topLevel = new Map<string, Profile[]>();
    for (const s of sessions.filter((x) => !x.folderId && matches(x)).sort(byName)) {
      const k = spaceName(s.spaceId);
      (topLevel.get(k) ?? topLevel.set(k, []).get(k)!).push(s);
    }
    const headed = blocks.length > 0 || topLevel.size > 1 || [...topLevel.keys()].some(Boolean);
    const topBlocks: Block[] = [...topLevel].map(([k, list]) => ({
      key: k || 'Top level',
      items: list.map((s) => ({ type: 'session', id: s.id }) as Item),
      rows: [...(headed ? [h('div', { class: 'tree-group', role: 'presentation' }, k || 'Top level')] : []), ...list.map((s) => this.sessionRow(s, k))],
    }));
    const all = manual ? [...blocks, ...topBlocks.sort((a, b) => a.key.localeCompare(b.key))]
      : [...blocks, ...topBlocks].sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: 'base' }));
    for (const b of all) {
      this.order.push(...b.items);
      this.tree.append(...b.rows);
    }
    // Rows that left the view (other tab, search) are no longer selected.
    const visible = new Set(this.order.map(keyOf));
    for (const k of [...this.selected]) if (!visible.has(k)) this.selected.delete(k);
    this.renderSelBar();

    if (this.order.length === 0) {
      const name = this.app.doc.spaces.find((s) => s.id === space)?.name;
      this.tree.append(h('div', { class: 'tree-empty' },
        h('p', {}, this.filter ? 'No matching sessions.' : name ? `No sessions in "${name}" yet. Create one, or drag sessions onto this tab.` : 'No saved sessions yet.'),
        // First launch: the big card in the middle has the buttons; they are not repeated here.
        this.filter || (!name && this.app.views.length === 0) ? null : h('button', { class: 'btn primary small', onClick: () => void this.app.newSession() }, 'New session')));
    }
  }

  /** A folder is a group heading; <paramref name="path"/> is what comes before its name ("Work · Production / "). */
  private folderRow(f: Folder, path: string): HTMLElement {
    const item: Item = { type: 'folder', id: f.id };
    const count = this.app.doc.sessions.filter((s) => s.folderId === f.id).length;
    const toggle = () => void rpc('folders.expand', { id: f.id, expanded: !f.expanded });
    const row = h('div', {
      class: 'row folder group-head' + (this.selected.has(keyOf(item)) ? ' selected' : ''),
      role: 'treeitem',
      'aria-expanded': String(f.expanded),
      'aria-selected': String(this.selected.has(keyOf(item))),
      tabindex: '0',
      draggable: 'true',
      onClick: (e: MouseEvent) => {
        if (!this.select(item, e)) toggle();
      },
      onKeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') toggle();
        if (e.key === 'ArrowRight' && !f.expanded) toggle();
        if (e.key === 'ArrowLeft' && f.expanded) toggle();
        if (e.key === 'F2') void this.renameFolder(f);
      },
      onContextmenu: (e: MouseEvent) => {
        e.preventDefault();
        contextMenu(e.clientX, e.clientY, [
          { label: 'Open all side by side', disabled: count === 0 && !this.app.doc.folders.some((x) => x.parentId === f.id), action: () => void this.app.openFolder(f.id) },
          { separator: true, label: '' },
          { label: 'New session here', action: () => void this.app.newSession(f.id) },
          { label: 'New subfolder', action: () => void this.newFolder(f.id) },
          { label: 'Rename...', hint: 'F2', action: () => void this.renameFolder(f) },
          { label: 'Move to top level', disabled: !f.parentId, action: () => void rpc('folders.move', { id: f.id, parentId: null }) },
          ...this.tabItems([item]),
          { separator: true, label: '' },
          { label: 'Delete folder...', danger: true, action: () => void this.deleteFolder(f) },
        ]);
      },
    },
      h('span', { class: 'chevron', onClick: (e: MouseEvent) => {
        e.stopPropagation();
        toggle();
      } }, icon(f.expanded ? 'chevronDown' : 'chevronRight', 12)),
      path ? h('span', { class: 'row-path' }, path) : null,
      h('span', { class: 'row-name' }, f.name),
      count ? h('span', { class: 'row-count' }, String(count)) : null);
    this.makeDraggable(row, item);
    this.acceptDrops(row, item, f.parentId ?? null, f.spaceId ?? null);
    return row;
  }

  /** <paramref name="groupSpace"/>: the tab its heading names, so the row only tags a different one. */
  private sessionRow(s: Profile, groupSpace: string): HTMLElement {
    const item: Item = { type: 'session', id: s.id };
    const live = this.app.views.filter((v) => v.profile.id === s.id);
    const state = live.some((v) => v.state === 'open') ? 'open' : live.length ? 'connecting' : '';
    const ownSpace = this.space === null && s.spaceId ? this.app.doc.spaces.find((x) => x.id === s.spaceId)?.name : null;
    const spaceName = ownSpace && ownSpace !== groupSpace ? ownSpace : null;
    const row = h('div', {
      class: `row session ${state}` + (this.selected.has(keyOf(item)) ? ' selected' : ''),
      role: 'treeitem',
      'aria-selected': String(this.selected.has(keyOf(item))),
      tabindex: '0',
      draggable: 'true',
      'data-id': s.id,
      title: `${s.username ? s.username + '@' : ''}${s.host}:${s.port}${ownSpace ? `  [${ownSpace}]` : ''}${s.notes ? '\n' + s.notes : ''}${s.hasSavedPassword || s.hasVaultKey || s.privateKeyPath ? '\nCredentials saved: connects without prompting' : ''}\nDouble-click to connect`,
      onClick: (e: MouseEvent) => this.select(item, e),
      onDblclick: () => void this.app.open(s.id),
      onKeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') void this.app.open(s.id);
        if (e.key === 'F2') void this.rename(s);
      },
      onContextmenu: (e: MouseEvent) => {
        e.preventDefault();
        if (!this.selected.has(keyOf(item))) this.select(item, new MouseEvent('click'));
        const items = this.selectedItems();
        const many = items.length > 1;
        contextMenu(e.clientX, e.clientY, many ? [
          { label: `Connect ${items.filter((i) => i.type === 'session').length} sessions`, action: () => void this.openSelected() },
          ...this.tabItems(items),
          { separator: true, label: '' },
          { label: 'Delete selected...', danger: true, action: () => void this.deleteSelected() },
        ] : [
          { label: 'Connect', hint: 'Enter', action: () => void this.app.open(s.id) },
          { label: 'Connect on a new connection', action: () => void this.app.open(s.id, true) },
          { separator: true, label: '' },
          { label: 'Edit...', action: () => void this.app.editSession(s.id) },
          { label: 'Rename...', hint: 'F2', action: () => void this.rename(s) },
          { label: 'Duplicate', action: () => void rpc('profiles.duplicate', { id: s.id }) },
          { label: 'Copy address', action: () => void rpc('clip.writeText', { text: `${s.username ? s.username + '@' : ''}${s.host}` }) },
          { label: 'Forget host key', action: () => void rpc('knownhosts.forget', { host: s.host, port: s.port }).then(() => toast('Host key forgotten; you will be asked to verify it on the next connection.')) },
          ...this.tabItems([item]),
          { separator: true, label: '' },
          { label: 'Delete...', hint: 'Del', danger: true, action: () => void this.deleteSelected() },
        ]);
      },
    },
      h('span', { class: 'live-dot' }),
      icon('server', 14),
      h('span', { class: 'row-name' }, s.name),
      spaceName ? h('span', { class: 'row-space' }, spaceName) : null,
      h('span', { class: 'row-sub' }, `${s.username ? s.username + '@' : ''}${s.host}`),
      h('button', {
        class: 'row-action',
        tabindex: '-1',
        title: live.length ? 'Show this session' : 'Connect',
        onClick: (e: MouseEvent) => {
          e.stopPropagation();
          void this.app.focusOrOpen(s.id);
        },
        onDblclick: (e: MouseEvent) => e.stopPropagation(),
      }, state === 'open' ? (live.length > 1 ? `${live.length} open` : 'open') : state === 'connecting' ? 'connecting' : 'connect'));
    this.makeDraggable(row, item);
    this.acceptDrops(row, item, s.folderId ?? null, s.spaceId ?? null);
    return row;
  }

  // ---------------------------------------------------------------- selection (Explorer-style)

  /** Returns true when the click only changed the selection (Ctrl/Shift), so it should not also act. */
  private select(item: Item, e: MouseEvent): boolean {
    const idx = this.order.findIndex((i) => keyOf(i) === keyOf(item));
    if (e.shiftKey && this.anchor >= 0) {
      if (!e.ctrlKey) this.selected.clear();
      const [a, b] = [Math.min(idx, this.anchor), Math.max(idx, this.anchor)];
      for (let k = a; k <= b; k++) this.selected.add(keyOf(this.order[k]));
    } else if (e.ctrlKey) {
      if (this.selected.has(keyOf(item))) this.selected.delete(keyOf(item));
      else this.selected.add(keyOf(item));
      this.anchor = idx;
    } else {
      this.selected.clear();
      this.selected.add(keyOf(item));
      this.anchor = idx;
    }
    this.renderTree();
    (this.tree.querySelector(`.row[data-id="${item.id}"]`) as HTMLElement | null)?.focus();
    return e.shiftKey || e.ctrlKey;
  }

  private selectedItems(): Item[] {
    return this.order.filter((i) => this.selected.has(keyOf(i)));
  }

  private async openSelected(): Promise<void> {
    const ids = this.selectedItems().filter((i) => i.type === 'session').map((i) => i.id);
    if (ids.length > 1) this.app.setViewMode('split');
    await Promise.all(ids.map((id) => this.app.open(id)));
  }

  private async deleteSelected(): Promise<void> {
    const items = this.selectedItems();
    const sessions = items.filter((i) => i.type === 'session');
    const folders = items.filter((i) => i.type === 'folder');
    if (items.length === 0) return;
    const what = [sessions.length ? `${sessions.length} session(s)` : '', folders.length ? `${folders.length} folder(s) with everything inside` : ''].filter(Boolean).join(' and ');
    if (!(await confirmDialog('Delete', `Delete ${what}, including saved passwords and keys?`, 'Delete', true))) return;
    for (const s of sessions) await rpc('profiles.delete', { id: s.id });
    for (const f of folders) await rpc('folders.delete', { id: f.id }).catch(() => {});
    this.selected.clear();
  }

  // ---------------------------------------------------------------- classify into tabs

  /** Tab a session or folder is in (null = in no tab, only under "All"). */
  private spaceOf(i: Item): string | null {
    const x = i.type === 'session' ? this.app.doc.sessions.find((s) => s.id === i.id) : this.app.doc.folders.find((f) => f.id === i.id);
    return x?.spaceId ?? null;
  }

  /** Menu entries that put the items in a tab: one per tab, a new tab, or out of their tab. */
  private tabItems(items: Item[]): MenuItem[] {
    const spaces = items.map((i) => this.spaceOf(i));
    const allIn = (id: string | null) => spaces.every((x) => x === id);
    return [
      { separator: true, label: '' },
      ...this.app.doc.spaces.map((sp) => ({
        label: allIn(sp.id) ? `✓ In "${sp.name}"` : `Move to "${sp.name}"`,
        disabled: allIn(sp.id),
        action: () => void this.assign(items, sp.id),
      })),
      { label: 'Move to a new tab...', action: () => void this.assignToNewTab(items) },
      ...(spaces.some((x) => x !== null) ? [{ label: 'Take out of its tab (only under All)', action: () => void this.assign(items, null) }] : []),
    ];
  }

  private async assign(items: Item[], spaceId: string | null): Promise<void> {
    try {
      await rpc('spaces.assign', { items, spaceId });
    } catch (err) {
      toast((err as Error).message, 'error');
      return;
    }
    // Under "All" the rows stay visible (with a tab badge); inside a tab they move out of sight.
    if (this.space !== null && spaceId !== this.space) this.selected.clear();
    const name = this.app.doc.spaces.find((s) => s.id === spaceId)?.name;
    const what = items.length === 1 ? (items[0].type === 'folder' ? 'Folder' : 'Session') : `${items.length} items`;
    toast(name ? `${what} moved to "${name}".` : `${what} taken out of its tab (still under All).`, 'success');
  }

  private async assignToNewTab(items: Item[]): Promise<void> {
    const name = await promptDialog('New session tab', 'Tab name (e.g. Work, Home, Customer X)');
    if (!name?.trim()) return;
    const sp = await rpc<Space>('spaces.add', { name });
    await this.assign(items, sp.id);
  }

  private renderSelBar(): void {
    const items = this.selectedItems();
    clear(this.selBar);
    this.selBar.hidden = items.length < 2;
    if (this.selBar.hidden) return;
    const sessions = items.filter((i) => i.type === 'session').length;
    const moveBtn = h('button', { class: 'btn primary small', title: 'Put the selected sessions in a tab (Work, Home...)', onClick: () => {
      const r = moveBtn.getBoundingClientRect();
      contextMenu(r.left, r.top, this.tabItems(items).slice(1));
      // Open upwards: the bar sits at the bottom of the sidebar.
      const m = document.querySelector('.context-menu') as HTMLElement | null;
      if (m) m.style.top = Math.max(4, r.top - m.offsetHeight - 4) + 'px';
    } }, icon('folder', 13), 'Move to tab');
    append(this.selBar,
      h('span', { class: 'sel-count' }, `${items.length} selected`),
      iconButton('close', 'Clear selection (Esc)', () => {
        this.selected.clear();
        this.renderTree();
      }),
      h('div', { class: 'sel-actions' },
        moveBtn,
        sessions ? h('button', { class: 'btn plain small', title: 'Connect the selected sessions', onClick: () => void this.openSelected() }, 'Connect') : null));
  }

  // ---------------------------------------------------------------- drag and drop

  private makeDraggable(row: HTMLElement, item: Item): void {
    row.addEventListener('dragstart', (e) => {
      // Dragging a selected row drags the whole selection, like File Explorer.
      const items = this.selected.has(keyOf(item)) ? this.selectedItems() : [item];
      e.dataTransfer!.setData(DRAG_MIME, JSON.stringify(items));
      e.dataTransfer!.effectAllowed = 'move';
      const label = items.length > 1 ? `${items.length} items` : row.querySelector('.row-name')?.textContent ?? '';
      const ghost = h('div', { class: 'drag-ghost' }, label);
      document.body.append(ghost);
      e.dataTransfer!.setDragImage(ghost, 10, 10);
      setTimeout(() => ghost.remove());
      e.stopPropagation();
    });
  }

  // ---------------------------------------------------------------- ordering

  private readonly sortButton = iconButton('sortAz', 'Sort order', (e) => this.sortMenu(e));

  private sortMenu(e: MouseEvent): void {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const manual = this.app.settings.sidebarSort === 'manual';
    contextMenu(r.left, r.bottom + 4, [
      { label: (manual ? '   ' : '✓ ') + 'Sort A–Z', action: () => this.setSort('alpha') },
      { label: (manual ? '✓ ' : '   ') + 'My own order (drag and drop)', action: () => void this.setSort('manual') },
      { separator: true, label: '' },
      { label: 'Reset my order to A–Z', disabled: !manual, action: () => void rpc('profiles.sortAlpha').then(() => toast('Order reset to A–Z.')) },
    ]);
  }

  private async setSort(mode: 'alpha' | 'manual'): Promise<void> {
    if (mode === 'manual') {
      // First time: start from the alphabetical order you were looking at, so nothing jumps.
      const { sessions, folders } = this.app.doc;
      if ([...sessions, ...folders].every((x) => !x.sortOrder)) await rpc('profiles.sortAlpha');
      toast('My own order: drag sessions and folders up or down to arrange them.', 'info', 4000);
    }
    this.app.settings.sidebarSort = mode;
    this.app.saveSettingsSoon();
    this.render();
  }

  /** Children of a container, in the order shown (folders first). Top level = one tab's items. */
  private siblings(parentId: string | null, spaceId: string | null): string[] {
    const { sessions, folders } = this.app.doc;
    const here = (x: { spaceId?: string | null }, p: string | null | undefined) => (p ?? null) === parentId && (parentId !== null || (x.spaceId ?? null) === spaceId);
    const order = (a: { name: string; sortOrder?: number }, b: { name: string; sortOrder?: number }) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name, undefined, { numeric: true });
    return [
      ...folders.filter((f) => here(f, f.parentId)).sort(order).map((f) => 'f:' + f.id),
      ...sessions.filter((s) => here(s, s.folderId)).sort(order).map((s) => 's:' + s.id),
    ];
  }

  /**
   * Drop targets on rows. A–Z mode: drop on a folder = into it; on a session = into its folder.
   * My own order: the top/bottom edge of a row = before/after it; the middle of a folder = into it.
   */
  private acceptDrops(row: HTMLElement, item: Item, parentId: string | null, spaceId: string | null): void {
    const zone = (e: DragEvent): 'before' | 'after' | 'into' => {
      const y = (e.clientY - row.getBoundingClientRect().top) / row.offsetHeight;
      if (this.app.settings.sidebarSort !== 'manual') return 'into';
      if (item.type === 'folder') return y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'into';
      return y < 0.5 ? 'before' : 'after';
    };
    const clearMarks = () => row.classList.remove('drop-into', 'drop-before', 'drop-after');
    row.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes(DRAG_MIME)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      clearMarks();
      row.classList.add('drop-' + zone(e));
    });
    row.addEventListener('dragleave', clearMarks);
    row.addEventListener('drop', (e) => {
      const z = zone(e);
      clearMarks();
      if (z === 'into') {
        void this.dropOnFolder(e, item.type === 'folder' ? item.id : parentId);
        return;
      }
      const items = this.read(e);
      if (!items || items.some((i) => keyOf(i) === keyOf(item))) return;
      const moving = items.map(keyOf);
      const keys = this.siblings(parentId, spaceId).filter((k) => !moving.includes(k));
      keys.splice(keys.indexOf(keyOf(item)) + (z === 'after' ? 1 : 0), 0, ...moving);
      rpc('profiles.arrange', { parentId, spaceId: parentId ? null : spaceId, keys }).catch((err) => toast((err as Error).message, 'error'));
    });
  }

  private allowDrop(e: DragEvent, target: HTMLElement): void {
    if (!e.dataTransfer?.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    target.classList.add('drop-into');
  }

  private read(e: DragEvent): Item[] | null {
    const raw = e.dataTransfer?.getData(DRAG_MIME);
    (e.currentTarget as HTMLElement).classList.remove('drop-into');
    if (!raw) return null;
    e.preventDefault();
    e.stopPropagation();
    return JSON.parse(raw) as Item[];
  }

  private async dropOnFolder(e: DragEvent, folderId: string | null): Promise<void> {
    const items = this.read(e);
    if (!items) return;
    try {
      // Dropping on empty space inside a tab = top level of that tab.
      if (folderId === null && this.space !== null) await rpc('spaces.assign', { items, spaceId: this.space });
      for (const i of items) {
        if (i.type === 'session') await rpc('profiles.move', { id: i.id, folderId });
        else if (i.id !== folderId) await rpc('folders.move', { id: i.id, parentId: folderId });
      }
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  private async dropOnSpace(e: DragEvent, spaceId: string | null): Promise<void> {
    const items = this.read(e);
    if (!items) return;
    await this.assign(items, spaceId);
  }

  // ---------------------------------------------------------------- commands

  private async newFolder(parentId: string | null): Promise<void> {
    const name = await promptDialog('New folder', 'Folder name (e.g. Production, Linux Servers)');
    if (name?.trim()) await rpc('folders.add', { name, parentId, spaceId: this.space });
  }

  private async renameFolder(f: Folder): Promise<void> {
    const name = await promptDialog('Rename folder', 'Folder name', f.name);
    if (name?.trim()) await rpc('folders.rename', { id: f.id, name });
  }

  private async deleteFolder(f: Folder): Promise<void> {
    if (await confirmDialog('Delete folder', `Delete "${f.name}", its subfolders and all sessions inside (with their saved passwords and keys)?`, 'Delete', true)) {
      await rpc('folders.delete', { id: f.id });
    }
  }

  private async rename(s: Profile): Promise<void> {
    const name = await promptDialog('Rename session', 'Session name', s.name);
    if (name?.trim()) await rpc('profiles.rename', { id: s.id, name });
  }

  private async importSshConfig(): Promise<void> {
    const n = await rpc<number>('profiles.importSshConfig');
    toast(n ? `Imported ${n} host(s) from ~/.ssh/config.` : 'No hosts found in ~/.ssh/config.');
  }

  async importMobaXterm(): Promise<void> {
    toast(await importMobaXterm());
  }

  private importMenu(e: MouseEvent): void {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    contextMenu(r.left, r.bottom + 4, [
      { label: 'Import sessions from MobaXterm', action: () => void this.importMobaXterm() },
      { label: 'Import hosts from ~/.ssh/config', action: () => void this.importSshConfig() },
      { label: 'Import a RickSSH export file...', action: () => void importSessions() },
      { label: 'Export sessions...', action: () => void exportSessions() },
    ]);
  }
}

/** Imports MobaXterm's saved SSH sessions with their folders, and returns a message for the user. */
export async function importMobaXterm(): Promise<string> {
  const n = await rpc<number>('profiles.importMobaXterm');
  if (n < 0) return "MobaXterm's saved sessions weren't found on this PC.";
  if (n === 0) return 'No new sessions: everything from MobaXterm is already here.';
  return `Imported ${n} session(s) from MobaXterm, in the same folders. Passwords aren't imported: you'll be asked once and can save them.`;
}
