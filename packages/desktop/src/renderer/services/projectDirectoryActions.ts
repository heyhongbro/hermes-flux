/**
 * 项目工作目录树浏览器与文件夹 CRUD 动作装配器
 * (packages/desktop/src/renderer/services/projectDirectoryActions.ts)
 *
 * 【设计意图 (Why)】
 *   将 SettingsActions 中的目录浏览、新建子目录与文件夹重命名动作从 `settingsDataService.ts`
 *   抽离为独立高内聚模块，确保 `settingsDataService.ts` 严格维持在 1500 行门禁以内，
 *   并复用 Core `directoryPickerService` 的远端/回环隔离边界与 shell 安全转义。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. `settingsDataService.ts` 已接近 1500 行静态门禁上限，新增逻辑不得继续堆叠在同文件中；
 *   2. `shell.exec` 契约只在连接就绪时可调，断连态必须显式返回错误而非静默吞没。
 *
 * 【约束与规则 (Rules)】
 *   - 单向依赖：严禁反向 import `../index.js`；
 *   - 0 `as any`，全部异步交互经 PAL 与 `HermesGatewayClient` 桥接。
 */

import {
  browseProjectDirectory,
  createProjectDirectory,
  renameProjectDirectory,
  type CapabilityWriteFence,
  type FsRenameCapabilityState,
  type GatewayRuntimeSlot,
  type HermesGatewayClient,
  type ProjectDirectorySource,
} from '@hermes-flux/core';
import type { SettingsActions } from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';
import type { AppState } from '../state/appState.js';

export interface ProjectDirectoryActionsDeps {
  readonly getState: () => AppState;
  readonly getSelectedGatewayId?: () => string;
  readonly getTargetProfile?: () => string;
  readonly getGatewaySlot?: (gatewayId?: string) => GatewayRuntimeSlot | undefined;
  readonly getGatewayClient: () => HermesGatewayClient | null;
  readonly getGatewayUrl?: () => string;
  readonly isGatewayConnected?: () => boolean;
  readonly getDesktopApi?: () => HermesDesktopBridge | undefined;
  readonly getEffectiveUrl: (url: string) => string;
  readonly getFsRenameCapability?: (profile: string) => FsRenameCapabilityState;
  readonly ensureProfileFsRenameCapability?: (
    slot: GatewayRuntimeSlot,
    profile: string,
  ) => Promise<FsRenameCapabilityState>;
  readonly onFsRenameCapabilityUpdate?: (
    profile: string,
    nextState: FsRenameCapabilityState,
    reason?: string,
  ) => void;
}

export function createProjectDirectoryActions(
  deps: ProjectDirectoryActionsDeps,
): Pick<
  SettingsActions,
  'onBrowseProjectDirectory' | 'onCreateProjectDirectory' | 'onRenameProjectDirectory'
> {
  const resolveGatewayUrl = (): string => {
    const raw = deps.getGatewayUrl ? deps.getGatewayUrl() : deps.getState().gatewayUrl;
    return deps.getEffectiveUrl(raw);
  };

  const resolveProfile = (): string => {
    const fromDeps = deps.getTargetProfile?.().trim();
    if (fromDeps) return fromDeps;
    return deps.getState().profileName?.trim() || 'default';
  };

  function captureBoundGatewayContext() {
    const targetProfile = resolveProfile();
    const capturedGwId = deps.getSelectedGatewayId?.() || '';
    const capturedSlot = deps.getGatewaySlot?.(capturedGwId || undefined);
    const capturedUrl = capturedSlot
      ? deps.getEffectiveUrl(capturedSlot.activeEndpointUrl || capturedSlot.config.url)
      : resolveGatewayUrl();
    const capturedClient = capturedSlot ? capturedSlot.client : deps.getGatewayClient();
    const capturedConnected = capturedSlot
      ? capturedSlot.connected
      : deps.isGatewayConnected
        ? deps.isGatewayConnected()
        : deps.getState().gatewayConnected;
    const initialFence: CapabilityWriteFence | null = capturedSlot?.capabilityStore
      ? capturedSlot.capabilityStore.captureWriteFence(capturedSlot.gatewayId, targetProfile)
      : null;

    const isStillActiveBinding = (): boolean => {
      if (capturedGwId && deps.getSelectedGatewayId && deps.getSelectedGatewayId() !== capturedGwId) {
        return false;
      }
      if (resolveProfile() !== targetProfile) {
        return false;
      }
      if (capturedSlot && deps.getGatewaySlot) {
        const currentSlot = deps.getGatewaySlot(capturedGwId || capturedSlot.gatewayId);
        if (currentSlot !== capturedSlot) return false;
      }
      if (capturedSlot && capturedSlot.client !== capturedClient) {
        return false;
      }
      if (capturedSlot?.capabilityStore && initialFence) {
        const curProf = capturedSlot.capabilityStore.getProfile(capturedSlot.gatewayId);
        if (
          curProf.clientInstanceId !== initialFence.clientInstanceId ||
          curProf.socketGeneration !== initialFence.socketGeneration
        ) {
          return false;
        }
      }
      return true;
    };

    const buildBoundTransport = (activeFence: CapabilityWriteFence | null) => {
      const isFenceActive = (): boolean =>
        isStillActiveBinding() &&
        (!capturedSlot?.capabilityStore ||
          !activeFence ||
          capturedSlot.capabilityStore.isFenceValid(activeFence));

      const rawDesktopApi = deps.getDesktopApi?.();
      const boundPlatformBridge = rawDesktopApi?.httpProxy
        ? {
            ...rawDesktopApi,
            httpProxy: async (req: Parameters<NonNullable<HermesDesktopBridge['httpProxy']>>[0]) => {
              if (!isFenceActive()) {
                throw new Error('GATEWAY_SWITCHED');
              }
              return await rawDesktopApi.httpProxy!({
                ...req,
                baseUrl: capturedUrl,
                ...(capturedSlot?.ticket ? { ticket: capturedSlot.ticket } : {}),
              });
            },
          }
        : capturedSlot?.restProxy
          ? {
              ...(rawDesktopApi ?? {}),
              httpProxy: async (req: {
                baseUrl: string;
                path: string;
                method?: string;
                params?: Record<string, string>;
                body?: unknown;
              }) => {
                if (!isFenceActive()) {
                  throw new Error('GATEWAY_SWITCHED');
                }
                return await capturedSlot.restProxy({
                  path: req.path,
                  method: req.method,
                  params: req.params,
                  body: req.body,
                });
              },
            }
          : rawDesktopApi;

      const boundExecShell =
        capturedClient && capturedConnected
          ? async (command: string, overrideProfile?: string) => {
              if (!isFenceActive()) {
                throw new Error('GATEWAY_SWITCHED');
              }
              return await capturedClient.request<{
                stdout?: string;
                stderr?: string;
                code?: number;
              }>('shell.exec', {
                command,
                profile: overrideProfile || targetProfile || 'default',
              });
            }
          : undefined;

      return { isFenceActive, boundPlatformBridge, boundExecShell };
    };

    return {
      targetProfile,
      capturedGwId,
      capturedSlot,
      capturedUrl,
      initialFence,
      isStillActiveBinding,
      buildBoundTransport,
    };
  }

  return {
    onBrowseProjectDirectory: async (dirPath) => {
      const bound = captureBoundGatewayContext();
      const initialCap = bound.capturedSlot?.capabilityStore
        ? bound.capturedSlot.capabilityStore.getProfileCapabilities(
            bound.capturedSlot.gatewayId,
            bound.targetProfile,
          ).fsRename
        : undefined;
      const needsNegotiation = Boolean(
        bound.capturedSlot &&
          deps.ensureProfileFsRenameCapability &&
          initialCap !== 'supported' &&
          initialCap !== 'denied' &&
          initialCap !== 'legacy',
      );
      let fsCap: FsRenameCapabilityState | undefined = initialCap;
      if (bound.capturedSlot && deps.ensureProfileFsRenameCapability) {
        fsCap = await deps.ensureProfileFsRenameCapability(bound.capturedSlot, bound.targetProfile);
      } else if (fsCap === undefined && deps.getFsRenameCapability) {
        fsCap = deps.getFsRenameCapability(bound.targetProfile);
      }
      if (
        !bound.isStillActiveBinding() ||
        (!needsNegotiation &&
          bound.capturedSlot?.capabilityStore &&
          bound.initialFence &&
          !bound.capturedSlot.capabilityStore.isFenceValid(bound.initialFence))
      ) {
        return {
          ok: false,
          error: 'GATEWAY_SWITCHED',
          currentPath: '',
          rootPath: '',
          entries: [],
          source: 'gateway_api',
          canCreate: false,
          canRename: false,
        };
      }
      const activeFence =
        needsNegotiation && bound.capturedSlot?.capabilityStore
          ? bound.capturedSlot.capabilityStore.captureWriteFence(
              bound.capturedSlot.gatewayId,
              bound.targetProfile,
            )
          : bound.initialFence;
      const { isFenceActive, boundPlatformBridge, boundExecShell } =
        bound.buildBoundTransport(activeFence);
      const browseResult = await browseProjectDirectory(dirPath, {
        platformBridge: boundPlatformBridge,
        gatewayUrl: bound.capturedUrl,
        profile: bound.targetProfile,
        ...(fsCap !== undefined ? { fsRenameCapability: fsCap } : {}),
        execShell: boundExecShell,
      });
      if (!isFenceActive()) {
        return {
          ok: false,
          error: 'GATEWAY_SWITCHED',
          currentPath: '',
          rootPath: '',
          entries: [],
          source: 'gateway_api',
          canCreate: false,
          canRename: false,
        };
      }
      return browseResult;
    },

    onCreateProjectDirectory: async (
      parentPath,
      folderName,
      options?: { source?: ProjectDirectorySource; lockedRoot?: string | null },
    ) => {
      const bound = captureBoundGatewayContext();
      const { isFenceActive, boundPlatformBridge, boundExecShell } = bound.buildBoundTransport(
        bound.initialFence,
      );
      const createResult = await createProjectDirectory(parentPath, folderName, {
        platformBridge: boundPlatformBridge,
        gatewayUrl: bound.capturedUrl,
        profile: bound.targetProfile,
        source: options?.source,
        lockedRoot: options?.lockedRoot,
        execShell: boundExecShell,
      });
      if (!isFenceActive()) {
        return { ok: false, error: 'GATEWAY_SWITCHED' };
      }
      return createResult;
    },

    onRenameProjectDirectory: async (
      dirPath,
      newName,
      options?: { source?: ProjectDirectorySource; lockedRoot?: string | null },
    ) => {
      const bound = captureBoundGatewayContext();
      const initialCap = bound.capturedSlot?.capabilityStore
        ? bound.capturedSlot.capabilityStore.getProfileCapabilities(
            bound.capturedSlot.gatewayId,
            bound.targetProfile,
          ).fsRename
        : undefined;
      const needsNegotiation = Boolean(
        bound.capturedSlot &&
          deps.ensureProfileFsRenameCapability &&
          initialCap !== 'supported' &&
          initialCap !== 'denied' &&
          initialCap !== 'legacy',
      );
      let fsCap: FsRenameCapabilityState = initialCap ?? 'unknown';
      if (bound.capturedSlot && deps.ensureProfileFsRenameCapability) {
        fsCap = await deps.ensureProfileFsRenameCapability(bound.capturedSlot, bound.targetProfile);
      } else if (initialCap === undefined && deps.getFsRenameCapability) {
        fsCap = deps.getFsRenameCapability(bound.targetProfile);
      }

      if (!bound.isStillActiveBinding()) {
        return { ok: false, error: 'GATEWAY_SWITCHED' };
      }
      if (
        !needsNegotiation &&
        bound.capturedSlot?.capabilityStore &&
        bound.initialFence &&
        !bound.capturedSlot.capabilityStore.isFenceValid(bound.initialFence)
      ) {
        return { ok: false, error: 'GATEWAY_SWITCHED' };
      }
      if (needsNegotiation && bound.capturedSlot?.capabilityStore) {
        const currentStoredCap = bound.capturedSlot.capabilityStore.getProfileCapabilities(
          bound.capturedSlot.gatewayId,
          bound.targetProfile,
        ).fsRename;
        if (currentStoredCap === 'unknown' && fsCap !== 'unknown') {
          return { ok: false, error: 'GATEWAY_SWITCHED' };
        }
      }

      const activeFence: CapabilityWriteFence | null =
        needsNegotiation && bound.capturedSlot?.capabilityStore
          ? bound.capturedSlot.capabilityStore.captureWriteFence(
              bound.capturedSlot.gatewayId,
              bound.targetProfile,
            )
          : bound.initialFence;
      const { isFenceActive, boundPlatformBridge, boundExecShell } =
        bound.buildBoundTransport(activeFence);

      const renameResult = await renameProjectDirectory(dirPath, newName, {
        platformBridge: boundPlatformBridge,
        gatewayUrl: bound.capturedUrl,
        profile: bound.targetProfile,
        source: options?.source,
        lockedRoot: options?.lockedRoot,
        fsRenameCapability: fsCap,
        onFsRenameCapabilityUpdate: (nextState, reason) => {
          if (bound.capturedSlot?.capabilityStore && activeFence) {
            bound.capturedSlot.capabilityStore.recordProbeResult(activeFence, {
              capability: 'fsRename',
              ok: nextState === 'supported',
              fsRenameState: nextState,
              ...(reason ? { error: { status: 501, detail: reason } } : {}),
            });
            return;
          }
          deps.onFsRenameCapabilityUpdate?.(bound.targetProfile, nextState, reason);
        },
        execShell: boundExecShell,
      });

      if (!isFenceActive()) {
        return { ok: false, error: 'GATEWAY_SWITCHED' };
      }
      return renameResult;
    },
  };
}
