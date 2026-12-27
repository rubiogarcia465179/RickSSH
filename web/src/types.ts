// Shapes shared with the .NET side (System.Text.Json web defaults: camelCase, enums as names).

export type AuthKind = 'Auto' | 'Password' | 'PrivateKey' | 'KeyboardInteractive' | 'Agent';
export type TunnelKind = 'Local' | 'Remote' | 'Dynamic';
export type ShellIntegrationMode = 'Auto' | 'On' | 'Off';

export interface TunnelSpec {
  id: string;
  kind: TunnelKind;
  bindHost: string;
  bindPort: number;
  destHost?: string | null;
  destPort: number;
  autoStart: boolean;
  description?: string | null;
}

export interface X11Settings {
  enabled: boolean;
  localDisplay: number;
  remoteDisplay: number;
}

export interface AdvancedSettings {
  terminalType: string;
  keepAliveSeconds: number;
  connectTimeoutSeconds: number;
  shellIntegration: ShellIntegrationMode;
  startupCommand?: string | null;
  autoReconnect: boolean;
  preferFastCiphers: boolean;
  allowLegacyAlgorithms: boolean;
  alwaysNewConnection: boolean;
  /** The shell runs in tmux on the server and survives a lost connection. */
  persistent?: boolean;
  environment: Record<string, string>;
}

export interface Profile {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  folderId?: string | null;
  spaceId?: string | null;
  /** Position in "my own order" (drag and drop) mode. */
  sortOrder?: number;
  auth: AuthKind;
  /** With 'Agent': fingerprint of the key to use; null = the agent's first keys. */
  agentKey?: string | null;
  /** A shell of this computer ("pwsh", "wsl:Ubuntu") instead of a server. */
  localShell?: string | null;
  privateKeyPath?: string | null;
  publicKey?: string | null;
  jumpSessionId?: string | null;
  /** SSH bridges in order from this PC outwards (replaces jumpSessionId when set). */
  bridges?: BridgeHop[];
  tunnels: TunnelSpec[];
  x11: X11Settings;
  advanced: AdvancedSettings;
  color?: string | null;
  notes?: string | null;
  lastConnected?: string | null;
  hasSavedPassword: boolean;
  hasSavedPassphrase: boolean;
  hasVaultKey: boolean;
}

export interface Folder {
  id: string;
  name: string;
  parentId?: string | null;
  spaceId?: string | null;
  sortOrder?: number;
  expanded: boolean;
}

/** A session tab: Work, Home, Local, VPN, ... */
export interface Space {
  id: string;
  name: string;
}

export interface LocalAddress {
  adapter: string;
  kind: 'ethernet' | 'wifi' | 'vpn' | 'virtual' | 'other';
  address: string;
  iPv6: boolean;
}

export interface ProfileDoc {
  version: number;
  spaces: Space[];
  folders: Folder[];
  sessions: Profile[];
}

export interface TerminalInfo {
  id: string;
  profileId: string;
  name: string;
  host: string;
  groupAddress: string;
  serverVersion: string;
  cipher: string;
  keyExchange: string;
  hostKeyAlgorithm: string;
  postQuantum: boolean;
  shellIntegration: boolean;
  /** Windows build number for a shell of this computer; 0 = a server. */
  localBuild?: number;
}

/** A shell of this computer (rpc local.list). */
export interface LocalShell {
  key: string;
  name: string;
}

/** A key in the SSH agent (rpc keys.agent). */
export interface AgentKey {
  fingerprint: string;
  type: string;
  comment: string;
  hardware: boolean;
  publicKey: string;
}

export interface RemoteEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  isLink: boolean;
  size: number;
  modified: string;
  permissions: string;
}

export interface TransferProgress {
  id: string;
  direction: 'Upload' | 'Download';
  label: string;
  bytesDone: number;
  bytesTotal: number;
  filesDone: number;
  filesTotal: number;
  state: 'running' | 'done' | 'failed' | 'cancelled';
  error?: string | null;
  bytesPerSecond: number;
  destination: string;
}

export interface TunnelStatus {
  spec: TunnelSpec;
  running: boolean;
  error?: string | null;
  boundPort: number;
}

export interface GeneratedKey {
  privateKeyPem: string;
  publicKeyLine: string;
  fingerprint: string;
}

/** Secrets sent with a profile save: absent = keep, null = delete, string = set. */
/** A machine on the way: a saved session, or typed in place (its password is in the vault). */
export interface BridgeHop {
  id: string;
  sessionId?: string | null;
  host: string;
  port: number;
  username: string;
  hasSavedPassword?: boolean;
}

/** The bridges a session goes through (the list, or the older single bridge). */
export function routeOf(p: Profile): BridgeHop[] {
  if (p.bridges?.length) return p.bridges;
  return p.jumpSessionId ? [{ id: 'jump', sessionId: p.jumpSessionId, host: '', port: 22, username: '' }] : [];
}

export interface SecretChanges {
  /** Typed-in bridges: hop id → password (null = forget). */
  bridges?: Record<string, string | null>;
  password?: string | null;
  passphrase?: string | null;
  privateKey?: string | null;
}

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
}

export function blankProfile(folderId: string | null, spaceId: string | null = null): Profile {
  return {
    id: newId(),
    name: '',
    host: '',
    port: 22,
    username: '',
    folderId,
    spaceId,
    auth: 'Auto',
    privateKeyPath: null,
    publicKey: null,
    jumpSessionId: null,
    bridges: [],
    tunnels: [],
    x11: { enabled: false, localDisplay: 0, remoteDisplay: 10 },
    advanced: {
      terminalType: 'xterm-256color',
      keepAliveSeconds: 30,
      connectTimeoutSeconds: 10,
      shellIntegration: 'Auto',
      startupCommand: null,
      autoReconnect: true,
      preferFastCiphers: true,
      allowLegacyAlgorithms: false,
      alwaysNewConnection: false,
      persistent: false,
      environment: {},
    },
    color: null,
    notes: null,
    lastConnected: null,
    hasSavedPassword: false,
    hasSavedPassphrase: false,
    hasVaultKey: false,
  };
}

/** CPU, memory and disk of a Linux server (rpc server.stats). */
export interface ServerStats {
  cpuPercent: number | null;
  memUsedKb: number;
  memTotalKb: number;
  diskUsedKb: number;
  diskTotalKb: number;
  load1: number;
  cores: number;
}
