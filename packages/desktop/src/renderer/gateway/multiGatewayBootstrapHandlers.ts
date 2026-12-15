import type { ProbeOrWakeResult } from '@hermes-flux/core';
import { areAllConfiguredGatewaysDisabled } from './gatewayRegistryStore.js';

/** 解析会话/群聊进入视口阶段：强贴底或无活跃客户端时直接 ready，其余先进入 loading 等待权威页。 */
export function resolveSessionEnterPhase(
  forcePinToBottom: boolean | undefined,
  hasActiveClient: boolean,
): 'loading' | 'ready' {
  return forcePinToBottom ? 'ready' : hasActiveClient ? 'loading' : 'ready';
}

/** 创建冷启动/休眠恢复期单双模网关生命周期编排适配器。 */
export function createAppBootstrapGatewayHandlers(deps: {
  readonly multiGateway: {
    isMultiGatewayConfigured?: () => boolean;
    isPoolOwningSingleGateway?: () => boolean;
    bootstrap(): Promise<void>;
    wakeAllSlots(reason?: string): Promise<ProbeOrWakeResult | void>;
  };
  readonly connectLegacy?: () => Promise<void> | void;
  readonly onAllGatewaysDisabled?: () => void;
  readonly wakeLegacy?: (reason: string) => Promise<ProbeOrWakeResult>;
  readonly syncOnConnected?: () => Promise<void> | void;
  readonly syncOnResumeAlive: () => Promise<void> | void;
}): {
  connect(): void;
  onWakeOrRetry(reason: string): Promise<ProbeOrWakeResult>;
  onSettingsConnect(): Promise<void>;
  bootstrapPostInit(): void;
} {
  return {
    connect(): void {
      if (areAllConfiguredGatewaysDisabled()) { deps.onAllGatewaysDisabled?.(); return; }
      if (!deps.multiGateway.isMultiGatewayConfigured || deps.multiGateway.isMultiGatewayConfigured()) {
        if (deps.multiGateway.isMultiGatewayConfigured && deps.syncOnConnected) {
          void deps.multiGateway.bootstrap().then(() => deps.syncOnConnected?.());
        } else {
          void deps.multiGateway.bootstrap();
        }
        return;
      }
      void deps.connectLegacy?.();
    },
    async onWakeOrRetry(reason: string): Promise<ProbeOrWakeResult> {
      if (areAllConfiguredGatewaysDisabled()) return 'disconnected';
      if (
        !deps.multiGateway.isMultiGatewayConfigured ||
        deps.multiGateway.isMultiGatewayConfigured() ||
        deps.multiGateway.isPoolOwningSingleGateway?.()
      ) {
        const res = (await deps.multiGateway.wakeAllSlots(reason)) ?? 'alive';
        if (res !== 'disconnected') {
          await deps.syncOnResumeAlive();
        }
        return res;
      }
      return deps.wakeLegacy ? deps.wakeLegacy(reason) : 'disconnected';
    },
    async onSettingsConnect(): Promise<void> {
      if (!deps.multiGateway.isMultiGatewayConfigured || deps.multiGateway.isMultiGatewayConfigured()) {
        await deps.multiGateway.bootstrap();
        return;
      }
      await deps.connectLegacy?.();
    },
    bootstrapPostInit(): void {
      if (deps.multiGateway.isMultiGatewayConfigured && !deps.multiGateway.isMultiGatewayConfigured()) {
        void deps.multiGateway.bootstrap();
      }
    },
  };
}
