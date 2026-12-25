import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'Увімкнено',
  'settings.gatewayDefaultBadge': 'За замовчуванням',
  'settings.gatewayDefaultLabel': 'Gateway за замовчуванням',
  'settings.gatewayDefaultHint': 'Пріоритетний Gateway під час запуску та для нових чатів за наявності кількох Gateway',
  'settings.gatewaySetDefaultBtn': 'Зробити типовим',
  'settings.gatewayIsDefaultLabel': 'Поточний типовий',
  'settings.gatewayRenameLabel': 'Назва Gateway',
  'settings.gatewayRenameAction': 'Перейменувати Gateway',
  'settings.gatewayNameRequired': 'Введіть назву Gateway',
  'settings.gatewayRenameSaved': 'Назву збережено',
  'settings.gatewayProbeBtn': 'Переперевірити маршрути',
  'settings.gatewayTelemetryTitle': 'Поточне підключення',
  'settings.gatewayTelemetryVersion': 'Версія сервера',
  'settings.gatewayTelemetryProtocol': 'Протокол',
  'settings.gatewayTelemetryLatency': 'Затримка',
  'settings.gatewayTelemetryRoute': 'Активний маршрут',
  'settings.gatewaySaveNameBtn': 'Зберегти назву',
  'settings.gatewaySavingNameBtn': 'Збереження…',
  'settings.gatewayProbeDone': 'Перевірку маршрутів завершено',
  'settings.gatewayProbeUnchanged': 'Маршрут не змінився',
};
