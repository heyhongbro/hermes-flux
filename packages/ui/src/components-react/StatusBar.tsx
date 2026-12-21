import * as React from 'react';
import { t } from '../i18n/index.js';

export interface StatusBarProps {
  connectionStatus: 'disconnected' | 'connecting' | 'connected' | 'error';
  latencyMs: number;
  serverLocation?: string;
  onClickStatus: () => void;
}

export function StatusIndicator({ connectionStatus, latencyMs, serverLocation = t('gateway.localNode'), onClickStatus }: Omit<StatusBarProps, 'onClickStatus'> & { onClickStatus?: () => void }): React.ReactElement {
  const connected = connectionStatus === 'connected';
  const connecting = connectionStatus === 'connecting';
  return <button className="status-bar-server-node" id="status-bar-server-node" type="button" onClick={onClickStatus}>
      <span id="status-dot" className="status-dot" data-status={connectionStatus} />
      <span>{connected ? t('status.connected') : connecting ? t('status.connecting') : t('status.disconnected')}</span>
      <span className="status-location">{serverLocation}</span>
      {connected && <span id="latency" className="status-latency">{latencyMs}ms</span>}
    </button>;
}

export function StatusBar(props: StatusBarProps): React.ReactElement {
  return <footer className="flux-status-bar" id="app-status-bar"><StatusIndicator {...props} /></footer>;
}
