/**
 * Platform Abstraction Layer (PAL) - Platform Bridge Interface
 * Unified contract for Desktop (Electron/Tauri), Mobile (Expo/Capacitor), and Web.
 */

export type PlatformType = 'windows' | 'macos' | 'linux' | 'ios' | 'android' | 'web';

export interface SystemInfo {
  platform: PlatformType;
  arch: string;
  osVersion: string;
  appVersion: string;
  isDesktop: boolean;
  isMobile: boolean;
  isWeb: boolean;
}

export interface WindowControlState {
  isMaximized: boolean;
  isMinimized?: boolean;
  isFullScreen?: boolean;
  isFocused?: boolean;
}

export interface WorkspaceDirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size?: number;
  modifiedAt?: number;
}

export type GatewayVersionSource = 'status' | 'fallback';

export interface GatewayVerifiedStatusMetadata {
  readonly fsRename?: boolean;
  readonly fsRenamePending?: boolean;
  readonly configUnset?: readonly string[];
}

export interface GatewayStatusCapabilityExtras {
  readonly profileImport?: boolean;
  readonly privateLaunch?: boolean;
  readonly launchLink?: boolean;
  readonly boundHost?: string;
  readonly authProviders?: readonly string[];
  readonly authFlows?: readonly string[];
}

export interface GatewayAuthResult {
  ok: boolean;
  message: string;
  latency: number;
  ticket?: string;
  version?: string;
  rawVersion?: string | null;
  versionSource?: GatewayVersionSource;
  installId?: string;
  authError?: boolean;
  originRejected?: boolean;
  authRequired?: boolean;
  hasReusableSession?: boolean;
  statusVerified?: boolean;
  statusMetadata?: GatewayVerifiedStatusMetadata;
  statusExtras?: GatewayStatusCapabilityExtras;
}

export interface GatewayProcessStatus {
  running: boolean;
  pid?: number;
  port: number;
  url: string;
  latencyMs?: number;
  uptimeSeconds?: number;
  version?: string;
  lastHeartbeat?: number;
}

export interface RegisterPreviewSessionOptions {
  entryPath: string;
  entryContent: string;
  workspaceRoot?: string;
  gatewayUrl?: string;
  profile?: string;
  sessionId?: string;
  source?: 'session_tool' | 'local_fs' | 'remote_http' | 'gateway_api' | 'fallback';
}

export interface PreviewSessionRegistration {
  token: string;
  entryUrl: string;
}

export interface PreviewSessionRegistrationRejection {
  ok: false;
  reason: 'root-scope' | 'unavailable';
}

export type PreviewSessionRegistrationResult =
  | (PreviewSessionRegistration & { ok?: true })
  | PreviewSessionRegistrationRejection
  | null;

export interface SaveFileItemOptions {
  fileName: string;
  content: string;
  isBase64?: boolean;
  sourcePath?: string;
  remoteUrl?: string;
}

export interface SaveFilesBatchResult {
  success: boolean;
  canceled?: boolean;
  savedCount: number;
  failedCount: number;
  directory?: string;
  filePaths?: string[];
  errors?: string[];
  error?: string;
}

export interface ShareFilesResult {
  success: boolean;
  canceled?: boolean;
  sharedCount?: number;
  error?: string;
}

export interface IPlatformBridge {
  getSystemInfo(): Promise<SystemInfo>;
  
  // Window management (Desktop & Modal hosts)
  minimize(): Promise<void>;
  maximize(): Promise<boolean | void>;
  unmaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  isFullScreen?(): Promise<boolean>;
  onWindowStateChange(callback: (state: WindowControlState) => void): () => void;
  /**
   * 物理激活应用原生宿主窗口 (Win32 SetForegroundWindow / SetFocus)。
   * 【设计意图 (Why)】
   * 规避模态对话框或跨系统事件后 Chromium 宿主窗口脱敏导致光标静默抑制。
   */
  activateWindow?(): Promise<void>;
  
  // Gateway & Proxy operations
  getDefaultGatewayConfig?(): Promise<{ url: string; key: string; profile: string }>;
  authenticateGateway?(options: {
    url: string;
    username?: string;
    password?: string;
    probeOnly?: boolean;
  }): Promise<GatewayAuthResult>;
  httpProxy?(options: {
    baseUrl: string;
    path: string;
    method?: string;
    token?: string;
    ticket?: string;
    body?: unknown;
    params?: unknown;
    headers?: Readonly<Record<string, string>>;
    maxInlineBytes?: number;
    noRetry?: boolean;
  }): Promise<unknown>;

  // Native Shell & Dialogs
  openExternal(url: string, content?: string): Promise<void>;
  openFileDialog?(): Promise<string[] | null>;
  listDirectory?(dirPath?: string): Promise<WorkspaceDirEntry[] | null>;
  createDirectory?(parentDir: string, folderName: string): Promise<{ ok: boolean; path?: string; error?: string }>;
  renameDirectory?(dirPath: string, newName: string): Promise<{ ok: boolean; path?: string; error?: string }>;
  readFile?(filePath: string): Promise<string | null>;
  resolveMediaStreamUrl?(options: {
    filePath: string;
    gatewayUrl?: string;
    profile?: string;
    sessionId?: string;
  }): Promise<string | null>;
  registerPreviewSession?(options: RegisterPreviewSessionOptions): Promise<PreviewSessionRegistrationResult>;
  revokePreviewSession?(token: string): Promise<void>;
  saveFile?(options: SaveFileItemOptions): Promise<{ success: boolean; canceled?: boolean; filePath?: string; error?: string }>;
  saveFilesBatch?(options: { items: SaveFileItemOptions[]; title?: string }): Promise<SaveFilesBatchResult>;
  shareFiles?(options: { items: SaveFileItemOptions[]; title?: string; dialogTitle?: string }): Promise<ShareFilesResult>;
  showSaveDialog?(options: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>;
  showOpenDialog?(options: { title?: string; properties?: string[]; filters?: { name: string; extensions: string[] }[] }): Promise<string[] | null>;

  // Native Clipboard Operations
  clipboardWrite?(text: string): Promise<boolean>;
  clipboardRead?(): Promise<string>;

  // OS Secure Credential Store (safeStorage / Keychain / Keystore)
  setGatewaySecret?(key: string, value: string): Promise<boolean>;
  getGatewaySecret?(key: string): Promise<string | null>;
  deleteGatewaySecret?(key: string): Promise<boolean>;
}
