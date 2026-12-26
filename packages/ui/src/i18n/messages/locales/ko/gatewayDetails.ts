import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': '사용',
  'settings.gatewayDefaultBadge': '기본',
  'settings.gatewayDefaultLabel': '기본 Gateway',
  'settings.gatewayDefaultHint': '여러 Gateway가 있을 때 시작 및 새 대화에서 우선 연결할 노드',
  'settings.gatewaySetDefaultBtn': '기본값으로 설정',
  'settings.gatewayIsDefaultLabel': '현재 기본값',
  'settings.gatewayRenameLabel': 'Gateway 이름',
  'settings.gatewayRenameAction': 'Gateway 이름 변경',
  'settings.gatewayNameRequired': 'Gateway 이름을 입력하세요',
  'settings.gatewayRenameSaved': '이름이 저장되었습니다',
  'settings.gatewayProbeBtn': '경로 재측정',
  'settings.gatewayTelemetryTitle': '실시간 연결 상태',
  'settings.gatewayTelemetryVersion': '서버 버전',
  'settings.gatewayTelemetryProtocol': '프로토콜',
  'settings.gatewayTelemetryLatency': '지연 시간',
  'settings.gatewayTelemetryRoute': '현재 경로',
  'settings.gatewaySaveNameBtn': '이름 저장',
  'settings.gatewaySavingNameBtn': '저장 중…',
  'settings.gatewayProbeDone': '경로 재측정을 완료했습니다',
  'settings.gatewayProbeUnchanged': '현재 경로에 변경 사항이 없습니다',
};
