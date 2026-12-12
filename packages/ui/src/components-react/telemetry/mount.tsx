import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { TelemetryConsentModal, type TelemetryConsentModalProps } from './TelemetryConsentModal.js';
import { createShellMountUpdater } from '../mount-shell-components.js';

export function mountTelemetryConsentModal(
  host: HTMLElement,
  getProps: () => TelemetryConsentModalProps,
): () => void {
  const render = (): React.ReactElement => {
    const props = getProps();
    return <TelemetryConsentModal {...props} />;
  };
  const update = createShellMountUpdater(host, render(), (element) => createRoot(element));
  return () => update(render());
}
