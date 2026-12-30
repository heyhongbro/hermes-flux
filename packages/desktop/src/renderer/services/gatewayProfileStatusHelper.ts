/**
 * Fenced Profile-Scoped Gateway Status Negotiation & Project Directory Wiring
 * (packages/desktop/src/renderer/services/gatewayProfileStatusHelper.ts)
 *
 * 【设计意图 (Why)】
 *   1. 将按 `(gatewayId, profile)` 发起已核验 `GET /api/status?profile=<profile>` 的逻辑抽离，
 *      确保非 `default` Profile（如 `work` / `ops`）独立协商 `fsRename` 而不借用 `default` 态；
 *   2. 在派发异步 `POST /api/fs/rename` 或 `/api/status` 前预先捕获完整 `CapabilityWriteFence`
 *      （含 `gatewayId`/`profile`/`clientInstanceId`/`socketGeneration`/`transportKind`/`invalidationVersion`），
 *      杜绝跨网关切换或迟到 501 响应误伤目标网关能力态；
 *   3. 为 `ProjectDirectoryPicker` 提供真实的刷新状态与重新认证恢复动作，同时将
 *      `settingsDataService.ts` 保持在 1500 行上限以内。
 */

import {
  isCredibleGatewayStatusPayload,
  parseGatewayStatusSnapshot,
  resolveTransportKind,
  type CapabilityWriteFence,
  type FsRenameCapabilityState,
  type GatewayCapabilityProfile,
  type GatewayRuntimeSlot,
  type HermesGatewayClient,
  type ProfileScopedCapabilities,
} from '@hermes-flux/core';
import type { SettingsActions } from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';
import type { AppState } from '../state/appState.js';
import { createProjectDirectoryActions } from './projectDirectoryActions.js';

export interface ProfileStatusRefreshResult {
  readonly ok: boolean;
  readonly aborted?: boolean;
  readonly fence?: CapabilityWriteFence | null;
  readonly profileCapabilities?: ProfileScopedCapabilities;
  readonly capabilityProfile?: GatewayCapabilityProfile;
  readonly message?: string;
}

/**
 * 对指定 `(slot, profile)` 发起带围栏校验的 `GET /api/status?profile=<profile>`，
 * 验证通过后以捕获的 `fence` 原子写入 `capabilityStore`（围栏过期则安全丢弃）。
 */
export async function fetchVerifiedProfileStatus(
  slot: GatewayRuntimeSlot,
  profile: string,
  deps: {
    readonly getDesktopApi?: () => HermesDesktopBridge | undefined;
    readonly getEffectiveUrl: (url: string) => string;
  },
): Promise<ProfileStatusRefreshResult> {
  const store = slot.capabilityStore;
  if (!store) {
    return { ok: false, message: 'Capability store unavailable' };
  }
  const targetProfile = profile.trim() || 'default';
  const fence: CapabilityWriteFence = store.captureWriteFence(slot.gatewayId, targetProfile);
  const statusSeq = store.allocateStatusRequestSeq(slot.gatewayId, targetProfile);
  const baseUrl = deps.getEffectiveUrl(slot.activeEndpointUrl || slot.config.url);

  let raw: unknown;
  try {
    if (slot.restProxy) {
      raw = await slot.restProxy({
        path: '/api/status',
        method: 'GET',
        params: { profile: targetProfile },
        noRetry: true,
      });
    } else {
      const desktopApi = deps.getDesktopApi?.();
      if (!desktopApi?.httpProxy || !baseUrl) {
        return { ok: false, message: 'RECOVERY_STATUS_FAILED' };
      }
      raw = await desktopApi.httpProxy({
        baseUrl,
        path: '/api/status',
        method: 'GET',
        ticket: slot.ticket,
        params: { profile: targetProfile },
        noRetry: true,
      });
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isAuthErr = /\b40[13]\b/.test(rawMsg);
    return { ok: false, message: isAuthErr ? 'RECOVERY_AUTH_FAILED' : 'RECOVERY_STATUS_FAILED' };
  }

  if (
    !store.isFenceValid(fence) ||
    statusSeq < store.getLatestAppliedStatusSeq(slot.gatewayId, targetProfile)
  ) {
    return { ok: false, aborted: true, message: 'RECOVERY_STATUS_ABORTED' };
  }

  let payload: unknown = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    // gate-degrade: 非 JSON 响应不可标记为已核验状态
    } catch {
      return { ok: false, message: 'RECOVERY_STATUS_FAILED' };
    }
  }

  const parsed = parseGatewayStatusSnapshot(payload);
  if (!isCredibleGatewayStatusPayload(payload)) {
    if (parsed.versionExplicitlyCleared) {
      store.applyStatusSnapshot(
        slot.gatewayId,
        {
          rawVersion: null,
          verified: false,
          profile: targetProfile,
          statusSeq,
        },
        fence,
      );
    }
    return { ok: false, message: 'RECOVERY_STATUS_FAILED' };
  }

  const effectiveRoute = slot.activeRouteKind ?? slot.config.routeKind;
  const updated = store.applyStatusSnapshot(
    slot.gatewayId,
    {
      rawVersion: parsed.rawVersion,
      versionSource: parsed.versionSource,
      installId: parsed.installId ?? slot.installId ?? null,
      authRequired: parsed.authRequired,
      verified: true,
      fsRename: parsed.statusMetadata?.fsRename,
      fsRenamePending: parsed.statusMetadata?.fsRenamePending,
      configUnset: parsed.statusMetadata?.configUnset,
      profileImport: parsed.statusExtras?.profileImport,
      privateLaunch: parsed.statusExtras?.privateLaunch,
      launchLink: parsed.statusExtras?.launchLink,
      authProviders: parsed.statusExtras?.authProviders,
      authFlows: parsed.statusExtras?.authFlows,
      profile: targetProfile,
      transportKind: resolveTransportKind(baseUrl, effectiveRoute),
      statusSeq,
    },
    fence,
  );
  if (store.getLatestAppliedStatusSeq(slot.gatewayId, targetProfile) !== statusSeq) {
    return { ok: false, aborted: true, message: 'RECOVERY_STATUS_ABORTED' };
  }

  return {
    ok: true,
    fence: store.captureWriteFence(slot.gatewayId, targetProfile),
    profileCapabilities: store.getProfileCapabilities(slot.gatewayId, targetProfile),
    capabilityProfile: updated,
  };
}

export interface FencedProjectDirectoryWiringDeps {
  readonly getState: () => AppState;
  readonly resolveSelectedGatewayId: () => string;
  readonly resolveTargetProfile: (gatewayId: string) => string;
  readonly getGatewaySlot?: (gatewayId?: string) => GatewayRuntimeSlot | undefined;
  readonly getGatewayClient: () => HermesGatewayClient | null;
  readonly getGatewayUrl: () => string;
  readonly isGatewayConnected: () => boolean;
  readonly getDesktopApi?: () => HermesDesktopBridge | undefined;
  readonly getEffectiveUrl: (url: string) => string;
  readonly connectGatewayInstance?: (gatewayId: string) => Promise<boolean> | void;
  readonly renderSettingsSurface?: () => void;
}

export function createFencedProjectDirectoryWiring(
  deps: FencedProjectDirectoryWiringDeps,
): Pick<
  SettingsActions,
  | 'onBrowseProjectDirectory'
  | 'onCreateProjectDirectory'
  | 'onRenameProjectDirectory'
  | 'onRefreshProjectDirectoryCapability'
  | 'onReauthenticateProjectDirectoryGateway'
> {
  const refreshCapability = async (options?: {
    gatewayId?: string;
    profile?: string;
  }): Promise<ProfileStatusRefreshResult> => {
    const gwId = options?.gatewayId?.trim() || deps.resolveSelectedGatewayId();
    const slot = deps.getGatewaySlot?.(gwId || undefined);
    if (!slot) return { ok: false, message: 'Gateway slot unavailable' };
    const profile = options?.profile?.trim() || deps.resolveTargetProfile(slot.gatewayId);
    const res = await fetchVerifiedProfileStatus(slot, profile, {
      getDesktopApi: deps.getDesktopApi,
      getEffectiveUrl: deps.getEffectiveUrl,
    });
    if (res.ok && gwId === deps.resolveSelectedGatewayId()) {
      deps.renderSettingsSurface?.();
    }
    return res;
  };

  const reauthenticateGateway = async (options?: {
    gatewayId?: string;
    profile?: string;
  }): Promise<{ ok: boolean; capabilityProfile?: GatewayCapabilityProfile; message?: string }> => {
    const gwId = options?.gatewayId?.trim() || deps.resolveSelectedGatewayId();
    if (!gwId) return { ok: false, message: 'Gateway unavailable' };
    try {
      if (deps.connectGatewayInstance) {
        const connected = await deps.connectGatewayInstance(gwId);
        if (connected === false) {
          return { ok: false, message: 'RECOVERY_RECONNECT_FAILED' };
        }
      }
      const statusRes = await refreshCapability({ gatewayId: gwId, profile: options?.profile });
      if (!statusRes.ok) {
        return {
          ok: false,
          message: statusRes.message || 'RECOVERY_STATUS_FAILED',
        };
      }
      return {
        ok: true,
        ...(statusRes.capabilityProfile ? { capabilityProfile: statusRes.capabilityProfile } : {}),
      };
    // gate-degrade: 重连异常不透传原始诊断路径，统一折算为安全恢复错误码
    } catch {
      return { ok: false, message: 'RECOVERY_RECONNECT_FAILED' };
    }
  };

  const dirActions = createProjectDirectoryActions({
    getState: deps.getState,
    getSelectedGatewayId: deps.resolveSelectedGatewayId,
    getTargetProfile: () => deps.resolveTargetProfile(deps.resolveSelectedGatewayId()),
    getGatewaySlot: deps.getGatewaySlot,
    getGatewayClient: deps.getGatewayClient,
    getGatewayUrl: deps.getGatewayUrl,
    isGatewayConnected: deps.isGatewayConnected,
    getDesktopApi: deps.getDesktopApi,
    getEffectiveUrl: deps.getEffectiveUrl,
    ensureProfileFsRenameCapability: async (slot, profile) => {
      const store = slot.capabilityStore;
      if (!store) return { fsRename: 'unknown', fence: null };
      const initialFence = store.captureWriteFence(slot.gatewayId, profile);
      const current = store.getProfileCapabilities(slot.gatewayId, profile).fsRename;
      if (current === 'supported' || current === 'denied' || current === 'legacy') {
        return { fsRename: current, fence: initialFence };
      }
      const res = await fetchVerifiedProfileStatus(slot, profile, {
        getDesktopApi: deps.getDesktopApi,
        getEffectiveUrl: deps.getEffectiveUrl,
      });
      if (res.aborted) {
        return { fsRename: 'unknown', aborted: true, fence: null };
      }
      if (!res.ok) {
        return { fsRename: 'unknown', fence: null };
      }
      return {
        fsRename: res.profileCapabilities?.fsRename ?? 'unknown',
        fence: res.fence ?? null,
      };
    },
  });

  return {
    ...dirActions,
    onRefreshProjectDirectoryCapability: refreshCapability,
    onReauthenticateProjectDirectoryGateway: reauthenticateGateway,
  };
}
