import * as React from 'react';
import { ArrowRight, ChevronRight, Cloud, Globe, Lock, ShieldCheck, Zap } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { BrandSwiftMark } from '../../icons/BrandMark.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Surface } from '../primitives/Surface.js';
import type { SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';
import { GatewayOnboardingDirectForm } from './GatewayOnboardingDirectForm.js';
import {
  OnboardingCloudAuthStep,
  OnboardingGatewayLoginStep,
  OnboardingPluginWizardStep,
} from './GatewayOnboardingCloudSteps.js';

export type OnboardingScreenId = 'connect' | 'cloud-auth' | 'plugin-wizard' | 'gateway-login';

export interface GatewayOnboardingFlowProps {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  variant?: 'desktop' | 'mobile';
  onDismissOnboarding?: () => void;
}

/**
 * 4-screen interactive Gateway & Hermes Flux Cloud onboarding flow
 * matching `docs/prototypes/cloud-flow-prototype.html`.
 */
export function GatewayOnboardingFlow({
  snapshot,
  actions,
  variant = 'desktop',
  onDismissOnboarding,
}: GatewayOnboardingFlowProps): React.ReactElement {
  const relay = snapshot.relayAccount;
  const isMobile = variant === 'mobile';
  const [screen, setScreen] = React.useState<OnboardingScreenId>('connect');
  const [targetGatewayId, setTargetGatewayId] = React.useState<string | undefined>(undefined);

  const cloudInstanceCount = React.useMemo(() => {
    const relayCount = relay?.instances.length ?? 0;
    const configuredRelayCount = (snapshot.gateways ?? []).filter(
      (g) => g.routeKind === 'relay' || g.id.startsWith('relay_'),
    ).length;
    return Math.max(relayCount, configuredRelayCount);
  }, [relay?.instances.length, snapshot.gateways]);

  const handleOpenCloudEntry = React.useCallback((): void => {
    if (relay?.status === 'signed_in') {
      setScreen(cloudInstanceCount > 0 ? 'gateway-login' : 'plugin-wizard');
    } else {
      setScreen('cloud-auth');
    }
  }, [relay?.status, cloudInstanceCount]);

  React.useEffect(() => {
    if (screen === 'cloud-auth' && relay?.status === 'signed_in') {
      setScreen(cloudInstanceCount > 0 ? 'gateway-login' : 'plugin-wizard');
    }
  }, [screen, relay?.status, cloudInstanceCount]);

  const handleAuthenticated = React.useCallback((): void => {
    setScreen(cloudInstanceCount > 0 ? 'gateway-login' : 'plugin-wizard');
  }, [cloudInstanceCount]);

  if (screen !== 'connect') {
    const stepContent =
      screen === 'cloud-auth' ? (
        <OnboardingCloudAuthStep
          snapshot={snapshot}
          actions={actions}
          isMobile={isMobile}
          onBack={() => setScreen('connect')}
          onAuthenticated={handleAuthenticated}
        />
      ) : screen === 'plugin-wizard' ? (
        <OnboardingPluginWizardStep
          snapshot={snapshot}
          actions={actions}
          onSkip={() => {
            if (onDismissOnboarding) onDismissOnboarding();
            else setScreen('connect');
          }}
          onSelectGatewayForLogin={(gwId) => {
            setTargetGatewayId(gwId);
            setScreen('gateway-login');
          }}
        />
      ) : (
        <OnboardingGatewayLoginStep
          snapshot={snapshot}
          actions={actions}
          initialTargetGatewayId={targetGatewayId}
          onBindNew={() => setScreen('plugin-wizard')}
        />
      );

    if (isMobile) {
      return (
        <Surface level="card" padding="loose" className="flex flex-col gap-4 rounded-window" data-testid="gateway-onboarding-flow">
          {stepContent}
        </Surface>
      );
    }

    return (
      <div className="hf-onboard-center-card" data-testid="gateway-onboarding-flow" data-screen={screen}>
        {stepContent}
      </div>
    );
  }

  if (isMobile) {
    return (
      <div className="flex flex-col gap-4" data-testid="gateway-onboarding-flow" data-screen="connect">
        <Surface level="card" padding="loose" className="flex flex-col gap-4 rounded-window">
          <div className="flex flex-col items-center gap-2 text-center">
            <BrandSwiftMark variant="badge" motion="static" size={44} />
            <h2 className="text-section font-semibold text-foreground">{t('settings.onboardTitle')}</h2>
            <p className="text-caption text-muted-foreground">{t('settings.onboardSubtitle')}</p>
          </div>
          <GatewayOnboardingDirectForm snapshot={snapshot} actions={actions} compact />
        </Surface>

        <Surface level="card" padding="none" className="overflow-hidden rounded-window">
          <button
            type="button"
            className="flex w-full items-center gap-3 p-4 text-left hover:bg-card-hover"
            data-testid="onboard-cloud-entry-btn"
            onClick={handleOpenCloudEntry}
          >
            <span className="hf-onboard-feature-icon">
              <Cloud size={16} aria-hidden="true" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-body font-medium text-foreground">{t('settings.onboardCloudCardTitle')}</span>
              <span className="text-caption text-muted-foreground">{t('settings.onboardMobileCloudCardDesc')}</span>
            </div>
            <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>
        </Surface>
      </div>
    );
  }

  return (
    <div className="hf-onboard-split-card" data-testid="gateway-onboarding-flow" data-screen="connect">
      <div className="hf-onboard-split-left">
        <div className="mb-6 flex items-center gap-3">
          <BrandSwiftMark variant="badge" motion="static" size={40} />
          <div className="flex flex-col">
            <h2 className="text-title font-semibold text-foreground">{t('settings.onboardTitle')}</h2>
            <p className="text-caption text-muted-foreground">{t('settings.onboardSubtitle')}</p>
          </div>
        </div>
        <GatewayOnboardingDirectForm snapshot={snapshot} actions={actions} />
        <p className="mt-4 text-caption text-muted-foreground">{t('settings.onboardLocalCredNotice')}</p>
      </div>

      <div className="hf-onboard-split-right">
        <div className="flex flex-1 flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Badge variant="default" className="self-start">
              <Cloud size={12} aria-hidden="true" />
              <span>{t('settings.onboardCloudNewBadge')}</span>
            </Badge>
            <h3 className="text-title font-semibold text-foreground">{t('settings.onboardCloudCardTitle')}</h3>
            <p className="text-aux text-secondary-foreground leading-relaxed">{t('settings.onboardCloudCardDesc')}</p>
          </div>

          <div className="flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <span className="hf-onboard-feature-icon">
                <Globe size={15} aria-hidden="true" />
              </span>
              <div className="flex flex-col gap-1">
                <span className="text-body font-semibold text-foreground">{t('settings.cloudValueNatTitle')}</span>
                <span className="text-caption text-muted-foreground leading-relaxed">{t('settings.cloudValueNatDesc')}</span>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="hf-onboard-feature-icon">
                <Zap size={15} aria-hidden="true" />
              </span>
              <div className="flex flex-col gap-1">
                <span className="text-body font-semibold text-foreground">{t('settings.cloudValueSyncTitle')}</span>
                <span className="text-caption text-muted-foreground leading-relaxed">{t('settings.cloudValueSyncDesc')}</span>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="hf-onboard-feature-icon">
                <ShieldCheck size={15} aria-hidden="true" />
              </span>
              <div className="flex flex-col gap-1">
                <span className="text-body font-semibold text-foreground">{t('settings.cloudValueE2eeTitle')}</span>
                <span className="text-caption text-muted-foreground leading-relaxed">{t('settings.cloudValueE2eeDesc')}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-auto pt-6">
          <Button
            type="button"
            variant="default"
            size="lg"
            className="w-full justify-center gap-2"
            data-testid="onboard-cloud-entry-btn"
            onClick={handleOpenCloudEntry}
          >
            <span className="truncate">
              {relay?.status === 'signed_in' && relay.email
                ? t('settings.onboardCloudResumeBtn', { email: relay.email })
                : t('settings.onboardCloudStartBtn')}
            </span>
            <ArrowRight size={15} aria-hidden="true" />
          </Button>
        </div>

        <div className="mt-4 flex items-center gap-2 text-caption text-muted-foreground">
          <Lock size={12} aria-hidden="true" />
          <span>{t('settings.onboardCloudArchNote')}</span>
        </div>
      </div>
    </div>
  );
}
