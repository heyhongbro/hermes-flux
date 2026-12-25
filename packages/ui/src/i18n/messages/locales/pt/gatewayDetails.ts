import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'Ativado',
  'settings.gatewayDefaultBadge': 'Padrão',
  'settings.gatewayDefaultLabel': 'Gateway padrão',
  'settings.gatewayDefaultHint': 'Gateway preferencial ao iniciar e em novas conversas quando houver vários Gateways',
  'settings.gatewaySetDefaultBtn': 'Definir como padrão',
  'settings.gatewayIsDefaultLabel': 'Padrão atual',
  'settings.gatewayRenameLabel': 'Nome do Gateway',
  'settings.gatewayRenameAction': 'Renomear Gateway',
  'settings.gatewayNameRequired': 'Digite um nome para o Gateway',
  'settings.gatewayRenameSaved': 'Nome salvo',
  'settings.gatewayProbeBtn': 'Testar rotas novamente',
  'settings.gatewayTelemetryTitle': 'Conexão ao vivo',
  'settings.gatewayTelemetryVersion': 'Versão do servidor',
  'settings.gatewayTelemetryProtocol': 'Protocolo',
  'settings.gatewayTelemetryLatency': 'Latência',
  'settings.gatewayTelemetryRoute': 'Rota ativa',
  'settings.gatewaySaveNameBtn': 'Salvar nome',
  'settings.gatewaySavingNameBtn': 'Salvando…',
  'settings.gatewayProbeDone': 'Novo teste de rotas concluído',
  'settings.gatewayProbeUnchanged': 'Rota inalterada',
};
