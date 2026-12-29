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
      const targetProfile = resolveProfile();
      const capturedGwId = deps.getSelectedGatewayId?.() || '';
      const capturedSlot = deps.getGatewaySlot?.(capturedGwId || undefined);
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
      // 派发 POST /api/fs/rename 前锁定目标 slot 与写围栏，严禁响应回来后再重查当前选中网关
      const capturedFence: CapabilityWriteFence | null = capturedSlot?.capabilityStore
        ? capturedSlot.capabilityStore.captureWriteFence(capturedSlot.gatewayId, targetProfile)
        : null;

      return await renameProjectDirectory(dirPath, newName, {
        platformBridge: deps.getDesktopApi?.(),
        gatewayUrl: resolveGatewayUrl(),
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
        execShell: buildExecShell(targetProfile),
      });
    },
  };
}
