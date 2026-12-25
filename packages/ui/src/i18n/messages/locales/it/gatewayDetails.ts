import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'Abilitato',
  'settings.gatewayDefaultBadge': 'Predefinito',
  'settings.gatewayDefaultLabel': 'Gateway predefinito',
  'settings.gatewayDefaultHint': 'Gateway preferito all’avvio e per le nuove chat quando sono presenti più Gateway',
  'settings.gatewaySetDefaultBtn': 'Imposta come predefinito',
  'settings.gatewayIsDefaultLabel': 'Predefinito attuale',
  'settings.gatewayRenameLabel': 'Nome Gateway',
  'settings.gatewayRenameAction': 'Rinomina Gateway',
  'settings.gatewayNameRequired': 'Inserisci un nome per il Gateway',
  'settings.gatewayRenameSaved': 'Nome salvato',
  'settings.gatewayProbeBtn': 'Riprova rotte',
  'settings.gatewayTelemetryTitle': 'Connessione attiva',
  'settings.gatewayTelemetryVersion': 'Versione server',
  'settings.gatewayTelemetryProtocol': 'Protocollo',
  'settings.gatewayTelemetryLatency': 'Latenza',
  'settings.gatewayTelemetryRoute': 'Rotta attiva',
  'settings.gatewaySaveNameBtn': 'Salva nome',
  'settings.gatewaySavingNameBtn': 'Salvataggio…',
  'settings.gatewayProbeDone': 'Verifica delle rotte completata',
  'settings.gatewayProbeUnchanged': 'Rotta invariata',
};
