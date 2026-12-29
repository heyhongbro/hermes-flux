import * as React from 'react';
import { AlertCircle, AlertTriangle, Info, ShieldAlert } from 'lucide-react';
import {
  sanitizeCapabilityNoticeText,
  type CapabilityFeedbackDescriptor,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Surface } from '../primitives/Surface.js';

/**
 * 统一能力不可用与低版本网关升级提示组件（Flux Design System 2.0）。
 *
 * 【设计意图 (Why)】
 *   遵循「UI 功能入口照常显示，触发不支持能力时就地明确归因」原则：
 *   清晰区分 4 类根因（网关版本过低 / 后端或策略禁用 / Relay 通道拦截 / 未核验或需重登），
 *   低版本时明确展示当前版本、最低要求版本与升级指引，并保留用户输入与草稿。
 *
 * 【约束与规则 (Rules)】
 *   - 仅组合 `@hermes-flux/ui` 原语（Surface / Button / Badge），禁裸控件与硬编码色值；
 *   - 严禁暴露原始主机名或 URL（DESIGN.md:47）；
 *   - 移动端传 `density="mobile"` 保证按钮触控热区 >= 44px。
 */

export interface CapabilityNoticeProps {
  readonly feedback: CapabilityFeedbackDescriptor;
  readonly density?: 'desktop' | 'mobile';
  readonly titleOverride?: string;
  readonly bodyOverride?: string;
  readonly onAction?: () => void;
  readonly onDismiss?: () => void;
  readonly className?: string;
  readonly testId?: string;
}

function resolveTitle(feedback: CapabilityFeedbackDescriptor, titleOverride?: string): string {
  if (titleOverride) return titleOverride;
  switch (feedback.reason) {
    case 'low-gateway-version':
      return t('capability.lowVersionTitle');
    case 'backend-disabled':
      return t('capability.backendDisabledTitle');
    case 'relay-blocked':
      return t('capability.relayBlockedTitle');
    case 'auth-or-unknown':
      return t('capability.authUnknownTitle');
  }
}

function resolveBody(feedback: CapabilityFeedbackDescriptor, bodyOverride?: string): string {
  if (bodyOverride) return sanitizeCapabilityNoticeText(bodyOverride) || bodyOverride;
  switch (feedback.reason) {
    case 'low-gateway-version': {
      const required = feedback.minRequiredVersion;
      const hint = feedback.upgradeHint || 'hermes update';
      if (!required) {
        return t('capability.lowVersionBodyNoMin');
      }
      return feedback.currentVersion
        ? t('capability.lowVersionBody', {
            current: feedback.currentVersion,
            required,
            hint,
          })
        : t('capability.lowVersionBodyUnknown', {
            required,
            hint,
          });
    }
    case 'backend-disabled': {
      if (feedback.bodyKey === 'capability.fsRenameDeniedBody') {
        return t('capability.fsRenameDeniedBody');
      }
      if (feedback.bodyKey === 'capability.fsRenamePendingBody') {
        return t('capability.fsRenamePendingBody');
      }
      const safeDetail = sanitizeCapabilityNoticeText(feedback.detail);
      return safeDetail || t('capability.backendDisabledBody');
    }
    case 'relay-blocked':
      return t('capability.relayBlockedBody');
    case 'auth-or-unknown':
      return t('capability.authUnknownBody');
  }
}

function resolveActionLabel(actionKind: CapabilityFeedbackDescriptor['actionKind']): string | null {
  switch (actionKind) {
    case 'upgrade-guide':
      return t('capability.actionCopyUpgrade');
    case 'retry':
      return t('capability.actionRetry');
    case 'reauthenticate':
      return t('capability.actionReauth');
    case 'refresh-status':
      return t('capability.actionRefresh');
    case 'switch-direct':
      return t('capability.actionSwitchDirect');
    default:
      return null;
  }
}

export function CapabilityNotice({
  feedback,
  density = 'desktop',
  titleOverride,
  bodyOverride,
  onAction,
  onDismiss,
  className,
  testId = 'capability-notice',
}: CapabilityNoticeProps): React.ReactElement {
  const isMobile = density === 'mobile';
  const title = resolveTitle(feedback, titleOverride);
  const body = resolveBody(feedback, bodyOverride);
  const actionLabel = resolveActionLabel(feedback.actionKind);
  const showAction = Boolean(onAction && actionLabel);

  const iconEl =
    feedback.reason === 'low-gateway-version' ? (
      <AlertTriangle size={16} aria-hidden="true" className="mt-1 shrink-0 text-warning" />
    ) : feedback.reason === 'relay-blocked' ? (
      <ShieldAlert size={16} aria-hidden="true" className="mt-1 shrink-0 text-warning" />
    ) : feedback.reason === 'auth-or-unknown' ? (
      <Info size={16} aria-hidden="true" className="mt-1 shrink-0 text-muted-foreground" />
    ) : (
      <AlertCircle size={16} aria-hidden="true" className="mt-1 shrink-0 text-destructive" />
    );

  const borderClass =
    feedback.reason === 'backend-disabled'
      ? 'border-destructive'
      : feedback.reason === 'low-gateway-version' || feedback.reason === 'relay-blocked'
        ? 'border-warning'
        : 'border-border';

  return (
    <Surface
      level="card"
      padding="none"
      bordered
      specular={false}
      role={feedback.reason === 'auth-or-unknown' ? 'status' : 'alert'}
      data-flux-island=""
      data-testid={testId}
      data-capability-reason={feedback.reason}
      data-capability-id={feedback.capabilityId}
      data-gateway-id={feedback.gatewayId}
      className={cn('flex flex-col gap-2 px-3 py-3', borderClass, className)}
    >
      <div className="flex items-start gap-2">
        {iconEl}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body font-medium text-foreground">{title}</span>
            {feedback.reason === 'low-gateway-version' && feedback.minRequiredVersion ? (
              <Badge variant="secondary" className="font-code tabular-nums">
                {feedback.currentVersion
                  ? `v${feedback.currentVersion} → v${feedback.minRequiredVersion}+`
                  : `v${feedback.minRequiredVersion}+`}
              </Badge>
            ) : null}
          </div>
          <p className="text-caption leading-relaxed text-secondary-foreground break-words">
            {body}
          </p>
          {feedback.reason === 'low-gateway-version' && feedback.upgradeHint ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <code className="rounded-card border border-border-subtle bg-code px-2 py-1 font-code text-caption text-foreground">
                {feedback.upgradeHint}
              </code>
              {feedback.preserveDrafts ? (
                <span className="text-caption text-muted-foreground">
                  {t('capability.draftPreservedHint')}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {showAction || onDismiss ? (
        <div
          className={cn(
            'flex items-center gap-2 pt-1',
            isMobile ? 'flex-col-reverse items-stretch' : 'justify-end',
          )}
        >
          {onDismiss ? (
            <Button
              type="button"
              variant="ghost"
              size={isMobile ? 'action' : 'sm'}
              density={density}
              fullWidth={isMobile}
              data-testid={`${testId}-dismiss`}
              onClick={onDismiss}
            >
              {t('capability.actionDismiss')}
            </Button>
          ) : null}
          {showAction ? (
            <Button
              type="button"
              variant="outline"
              size={isMobile ? 'action' : 'sm'}
              density={density}
              fullWidth={isMobile}
              data-testid={`${testId}-action`}
              onClick={onAction}
            >
              {actionLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Surface>
  );
}
