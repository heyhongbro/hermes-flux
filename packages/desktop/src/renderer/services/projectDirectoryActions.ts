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

  function buildExecShell(targetProfile: string) {
    const client = deps.getGatewayClient();
    const state = deps.getState();
    const connected = deps.isGatewayConnected ? deps.isGatewayConnected() : state.gatewayConnected;
    if (!client || !connected) return undefined;
    return async (command: string, overrideProfile?: string) =>
      await client.request<{ stdout?: string; stderr?: string; code?: number }>('shell.exec', {
        command,
        profile: overrideProfile || targetProfile || 'default',
      });
  }

  return {
    onBrowseProjectDirectory: async (dirPath) => {
      const targetProfile = resolveProfile();
      const gwId = deps.getSelectedGatewayId?.() || '';
      const slot = deps.getGatewaySlot?.(gwId || undefined);
      let fsCap: FsRenameCapabilityState | undefined;
      if (slot && deps.ensureProfileFsRenameCapability) {
        fsCap = await deps.ensureProfileFsRenameCapability(slot, targetProfile);
      } else if (slot?.capabilityStore) {
        fsCap = slot.capabilityStore.getProfileCapabilities(slot.gatewayId, targetProfile).fsRename;
      } else if (deps.getFsRenameCapability) {
        fsCap = deps.getFsRenameCapability(targetProfile);
      }
      return await browseProjectDirectory(dirPath, {
        platformBridge: deps.getDesktopApi?.(),
        gatewayUrl: resolveGatewayUrl(),
        profile: targetProfile,
        ...(fsCap !== undefined ? { fsRenameCapability: fsCap } : {}),
        execShell: buildExecShell(targetProfile),
      });
    },

    onCreateProjectDirectory: async (
      parentPath,
      folderName,
      options?: { source?: ProjectDirectorySource; lockedRoot?: string | null },
    ) => {
      const targetProfile = resolveProfile();
      return await createProjectDirectory(parentPath, folderName, {
        platformBridge: deps.getDesktopApi?.(),
        gatewayUrl: resolveGatewayUrl(),
        profile: targetProfile,
        source: options?.source,
        lockedRoot: options?.lockedRoot,
        execShell: buildExecShell(targetProfile),
      });
    },

    onRenameProjectDirectory: async (
      dirPath,
      newName,
      options?: { source?: ProjectDirectorySource; lockedRoot?: string | null },
    ) => {
      // 派发前锁定目标网关、Slot、URL、RPC Client 与写围栏，任何 await 后若已切走则直接中止，严禁把请求发往新网关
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

      let fsCap: FsRenameCapabilityState = 'unknown';
      if (capturedSlot && deps.ensureProfileFsRenameCapability) {
        fsCap = await deps.ensureProfileFsRenameCapability(capturedSlot, targetProfile);
      } else if (capturedSlot?.capabilityStore) {
        fsCap = capturedSlot.capabilityStore.getProfileCapabilities(
          capturedSlot.gatewayId,
          targetProfile,
        ).fsRename;
      } else if (deps.getFsRenameCapability) {
        fsCap = deps.getFsRenameCapability(targetProfile);
      }

      if (!isStillActiveBinding()) {
        return { ok: false, error: 'GATEWAY_SWITCHED' };
      }

      const capturedFence: CapabilityWriteFence | null = capturedSlot?.capabilityStore
        ? capturedSlot.capabilityStore.captureWriteFence(capturedSlot.gatewayId, targetProfile)
        : null;
      const isFenceActive = (): boolean =>
        isStillActiveBinding() &&
        (!capturedSlot?.capabilityStore ||
          !capturedFence ||
          capturedSlot.capabilityStore.isFenceValid(capturedFence));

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

      const renameResult = await renameProjectDirectory(dirPath, newName, {
        platformBridge: boundPlatformBridge,
        gatewayUrl: capturedUrl,
        profile: targetProfile,
        source: options?.source,
        lockedRoot: options?.lockedRoot,
        fsRenameCapability: fsCap,
        onFsRenameCapabilityUpdate: (nextState, reason) => {
          if (capturedSlot?.capabilityStore && capturedFence) {
            capturedSlot.capabilityStore.recordProbeResult(capturedFence, {
              capability: 'fsRename',
              ok: nextState === 'supported',
              fsRenameState: nextState,
              ...(reason ? { error: { status: 501, detail: reason } } : {}),
            });
            return;
          }
          deps.onFsRenameCapabilityUpdate?.(targetProfile, nextState, reason);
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
