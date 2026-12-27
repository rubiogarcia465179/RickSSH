import type { App } from '../app';
import { rpc } from '../bridge';
import { clear, h, iconButton } from '../dom';
import { blankProfile, newId, routeOf, type AgentKey, type AuthKind, type BridgeHop, type GeneratedKey, type Profile, type SecretChanges, type TunnelKind, type TunnelSpec } from '../types';
import { modal, toast } from './dialogs';

type Section = 'General' | 'Authentication' | 'SSH Bridge' | 'Tunnels' | 'X11' | 'Advanced';

/** Create or edit a saved session. Secrets go to the encrypted vault, never into sessions.json. */
export async function openSessionEditor(app: App, existing: Profile | null, folderId: string | null): Promise<{ profile: Profile; connect: boolean } | null> {
  const p: Profile = structuredClone(existing ?? blankProfile(folderId, app.doc.folders.find((f) => f.id === folderId)?.spaceId ?? app.settings.activeSpace));
  const secrets: SecretChanges = {};
  let keyMode: 'file' | 'vault' | 'none' = p.hasVaultKey ? 'vault' : p.privateKeyPath ? 'file' : 'none';
  let section: Section = 'General';
  let result: { profile: Profile; connect: boolean } | null = null;

  const nav = h('div', { class: 'editor-nav', role: 'tablist' });
  const page = h('div', { class: 'editor-page' });
  const error = h('div', { class: 'form-error', role: 'alert' });

  const field = (label: string, input: HTMLElement, hint?: string) =>
    h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', { class: 'hint' }, hint) : null);
  const text = (value: string | null | undefined, set: (v: string) => void, attrs: Record<string, unknown> = {}) =>
    h('input', { class: 'input', value: value ?? '', spellcheck: 'false', onInput: (e: Event) => set((e.target as HTMLInputElement).value), ...attrs });
  const num = (value: number, set: (v: number) => void, min = 0, max = 65535) =>
    h('input', { class: 'input num', type: 'number', min, max, value, onInput: (e: Event) => set(Number((e.target as HTMLInputElement).value)) });
  const check = (value: boolean, set: (v: boolean) => void, label: string) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value, onChange: (e: Event) => set((e.target as HTMLInputElement).checked) }), h('span', {}, label));
  const select = <T extends string>(value: T, options: [T, string][], set: (v: T) => void) =>
    h('select', { class: 'input', onChange: (e: Event) => set((e.target as HTMLSelectElement).value as T) },
      ...options.map(([v, l]) => h('option', { value: v, selected: v === value ? 'selected' : undefined }, l)));

  const folderOptions = (): [string, string][] => {
    const path = (id: string | null | undefined): string => {
      const f = app.doc.folders.find((x) => x.id === id);
      return f ? (f.parentId ? path(f.parentId) + ' / ' : '') + f.name : '';
    };
    return [['', '(top level)'] as [string, string], ...app.doc.folders.filter((f) => !p.spaceId || f.spaceId === p.spaceId).map((f) => [f.id, path(f.id)] as [string, string]).sort((a, b) => a[1].localeCompare(b[1]))];
  };

  const pages: Record<Section, () => HTMLElement> = {
    General: () => h('div', { class: 'form' },
      field('Name', text(p.name, (v) => (p.name = v), { placeholder: 'e.g. web-01 (production)' })),
      h('div', { class: 'row2' },
        field('Host name or IP address', text(p.host, (v) => (p.host = v), { placeholder: '192.168.1.10 or server.example.com' })),
        field('Port', num(p.port, (v) => (p.port = v), 1, 65535))),
      field('Username', text(p.username, (v) => (p.username = v), { placeholder: 'root' })),
      h('div', { class: 'row2' },
        field('Session tab', select(p.spaceId ?? '', [['', '(none: only under All)'] as [string, string], ...app.doc.spaces.map((s) => [s.id, s.name] as [string, string])], (v) => {
          p.spaceId = v || null;
          // A folder belongs to one tab: leave a folder of another tab.
          if (p.folderId && app.doc.folders.find((f) => f.id === p.folderId)?.spaceId !== p.spaceId) p.folderId = null;
          render();
        })),
        field('Folder', select(p.folderId ?? '', folderOptions(), (v) => {
          p.folderId = v || null;
          if (p.folderId) p.spaceId = app.doc.folders.find((f) => f.id === p.folderId)?.spaceId ?? null;
          render();
        }))),
      field('Notes', h('textarea', { class: 'input', rows: 3, onInput: (e: Event) => (p.notes = (e.target as HTMLTextAreaElement).value) }, p.notes ?? ''))),

    Authentication: () => {
      const pubBox = h('textarea', { class: 'input mono', rows: 3, readonly: true, placeholder: 'No key configured' }, p.publicKey ?? '');
      const keyArea = h('div', {});
      const renderKey = () => {
        clear(keyArea);
        if (keyMode === 'file') {
          keyArea.append(h('div', { class: 'row2 grow' },
            field('Private key file', text(p.privateKeyPath, (v) => (p.privateKeyPath = v), { placeholder: 'C:\\Users\\you\\.ssh\\id_ed25519' }), 'Read only: RickSSH never changes your key files.'),
            h('button', { class: 'btn plain', onClick: async () => {
              const files = await rpc<string[]>('dialog.openFiles', { title: 'Choose a private key' });
              if (files[0]) {
                p.privateKeyPath = files[0];
                renderKey();
              }
            } }, 'Browse...')));
        } else if (keyMode === 'vault') {
          keyArea.append(h('p', { class: 'hint' }, secrets.privateKey ? 'A new key will be stored in the vault when you save.' : p.hasVaultKey ? 'A private key is stored in the encrypted vault.' : 'Import a key file or generate a new key.'));
        }
      };
      renderKey();

      const importKey = async () => {
        const files = await rpc<string[]>('dialog.openFiles', { title: 'Import a private key into the vault' });
        if (!files[0]) return;
        secrets.privateKey = await rpc<string>('file.readText', { path: files[0] });
        keyMode = 'vault';
        p.privateKeyPath = null;
        try {
          p.publicKey = await rpc<string>('keys.publicFromText', { privateKey: secrets.privateKey, passphrase: secrets.passphrase ?? null });
        } catch {
          p.publicKey = null; // encrypted key: shown after saving with its passphrase
        }
        render();
      };
      const generate = async () => {
        const key = await rpc<GeneratedKey>('keys.generate', {});
        secrets.privateKey = key.privateKeyPem;
        p.publicKey = key.publicKeyLine;
        p.privateKeyPath = null;
        keyMode = 'vault';
        toast(`New key ${key.fingerprint}. Save, connect once with your password, then use "Install on server".`, 'success', 7000);
        render();
      };
      const install = async () => {
        const view = app.views.find((v) => v.profile.id === p.id && v.state === 'open' && v.info);
        if (!view) return toast('Connect to this session first (with its password), then install the key.', 'error', 5000);
        const r = await rpc<{ ok: boolean; output: string }>('keys.install', { term: view.info!.id });
        toast(r.ok ? 'Public key added to ~/.ssh/authorized_keys on the server.' : 'Could not install the key: ' + r.output, r.ok ? 'success' : 'error', 6000);
      };

      // The keys the agent holds now; hardware keys (YubiKey...) are there once added with ssh-add.
      const agentBox = () => {
        const state = h('p', { class: 'hint' }, 'Asking the agent…');
        const box = h('fieldset', {}, h('legend', {}, 'SSH agent'), state);
        void rpc<AgentKey[]>('keys.agent').then((keys) => {
          const options: [string, string][] = [['', 'Any key of the agent (up to 5 are tried)'], ...keys.map((k) => [k.fingerprint, `${k.comment || k.fingerprint} (${k.type.replace(/^sk-|@openssh\.com$/g, '')}${k.hardware ? ', security key' : ''})`] as [string, string])];
          if (p.agentKey && !keys.some((k) => k.fingerprint === p.agentKey)) options.push([p.agentKey, `${p.agentKey} (not in the agent now)`]);
          state.textContent = keys.length ? 'Pick one key if the agent holds several: each key a server refuses counts as a failed login.' : 'The agent holds no keys. Add one with ssh-add.';
          box.append(field('Key', select(p.agentKey ?? '', options, (v) => {
            p.agentKey = v || null;
            p.publicKey = keys.find((k) => k.fingerprint === v)?.publicKey ?? null;
            pubBox.value = p.publicKey ?? '';
          })));
          p.publicKey = keys.find((k) => k.fingerprint === p.agentKey)?.publicKey ?? p.publicKey;
          pubBox.value = p.publicKey ?? '';
        }).catch((e) => (state.textContent = (e as Error).message));
        return box;
      };

      const password = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: p.hasSavedPassword ? 'Saved (leave empty to keep)' : 'Not saved: you will be asked', onInput: (e: Event) => (secrets.password = (e.target as HTMLInputElement).value || undefined) });
      const passphrase = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: p.hasSavedPassphrase ? 'Saved (leave empty to keep)' : 'Only for encrypted keys', onInput: (e: Event) => (secrets.passphrase = (e.target as HTMLInputElement).value || undefined) });

      return h('div', { class: 'form' },
        field('Method', select<AuthKind>(p.auth, [
          ['Auto', 'Automatic: the key below if set, otherwise password'],
          ['Password', 'Password'],
          ['PrivateKey', 'Private / public key'],
          ['KeyboardInteractive', 'Keyboard-interactive (one-time codes)'],
          ['Agent', 'SSH agent or hardware security key'],
        ], (v) => {
          p.auth = v;
          render();
        })),
        p.auth === 'Agent' ? agentBox() : null,
        p.auth === 'Agent' ? null : h('fieldset', {}, h('legend', {}, 'Password'),
          field('Password', password, 'Stored encrypted with Windows DPAPI for your account only. With a saved password, double-click connects with no prompt.'),
          p.hasSavedPassword ? h('button', { class: 'btn plain small', onClick: () => {
            secrets.password = null;
            p.hasSavedPassword = false;
            password.placeholder = 'Will be removed on save';
          } }, 'Forget saved password') : null),
        h('fieldset', {}, h('legend', {}, 'Key'), ...(p.auth === 'Agent' ? [] : [
          h('div', { class: 'segmented' },
            ...(['none', 'file', 'vault'] as const).map((m) => h('button', { class: 'seg' + (keyMode === m ? ' on' : ''), onClick: () => {
              keyMode = m;
              if (m !== 'file') p.privateKeyPath = null;
              if (m !== 'vault' && p.hasVaultKey) secrets.privateKey = null;
              render();
            } }, { none: 'No key', file: 'Key file on disk', vault: 'Key in RickSSH vault' }[m]))),
          keyArea,
          h('div', { class: 'button-row' },
            h('button', { class: 'btn plain small', onClick: () => void importKey() }, 'Import key file into vault...'),
            h('button', { class: 'btn plain small', onClick: () => void generate() }, 'Generate new key')),
          field('Key passphrase', passphrase)]),
          field('Public key (add to the server\'s ~/.ssh/authorized_keys)', pubBox),
          h('div', { class: 'button-row' },
            h('button', { class: 'btn plain small', disabled: !p.publicKey, onClick: () => void rpc('clip.writeText', { text: p.publicKey }).then(() => toast('Public key copied.')) }, 'Copy public key'),
            h('button', { class: 'btn plain small', disabled: !p.publicKey && !secrets.privateKey, onClick: () => void install() }, 'Install on server (uses the open connection)'))));
    },

    'SSH Bridge': () => {
      // The older single bridge becomes the first entry of the list.
      if (!p.bridges?.length) p.bridges = routeOf(p).map((b) => ({ ...b, id: newId() }));
      p.jumpSessionId = null;
      const hops = p.bridges;
      const list = h('div', { class: 'bridge-list' });
      const route = h('div', { class: 'bridge-route' });
      const hopName = (b: BridgeHop) => {
        const s = b.sessionId ? app.doc.sessions.find((x) => x.id === b.sessionId) : null;
        return s ? `${s.name} (${s.host})` : b.host ? `${b.username ? b.username + '@' : ''}${b.host}` : '…';
      };
      const renderRoute = () => {
        route.textContent = ['This PC', ...hops.map(hopName), p.host ? `${p.username ? p.username + '@' : ''}${p.host}` : 'this device'].join('  →  ');
      };
      const sessionChoices: [string, string][] = [['', 'Type host, user and password…'], ...app.doc.sessions.filter((s) => s.id !== p.id).map((s) => [s.id, `Saved session: ${s.name} (${s.host})`] as [string, string])];
      const renderList = () => {
        clear(list);
        if (hops.length === 0) list.append(h('p', { class: 'hint' }, 'Direct connection: no bridge.'));
        hops.forEach((b, i) => {
          const typed = !b.sessionId;
          const pw = h('input', { class: 'input', type: 'password', autocomplete: 'new-password',
            placeholder: b.hasSavedPassword ? 'Saved (leave empty to keep)' : 'Not saved: you will be asked',
            onInput: (e: Event) => {
              const v = (e.target as HTMLInputElement).value;
              const all = (secrets.bridges ??= {});
              if (v) all[b.id] = v; else delete all[b.id]; // empty = keep what is saved
            } });
          const row = h('div', { class: 'bridge-hop' },
            h('div', { class: 'bridge-hop-head' },
              h('span', { class: 'bridge-no' }, `Bridge ${i + 1}`),
              select(b.sessionId ?? '', sessionChoices, (v) => { b.sessionId = v || null; renderList(); renderRoute(); }),
              iconButton('up', 'Earlier (closer to this PC)', () => { if (i > 0) { hops.splice(i - 1, 0, ...hops.splice(i, 1)); renderList(); renderRoute(); } }),
              iconButton('close', 'Remove this bridge', () => { hops.splice(i, 1); renderList(); renderRoute(); })),
            typed ? h('div', { class: 'bridge-hop-fields' },
              h('div', { class: 'row2' },
                field('Host or IP', text(b.host, (v) => { b.host = v; renderRoute(); }, { placeholder: '192.168.0.10' })),
                field('Port', num(b.port, (v) => (b.port = v), 1, 65535))),
              h('div', { class: 'row2' },
                field('Username', text(b.username, (v) => { b.username = v; renderRoute(); }, { placeholder: 'pi' })),
                field('Password', pw)),
              b.hasSavedPassword ? h('button', { class: 'btn plain small', onClick: () => { (secrets.bridges ??= {})[b.id] = null; b.hasSavedPassword = false; pw.placeholder = 'Will be removed on save'; } }, 'Forget saved password') : null) : null);
          list.append(row);
        });
      };
      renderList();
      renderRoute();
      return h('div', { class: 'form' },
        h('p', { class: 'hint' }, 'For a device you can only reach from other machines (a router behind a Raspberry Pi, a server in a private network). RickSSH logs in to each bridge in order, the next one from the one before, and then to this device. Pick a saved session, or type the host, user and password (stored encrypted, like the session\'s own). Tabs, files and drag and drop work as usual.'),
        route,
        list,
        h('button', { class: 'btn plain small bridge-add', onClick: () => { hops.push({ id: newId(), sessionId: null, host: '', port: 22, username: '' }); renderList(); renderRoute(); } }, '+ Add bridge'));
    },

    Tunnels: () => {
      const list = h('div', { class: 'tunnel-list' });
      const renderList = () => {
        clear(list);
        if (p.tunnels.length === 0) list.append(h('p', { class: 'hint' }, 'No tunnels. Local: reach a server-side service on this PC. Remote: let the server reach a service on this PC. Dynamic: a SOCKS proxy that exits at the server.'));
        for (const t of p.tunnels) list.append(tunnelRow(t, () => {
          p.tunnels = p.tunnels.filter((x) => x !== t);
          renderList();
        }));
      };
      renderList();
      return h('div', { class: 'form' }, list,
        h('button', { class: 'btn plain small', onClick: () => {
          p.tunnels.push({ id: newId(), kind: 'Local', bindHost: '127.0.0.1', bindPort: 8080, destHost: 'localhost', destPort: 80, autoStart: true });
          renderList();
        } }, 'Add tunnel'),
        h('p', { class: 'hint' }, 'Tunnels marked "auto" start when the session connects. You can also start and stop tunnels on a live connection (right-click a terminal > Tunnels).'));
    },

    X11: () => h('div', { class: 'form' },
      check(p.x11.enabled, (v) => (p.x11.enabled = v), 'Forward X11 (run graphical Linux programs on this PC)'),
      h('div', { class: 'row2' },
        field('Local X server display', num(p.x11.localDisplay, (v) => (p.x11.localDisplay = v), 0, 99), 'Display 0 = TCP 6000 on this PC'),
        field('Display on the server', num(p.x11.remoteDisplay, (v) => (p.x11.remoteDisplay = v), 1, 99), 'DISPLAY=localhost:N is set in the shell')),
      h('p', { class: 'hint' }, 'Needs an X server on Windows listening on TCP (for example VcXsrv or X410) and AllowTcpForwarding on the server. RickSSH forwards the server\'s loopback display port to your X server; nothing is installed on either machine.')),

    Advanced: () => h('div', { class: 'form' },
      h('div', { class: 'row2' },
        field('Terminal type', text(p.advanced.terminalType, (v) => (p.advanced.terminalType = v))),
        field('Keep-alive (seconds, 0 = off)', num(p.advanced.keepAliveSeconds, (v) => (p.advanced.keepAliveSeconds = v), 0, 3600))),
      h('div', { class: 'row2' },
        field('Connect timeout (seconds)', num(p.advanced.connectTimeoutSeconds, (v) => (p.advanced.connectTimeoutSeconds = v), 2, 120)),
        field('Folder tracking (shell integration)', select(p.advanced.shellIntegration, [['Auto', 'Auto (Linux/Unix OpenSSH servers)'], ['On', 'On'], ['Off', 'Off']], (v) => (p.advanced.shellIntegration = v)))),
      field('Run after login', text(p.advanced.startupCommand, (v) => (p.advanced.startupCommand = v || null), { placeholder: 'e.g. cd /var/www && git status' })),
      field('Environment variables (NAME=value per line)', h('textarea', {
        class: 'input mono', rows: 3,
        onInput: (e: Event) => {
          p.advanced.environment = Object.fromEntries((e.target as HTMLTextAreaElement).value.split('\n').map((l) => l.trim()).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1)]));
        },
      }, Object.entries(p.advanced.environment).map(([k, v]) => `${k}=${v}`).join('\n'))),
      check(p.advanced.autoReconnect, (v) => (p.advanced.autoReconnect = v), 'Reconnect automatically when the connection drops'),
      check(p.advanced.persistent ?? false, (v) => (p.advanced.persistent = v), 'Keep running when the connection drops (needs tmux on the server): reconnecting, or opening the session again later, continues where you were. Applies to new terminals.'),
      check(p.advanced.preferFastCiphers, (v) => (p.advanced.preferFastCiphers = v), 'Prefer fastest ciphers (AES-GCM, ChaCha20)'),
      check(p.advanced.allowLegacyAlgorithms, (v) => (p.advanced.allowLegacyAlgorithms = v), 'Allow legacy algorithms (SHA-1, CBC, ssh-rsa) for very old servers and network devices'),
      check(p.advanced.alwaysNewConnection, (v) => (p.advanced.alwaysNewConnection = v), 'Separate TCP connection per tab (default: tabs share one connection)')),
  };

  function tunnelRow(t: TunnelSpec, remove: () => void): HTMLElement {
    const dest = h('span', { class: 'tunnel-dest' });
    const renderDest = () => {
      clear(dest);
      if (t.kind !== 'Dynamic') dest.append('→', text(t.destHost, (v) => (t.destHost = v), { placeholder: 'dest host', class: 'input host' }), num(t.destPort, (v) => (t.destPort = v)));
    };
    renderDest();
    return h('div', { class: 'tunnel-row' },
      select<TunnelKind>(t.kind, [['Local', 'Local (-L)'], ['Remote', 'Remote (-R)'], ['Dynamic', 'SOCKS (-D)']], (v) => {
        t.kind = v;
        renderDest();
      }),
      text(t.bindHost, (v) => (t.bindHost = v), { class: 'input host', title: 'Listen address' }),
      num(t.bindPort, (v) => (t.bindPort = v)),
      dest,
      check(t.autoStart, (v) => (t.autoStart = v), 'auto'),
      iconButton('close', 'Remove tunnel', remove));
  }

  function render(): void {
    clear(nav);
    for (const s of Object.keys(pages) as Section[]) {
      nav.append(h('button', { class: 'nav-item' + (s === section ? ' on' : ''), role: 'tab', onClick: () => {
        section = s;
        render();
      } }, s));
    }
    clear(page);
    page.append(pages[section]());
  }
  render();

  const save = async (connect: boolean) => {
    error.textContent = '';
    if (!p.host.trim()) {
      section = 'General';
      render();
      error.textContent = 'Enter a host name or IP address.';
      return false;
    }
    if (!p.name.trim()) p.name = p.username ? `${p.username}@${p.host}` : p.host;
    if (keyMode === 'file' && !p.privateKeyPath) keyMode = 'none';
    const badHop = (p.bridges ?? []).findIndex((b) => !b.sessionId && !b.host.trim());
    if (badHop >= 0) {
      section = 'SSH Bridge';
      render();
      error.textContent = `Bridge ${badHop + 1}: pick a saved session or enter its host.`;
      return false;
    }
    if (p.bridges?.length) p.jumpSessionId = null;
    try {
      const saved = await rpc<Profile>('profiles.save', { profile: p, secrets });
      result = { profile: saved, connect };
      return true;
    } catch (e) {
      error.textContent = (e as Error).message;
      return false;
    }
  };

  await modal(existing ? `Edit session: ${existing.name}` : 'New session', h('div', { class: 'editor' }, nav, h('div', { class: 'editor-main' }, page, error)), [
    { label: 'Cancel' },
    { label: 'Save', onClick: () => save(false) },
    { label: 'Save and connect', kind: 'primary', onClick: () => save(true) },
  ], { wide: true });
  return result;
}
