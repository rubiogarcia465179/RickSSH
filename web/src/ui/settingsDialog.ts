import type { App } from '../app';
import { rpc } from '../bridge';
import { clear, h } from '../dom';
import { DEFAULT_SETTINGS, THEMES } from '../settings';
import { ACTION_LABELS, DEFAULT_SHORTCUTS, comboFromEvent, conflicts, type ActionId } from '../shortcuts';
import { modal, promptDialog, toast } from './dialogs';
import { importMobaXterm } from './sidebar';

export async function openSettingsDialog(app: App): Promise<void> {
  const s = structuredClone(app.settings);
  const field = (label: string, input: HTMLElement) => h('label', { class: 'field' }, h('span', {}, label), input);
  const check = (value: boolean, set: (v: boolean) => void, label: string) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value, onChange: (e: Event) => set((e.target as HTMLInputElement).checked) }), h('span', {}, label));
  const select = <T extends string>(value: T, options: [T, string][], set: (v: T) => void) =>
    h('select', { class: 'input', onChange: (e: Event) => set((e.target as HTMLSelectElement).value as T) }, ...options.map(([v, l]) => h('option', { value: v, selected: v === value ? 'selected' : undefined }, l)));
  const color = (value: string, placeholder: string, set: (v: string) => void) =>
    h('div', { class: 'color-field' },
      h('input', { type: 'color', value: value || placeholder, onInput: (e: Event) => set((e.target as HTMLInputElement).value) }),
      h('button', { class: 'btn plain small', onClick: () => set('') }, 'Theme default'));

  const conflictBox = h('div', { class: 'form-error' });
  const shortcutList = h('div', { class: 'shortcut-list' });
  const renderShortcuts = () => {
    clear(shortcutList);
    for (const action of Object.keys(ACTION_LABELS) as ActionId[]) {
      const input = h('input', {
        class: 'input kbd', value: s.shortcuts[action], readonly: true, placeholder: 'press keys',
        onKeydown: (e: KeyboardEvent) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Backspace' || e.key === 'Delete') s.shortcuts[action] = '';
          else {
            const combo = comboFromEvent(e);
            if (!combo || e.key === 'Escape') return;
            s.shortcuts[action] = combo;
          }
          renderShortcuts();
        },
      });
      shortcutList.append(h('div', { class: 'shortcut-row' }, h('span', {}, ACTION_LABELS[action]), input));
    }
    conflictBox.textContent = conflicts(s.shortcuts).join(' · ');
  };
  renderShortcuts();

  const body = h('div', { class: 'settings' },
    h('section', {}, h('h3', {}, 'Terminal'),
      field('Font', h('input', { class: 'input', value: s.fontFamily, onInput: (e: Event) => (s.fontFamily = (e.target as HTMLInputElement).value) })),
      h('div', { class: 'row2' },
        field('Size', h('input', { class: 'input num', type: 'number', min: 8, max: 32, value: s.fontSize, onInput: (e: Event) => (s.fontSize = Number((e.target as HTMLInputElement).value)) })),
        field('Line height', h('input', { class: 'input num', type: 'number', min: 1, max: 2, step: 0.05, value: s.lineHeight, onInput: (e: Event) => (s.lineHeight = Number((e.target as HTMLInputElement).value)) }))),
      field('Color scheme', select(s.theme, Object.keys(THEMES).map((t) => [t, t] as [string, string]), (v) => (s.theme = v))),
      h('div', { class: 'row2' },
        field('Background', color(s.background, String(THEMES[s.theme]?.background ?? '#000000'), (v) => (s.background = v))),
        field('Text', color(s.foreground, String(THEMES[s.theme]?.foreground ?? '#ffffff'), (v) => (s.foreground = v)))),
      h('div', { class: 'row2' },
        field('Cursor', select(s.cursorStyle, [['block', 'Block'], ['bar', 'Bar'], ['underline', 'Underline']], (v) => (s.cursorStyle = v))),
        field('Scrollback lines', h('input', { class: 'input num', type: 'number', min: 1000, max: 200000, step: 1000, value: s.scrollback, onInput: (e: Event) => (s.scrollback = Number((e.target as HTMLInputElement).value)) }))),
      check(s.cursorBlink, (v) => (s.cursorBlink = v), 'Blinking cursor'),
      field('Renderer', select(s.renderer, [['webgl', 'GPU (WebGL) - fastest'], ['dom', 'DOM - compatibility']], (v) => (s.renderer = v)))),
    h('section', {}, h('h3', {}, 'Copy and paste'),
      check(s.smartCopyPaste, (v) => (s.smartCopyPaste = v), 'Ctrl+C copies when text is selected (otherwise sends ^C); Ctrl+V pastes'),
      check(s.copyOnSelect, (v) => (s.copyOnSelect = v), 'Copy on select'),
      field('Right click', select(s.rightClick, [['menu', 'Show menu'], ['paste', 'Copy selection / paste (PuTTY style)']], (v) => (s.rightClick = v)))),
    h('section', {}, h('h3', {}, 'Startup'),
      check(s.restoreSessions, (v) => (s.restoreSessions = v), 'Reopen the sessions that were open when RickSSH closed (asks for any password that isn\'t saved)'),
      check(s.autoOpenFiles, (v) => (s.autoOpenFiles = v), 'Show the server\'s files next to the terminal when connected')),
    h('section', {}, h('h3', {}, 'VS Code'),
      field('VS Code executable (leave empty to find it automatically)', h('input', { class: 'input', value: s.codePath, placeholder: 'auto', onInput: (e: Event) => (s.codePath = (e.target as HTMLInputElement).value) })),
      h('p', { class: 'hint' }, 'Needs the "Remote - SSH" extension. VS Code connects with its own SSH client: keys in ~/.ssh or your ssh-agent work silently, otherwise VS Code asks for the password.')),
    h('section', {}, h('h3', {}, 'Keyboard shortcuts'),
      h('p', { class: 'hint' }, 'Click a field and press the new keys. Backspace clears.'),
      shortcutList, conflictBox,
      h('button', { class: 'btn plain small', onClick: () => {
        s.shortcuts = { ...DEFAULT_SHORTCUTS };
        renderShortcuts();
      } }, 'Reset shortcuts')),
    h('section', {}, h('h3', {}, 'Sessions'),
      h('div', { class: 'button-row' },
        h('button', { class: 'btn plain small', onClick: () => void exportSessions() }, 'Export sessions...'),
        h('button', { class: 'btn plain small', onClick: () => void importSessions() }, 'Import export file...'),
        h('button', { class: 'btn plain small', onClick: async () => toast(await importMobaXterm()) }, 'Import from MobaXterm'),
        h('button', { class: 'btn plain small', onClick: async () => toast(`Imported ${await rpc<number>('profiles.importSshConfig')} host(s).`) }, 'Import ~/.ssh/config'))));

  const r = await modal('Settings', body, [
    { label: 'Defaults', onClick: () => {
      Object.assign(s, structuredClone(DEFAULT_SETTINGS), { openProfiles: s.openProfiles, viewMode: s.viewMode });
      app.settings = s;
      app.applySettings();
    } },
    { label: 'Cancel' },
    { label: 'Save', kind: 'primary' },
  ], { wide: true });
  if (r === 2) {
    app.settings = s;
    app.applySettings();
    app.renderAll();
  }
}

export async function exportSessions(): Promise<void> {
  const passphrase = await promptDialog('Export sessions', 'Passphrase to encrypt the export (needed to import it)', '', 'password');
  if (!passphrase) return;
  const includeSecrets = await modal('Include saved passwords and keys?', h('p', {}, 'The file is encrypted (AES-256-GCM) with your passphrase either way.'), [{ label: 'Sessions only' }, { label: 'Include secrets', kind: 'primary' }]) === 1;
  try {
    const path = await rpc<string | null>('profiles.export', { passphrase, includeSecrets });
    if (path) toast('Exported to ' + path, 'success');
  } catch (e) {
    toast((e as Error).message, 'error');
  }
}

export async function importSessions(): Promise<void> {
  const passphrase = await promptDialog('Import sessions', 'Passphrase of the export file', '', 'password');
  if (!passphrase) return;
  try {
    const n = await rpc<number | null>('profiles.import', { passphrase });
    if (n !== null) toast(`Imported ${n} session(s).`, 'success');
  } catch {
    toast('Could not import: wrong passphrase or not a RickSSH export.', 'error');
  }
}
