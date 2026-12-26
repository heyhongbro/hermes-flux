import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'Engedélyezve',
  'settings.gatewayDefaultBadge': 'Alapértelmezett',
  'settings.gatewayDefaultLabel': 'Alapértelmezett Gateway',
  'settings.gatewayDefaultHint': 'Több Gateway esetén ez az előnyben részesített indításkor és új beszélgetéseknél',
  'settings.gatewaySetDefaultBtn': 'Beállítás alapértelmezettként',
  'settings.gatewayIsDefaultLabel': 'Jelenlegi alapértelmezett',
  'settings.gatewayRenameLabel': 'Gateway neve',
  'settings.gatewayRenameAction': 'Gateway átnevezése',
  'settings.gatewayNameRequired': 'Adj meg egy Gateway-nevet',
  'settings.gatewayRenameSaved': 'Név mentve',
  'settings.gatewayProbeBtn': 'Útvonalak újramérése',
  'settings.gatewayTelemetryTitle': 'Élő kapcsolat',
  'settings.gatewayTelemetryVersion': 'Szerververzió',
  'settings.gatewayTelemetryProtocol': 'Protokoll',
  'settings.gatewayTelemetryLatency': 'Késleltetés',
  'settings.gatewayTelemetryRoute': 'Aktív útvonal',
  'settings.gatewaySaveNameBtn': 'Név mentése',
  'settings.gatewaySavingNameBtn': 'Mentés…',
  'settings.gatewayProbeDone': 'Útvonalak újramérése kész',
  'settings.gatewayProbeUnchanged': 'Az útvonal nem változott',
};
