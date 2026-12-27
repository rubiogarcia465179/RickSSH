import { rpc } from '../bridge';
import { clear, h } from '../dom';
import { confirmDialog, toast } from './dialogs';

interface SyncStatus {
  enabled: boolean;
  folder?: string | null;
  includeSecrets: boolean;
  lastSync?: string | null;
  error?: string | null;
}

/** Settings › Sessions: the same sessions on several computers, through one encrypted file. It takes effect at once (not on Save). */
export function syncSettings(): HTMLElement {
  const box = h('fieldset', {}, h('legend', {}, 'Sync between computers'));
  const body = h('div', { class: 'form' });
  box.append(body);

  const show = (st: SyncStatus) => {
    let folder = st.folder ?? '';
    let passphrase = '';
    let repeat = '';
    let includeSecrets = st.includeSecrets;
    const path = h('input', { class: 'input', value: folder, readonly: true, placeholder: 'Choose a folder in OneDrive, Dropbox, a network share…' });
    const error = h('div', { class: 'form-error', role: 'alert' }, st.error ?? '');
    const run = async (button: HTMLButtonElement, method: string, params: Record<string, unknown>, done: string) => {
      button.disabled = true;
      error.textContent = '';
      try {
        const next = await rpc<SyncStatus>(method, params);
        toast(done, 'success');
        show(next);
      } catch (e) {
        error.textContent = (e as Error).message;
        button.disabled = false;
      }
    };
    clear(body);
    if (st.enabled) {
      body.append(
        h('p', { class: 'hint' }, `On, in ${st.folder}. ${st.includeSecrets ? 'Passwords and keys are included.' : 'Passwords and keys stay on each computer.'} ${st.lastSync ? `Last sync: ${new Date(st.lastSync).toLocaleString()}.` : ''}`),
        h('div', { class: 'button-row' },
          h('button', { class: 'btn plain small', onClick: (e: MouseEvent) => void run(e.currentTarget as HTMLButtonElement, 'sync.now', {}, 'Sessions synced.') }, 'Sync now'),
          h('button', { class: 'btn plain small', onClick: (e: MouseEvent) => void run(e.currentTarget as HTMLButtonElement, 'sync.enable', { folder: st.folder, includeSecrets: !st.includeSecrets }, 'Changed.') },
            st.includeSecrets ? 'Stop including passwords and keys' : 'Include passwords and keys'),
          h('button', { class: 'btn plain small', onClick: async (e: MouseEvent) => {
            const button = e.currentTarget as HTMLButtonElement;
            if (await confirmDialog('Turn off sync', 'This computer stops syncing. Its sessions and the shared file stay as they are.', 'Turn off')) await run(button, 'sync.disable', {}, 'Sync is off on this computer.');
          } }, 'Turn off')),
        error);
      return;
    }
    const secret = (label: string, set: (v: string) => void) => h('label', { class: 'field' }, h('span', {}, label),
      h('input', { class: 'input', type: 'password', autocomplete: 'new-password', onInput: (e: Event) => set((e.target as HTMLInputElement).value) }));
    body.append(
      h('p', { class: 'hint' }, 'Keeps sessions the same on all your computers through one encrypted file in a folder they share. Use the same folder and passphrase on each. Nobody can recover the passphrase for you.'),
      h('div', { class: 'row2 grow' },
        h('label', { class: 'field' }, h('span', {}, 'Folder'), path),
        h('button', { class: 'btn plain', onClick: async () => {
          const picked = await rpc<string | null>('dialog.openFolder', { title: 'Folder shared between your computers' });
          if (picked) path.value = folder = picked;
        } }, 'Browse...')),
      h('div', { class: 'row2' }, secret('Passphrase (12 characters or more)', (v) => (passphrase = v)), secret('Repeat it', (v) => (repeat = v))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: includeSecrets, onChange: (e: Event) => (includeSecrets = (e.target as HTMLInputElement).checked) }),
        h('span', {}, 'Include saved passwords and keys')),
      h('div', { class: 'button-row' }, h('button', { class: 'btn plain small', onClick: (e: MouseEvent) => {
        if (!folder) error.textContent = 'Choose a folder first.';
        else if (passphrase !== repeat) error.textContent = 'The two passphrases are different.';
        else void run(e.currentTarget as HTMLButtonElement, 'sync.enable', { folder, passphrase, includeSecrets }, 'Sync is on.');
      } }, 'Turn on')),
      error);
  };

  void rpc<SyncStatus>('sync.status').then(show).catch((e) => body.append(h('div', { class: 'form-error' }, (e as Error).message)));
  return box;
}
