import * as React from 'react';
import { GatewayScopeGuard, GatewaySwitcher } from '../patterns/GatewaySwitcher.js';
import type { SettingsGatewayItem } from './settingsModel.js';

export interface SettingsGatewayScopeBarProps {
  gateways?: readonly SettingsGatewayItem[];
  selectedGatewayId?: string;
  onSelectGateway?: (gatewayId: string) => void;
  onConnectGateway?: (gatewayId: string) => Promise<void> | void;
  onToggleGatewayEnabled?: (gatewayId: string, enabled: boolean) => Promise<void> | void;
  onOpenGatewaySettings: (gatewayId?: string) => void;
  /** BOT 管理主视图需要充满剩余高度以维持双栏独立滚动。 */
  fillHeight?: boolean;
  children: React.ReactNode;
}

/**
 * 网关作用域实例切换栏与离线/停用拦截守卫（委托至全站唯一 patterns/GatewaySwitcher）。
 */
export function SettingsGatewayScopeBar({
  gateways,
  selectedGatewayId,
  onSelectGateway,
  onConnectGateway,
  onToggleGatewayEnabled,
  onOpenGatewaySettings,
  fillHeight = false,
  children,
}: SettingsGatewayScopeBarProps): React.ReactElement {
  if (!gateways || gateways.length < 2) {
    return <>{children}</>;
  }

  return (
    <div className={fillHeight ? 'flex h-full min-h-0 flex-col' : 'flex flex-col gap-4'}>
      <GatewaySwitcher
        gateways={gateways}
        selectedGatewayId={selectedGatewayId}
        onSelectGateway={onSelectGateway}
        variant="bar"
        className={fillHeight ? 'px-6 py-2 shrink-0' : 'py-2'}
        selectClassName="m-settings-scope-select max-w-56"
      />
      <GatewayScopeGuard
        gateways={gateways}
        selectedGatewayId={selectedGatewayId}
        onConnectGateway={onConnectGateway}
        onToggleGatewayEnabled={onToggleGatewayEnabled}
        onOpenGatewaySettings={onOpenGatewaySettings}
        fillHeight={fillHeight}
      >
        {children}
      </GatewayScopeGuard>
    </div>
  );
}
