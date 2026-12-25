import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': '啟用',
  'settings.gatewayDefaultBadge': '預設',
  'settings.gatewayDefaultLabel': '預設 Gateway',
  'settings.gatewayDefaultHint': '多 Gateway 時冷啟動與新增對話預設連線此節點',
  'settings.gatewaySetDefaultBtn': '設為預設',
  'settings.gatewayIsDefaultLabel': '目前預設',
  'settings.gatewayRenameLabel': 'Gateway 名稱',
  'settings.gatewayRenameAction': '修改 Gateway 名稱',
  'settings.gatewayNameRequired': '請輸入 Gateway 名稱',
  'settings.gatewayRenameSaved': '名稱已更新',
  'settings.gatewayProbeBtn': '重新測速',
  'settings.gatewayTelemetryTitle': '即時連線狀態',
  'settings.gatewayTelemetryVersion': '服務版本',
  'settings.gatewayTelemetryProtocol': '協定模式',
  'settings.gatewayTelemetryLatency': '目前延遲',
  'settings.gatewayTelemetryRoute': '目前通道',
  'settings.gatewaySaveNameBtn': '儲存名稱',
  'settings.gatewaySavingNameBtn': '儲存中…',
  'settings.gatewayProbeDone': '已完成重新測速擇優',
  'settings.gatewayProbeUnchanged': '目前線路未變',
};
