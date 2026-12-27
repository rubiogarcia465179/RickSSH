import type { App } from '../app';
import { h, icon, iconButton } from '../dom';
import type { SavedCommand } from '../settings';
import { newId } from '../types';
import { confirmDialog, modal } from './dialogs';

/**
 * Saved commands (Ctrl+Shift+S): type a few letters, Enter sends the command to the terminal you are
 * in, or to every selected one while multi-execution is open.
 */
export function openSavedCommands(app: App): void {
  document.querySelector('.quick-open')?.remove();
  const input = h('input', { class: 'input', placeholder: 'Search your saved commands', 'aria-label': 'Saved commands', spellcheck: 'false' });
  const list = h('div', { class: 'qo-list', role: 'listbox' });
  let items: SavedCommand[] = [];
  let index = 0;

  const close = () => {
    overlay.remove();
    app.active?.focus();
  };
  const pick = (c: SavedCommand | undefined) => {
    if (!c) return;
    close();
    void app.sendSaved(c);
  };
  const edit = async (c: SavedCommand | null) => {
    const typed = input.value.trim();
    close();
    await editCommand(app, c, items.length ? '' : typed);
    openSavedCommands(app);
  };
  const remove = async (c: SavedCommand) => {
    close();
    if (await confirmDialog('Delete saved command', `Delete "${c.name}"?`, 'Delete', true)) {
      app.settings.savedCommands = app.settings.savedCommands.filter((x) => x.id !== c.id);
      app.saveSettingsSoon();
    }
    openSavedCommands(app);
  };
  // Buttons inside a row must not also pick the row.
  const own = (b: HTMLButtonElement) => {
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    return b;
  };

  const render = () => {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    items = app.settings.savedCommands
      .filter((c) => words.every((w) => `${c.name} ${c.command}`.toLowerCase().includes(w)))
      .sort((a, b) => a.name.localeCompare(b.name));
    index = Math.min(index, Math.max(0, items.length - 1));
    list.replaceChildren(
      ...items.map((c, i) => h('div', {
        class: 'qo-item' + (i === index ? ' on' : ''), role: 'option', title: c.command,
        onMousedown: (e: MouseEvent) => {
          e.preventDefault();
          pick(c);
        },
      },
        icon(c.run ? 'bolt' : 'commands', 14), h('span', { class: 'qo-name' }, c.name), h('span', { class: 'qo-sub' }, c.command.replace(/\s*\n\s*/g, ' ⏎ ')),
        h('span', { class: 'qo-actions' }, own(iconButton('pencil', 'Edit', () => void edit(c))), own(iconButton('close', 'Delete', () => void remove(c)))))),
      h('div', { class: 'qo-item new', onMousedown: (e: MouseEvent) => {
        e.preventDefault();
        void edit(null);
      } }, icon('plus', 14), h('span', { class: 'qo-name' }, 'Save a new command…')));
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };

  input.addEventListener('input', () => {
    index = 0;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') index = Math.min(items.length - 1, index + 1);
    else if (e.key === 'ArrowUp') index = Math.max(0, index - 1);
    else if (e.key === 'Enter') {
      e.preventDefault();
      return items.length ? pick(items[index]) : void edit(null);
    } else if (e.key === 'Escape') return close();
    else return;
    e.preventDefault();
    render();
  });
  const n = app.commandTargets().length;
  const overlay = h('div', { class: 'quick-open', onMousedown: (e: MouseEvent) => e.target === overlay && close() },
    h('div', { class: 'qo-box', role: 'dialog', 'aria-label': 'Saved commands' },
      h('div', { class: 'qo-title' }, 'Saved commands'),
      input, list,
      h('div', { class: 'qo-hint' }, `Enter sends it to ${n === 1 ? 'the terminal' : n === 0 ? 'the terminal (none is connected)' : `the ${n} selected terminals`} · ⚡ runs at once · Esc closes`)));
  document.body.append(overlay);
  render();
  input.focus();
}

async function editCommand(app: App, c: SavedCommand | null, command: string): Promise<void> {
  const name = h('input', { class: 'input', value: c?.name ?? '', placeholder: 'e.g. Follow the web log', spellcheck: 'false' });
  const text = h('textarea', { class: 'input mono', rows: 4, spellcheck: 'false' }, c?.command ?? command);
  const run = h('input', { type: 'checkbox', checked: c?.run ?? false });
  const error = h('div', { class: 'form-error' });
  await modal(c ? 'Edit saved command' : 'Save a command', h('div', { class: 'form' },
    h('label', { class: 'field' }, h('span', {}, 'Name (empty: the command itself)'), name),
    h('label', { class: 'field' }, h('span', {}, 'Command'), text),
    h('label', { class: 'check' }, run, h('span', {}, 'Run it at once (otherwise it is typed and waits for your Enter)')),
    h('p', { class: 'hint' }, 'Saved as plain text in RickSSH\'s settings: don\'t put passwords in it.'), error), [
    { label: 'Cancel' },
    { label: 'Save', kind: 'primary', onClick: () => {
      const value = text.value.trim();
      if (!value) {
        error.textContent = 'Type the command.';
        return false;
      }
      const saved: SavedCommand = { id: c?.id ?? newId(), name: name.value.trim() || value.split('\n')[0].slice(0, 60), command: value, run: run.checked };
      app.settings.savedCommands = [...app.settings.savedCommands.filter((x) => x.id !== saved.id), saved];
      app.saveSettingsSoon();
    } },
  ]);
}
