import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'Geaktiveer',
  'settings.gatewayDefaultBadge': 'Verstek',
  'settings.gatewayDefaultLabel': 'Verstek-Gateway',
  'settings.gatewayDefaultHint': 'Voorkeur-Gateway by opstart en vir nuwe geselsies wanneer daar verskeie Gateways is',
  'settings.gatewaySetDefaultBtn': 'Stel as verstek',
  'settings.gatewayIsDefaultLabel': 'Huidige verstek',
  'settings.gatewayRenameLabel': 'Gateway-naam',
  'settings.gatewayRenameAction': 'Hernoem Gateway',
  'settings.gatewayNameRequired': 'Voer ’n Gateway-naam in',
  'settings.gatewayRenameSaved': 'Naam gestoor',
  'settings.gatewayProbeBtn': 'Toets roetes weer',
  'settings.gatewayTelemetryTitle': 'Regstreekse verbinding',
  'settings.gatewayTelemetryVersion': 'Bedienerweergawe',
  'settings.gatewayTelemetryProtocol': 'Protokol',
  'settings.gatewayTelemetryLatency': 'Latensie',
  'settings.gatewayTelemetryRoute': 'Aktiewe roete',
  'settings.gatewaySaveNameBtn': 'Stoor naam',
  'settings.gatewaySavingNameBtn': 'Stoor tans…',
  'settings.gatewayProbeDone': 'Roetetoets voltooi',
  'settings.gatewayProbeUnchanged': 'Roete onveranderd',
};
