import * as React from 'react';
import { ArrowRight, Cloud, Globe, Lock } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { BrandSwiftMark } from '../../icons/BrandMark.js';
import {
  CloudBadgeSwiftIcon,
  CloudRelayTopologyArt,
  MultiDeviceSyncIcon,
  RelayTunnelIcon,
  ZeroKnowledgeShieldIcon,
} from '../../icons/OnboardingIcons.js';
import { Button } from '../primitives/Button.js';
import type { SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';
import { GatewayOnboardingDirectForm } from './GatewayOnboardingDirectForm.js';
import {
  OnboardingCloudAuthStep,
  OnboardingGatewayLoginStep,
  OnboardingPluginWizardStep,
} from './GatewayOnboardingCloudSteps.js';

export type OnboardingScreenId = 'connect' | 'direct' | 'cloud-auth' | 'plugin-wizard' | 'gateway-login';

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

  if (isMobile && (screen === 'connect' || screen === 'direct')) {
    return (
      <div className="flex flex-col gap-4" data-testid="gateway-onboarding-flow" data-screen={screen}>
        <div
          role="tablist"
          aria-label={t('settings.onboardMobileModeTabsAria')}
          className="m-onboarding-tabs"
          data-testid="onboard-mobile-mode-tabs"
        >
          <button
            type="button"
            role="tab"
            className="m-onboarding-tab"
            data-testid="onboard-mobile-tab-cloud"
            data-tone="cloud"
            aria-selected={screen === 'connect'}
            data-active={screen === 'connect' ? 'true' : 'false'}
            onClick={() => setScreen('connect')}
          >
            <span className="m-onboarding-tab__title-row">
              <Cloud size={16} strokeWidth={2.1} className="m-onboarding-tab__icon shrink-0" aria-hidden="true" />
              <span className="m-onboarding-tab__title">{t('settings.onboardMobileTabCloudTitle')}</span>
            </span>
            <span className="m-onboarding-tab__sub">{t('settings.onboardMobileTabCloudSub')}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="m-onboarding-tab"
            data-testid="onboard-mobile-tab-direct"
            data-tone="direct"
            aria-selected={screen === 'direct'}
            data-active={screen === 'direct' ? 'true' : 'false'}
            onClick={() => setScreen('direct')}
          >
            <span className="m-onboarding-tab__title-row">
              <Globe size={16} strokeWidth={2.1} className="m-onboarding-tab__icon shrink-0" aria-hidden="true" />
              <span className="m-onboarding-tab__title">{t('settings.onboardMobileTabDirectTitle')}</span>
            </span>
            <span className="m-onboarding-tab__sub">{t('settings.onboardMobileTabDirectSub')}</span>
          </button>
        </div>

        {screen === 'connect' ? (
          <div role="tabpanel" className="hf-onboard-mobile-cloud-hero" data-testid="onboard-mobile-cloud-panel">
            <div className="flex flex-col gap-2">
              <span className="hf-onboard-cloud-badge self-start">
                <CloudBadgeSwiftIcon size={14} />
                <span>{t('settings.onboardCloudNewBadge')}</span>
              </span>
              <h1 className="text-hero font-semibold text-foreground">{t('settings.onboardCloudCardTitle')}</h1>
              <p className="text-aux text-secondary-foreground leading-relaxed">{t('settings.onboardCloudCardDesc')}</p>
            </div>
            <div className="hf-onboard-topology-card">
              <CloudRelayTopologyArt
                deviceLabel={t('settings.onboardTopoDevice')}
                relayLabel={t('settings.onboardTopoRelay')}
                gatewayLabel={t('settings.onboardTopoGateway')}
              />
            </div>
            <div className="flex flex-col gap-2">
              <div className="hf-onboard-feature-card">
                <span className="hf-onboard-feature-icon" data-tone="network">
                  <RelayTunnelIcon size={20} />
                </span>
                <div className="flex flex-col gap-1">
                  <span className="text-body font-semibold text-foreground">{t('settings.cloudValueNatTitle')}</span>
                  <span className="text-caption text-muted-foreground leading-relaxed">{t('settings.cloudValueNatDesc')}</span>
                </div>
              </div>
              <div className="hf-onboard-feature-card">
                <span className="hf-onboard-feature-icon" data-tone="sync">
                  <MultiDeviceSyncIcon size={20} />
                </span>
                <div className="flex flex-col gap-1">
                  <span className="text-body font-semibold text-foreground">{t('settings.cloudValueSyncTitle')}</span>
                  <span className="text-caption text-muted-foreground leading-relaxed">{t('settings.cloudValueSyncDesc')}</span>
                </div>
              </div>
              <div className="hf-onboard-feature-card">
                <span className="hf-onboard-feature-icon" data-tone="security">
                  <ZeroKnowledgeShieldIcon size={20} />
                </span>
                <div className="flex flex-col gap-1">
                  <span className="text-body font-semibold text-foreground">{t('settings.cloudValueE2eeTitle')}</span>
                  <span className="text-caption text-muted-foreground leading-relaxed">{t('settings.cloudValueE2eeDesc')}</span>
                </div>
              </div>
            </div>
            <Button
              type="button"
              variant="default"
              size="lg"
              className="hf-onboard-cloud-cta w-full justify-center gap-2"
              data-testid="onboard-cloud-entry-btn"
              onClick={handleOpenCloudEntry}
            >
              <span className="truncate">
                {relay?.status === 'signed_in' && relay.email
                  ? t('settings.onboardCloudResumeBtn', { email: relay.email })
                  : t('settings.onboardCloudStartBtn')}
              </span>
              <ArrowRight size={16} className="hf-onboard-cta-arrow" aria-hidden="true" />
            </Button>
            <div className="flex items-center gap-2 text-caption text-muted-foreground">
              <Lock size={12} className="shrink-0 text-success" aria-hidden="true" />
              <span>{t('settings.onboardCloudArchNote')}</span>
            </div>
          </div>
        ) : (
          <div role="tabpanel" className="m-onboarding-page__panel" data-testid="onboard-mobile-direct-screen">
            <div className="flex flex-col gap-1">
              <h2 className="text-title font-semibold text-foreground">{t('settings.onboardTitle')}</h2>
              <p className="text-caption text-muted-foreground">{t('settings.onboardSubtitle')}</p>
            </div>
            <GatewayOnboardingDirectForm snapshot={snapshot} actions={actions} compact submitVariant="default" />
            <p className="text-caption text-muted-foreground">{t('settings.onboardLocalCredNotice')}</p>
          </div>
        )}
      </div>
    );
  }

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
        <div className="m-onboarding-page__panel" data-testid="gateway-onboarding-flow" data-screen={screen}>
          {stepContent}
        </div>
      );
    }

    return (
      <div className="hf-onboard-center-card" data-flux-island="" data-testid="gateway-onboarding-flow" data-screen={screen}>
        {stepContent}
      </div>
    );
  }


  return (
    <div className="hf-onboard-split-card" data-flux-island="" data-testid="gateway-onboarding-flow" data-screen="connect">
      <div className="hf-onboard-split-left">
        <div className="mb-4 flex items-center gap-3">
          <BrandSwiftMark variant="badge" motion="static" size={40} />
          <div className="flex flex-col">
            <h2 className="text-title font-semibold text-foreground">{t('settings.onboardTitle')}</h2>
            <p className="text-caption text-muted-foreground">{t('settings.onboardSubtitle')}</p>
          </div>
        </div>
        <GatewayOnboardingDirectForm snapshot={snapshot} actions={actions} />
        <p className="mt-3 text-caption text-muted-foreground">{t('settings.onboardLocalCredNotice')}</p>
      </div>

      <div className="hf-onboard-split-right">
        <div className="flex flex-1 flex-col gap-3">
          <div className="flex flex-col gap-1">
            <span className="hf-onboard-cloud-badge self-start">
              <CloudBadgeSwiftIcon size={14} />
              <span>{t('settings.onboardCloudNewBadge')}</span>
            </span>
            <h3 className="text-hero font-semibold text-foreground">{t('settings.onboardCloudCardTitle')}</h3>
            <p className="text-aux text-secondary-foreground leading-relaxed">{t('settings.onboardCloudCardDesc')}</p>
          </div>

          <div className="hf-onboard-topology-card">
            <CloudRelayTopologyArt
              deviceLabel={t('settings.onboardTopoDevice')}
              relayLabel={t('settings.onboardTopoRelay')}
              gatewayLabel={t('settings.onboardTopoGateway')}
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="hf-onboard-feature-card">
              <span className="hf-onboard-feature-icon" data-tone="network">
                <RelayTunnelIcon size={20} />
              </span>
              <div className="flex flex-col gap-1">
                <span className="text-body font-semibold text-foreground">{t('settings.cloudValueNatTitle')}</span>
                <span className="text-caption text-muted-foreground leading-relaxed">{t('settings.cloudValueNatDesc')}</span>
              </div>
            </div>
            <div className="hf-onboard-feature-card">
              <span className="hf-onboard-feature-icon" data-tone="sync">
                <MultiDeviceSyncIcon size={20} />
              </span>
              <div className="flex flex-col gap-1">
                <span className="text-body font-semibold text-foreground">{t('settings.cloudValueSyncTitle')}</span>
                <span className="text-caption text-muted-foreground leading-relaxed">{t('settings.cloudValueSyncDesc')}</span>
              </div>
            </div>
            <div className="hf-onboard-feature-card">
              <span className="hf-onboard-feature-icon" data-tone="security">
                <ZeroKnowledgeShieldIcon size={20} />
              </span>
              <div className="flex flex-col gap-1">
                <span className="text-body font-semibold text-foreground">{t('settings.cloudValueE2eeTitle')}</span>
                <span className="text-caption text-muted-foreground leading-relaxed">{t('settings.cloudValueE2eeDesc')}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-auto pt-4">
          <Button
            type="button"
            variant="default"
            size="lg"
            className="hf-onboard-cloud-cta w-full justify-center gap-2"
            data-testid="onboard-cloud-entry-btn"
            onClick={handleOpenCloudEntry}
          >
            <span className="truncate">
              {relay?.status === 'signed_in' && relay.email
                ? t('settings.onboardCloudResumeBtn', { email: relay.email })
                : t('settings.onboardCloudStartBtn')}
            </span>
            <ArrowRight size={16} className="hf-onboard-cta-arrow" aria-hidden="true" />
          </Button>
        </div>

        <div className="mt-3 flex items-center gap-2 text-caption text-muted-foreground">
          <Lock size={12} className="shrink-0 text-success" aria-hidden="true" />
          <span>{t('settings.onboardCloudArchNote')}</span>
        </div>
      </div>
    </div>
  );
}
