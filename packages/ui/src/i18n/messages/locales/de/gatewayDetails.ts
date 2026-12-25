import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'Aktiviert',
  'settings.gatewayDefaultBadge': 'Standard',
  'settings.gatewayDefaultLabel': 'Standard-Gateway',
  'settings.gatewayDefaultHint': 'Bevorzugtes Gateway beim Start und für neue Chats bei mehreren Gateways',
  'settings.gatewaySetDefaultBtn': 'Als Standard festlegen',
  'settings.gatewayIsDefaultLabel': 'Aktueller Standard',
  'settings.gatewayRenameLabel': 'Gateway-Name',
  'settings.gatewayRenameAction': 'Gateway umbenennen',
  'settings.gatewayNameRequired': 'Gib einen Gateway-Namen ein',
  'settings.gatewayRenameSaved': 'Name gespeichert',
  'settings.gatewayProbeBtn': 'Routen neu prüfen',
  'settings.gatewayTelemetryTitle': 'Live-Verbindung',
  'settings.gatewayTelemetryVersion': 'Serverversion',
  'settings.gatewayTelemetryProtocol': 'Protokoll',
  'settings.gatewayTelemetryLatency': 'Latenz',
  'settings.gatewayTelemetryRoute': 'Aktive Route',
  'settings.gatewaySaveNameBtn': 'Namen speichern',
  'settings.gatewaySavingNameBtn': 'Speichere…',
  'settings.gatewayProbeDone': 'Routenprüfung abgeschlossen',
  'settings.gatewayProbeUnchanged': 'Route unverändert',
};
