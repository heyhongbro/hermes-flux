import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'Etkin',
  'settings.gatewayDefaultBadge': 'Varsayılan',
  'settings.gatewayDefaultLabel': 'Varsayılan Gateway',
  'settings.gatewayDefaultHint': 'Birden fazla Gateway olduğunda başlangıç ve yeni sohbetler için tercih edilen Gateway',
  'settings.gatewaySetDefaultBtn': 'Varsayılan yap',
  'settings.gatewayIsDefaultLabel': 'Geçerli varsayılan',
  'settings.gatewayRenameLabel': 'Gateway Adı',
  'settings.gatewayRenameAction': 'Gateway adını değiştir',
  'settings.gatewayNameRequired': 'Bir Gateway adı girin',
  'settings.gatewayRenameSaved': 'Ad kaydedildi',
  'settings.gatewayProbeBtn': 'Rotaları yeniden ölç',
  'settings.gatewayTelemetryTitle': 'Canlı Bağlantı',
  'settings.gatewayTelemetryVersion': 'Sunucu Sürümü',
  'settings.gatewayTelemetryProtocol': 'Protokol',
  'settings.gatewayTelemetryLatency': 'Gecikme',
  'settings.gatewayTelemetryRoute': 'Etkin Rota',
  'settings.gatewaySaveNameBtn': 'Adı Kaydet',
  'settings.gatewaySavingNameBtn': 'Kaydediliyor…',
  'settings.gatewayProbeDone': 'Rota ölçümü tamamlandı',
  'settings.gatewayProbeUnchanged': 'Rota değişmedi',
};
