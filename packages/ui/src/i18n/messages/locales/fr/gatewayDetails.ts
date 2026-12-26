import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'Activé',
  'settings.gatewayDefaultBadge': 'Par défaut',
  'settings.gatewayDefaultLabel': 'Gateway par défaut',
  'settings.gatewayDefaultHint': 'Gateway privilégié au démarrage et pour les nouvelles conversations lorsque plusieurs Gateways existent',
  'settings.gatewaySetDefaultBtn': 'Définir par défaut',
  'settings.gatewayIsDefaultLabel': 'Par défaut actuel',
  'settings.gatewayRenameLabel': 'Nom du Gateway',
  'settings.gatewayRenameAction': 'Renommer le Gateway',
  'settings.gatewayNameRequired': 'Saisissez un nom de Gateway',
  'settings.gatewayRenameSaved': 'Nom enregistré',
  'settings.gatewayProbeBtn': 'Retester les routes',
  'settings.gatewayTelemetryTitle': 'Connexion en direct',
  'settings.gatewayTelemetryVersion': 'Version du serveur',
  'settings.gatewayTelemetryProtocol': 'Protocole',
  'settings.gatewayTelemetryLatency': 'Latence',
  'settings.gatewayTelemetryRoute': 'Route active',
  'settings.gatewaySaveNameBtn': 'Enregistrer le nom',
  'settings.gatewaySavingNameBtn': 'Enregistrement…',
  'settings.gatewayProbeDone': 'Nouveau test des routes terminé',
  'settings.gatewayProbeUnchanged': 'Route inchangée',
};
