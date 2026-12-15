import type { ProbeOrWakeResult } from '@hermes-flux/core';
import { areAllConfiguredGatewaysDisabled } from './gatewayRegistryStore.js';

/** 解析会话/群聊进入视口阶段：强贴底或无活跃客户端时直接 ready，其余先进入 loading 等待权威页。 */
export function resolveSessionEnterPhase(
  forcePinToBottom: boolean | undefined,
  hasActiveClient: boolean,
): 'loading' | 'ready' {
  return forcePinToBottom ? 'ready' : hasActiveClient ? 'loading' : 'ready';
}

/** 创建冷启动/休眠恢复期连接池生命周期编排适配器。 */
export function createAppBootstrapGatewayHandlers(deps: {
  readonly multiGateway: {
    bootstrap(): Promise<void>;
    wakeAllSlots(reason?: string): Promise<ProbeOrWakeResult | void>;
  };
  readonly onAllGatewaysDisabled?: () => void;
  readonly syncOnResumeAlive: () => Promise<void> | void;
}): {
  connect(): void;
  onWakeOrRetry(reason: string): Promise<ProbeOrWakeResult>;
  onSettingsConnect(): Promise<void>;
} {
  return {
    connect(): void {
      if (areAllConfiguredGatewaysDisabled()) { deps.onAllGatewaysDisabled?.(); return; }
      void deps.multiGateway.bootstrap();
    },
    async onWakeOrRetry(reason: string): Promise<ProbeOrWakeResult> {
      if (areAllConfiguredGatewaysDisabled()) return 'disconnected';
      const res = (await deps.multiGateway.wakeAllSlots(reason)) ?? 'alive';
      if (res !== 'disconnected') {
        await deps.syncOnResumeAlive();
      }
      return res;
    },
    async onSettingsConnect(): Promise<void> {
      await deps.multiGateway.bootstrap();
    },
  };
}
