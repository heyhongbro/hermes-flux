/**
 * Unified 4-Way Capability-Unavailable Feedback Resolver
 * (packages/core/src/gateway/capabilityFeedback.ts)
 *
 * 【设计意图 (Why)】
 *   遵循「UI 功能入口照常显示，触发不支持能力时就地明确归因」原则，
 *   将能力不可用统一归约为 4 种互斥裁决，供 Desktop 与 Mobile 共享：
 *     1. `low-gateway-version`: 网关版本过低（附当前版本 + 最低要求版本 + 升级指引，保留草稿）
 *     2. `backend-disabled`: 网关版本支持，但当前 Profile/后端/SSH/策略已禁用（不甩锅版本过低）
 *     3. `relay-blocked`: Relay Sidecar 传输策略拦截（非网关版本缺陷）
 *     4. `auth-or-unknown`: 登录失效或状态未核验，引导刷新/重新认证
 */

import { coreT, type CoreMessageKey } from '../i18n/coreMessages.js';
import type { AppLang } from '../i18n/locales.js';
import {
  compareGatewaySemver,
  type CapabilityId,
  type CapabilityState,
  type GatewayCapabilityProfile,
} from './capabilities.js';

export type CapabilityUnavailableReason =
  | 'low-gateway-version'
  | 'backend-disabled'
  | 'relay-blocked'
  | 'auth-or-unknown';

export type CapabilityFeedbackActionKind =
  | 'upgrade-guide'
  | 'retry'
  | 'reauthenticate'
  | 'refresh-status'
  | 'switch-direct'
  | 'none';

export interface CapabilityFeedbackDescriptor {
  readonly capabilityId: CapabilityId;
  readonly gatewayId: string;
  readonly reason: CapabilityUnavailableReason;
  readonly currentVersion: string | null;
  readonly minRequiredVersion: string | null;
  readonly upgradeHint: string | null;
  readonly titleKey: CoreMessageKey;
  readonly bodyKey: CoreMessageKey;
  readonly actionKind: CapabilityFeedbackActionKind;
  readonly preserveDrafts: boolean;
  readonly detail?: string;
  readonly message: string;
}

export interface ResolveCapabilityFeedbackContext {
  readonly profileName?: string;
  readonly error?: {
    readonly status?: number;
    readonly rpcCode?: number;
    readonly source?: 'gateway' | 'relay';
    readonly code?: string;
    readonly detail?: string;
    readonly message?: string;
  };
  readonly lang?: AppLang;
}

export const DEFAULT_GATEWAY_UPGRADE_HINT = 'hermes update';

export const CAPABILITY_MIN_VERSIONS: Readonly<Record<CapabilityId, string>> = Object.freeze({
  inlineHeartbeat: '0.22.5',
  changeEvents: '0.22.5',
  foldedHello: '1.0.7',
  fsRename: '1.0.7',
  configUnset: '1.0.7',
  stagedFileUpload: '1.0.7',
  safePausedCronDraft: '1.0.7',
  promptSubmitReplyTo: '1.1.0',
  promptReplaceQueuedReplyTo: '1.1.0',
  promptCancelBatch: '1.1.0',
  providerAuthHealth: '1.1.0',
  approvalRuleSave: '1.1.0',
  recheckDetachedHold: '1.1.0',
  nativePkce: '1.1.0',
  sharedProjectAgents: '1.1.0',
  replayPaging: '1.1.2',
  fileVersionRollback: '1.1.2',
  pendingMemoryReview: '1.1.2',
  skillsRevoked: '1.1.2',
  profileImport: '1.1.2',
  pluginWs: '1.0.7',
  automaticTurns: '1.1.2',
  promptSendQueuedNext: '1.1.2',
  groupWorkspace: '1.1.2',
});

function readCapabilityState(
  profile: GatewayCapabilityProfile,
  capabilityId: CapabilityId,
): CapabilityState {
  switch (capabilityId) {
    case 'foldedHello':
      return profile.transport.foldedHello;
    case 'replayPaging':
      return profile.transport.replayPaging ? 'supported' : 'unknown';
    case 'inlineHeartbeat':
      return profile.transport.inlineHeartbeat ? 'supported' : 'unknown';
    case 'changeEvents':
      return profile.transport.changeEvents ? 'supported' : 'unknown';
    case 'automaticTurns':
      return profile.transport.automaticTurns ? 'supported' : 'unknown';
    case 'promptSubmitReplyTo':
      return profile.rpcFields.promptSubmitReplyTo;
    case 'promptReplaceQueuedReplyTo':
      return profile.rpcFields.promptReplaceQueuedReplyTo;
    case 'promptCancelBatch':
      return profile.rpcFields.promptCancelBatch;
    case 'promptSendQueuedNext':
      return profile.rpcFields.promptSendQueuedNext;
    case 'providerAuthHealth':
    case 'fileVersionRollback':
    case 'pendingMemoryReview':
    case 'approvalRuleSave':
    case 'safePausedCronDraft':
    case 'sharedProjectAgents':
    case 'groupWorkspace':
    case 'stagedFileUpload':
    case 'recheckDetachedHold':
    case 'profileImport':
      return profile.features[capabilityId];
    default:
      return 'unknown';
  }
}

export function resolveCapabilityFeedback(
  profile: GatewayCapabilityProfile,
  capabilityId: CapabilityId,
  context: ResolveCapabilityFeedbackContext = {},
): CapabilityFeedbackDescriptor {
  const lang = context.lang;
  const err = context.error;
  const detail = err?.detail || err?.message;
  const minRequiredVersion = CAPABILITY_MIN_VERSIONS[capabilityId] ?? null;
  const currentVersion = profile.rawVersion;

  // 1. Relay Sidecar policy block (never blame gateway version)
  const isRelayPolicyCapability =
    profile.transportKind === 'relay' &&
    ((capabilityId === 'nativePkce' && !profile.transport.relayAllowsNativeAuth) ||
      (capabilityId === 'pluginWs' && !profile.transport.relayAllowsPluginWs));
  const isRelayError =
    profile.transportKind === 'relay' &&
    (err?.source === 'relay' || err?.status === 502 || /relay sidecar|upstream redirect blocked/i.test(detail ?? ''));

  if (isRelayPolicyCapability || isRelayError) {
    return {
      capabilityId,
      gatewayId: profile.gatewayId,
      reason: 'relay-blocked',
      currentVersion,
      minRequiredVersion,
      upgradeHint: null,
      titleKey: 'capability.relayBlockedTitle',
      bodyKey: 'capability.relayBlockedBody',
      actionKind: 'switch-direct',
      preserveDrafts: true,
      ...(detail ? { detail } : {}),
      message: coreT('capability.relayBlockedBody', undefined, lang),
    };
  }

  // 2. Profile-scoped fsRename & auth/unverified state
  const profileKey = context.profileName?.trim() || 'default';
  const profileCaps = profile.byProfile[profileKey];

  if (err?.status === 401 || err?.code === 'FS_RENAME_UNKNOWN') {
    return {
      capabilityId,
      gatewayId: profile.gatewayId,
      reason: 'auth-or-unknown',
      currentVersion,
      minRequiredVersion,
      upgradeHint: null,
      titleKey: 'capability.authUnknownTitle',
      bodyKey: 'capability.authUnknownBody',
      actionKind: 'reauthenticate',
      preserveDrafts: true,
      ...(detail ? { detail } : {}),
      message: coreT('capability.authUnknownBody', undefined, lang),
    };
  }

  if (capabilityId === 'fsRename') {
    const fsState = profileCaps?.fsRename ?? 'unknown';
    if (fsState === 'denied' || err?.status === 501 || err?.code === 'FS_RENAME_DENIED') {
      return {
        capabilityId,
        gatewayId: profile.gatewayId,
        reason: 'backend-disabled',
        currentVersion,
        minRequiredVersion,
        upgradeHint: null,
        titleKey: 'capability.backendDisabledTitle',
        bodyKey: 'capability.fsRenameDeniedBody',
        actionKind: 'none',
        preserveDrafts: true,
        ...(detail ? { detail } : {}),
        message: coreT('capability.fsRenameDeniedBody', undefined, lang),
      };
    }
    if (fsState === 'pending' || err?.code === 'FS_RENAME_PENDING') {
      return {
        capabilityId,
        gatewayId: profile.gatewayId,
        reason: 'backend-disabled',
        currentVersion,
        minRequiredVersion,
        upgradeHint: null,
        titleKey: 'capability.backendDisabledTitle',
        bodyKey: 'capability.fsRenamePendingBody',
        actionKind: 'retry',
        preserveDrafts: true,
        ...(detail ? { detail } : {}),
        message: coreT('capability.fsRenamePendingBody', undefined, lang),
      };
    }
    if (fsState === 'unknown') {
      return {
        capabilityId,
        gatewayId: profile.gatewayId,
        reason: 'auth-or-unknown',
        currentVersion,
        minRequiredVersion,
        upgradeHint: null,
        titleKey: 'capability.authUnknownTitle',
        bodyKey: 'capability.authUnknownBody',
        actionKind: 'reauthenticate',
        preserveDrafts: true,
        ...(detail ? { detail } : {}),
        message: coreT('capability.authUnknownBody', undefined, lang),
      };
    }
  }

  // 3. Backend/policy disabled (HTTP 501, revoked skill 409, deprecated hub 400, managed config_unset=[])
  const isBackendPolicyError =
    err?.status === 501 ||
    err?.status === 409 ||
    err?.code === 'SKILL_REVOKED' ||
    err?.code === 'HUB_SOURCE_DEPRECATED' ||
    (capabilityId === 'configUnset' &&
      profileCaps?.statusVerified === true &&
      Array.isArray(profileCaps.configUnsetPaths) &&
      profileCaps.configUnsetPaths.length === 0);

  if (isBackendPolicyError) {
    return {
      capabilityId,
      gatewayId: profile.gatewayId,
      reason: 'backend-disabled',
      currentVersion,
      minRequiredVersion,
      upgradeHint: null,
      titleKey: 'capability.backendDisabledTitle',
      bodyKey: 'capability.backendDisabledBody',
      actionKind: 'none',
      preserveDrafts: true,
      ...(detail ? { detail } : {}),
      message: detail || coreT('capability.backendDisabledBody', undefined, lang),
    };
  }

  // 4. Low gateway version (confirmed unsupported / -32601 / semver < minRequiredVersion / fsRename legacy)
  const capState = readCapabilityState(profile, capabilityId);
  const versionCmp = compareGatewaySemver(currentVersion, minRequiredVersion);
  const isLowVersion =
    capState === 'unsupported' ||
    err?.rpcCode === -32601 ||
    (capabilityId === 'fsRename' && profileCaps?.fsRename === 'legacy') ||
    (versionCmp !== null && versionCmp < 0);

  if (isLowVersion) {
    const bodyKey: CoreMessageKey = currentVersion
      ? 'capability.lowVersionBody'
      : 'capability.lowVersionBodyUnknownCurrent';
    const message = currentVersion
      ? coreT(
          'capability.lowVersionBody',
          {
            current: currentVersion,
            required: minRequiredVersion ?? '1.1.2',
            hint: DEFAULT_GATEWAY_UPGRADE_HINT,
          },
          lang,
        )
      : coreT(
          'capability.lowVersionBodyUnknownCurrent',
          {
            required: minRequiredVersion ?? '1.1.2',
            hint: DEFAULT_GATEWAY_UPGRADE_HINT,
          },
          lang,
        );
    return {
      capabilityId,
      gatewayId: profile.gatewayId,
      reason: 'low-gateway-version',
      currentVersion,
      minRequiredVersion,
      upgradeHint: DEFAULT_GATEWAY_UPGRADE_HINT,
      titleKey: 'capability.lowVersionTitle',
      bodyKey,
      actionKind: 'upgrade-guide',
      preserveDrafts: true,
      ...(detail ? { detail } : {}),
      message,
    };
  }

  // Fallback: unverified / unknown status
  return {
    capabilityId,
    gatewayId: profile.gatewayId,
    reason: 'auth-or-unknown',
    currentVersion,
    minRequiredVersion,
    upgradeHint: null,
    titleKey: 'capability.authUnknownTitle',
    bodyKey: 'capability.authUnknownBody',
    actionKind: profile.statusVerified ? 'refresh-status' : 'reauthenticate',
    preserveDrafts: true,
    ...(detail ? { detail } : {}),
    message: coreT('capability.authUnknownBody', undefined, lang),
  };
}
