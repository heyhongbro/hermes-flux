import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'Activado',
  'settings.gatewayDefaultBadge': 'Predeterminado',
  'settings.gatewayDefaultLabel': 'Gateway predeterminado',
  'settings.gatewayDefaultHint': 'Gateway preferido al iniciar y para nuevos chats cuando hay varios Gateways configurados',
  'settings.gatewaySetDefaultBtn': 'Establecer como predeterminado',
  'settings.gatewayIsDefaultLabel': 'Predeterminado actual',
  'settings.gatewayRenameLabel': 'Nombre del Gateway',
  'settings.gatewayRenameAction': 'Renombrar Gateway',
  'settings.gatewayNameRequired': 'Introduce un nombre para el Gateway',
  'settings.gatewayRenameSaved': 'Nombre guardado',
  'settings.gatewayProbeBtn': 'Recomprobar rutas',
  'settings.gatewayTelemetryTitle': 'Conexión en vivo',
  'settings.gatewayTelemetryVersion': 'Versión del servidor',
  'settings.gatewayTelemetryProtocol': 'Protocolo',
  'settings.gatewayTelemetryLatency': 'Latencia',
  'settings.gatewayTelemetryRoute': 'Ruta activa',
  'settings.gatewaySaveNameBtn': 'Guardar nombre',
  'settings.gatewaySavingNameBtn': 'Guardando…',
  'settings.gatewayProbeDone': 'Recomprobación de rutas completada',
  'settings.gatewayProbeUnchanged': 'Ruta sin cambios',
};
