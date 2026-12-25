import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': '有効',
  'settings.gatewayDefaultBadge': '既定',
  'settings.gatewayDefaultLabel': '既定の Gateway',
  'settings.gatewayDefaultHint': '複数の Gateway がある場合、起動時や新規チャットで優先的に接続します',
  'settings.gatewaySetDefaultBtn': '既定に設定',
  'settings.gatewayIsDefaultLabel': '現在の既定',
  'settings.gatewayRenameLabel': 'Gateway 名',
  'settings.gatewayRenameAction': 'Gateway 名を変更',
  'settings.gatewayNameRequired': 'Gateway 名を入力してください',
  'settings.gatewayRenameSaved': '名前を保存しました',
  'settings.gatewayProbeBtn': 'ルートを再計測',
  'settings.gatewayTelemetryTitle': 'ライブ接続状態',
  'settings.gatewayTelemetryVersion': 'サーバーバージョン',
  'settings.gatewayTelemetryProtocol': 'プロトコル',
  'settings.gatewayTelemetryLatency': '遅延',
  'settings.gatewayTelemetryRoute': '使用中のルート',
  'settings.gatewaySaveNameBtn': '名前を保存',
  'settings.gatewaySavingNameBtn': '保存中…',
  'settings.gatewayProbeDone': 'ルートの再計測が完了しました',
  'settings.gatewayProbeUnchanged': '現在のルートに変更はありません',
};
