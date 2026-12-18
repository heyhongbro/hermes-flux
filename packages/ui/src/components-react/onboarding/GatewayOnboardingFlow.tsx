import * as React from 'react';
import { ArrowRight, Lock } from 'lucide-react';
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

interface CloudValueHeroProps {
  variant: 'desktop' | 'mobile';
  relay: SettingsSnapshot['relayAccount'];
  onOpenCloudEntry: () => void;
}

function CloudValueHero({ variant, relay, onOpenCloudEntry }: CloudValueHeroProps): React.ReactElement {
  const isMobile = variant === 'mobile';
  const features = [
    {
      key: 'network',
      tone: 'network' as const,
      icon: <RelayTunnelIcon size={isMobile ? 18 : 20} />,
      title: t('settings.cloudValueNatTitle'),
      desc: t('settings.cloudValueNatDesc'),
    },
    {
      key: 'sync',
      tone: 'sync' as const,
      icon: <MultiDeviceSyncIcon size={isMobile ? 18 : 20} />,
      title: t('settings.cloudValueSyncTitle'),
      desc: t('settings.cloudValueSyncDesc'),
    },
    {
      key: 'security',
      tone: 'security' as const,
      icon: <ZeroKnowledgeShieldIcon size={isMobile ? 18 : 20} />,
      title: t('settings.cloudValueE2eeTitle'),
      desc: t('settings.cloudValueE2eeDesc'),
    },
  ];

  const ctaButton = (
    <Button
      type="button"
      variant="default"
      size="lg"
      className={`hf-onboard-cloud-cta w-full justify-center gap-2${isMobile ? ' h-11 px-4' : ''}`}
      data-testid="onboard-cloud-entry-btn"
      onClick={onOpenCloudEntry}
    >
      <span className="truncate">
        {relay?.status === 'signed_in' && relay.email
          ? t('settings.onboardCloudResumeBtn', { email: relay.email })
          : t('settings.onboardCloudStartBtn')}
      </span>
      <ArrowRight size={16} className="hf-onboard-cta-arrow" aria-hidden="true" />
    </Button>
  );

  const lockNote = (
    <div className={`${isMobile ? '' : 'mt-3 '}flex items-center gap-2 text-caption text-muted-foreground`}>
      <Lock size={12} className="shrink-0 text-success" aria-hidden="true" />
      <span>{t('settings.onboardCloudArchNote')}</span>
    </div>
  );

  if (isMobile) {
    return (
      <>
        <p className="hf-onboard-desc text-section font-semibold leading-snug text-foreground">
          {t('settings.onboardMobileCloudHeadline')}
        </p>
        <div className="hf-onboard-topology-card">
          <CloudRelayTopologyArt
            deviceLabel={t('settings.onboardTopoDevice')}
            relayLabel={t('settings.onboardTopoRelay')}
            gatewayLabel={t('settings.onboardTopoGateway')}
          />
        </div>
        <div className="hf-onboard-feature-list">
          {features.map((feat) => (
            <div key={feat.key} className="hf-onboard-feature-list-item">
              <span className="hf-onboard-feature-icon hf-onboard-feature-icon--compact" data-tone={feat.tone}>
                {feat.icon}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-body font-semibold text-foreground">{feat.title}</span>
                <span className="text-caption leading-snug text-muted-foreground">{feat.desc}</span>
              </div>
            </div>
          ))}
        </div>
        {ctaButton}
        {lockNote}
      </>
    );
  }

  return (
    <>
      <div className="flex flex-1 flex-col gap-3">
        <div className="flex flex-col gap-1">
          <span className="hf-onboard-cloud-badge self-start">
            <CloudBadgeSwiftIcon size={14} />
            <span>{t('settings.onboardCloudNewBadge')}</span>
          </span>
          <h3 className="text-hero font-semibold text-foreground">{t('settings.onboardCloudCardTitle')}</h3>
          <p className="hf-onboard-desc text-aux leading-relaxed text-secondary-foreground">
            {t('settings.onboardCloudCardDesc')}
          </p>
        </div>

        <div className="hf-onboard-topology-card">
          <CloudRelayTopologyArt
            deviceLabel={t('settings.onboardTopoDevice')}
            relayLabel={t('settings.onboardTopoRelay')}
            gatewayLabel={t('settings.onboardTopoGateway')}
          />
        </div>

        <div className="flex flex-col gap-2">
          {features.map((feat) => (
            <div key={feat.key} className="hf-onboard-feature-card">
              <span className="hf-onboard-feature-icon" data-tone={feat.tone}>
                {feat.icon}
              </span>
              <div className="flex flex-col gap-1">
                <span className="text-body font-semibold text-foreground">{feat.title}</span>
                <span className="text-caption leading-relaxed text-muted-foreground">{feat.desc}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-auto pt-4">{ctaButton}</div>
      {lockNote}
    </>
  );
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
    } else if (screen === 'gateway-login' && relay?.status === 'signed_out') {
      setScreen('cloud-auth');
    }
  }, [screen, relay?.status, cloudInstanceCount]);

  const handleAuthenticated = React.useCallback((): void => {
    setScreen(cloudInstanceCount > 0 ? 'gateway-login' : 'plugin-wizard');
  }, [cloudInstanceCount]);

  if (isMobile && (screen === 'connect' || screen === 'direct')) {
    const handleTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setScreen('connect');
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setScreen('direct');
      }
    };

    return (
      <div className="flex flex-col gap-3" data-testid="gateway-onboarding-flow" data-screen={screen}>
        <div
          role="tablist"
          aria-label={t('settings.onboardMobileModeTabsAria')}
          className="m-onboarding-tabs"
          data-testid="onboard-mobile-mode-tabs"
          data-active-tab={screen === 'direct' ? 'direct' : 'cloud'}
          onKeyDown={handleTabKeyDown}
        >
          <button
            id="hf-onboard-tab-cloud"
            type="button"
            role="tab"
            className="m-onboarding-tab"
            data-testid="onboard-mobile-tab-cloud"
            data-tone="cloud"
            aria-selected={screen === 'connect'}
            aria-controls="hf-onboard-panel-cloud"
            tabIndex={screen === 'connect' ? 0 : -1}
            data-active={screen === 'connect' ? 'true' : 'false'}
            onClick={() => setScreen('connect')}
          >
            <span className="m-onboarding-tab__title">{t('settings.onboardMobileTabCloudTitle')}</span>
            <span className="m-onboarding-tab__chip">{t('settings.onboardMobileTabRecommended')}</span>
          </button>
          <button
            id="hf-onboard-tab-direct"
            type="button"
            role="tab"
            className="m-onboarding-tab"
            data-testid="onboard-mobile-tab-direct"
            data-tone="direct"
            aria-selected={screen === 'direct'}
            aria-controls="hf-onboard-panel-direct"
            tabIndex={screen === 'direct' ? 0 : -1}
            data-active={screen === 'direct' ? 'true' : 'false'}
            onClick={() => setScreen('direct')}
          >
            <span className="m-onboarding-tab__title">{t('settings.onboardMobileTabDirectTitle')}</span>
          </button>
          <span className="m-onboarding-tabs__rail" aria-hidden="true">
            <span className="m-onboarding-tabs__bar" />
          </span>
        </div>

        {screen === 'connect' ? (
          <div
            id="hf-onboard-panel-cloud"
            role="tabpanel"
            aria-labelledby="hf-onboard-tab-cloud"
            className="hf-onboard-mobile-cloud-hero"
            data-testid="onboard-mobile-cloud-panel"
          >
            <CloudValueHero variant="mobile" relay={relay} onOpenCloudEntry={handleOpenCloudEntry} />
          </div>
        ) : (
          <div
            id="hf-onboard-panel-direct"
            role="tabpanel"
            aria-labelledby="hf-onboard-tab-direct"
            className="m-onboarding-page__panel"
            data-testid="onboard-mobile-direct-screen"
          >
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
          isMobile={isMobile}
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
      <div className="hf-onboard-center-stage">
        <div className="hf-onboard-center-card" data-flux-island="" data-testid="gateway-onboarding-flow" data-screen={screen}>
          {stepContent}
        </div>
      </div>
    );
  }


  return (
    <div className="hf-onboard-split-card" data-flux-island="" data-testid="gateway-onboarding-flow" data-screen="connect">
      <div className="hf-onboard-split-left">
        <div className="hf-onboard-pane-inner hf-onboard-pane-inner--direct">
          <div className="mb-4 flex items-center gap-3">
            <BrandSwiftMark variant="badge" motion="static" size={40} />
            <div className="flex flex-col">
              <h2 className="text-title font-semibold text-foreground">{t('settings.onboardTitle')}</h2>
              <p className="text-caption text-muted-foreground">{t('settings.onboardSubtitle')}</p>
            </div>
          </div>
          <GatewayOnboardingDirectForm snapshot={snapshot} actions={actions} />
          <p className="pt-4 text-caption text-muted-foreground">{t('settings.onboardLocalCredNotice')}</p>
        </div>
      </div>

      <div className="hf-onboard-split-right">
        <div className="hf-onboard-pane-inner hf-onboard-pane-inner--cloud">
          <CloudValueHero variant="desktop" relay={relay} onOpenCloudEntry={handleOpenCloudEntry} />
        </div>
      </div>
    </div>
  );
}
