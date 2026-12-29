import {
  isRelayGatewayDisabledError,
  isRelayQuotaExceededError,
  isRouteConfigError,
  type WsHandshakeDiagnosticCode,
  type WsHandshakeRejectionDecision,
} from '@hermes-flux/core';
import { t, zhDict, type I18nKey } from './index.js';

export function formatWsHandshakeRejection(
  codeOrDecision?: WsHandshakeRejectionDecision | WsHandshakeDiagnosticCode | string | null,
): { title: string; hint: string } | null {
  const code =
    typeof codeOrDecision === 'string'
      ? codeOrDecision
      : codeOrDecision?.diagnosticCode;
  switch (code) {
    case 'WS_ORIGIN_REJECTED':
      return {
        title: t('gateway.handshakeOriginRejectedTitle'),
        hint: t('gateway.handshakeOriginRejectedHint'),
      };
    case 'WS_LOOPBACK_LAUNCH_CREDENTIAL_REQUIRED':
      return {
        title: t('gateway.handshakeLoopbackLaunchTitle'),
        hint: t('gateway.handshakeLoopbackLaunchHint'),
      };
    case 'WS_TICKET_REFRESH_REJECTED':
      return {
        title: t('gateway.handshakeTicketRejectedTitle'),
        hint: t('gateway.handshakeTicketRejectedHint'),
      };
    default:
      return null;
  }
}

// Desktop IPC and Capacitor return the same human-readable messages. Match only
// known bridge responses. Server diagnostics and user data must pass through.
const feedbackKeys = [
  'gateway.urlRequired',
  'gateway.feedback.relay',
  'gateway.feedback.status',
  'gateway.feedback.direct',
  'gateway.feedback.credentials',
  'gateway.feedback.auth',
  'gateway.feedback.login',
  'gateway.feedback.ticket',
  'gateway.feedback.empty',
  'gateway.feedback.success',
  'gateway.feedback.network',
  'gateway.feedback.unreachable',
] as const satisfies readonly I18nKey[];

const templates = feedbackKeys.map(key => {
  const parts = zhDict[key].split(/(\{\w+\})/);
  const pattern = parts.map((part, i) => i % 2
    ? (part === '{status}' || part === '{latency}' ? '(\\d+)' : '(.+)')
    : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
  return { key, re: new RegExp('^' + pattern + '$'), names: parts.filter((_, i) => i % 2).map(p => p.slice(1, -1)) };
});

export function gatewayFeedback(message?: string | null): string {
  if (!message) return '';
  const handshakeCopy = formatWsHandshakeRejection(message);
  if (handshakeCopy) return `${handshakeCopy.title}: ${handshakeCopy.hint}`;
  if (isRouteConfigError(message)) return t('gateway.feedback.noRoute');
  if (isRelayGatewayDisabledError(message)) return t('conn.gatewayRelayPausedTitle');
  if (isRelayQuotaExceededError(message) === 'gateways') return t('conn.quotaMaxGatewaysTitle');
  for (const { key, re, names } of templates) {
    const match = re.exec(message);
    if (!match) continue;
    const params = Object.fromEntries(names.map((name, i) => [name, match[i + 1]]));
    if (params.detail === zhDict['gateway.feedback.unreachable']) params.detail = t('gateway.feedback.unreachable');
    return t(key, params);
  }
  return message;
}
