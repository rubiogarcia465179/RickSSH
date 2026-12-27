import type { App } from '../app';
import { applyAppTheme, APP_THEMES, contrast, findAppTheme, isDark, terminalThemeFor, THEME_FIELDS, type AppTheme } from '../appThemes';
import { rpc } from '../bridge';
import { clear, h, icon, iconButton } from '../dom';
import { DEFAULT_SETTINGS, FOLLOW_APP, type Settings } from '../settings';
import { TERMINAL_THEMES, type TermTheme } from '../terminalThemes';
import { ACTION_LABELS, DEFAULT_SHORTCUTS, comboFromEvent, conflicts, type ActionId } from '../shortcuts';
import { confirmDialog, modal, promptDialog, toast } from './dialogs';
import { importMobaXterm } from './sidebar';
import { syncSettings } from './syncSettings';

type Tab = 'Appearance' | 'Terminal' | 'Behavior' | 'Shortcuts' | 'Sessions';

/** Settings, in tabs. Appearance changes preview live and are undone on Cancel. */

const FONT_FALLBACK = "Consolas, 'Courier New', monospace";
const MONO_FONTS = ['Cascadia Mono', 'Cascadia Code', 'Consolas', 'JetBrains Mono', 'Fira Code', 'Source Code Pro', 'Ubuntu Mono', 'DejaVu Sans Mono', 'Menlo', 'SF Mono', 'Courier New'];
const LINE_SPACING: [number, string][] = [[1, 'Compact'], [1.1, 'Normal'], [1.25, 'Comfortable'], [1.4, 'Spacious']];

/** A font is installed when text drawn with it differs from both generic fallbacks. */
function fontInstalled(name: string): boolean {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return true;
  const sample = 'mmmmmmmmmmlli10OoWw@#';
  return ['monospace', 'serif'].some((base) => {
    ctx.font = `20px ${base}`;
    const w0 = ctx.measureText(sample).width;
    ctx.font = `20px '${name}', ${base}`;
    return ctx.measureText(sample).width !== w0;
  });
}

export async function openSettingsDialog(app: App, startTab: Tab = 'Appearance'): Promise<void> {
  const original = structuredClone(app.settings);
  const s = structuredClone(app.settings);
  let tab: Tab = startTab;
  let editing: AppTheme | null = null;
  let editingTerm: TermTheme | null = null;

  const field = (label: string, input: HTMLElement) => h('label', { class: 'field' }, h('span', {}, label), input);
  const check = (value: boolean, set: (v: boolean) => void, label: string) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value, onChange: (e: Event) => set((e.target as HTMLInputElement).checked) }), h('span', {}, label));
  const select = <T extends string>(value: T, options: [T, string][], set: (v: T) => void) =>
    h('select', { class: 'input', onChange: (e: Event) => set((e.target as HTMLSelectElement).value as T) }, ...options.map(([v, l]) => h('option', { value: v, selected: v === value ? 'selected' : undefined }, l)));
  const num = (value: number, set: (v: number) => void, attrs: Record<string, unknown>) =>
    h('input', { class: 'input num', type: 'number', value, ...attrs, onInput: (e: Event) => set(Number((e.target as HTMLInputElement).value)) });
  /** Shows the current choices on the real window and terminals while the dialog is open. */
  const preview = () => {
    applyAppTheme(editing ?? findAppTheme(s.appTheme, s.customThemes));
    let shown: Settings = editing ? { ...s, appTheme: editing.name, customThemes: [...s.customThemes.filter((t) => t.name !== editing!.name), editing] } : s;
    if (editingTerm) shown = { ...shown, theme: editingTerm.name, customTerminalThemes: [...shown.customTerminalThemes.filter((t) => t.name !== editingTerm!.name), editingTerm] };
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

  const termCard = (t: TermTheme, custom: boolean) => {
    const on = s.theme === t.name && !editingTerm;
    return h('div', {
      class: 'theme-card term-card' + (on ? ' on' : ''),
      role: 'button',
      tabindex: '0',
      title: t.name === FOLLOW_APP ? 'Use the app theme\'s colours' : 'Click to use',
      style: { background: t.bg, color: t.fg, borderColor: on ? t.prompt : 'var(--line)' },
      onClick: () => {
        s.theme = t.name;
        editingTerm = null;
        preview();
        render();
      },
    },
      h('div', { class: 'term-sample' },
        h('div', {}, h('b', { style: { color: t.prompt } }, 'admin@web-01'), h('span', {}, ':~$ ls')),
        h('div', {}, 'logs  projects  notes.txt'),
        h('div', {}, h('b', { style: { color: t.prompt } }, 'admin@web-01'), h('span', {}, ':~$ '), h('span', { class: 'term-cursor', style: { background: t.prompt } }))),
      h('div', { class: 'theme-name' }, t.name === FOLLOW_APP ? 'Match app theme' : t.name,
        custom ? h('span', { class: 'theme-actions' },
          iconButton('gear', 'Edit', (e) => {
            e.stopPropagation();
            editingTerm = structuredClone(t);
            preview();
            render();
          }),
          iconButton('close', 'Delete', async (e) => {
            e.stopPropagation();
            if (!(await confirmDialog('Delete terminal theme', `Delete the terminal theme "${t.name}"?`, 'Delete', true))) return;
            s.customTerminalThemes = s.customTerminalThemes.filter((x) => x !== t);
            if (s.theme === t.name) s.theme = TERMINAL_THEMES[0].name;
            preview();
            render();
          })) : null));
  };

  const termEditor = (t: TermTheme) => {
    const warn = h('div', { class: 'form-error' });
    const check = () => {
      const msgs = [];
      if (contrast(t.fg, t.bg) < 4.5) msgs.push('the text is hard to read on this background');
      if (contrast(t.prompt, t.bg) < 3) msgs.push('the prompt colour is hard to see');
      warn.textContent = msgs.length ? 'Tip: ' + msgs.join(' and ') + '.' : '';
    };
    const pick = (key: 'bg' | 'fg' | 'prompt', label: string) => h('label', { class: 'theme-color' },
      h('input', { type: 'color', value: t[key], onInput: (e: Event) => {
        t[key] = (e.target as HTMLInputElement).value;
        check();
        preview();
      } }),
      h('span', {}, label));
    check();
    return h('div', { class: 'theme-editor' },
      h('div', { class: 'theme-editor-head' }, h('strong', {}, 'Customize terminal theme'), h('span', { class: 'muted' }, 'Your terminals update live.')),
      field('Name', h('input', { class: 'input', value: t.name, spellcheck: 'false', onInput: (e: Event) => (t.name = (e.target as HTMLInputElement).value) })),
      h('div', { class: 'theme-colors' }, pick('bg', 'Background'), pick('fg', 'Text'), pick('prompt', 'User & prompt')),
      warn,
      h('div', { class: 'button-row' },
        h('button', { class: 'btn primary small', onClick: () => {
          const name = t.name.trim() || 'My terminal';
          if (TERMINAL_THEMES.some((b) => b.name === name) || name === FOLLOW_APP) return toast('That name belongs to a built-in theme: choose another one.', 'error');
          t.name = name;
          s.customTerminalThemes = [...s.customTerminalThemes.filter((x) => x.name !== name), structuredClone(t)];
          s.theme = name;
          editingTerm = null;
          preview();
          render();
          toast(`Terminal theme "${name}" saved.`, 'success');
        } }, 'Save theme'),
        h('button', { class: 'btn plain small', onClick: () => {
          editingTerm = null;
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
    h('h3', {}, 'Terminal theme'),
    h('p', { class: 'hint' }, 'Three colours: background, text, and the user / prompt colour (what servers print user@host in). Click to try.'),
    h('div', { class: 'theme-grid term' },
      ...TERMINAL_THEMES.map((t) => termCard(t, false)),
      ...s.customTerminalThemes.map((t) => termCard(t, true)),
      termCard({ name: FOLLOW_APP, ...(() => { const x = terminalThemeFor(findAppTheme(s.appTheme, s.customThemes)); return { bg: String(x.background), fg: String(x.foreground), prompt: String(x.green) }; })() }, false),
      h('button', { class: 'theme-card new', title: 'Start from the selected terminal theme', onClick: () => {
        const base = s.customTerminalThemes.find((t) => t.name === s.theme) ?? TERMINAL_THEMES.find((t) => t.name === s.theme) ?? TERMINAL_THEMES[0];
        let n = 1;
        while (s.customTerminalThemes.some((x) => x.name === `My terminal${n > 1 ? ' ' + n : ''}`)) n++;
        editingTerm = { ...structuredClone(base), name: `My terminal${n > 1 ? ' ' + n : ''}` };
        preview();
        render();
      } }, icon('plus', 22), h('span', {}, 'New terminal theme'))),
    editingTerm ? termEditor(editingTerm) : null,
    h('h3', {}, 'Terminal font'),
    fontPicker(),
    h('div', { class: 'row2' },
      field('Size', num(s.fontSize, (v) => {
        s.fontSize = v;
        preview();
      }, { min: 8, max: 32 })),
      field('Line spacing', select(String(LINE_SPACING.reduce((best, x) => (Math.abs(x[0] - s.lineHeight) < Math.abs(best[0] - s.lineHeight) ? x : best))[0]),
        LINE_SPACING.map(([v, label]) => [String(v), label] as [string, string]), (v) => {
          s.lineHeight = Number(v);
          preview();
        }))),
    check(s.highlightKeywords, (v) => {
      s.highlightKeywords = v;
      preview();
    }, 'Highlight ERROR in red and WARN in yellow'));

  /** Monospace fonts installed on this computer (the first one that is there is used); "Other…" takes a CSS font list. */
  function fontPicker(): HTMLElement {
    const installed = MONO_FONTS.filter(fontInstalled);
    const current = installed.find((f) => s.fontFamily.trim().startsWith(`'${f}'`)) ?? null;
    const custom = h('input', { class: 'input', value: s.fontFamily, hidden: current !== null, placeholder: "'My Font', monospace", onInput: (e: Event) => {
      s.fontFamily = (e.target as HTMLInputElement).value;
      preview();
    } });
    const pick = select(current ?? 'other', [...installed.map((f) => [f, f] as [string, string]), ['other', 'Other…']], (v) => {
      custom.hidden = v !== 'other';
      if (v !== 'other') {
        s.fontFamily = `'${v}', ${FONT_FALLBACK}`;
        preview();
      } else custom.focus();
    });
    (pick as HTMLSelectElement).style.fontFamily = 'inherit';
    return h('div', { class: 'field-stack' }, field('Font', pick), custom);
  }

  // ---------------------------------------------------------------- other tabs

  const terminal = () => h('div', { class: 'form' },
    h('div', { class: 'row2' },
      field('Cursor', select(s.cursorStyle, [['block', 'Block'], ['bar', 'Bar'], ['underline', 'Underline']], (v) => (s.cursorStyle = v))),
      field('Scrollback lines', num(s.scrollback, (v) => (s.scrollback = v), { min: 1000, max: 200000, step: 1000 }))),
    check(s.cursorBlink, (v) => (s.cursorBlink = v), 'Blinking cursor'),
    check(s.colorPrompt, (v) => (s.colorPrompt = v), 'Colour the prompt when the server\'s has no colours (e.g. macOS): user@host in the theme\'s prompt colour. Applies to new terminals.'),
    field('Show letters before the server answers', select(s.localEcho, [['auto', 'On slow connections'], ['on', 'Always'], ['off', 'Never']], (v) => (s.localEcho = v))),
    check(s.inlineImages, (v) => (s.inlineImages = v), 'Show pictures that programs draw in the terminal (Sixel and iTerm2 formats). Applies to new terminals.'),
    check(s.trimHidden, (v) => (s.trimHidden = v), 'Save memory: keep only the last 1,000 lines of terminals not looked at for 10 minutes (older lines are lost)'),
    field('Renderer', select(s.renderer, [['webgl', 'GPU (WebGL) - fastest'], ['dom', 'DOM - compatibility']], (v) => (s.renderer = v))),
    h('h3', {}, 'Copy and paste'),
    check(s.smartCopyPaste, (v) => (s.smartCopyPaste = v), 'Ctrl+C copies when text is selected (otherwise sends ^C); Ctrl+V pastes'),
    check(s.pasteWarning, (v) => (s.pasteWarning = v), 'Ask before pasting several lines where they would run at once'),
    check(s.copyOnSelect, (v) => (s.copyOnSelect = v), 'Copy on select'),
    field('Right click', select(s.rightClick, [['menu', 'Show menu'], ['paste', 'Copy selection / paste (PuTTY style)']], (v) => (s.rightClick = v))));

  const behavior = () => h('div', { class: 'form' },
    h('h3', {}, 'Startup'),
    check(s.restoreSessions, (v) => (s.restoreSessions = v), 'Reopen the sessions that were open when RickSSH closed (asks for any password that isn\'t saved)'),
    h('h3', {}, 'Panels'),
    check(s.autoOpenFiles, (v) => (s.autoOpenFiles = v), 'Show the server\'s files when connected'),
    check(s.serverStats, (v) => (s.serverStats = v), 'Show the server\'s CPU, memory and disk in the status bar'),
    field('Session list order', select(s.sidebarSort, [['alpha', 'A–Z'], ['manual', 'My own order (drag and drop)']], (v) => (s.sidebarSort = v))),
    h('h3', {}, 'Notifications'),
    check(s.notifications, (v) => (s.notifications = v), 'Notify me when a terminal needs me (bell, or a command of 10 s or more finished) while RickSSH is in the background'),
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
      h('button', { class: 'btn plain small', onClick: async () => toast(`Imported ${await rpc<number>('profiles.importSshConfig')} host(s).`) }, 'Import ~/.ssh/config')),
    syncSettings());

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

  // The name is in the window title already; the version sits quietly under the pages.
  const navCol = h('div', { class: 'editor-nav-col' }, nav, h('div', { class: 'settings-version muted' }, `Version ${app.version}`));
  const r = await modal('Settings', h('div', { class: 'editor' }, navCol, h('div', { class: 'editor-main' }, page)), [
    { label: 'Defaults', onClick: () => {
      Object.assign(s, structuredClone(DEFAULT_SETTINGS), { openProfiles: s.openProfiles, viewMode: s.viewMode, customThemes: s.customThemes, customTerminalThemes: s.customTerminalThemes, savedCommands: s.savedCommands });
      editing = null;
      editingTerm = null;
      preview();
      render();
      return false; // stay open: review, then Save or Cancel
    } },
    { label: 'Cancel' },
    { label: 'Save', kind: 'primary', onClick: () => {
      if (editing || editingTerm) {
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
