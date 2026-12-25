import type { enGatewayDetails } from '../../gatewayDetails.js';

export const gatewayDetails: Record<keyof typeof enGatewayDetails, string> = {
  'settings.gatewayEnabledLabel': 'مفعّل',
  'settings.gatewayDefaultBadge': 'افتراضي',
  'settings.gatewayDefaultLabel': 'Gateway الافتراضي',
  'settings.gatewayDefaultHint': 'العقدة المفضلة عند بدء التشغيل وللمحادثات الجديدة عند وجود عدة بوابات',
  'settings.gatewaySetDefaultBtn': 'تعيين كافتراضي',
  'settings.gatewayIsDefaultLabel': 'الافتراضي حالياً',
  'settings.gatewayRenameLabel': 'اسم Gateway',
  'settings.gatewayRenameAction': 'إعادة تسمية Gateway',
  'settings.gatewayNameRequired': 'أدخل اسم Gateway',
  'settings.gatewayRenameSaved': 'تم حفظ الاسم',
  'settings.gatewayProbeBtn': 'إعادة قياس المسارات',
  'settings.gatewayTelemetryTitle': 'الاتصال المباشر',
  'settings.gatewayTelemetryVersion': 'إصدار الخادم',
  'settings.gatewayTelemetryProtocol': 'البروتوكول',
  'settings.gatewayTelemetryLatency': 'زمن الاستجابة',
  'settings.gatewayTelemetryRoute': 'المسار النشط',
  'settings.gatewaySaveNameBtn': 'حفظ الاسم',
  'settings.gatewaySavingNameBtn': 'جارٍ الحفظ…',
  'settings.gatewayProbeDone': 'اكتملت إعادة قياس المسارات',
  'settings.gatewayProbeUnchanged': 'لم يتغيّر المسار',
};
