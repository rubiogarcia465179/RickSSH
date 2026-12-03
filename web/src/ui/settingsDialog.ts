import type { App } from '../app';
import { applyAppTheme, APP_THEMES, findAppTheme, isDark, THEME_FIELDS, type AppTheme } from '../appThemes';
import { rpc } from '../bridge';
import { clear, h, icon, iconButton } from '../dom';
import { DEFAULT_SETTINGS, FOLLOW_APP, THEMES, themeFor, type Settings } from '../settings';
import { ACTION_LABELS, DEFAULT_SHORTCUTS, comboFromEvent, conflicts, type ActionId } from '../shortcuts';
import { confirmDialog, modal, promptDialog, toast } from './dialogs';
import { importMobaXterm } from './sidebar';

type Tab = 'Appearance' | 'Terminal' | 'Behavior' | 'Shortcuts' | 'Sessions';

/** Settings, in tabs. Appearance changes preview live and are undone on Cancel. */
export async function openSettingsDialog(app: App, startTab: Tab = 'Appearance'): Promise<void> {
  const original = structuredClone(app.settings);
  const s = structuredClone(app.settings);
  let tab: Tab = startTab;
  let editing: AppTheme | null = null;

  const field = (label: string, input: HTMLElement) => h('label', { class: 'field' }, h('span', {}, label), input);
  const check = (value: boolean, set: (v: boolean) => void, label: string) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value, onChange: (e: Event) => set((e.target as HTMLInputElement).checked) }), h('span', {}, label));
  const select = <T extends string>(value: T, options: [T, string][], set: (v: T) => void) =>
    h('select', { class: 'input', onChange: (e: Event) => set((e.target as HTMLSelectElement).value as T) }, ...options.map(([v, l]) => h('option', { value: v, selected: v === value ? 'selected' : undefined }, l)));
  const num = (value: number, set: (v: number) => void, attrs: Record<string, unknown>) =>
    h('input', { class: 'input num', type: 'number', value, ...attrs, onInput: (e: Event) => set(Number((e.target as HTMLInputElement).value)) });
  const color = (value: string, placeholder: string, set: (v: string) => void) =>
    h('div', { class: 'color-field' },
      h('input', { type: 'color', value: value || placeholder, onInput: (e: Event) => set((e.target as HTMLInputElement).value) }),
      h('button', { class: 'btn plain small', onClick: () => set('') }, 'Default'));

  /** Shows the current choices on the real window and terminals while the dialog is open. */
  const preview = () => {
    applyAppTheme(editing ?? findAppTheme(s.appTheme, s.customThemes));
    const shown: Settings = editing ? { ...s, appTheme: editing.name, customThemes: [...s.customThemes.filter((t) => t.name !== editing!.name), editing] } : s;
    for (const v of app.views) v.applySettings(shown);
    void rpc('app.titleBar', { dark: isDark(editing ?? findAppTheme(s.appTheme, s.customThemes)) }).catch(() => {});
  };

  // ---------------------------------------------------------------- Appearance

  const themeCard = (t: AppTheme, custom: boolean) => h('div', {
    class: 'theme-card' + (s.appTheme === t.name && !editing ? ' on' : ''),
    role: 'button',
    tabindex: '0',
    title: custom ? 'Your theme · click to use' : 'Click to use',
    style: { background: t.bg, color: t.text, borderColor: s.appTheme === t.name && !editing ? t.accent : t.line },
    onClick: () => {
      s.appTheme = t.name;
      editing = null;
      preview();
      render();
    },
  },
    // A tiny window: side panel, tab, terminal line and accent.
    h('div', { class: 'theme-mini' },
      h('div', { class: 'tm-side', style: { background: t.bg1, borderColor: t.line } }, h('i', { style: { background: t.accent } }), h('i', { style: { background: t.muted } }), h('i', { style: { background: t.muted } })),
      h('div', { class: 'tm-main' },
        h('div', { class: 'tm-tabs', style: { background: t.bg1, borderColor: t.line } }, h('i', { style: { background: t.bg, boxShadow: `inset 0 2px 0 ${t.accent}` } })),
        h('div', { class: 'tm-term' }, h('b', { style: { color: t.accent } }, '$ '), h('span', { style: { color: t.text } }, 'ssh web-01')))),
    h('div', { class: 'theme-name' }, t.name,
      custom ? h('span', { class: 'theme-actions' },
        iconButton('gear', 'Edit', (e) => {
          e.stopPropagation();
          editing = structuredClone(t);
          preview();
          render();
        }),
        iconButton('close', 'Delete', async (e) => {
          e.stopPropagation();
          if (!(await confirmDialog('Delete theme', `Delete the theme "${t.name}"?`, 'Delete', true))) return;
          s.customThemes = s.customThemes.filter((x) => x !== t);
          if (s.appTheme === t.name) s.appTheme = 'Midnight';
          preview();
          render();
        })) : null));

  const themeEditor = (t: AppTheme) => {
    const nameInput = h('input', { class: 'input', value: t.name, spellcheck: 'false', onInput: (e: Event) => (t.name = (e.target as HTMLInputElement).value) });
    return h('div', { class: 'theme-editor' },
      h('div', { class: 'theme-editor-head' }, h('strong', {}, 'Customize theme'), h('span', { class: 'muted' }, 'Changes show live on the window behind.')),
      field('Name', nameInput),
      h('div', { class: 'theme-colors' },
        ...THEME_FIELDS.map(([key, label]) => h('label', { class: 'theme-color' },
          h('input', { type: 'color', value: t[key], onInput: (e: Event) => {
            t[key] = (e.target as HTMLInputElement).value;
            preview();
          } }),
          h('span', {}, label)))),
      h('div', { class: 'button-row' },
        h('button', { class: 'btn primary small', onClick: () => {
          const name = t.name.trim() || 'My theme';
          if (APP_THEMES.some((b) => b.name === name)) return toast('That name belongs to a built-in theme: choose another one.', 'error');
          t.name = name;
          s.customThemes = [...s.customThemes.filter((x) => x.name !== name), structuredClone(t)];
          s.appTheme = name;
          editing = null;
          preview();
          render();
          toast(`Theme "${name}" saved.`, 'success');
        } }, 'Save theme'),
        h('button', { class: 'btn plain small', onClick: () => {
          editing = null;
          preview();
          render();
        } }, 'Cancel')));
  };

  const appearance = () => h('div', { class: 'form' },
    h('h3', {}, 'App theme'),
    h('p', { class: 'hint' }, 'Colours of the whole window. Click a theme to try it.'),
    h('div', { class: 'theme-grid' },
      ...APP_THEMES.map((t) => themeCard(t, false)),
      ...s.customThemes.map((t) => themeCard(t, true)),
      h('button', { class: 'theme-card new', title: 'Start from the selected theme', onClick: () => {
        const base = findAppTheme(s.appTheme, s.customThemes);
        let n = 1;
        while (s.customThemes.some((x) => x.name === `My theme${n > 1 ? ' ' + n : ''}`)) n++;
        editing = { ...structuredClone(base), name: `My theme${n > 1 ? ' ' + n : ''}` };
        preview();
        render();
      } }, icon('plus', 22), h('span', {}, 'New theme'))),
    editing ? themeEditor(editing) : null,
    h('h3', {}, 'Terminal colours and font'),
    field('Colour scheme', select(s.theme, [[FOLLOW_APP, 'Match app theme'], ...Object.keys(THEMES).map((t) => [t, t] as [string, string])], (v) => {
      s.theme = v;
      preview();
      render();
    })),
    h('div', { class: 'row2' },
      field('Background', color(s.background, String(themeFor({ ...s, background: '' }).background), (v) => {
        s.background = v;
        preview();
        render();
      })),
      field('Text', color(s.foreground, String(themeFor({ ...s, foreground: '' }).foreground), (v) => {
        s.foreground = v;
        preview();
        render();
      }))),
    field('Font', h('input', { class: 'input', value: s.fontFamily, onInput: (e: Event) => {
      s.fontFamily = (e.target as HTMLInputElement).value;
      preview();
    } })),
    h('div', { class: 'row2' },
      field('Size', num(s.fontSize, (v) => {
        s.fontSize = v;
        preview();
      }, { min: 8, max: 32 })),
      field('Line height', num(s.lineHeight, (v) => {
        s.lineHeight = v;
        preview();
      }, { min: 1, max: 2, step: 0.05 }))));

  // ---------------------------------------------------------------- other tabs

  const terminal = () => h('div', { class: 'form' },
    h('div', { class: 'row2' },
      field('Cursor', select(s.cursorStyle, [['block', 'Block'], ['bar', 'Bar'], ['underline', 'Underline']], (v) => (s.cursorStyle = v))),
      field('Scrollback lines', num(s.scrollback, (v) => (s.scrollback = v), { min: 1000, max: 200000, step: 1000 }))),
    check(s.cursorBlink, (v) => (s.cursorBlink = v), 'Blinking cursor'),
    field('Renderer', select(s.renderer, [['webgl', 'GPU (WebGL) - fastest'], ['dom', 'DOM - compatibility']], (v) => (s.renderer = v))),
    h('h3', {}, 'Copy and paste'),
    check(s.smartCopyPaste, (v) => (s.smartCopyPaste = v), 'Ctrl+C copies when text is selected (otherwise sends ^C); Ctrl+V pastes'),
    check(s.copyOnSelect, (v) => (s.copyOnSelect = v), 'Copy on select'),
    field('Right click', select(s.rightClick, [['menu', 'Show menu'], ['paste', 'Copy selection / paste (PuTTY style)']], (v) => (s.rightClick = v))));

  const behavior = () => h('div', { class: 'form' },
    h('h3', {}, 'Startup'),
    check(s.restoreSessions, (v) => (s.restoreSessions = v), 'Reopen the sessions that were open when RickSSH closed (asks for any password that isn\'t saved)'),
    h('h3', {}, 'Panels'),
    check(s.autoOpenFiles, (v) => (s.autoOpenFiles = v), 'Show the server\'s files on the right when connected'),
    field('Session list order', select(s.sidebarSort, [['alpha', 'A–Z'], ['manual', 'My own order (drag and drop)']], (v) => (s.sidebarSort = v))),
    h('h3', {}, 'VS Code'),
    field('VS Code executable (leave empty to find it automatically)', h('input', { class: 'input', value: s.codePath, placeholder: 'auto', onInput: (e: Event) => (s.codePath = (e.target as HTMLInputElement).value) })),
    h('p', { class: 'hint' }, 'Needs the "Remote - SSH" extension. VS Code connects with its own SSH client: keys in ~/.ssh or your ssh-agent work silently, otherwise VS Code asks for the password.'));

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
  const shortcuts = () => {
    renderShortcuts();
    return h('div', { class: 'form' },
      h('p', { class: 'hint' }, 'Click a field and press the new keys. Backspace clears.'),
      shortcutList, conflictBox,
      h('button', { class: 'btn plain small', onClick: () => {
        s.shortcuts = { ...DEFAULT_SHORTCUTS };
        renderShortcuts();
      } }, 'Reset shortcuts'));
  };

  const sessions = () => h('div', { class: 'form' },
    h('p', { class: 'hint' }, 'Move sessions to another computer, or bring them in from other tools.'),
    h('div', { class: 'button-row' },
      h('button', { class: 'btn plain small', onClick: () => void exportSessions() }, 'Export sessions…'),
      h('button', { class: 'btn plain small', onClick: () => void importSessions() }, 'Import export file…'),
      h('button', { class: 'btn plain small', onClick: async () => toast(await importMobaXterm()) }, 'Import from MobaXterm'),
      h('button', { class: 'btn plain small', onClick: async () => toast(`Imported ${await rpc<number>('profiles.importSshConfig')} host(s).`) }, 'Import ~/.ssh/config')));

  const pages: Record<Tab, () => HTMLElement> = { Appearance: appearance, Terminal: terminal, Behavior: behavior, Shortcuts: shortcuts, Sessions: sessions };
  const nav = h('div', { class: 'editor-nav', role: 'tablist' });
  const page = h('div', { class: 'editor-page settings' });
  function render(): void {
    clear(nav);
    for (const t of Object.keys(pages) as Tab[]) {
      nav.append(h('button', { class: 'nav-item' + (t === tab ? ' on' : ''), role: 'tab', onClick: () => {
        tab = t;
        render();
      } }, t));
    }
    const scroll = page.scrollTop;
    clear(page);
    page.append(pages[tab]());
    page.scrollTop = scroll;
  }
  render();

  const r = await modal('Settings', h('div', { class: 'editor' }, nav, h('div', { class: 'editor-main' }, page)), [
    { label: 'Defaults', onClick: () => {
      Object.assign(s, structuredClone(DEFAULT_SETTINGS), { openProfiles: s.openProfiles, viewMode: s.viewMode, customThemes: s.customThemes });
      editing = null;
      preview();
      render();
      return false; // stay open: review, then Save or Cancel
    } },
    { label: 'Cancel' },
    { label: 'Save', kind: 'primary', onClick: () => {
      if (editing) {
        toast('Save or cancel the theme you are editing first.', 'error');
        return false;
      }
    } },
  ], { wide: true });
  if (r === 2) {
    app.settings = s;
  } else {
    app.settings = original;
  }
  app.applySettings();
  app.renderAll();
  app.sidebar.render();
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
