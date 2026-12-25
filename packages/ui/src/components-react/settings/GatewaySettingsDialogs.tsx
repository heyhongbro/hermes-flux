import * as React from 'react';
import { Cloud, Eye, EyeOff, Monitor } from 'lucide-react';
import { gatewayFeedback } from '../../i18n/gatewayFeedback.js';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { SettingField } from './SettingRow.js';
import type { SettingsGatewayItem } from './settingsModel.js';

export function GatewaySettingsDialogs({
  density,
  isMobileShell,
  hasSubpage,
  addChoiceOpen,
  onAddChoiceOpenChange,
  onChooseRelay,
  onChooseDirect,
  reauthTarget,
  reauthUser,
  reauthPass,
  showReauthPass,
  reauthSubmitting,
  reauthError,
  onReauthClose,
  onReauthUserChange,
  onReauthPassChange,
  onToggleReauthPass,
  onSubmitReauth,
  removeTarget,
  removing,
  removeError,
  onRemoveClose,
  onConfirmRemove,
}: {
  density: 'desktop' | 'mobile';
  isMobileShell: boolean;
  hasSubpage: boolean;
  addChoiceOpen: boolean;
  onAddChoiceOpenChange: (open: boolean) => void;
  onChooseRelay: () => void;
  onChooseDirect: () => void;
  reauthTarget: SettingsGatewayItem | null;
  reauthUser: string;
  reauthPass: string;
  showReauthPass: boolean;
  reauthSubmitting: boolean;
  reauthError: string | null;
  onReauthClose: () => void;
  onReauthUserChange: (val: string) => void;
  onReauthPassChange: (val: string) => void;
  onToggleReauthPass: () => void;
  onSubmitReauth: (e: React.FormEvent) => void;
  removeTarget: SettingsGatewayItem | null;
  removing: boolean;
  removeError: string | null;
  onRemoveClose: () => void;
  onConfirmRemove: () => void;
}): React.ReactElement {
  const removeActionSize = isMobileShell ? 'xs' : 'action';
  const isPausedRelayOnly = Boolean(
    reauthTarget?.hasRelay &&
      reauthTarget.relayEnabled === false &&
      !(reauthTarget.endpoints ?? []).some((ep) => ep.enabled !== false) &&
      (!reauthTarget.url ||
        reauthTarget.url.includes('.relay.hermes.internal') ||
        reauthTarget.url.includes('.relay.internal')),
  );
  const credentialActions = reauthTarget ? (
    <>
      <Button
        density={density}
        type="button"
        variant="ghost"
        size="sm"
        disabled={reauthSubmitting}
        onClick={onReauthClose}
      >
        {t('settings.cancel')}
      </Button>
      <Button
        density={density}
        type="submit"
        variant="default"
        size="sm"
        disabled={reauthSubmitting}
        data-testid={`gateway-reauth-submit-${reauthTarget.id}`}
      >
        {isPausedRelayOnly
          ? t('settings.onboardGwLoginSaveOfflineBtn')
          : t('settings.gatewayReauthSubmit')}
      </Button>
    </>
  ) : null;

  const credentialFields = reauthTarget ? (
    <div className="flex flex-col gap-3">
      {isPausedRelayOnly ? (
        <p
          className="rounded-card border border-border-subtle bg-secondary/60 px-3 py-2 text-caption text-secondary-foreground"
          data-testid="gateway-reauth-paused-hint"
        >
          {t('settings.gatewayCredentialsPausedHint')}
        </p>
      ) : null}
      <SettingField label={t('settings.gatewayUsername')}>
        <Input
          density={density}
          value={reauthUser}
          onChange={(e) => onReauthUserChange(e.target.value)}
          placeholder={t('gateway.onboardingOptionalPlaceholder')}
          data-testid={`gateway-reauth-username-${reauthTarget.id}`}
        />
      </SettingField>
      <SettingField label={t('settings.gatewayPassword')}>
        <div className="hf-onboard-pass-wrap">
          <Input
            density={density}
            type={showReauthPass ? 'text' : 'password'}
            value={reauthPass}
            onChange={(e) => onReauthPassChange(e.target.value)}
            placeholder={t('gateway.onboardingOptionalPlaceholder')}
            data-testid={`gateway-reauth-password-${reauthTarget.id}`}
            className={density === 'mobile' ? 'pr-12 font-code' : 'pr-9 font-code'}
          />
          <button
            type="button"
            data-density={density}
            className="hf-onboard-pass-eye"
            aria-label={showReauthPass ? t('settings.gatewayHidePassword') : t('settings.gatewayShowPassword')}
            onClick={onToggleReauthPass}
          >
            {showReauthPass ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
          </button>
        </div>
      </SettingField>
      {reauthError ? <p className="text-aux text-destructive">{gatewayFeedback(reauthError)}</p> : null}
    </div>
  ) : null;

  const choices = (
    <div className="grid grid-cols-1 gap-3">
      <button
        type="button"
        data-card-option="true"
        onClick={onChooseRelay}
        className="hf-press flex items-start gap-3 rounded-card border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-card-hover"
        data-testid="gateway-choice-relay-btn"
      >
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-card bg-primary-subtle text-foreground">
          <Cloud size={16} aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <div className="text-body font-semibold text-foreground">
            {t(isMobileShell ? 'settings.gatewayMobileCloud' : 'settings.gatewayAddRelayTitle')}
          </div>
          <div className="mt-1 text-caption leading-relaxed text-muted-foreground">
            {t('settings.gatewayAddRelayDesc')}
          </div>
        </div>
      </button>

      <button
        type="button"
        data-card-option="true"
        onClick={onChooseDirect}
        className="hf-press flex items-start gap-3 rounded-card border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-card-hover"
        data-testid="gateway-choice-local-btn"
      >
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-card bg-secondary text-foreground">
          <Monitor size={16} aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <div className="text-body font-semibold text-foreground">
            {t(isMobileShell ? 'settings.gatewayMobileDirect' : 'settings.gatewayAddLocalTitle')}
          </div>
          <div className="mt-1 text-caption leading-relaxed text-muted-foreground">
            {t('settings.gatewayAddLocalDesc')}
          </div>
        </div>
      </button>
    </div>
  );

  return (
    <>
      {isMobileShell && reauthTarget ? (
        <div className="flex flex-col gap-4" data-testid="gateway-reauth-dialog">
          <p className="text-aux text-muted-foreground">{t('settings.onboardLocalCredNotice')}</p>
          <form className="flex flex-col gap-4" data-testid={`gateway-reauth-form-${reauthTarget.id}`} onSubmit={onSubmitReauth}>
            <div className="flex flex-col gap-3 rounded-panel border border-border-subtle bg-card p-4">{credentialFields}</div>
            <div className="flex flex-wrap justify-end gap-2">{credentialActions}</div>
          </form>
        </div>
      ) : null}

      <ModalShell
        open={Boolean(!isMobileShell && addChoiceOpen && !hasSubpage)}
        onOpenChange={onAddChoiceOpenChange}
        portal={false}
        mobileSheet={isMobileShell}
        size="md"
        maxHeight="md"
        scrollableBody={!isMobileShell}
        showClose={false}
        data-testid="gateway-add-choice-dialog"
        title={t('settings.gatewayAddChoiceTitle')}
        description={t('settings.gatewayAddChoiceDesc')}
      >
        {choices}
      </ModalShell>

      {!isMobileShell && reauthTarget ? (
        <ModalShell
          open
          onOpenChange={(open) => {
            if (!open && !reauthSubmitting) onReauthClose();
          }}
          portal={false}
          mobileSheet={isMobileShell}
          size="sm"
          maxHeight="none"
          scrollableBody={false}
          showClose={false}
          data-testid="gateway-reauth-dialog"
          title={t('settings.gatewayCredentialsDialogTitle', {
            name: reauthTarget.name,
          })}
          description={t('settings.gatewayCredentialsSection')}
          onSubmit={onSubmitReauth}
          formTestId={`gateway-reauth-form-${reauthTarget.id}`}
          footer={credentialActions}
        >
          {credentialFields}
        </ModalShell>
      ) : null}

      {removeTarget ? (
        <ModalShell
          open
          onOpenChange={(open) => {
            if (!open && !removing) onRemoveClose();
          }}
          portal={false}
          mobileSheet={isMobileShell}
          size="sm"
          maxHeight="none"
          scrollableBody={false}
          showClose={false}
          data-testid="gateway-remove-dialog"
          title={
            removeTarget.hasRelay || removeTarget.routeKind === 'relay'
              ? t('settings.gatewayUnbindDialogTitle', { name: removeTarget.name })
              : t('settings.gatewayDeleteDialogTitle', { name: removeTarget.name })
          }
          description={
            removeTarget.hasRelay || removeTarget.routeKind === 'relay'
              ? t('settings.gatewayUnbindDialogDesc', { name: removeTarget.name })
              : t('settings.gatewayRemoveConfirm', { name: removeTarget.name })
          }
          footer={
            <>
              <Button
                density={density}
                type="button"
                variant="ghost"
                size={removeActionSize}
                disabled={removing}
                onClick={onRemoveClose}
              >
                {t('settings.cancel')}
              </Button>
              <Button
                density={density}
                type="button"
                variant="destructive"
                size={removeActionSize}
                disabled={removing}
                onClick={onConfirmRemove}
                data-testid="gateway-remove-confirm-btn"
              >
                {t('settings.gatewayRemoveBtn')}
              </Button>
            </>
          }
        >
          {removeError ? <p className="text-aux text-destructive">{removeError}</p> : null}
        </ModalShell>
      ) : null}
    </>
  );
}
