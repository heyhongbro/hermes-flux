import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'Включён',
  'settings.gatewayDefaultBadge': 'По умолчанию',
  'settings.gatewayDefaultLabel': 'Gateway по умолчанию',
  'settings.gatewayDefaultHint': 'Предпочтительный Gateway при запуске и для новых чатов, если настроено несколько',
  'settings.gatewaySetDefaultBtn': 'Сделать по умолчанию',
  'settings.gatewayIsDefaultLabel': 'Текущий по умолчанию',
  'settings.gatewayRenameLabel': 'Название Gateway',
  'settings.gatewayRenameAction': 'Переименовать Gateway',
  'settings.gatewayNameRequired': 'Введите название Gateway',
  'settings.gatewayRenameSaved': 'Название сохранено',
  'settings.gatewayProbeBtn': 'Перепроверить маршруты',
  'settings.gatewayTelemetryTitle': 'Активное подключение',
  'settings.gatewayTelemetryVersion': 'Версия сервера',
  'settings.gatewayTelemetryProtocol': 'Протокол',
  'settings.gatewayTelemetryLatency': 'Задержка',
  'settings.gatewayTelemetryRoute': 'Активный маршрут',
  'settings.gatewaySaveNameBtn': 'Сохранить название',
  'settings.gatewaySavingNameBtn': 'Сохранение…',
  'settings.gatewayProbeDone': 'Проверка маршрутов завершена',
  'settings.gatewayProbeUnchanged': 'Маршрут не изменился',
};
