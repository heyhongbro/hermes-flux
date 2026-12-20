import * as React from 'react';
import { ArrowLeft, ArrowUpRight, Check, ChevronRight, Cloud, Globe, Server, ShieldCheck, Waypoints, Zap } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { BrandSwiftMark } from '../../icons/BrandMark.js';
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

const benefits = [
  [Globe, 'flow.noPublic'], [ShieldCheck, 'flow.encrypted'], [Zap, 'flow.fast'], [Waypoints, 'flow.edge'],
] as const;

function Arrival({ onCloud, onDirect, mobile, signedIn }: {
  onCloud: () => void; onDirect: () => void; mobile: boolean; signedIn?: string;
}): React.ReactElement {
  return (
    <div className="flux-arrival">
      <div className="flux-arrival-art" aria-hidden="true">
        <svg viewBox="0 0 620 154" fill="none" className="flux-arrival-trails">
          {Array.from({ length: 24 }, (_, i) => (
            <path key={i} d={`M0 ${57+i*2} C108 ${148-i*5} 175 ${-48+i*4} 307 78 S464 ${184-i*5} 620 ${42+i*2}`}
              stroke="currentColor" strokeWidth=".6" opacity={.07+.012*(24-i)} />
          ))}
          {[[127,62],[182,35],[231,48],[395,113],[473,94],[421,19],[115,118]].map(([x,y]) => (
            <circle key={x} cx={x} cy={y} r="2" fill="currentColor" opacity=".65"/>
          ))}
        </svg>
        <BrandSwiftMark variant="mark" motion="static" size={mobile ? 76 : 104} />
      </div>
      <div className="mb-7 text-center">
        <h1>{t('flow.welcome')}</h1>
        <p className="mt-2 text-body text-muted-foreground">{t('flow.choose')}</p>
      </div>
      <button type="button" className="flux-route" data-testid="onboard-cloud-entry-btn" onClick={onCloud}>
        <span className="flux-route-title">
          <span className="flux-route-icon"><Cloud aria-hidden size={20}/></span>
          <strong>{t('flow.cloud')}</strong><ArrowUpRight size={18} aria-hidden/>
        </span>
        {signedIn ? <span className="mt-3 block text-caption">{t('settings.onboardCloudResumeBtn',{ email: signedIn })}</span> : null}
        <span className="flux-benefits">{benefits.map(([Icon, key]) => <span key={key}><Icon size={16} aria-hidden/>{t(key)}</span>)}</span>
      </button>
      <button type="button" className="flux-route" data-testid={mobile ? 'onboard-mobile-tab-direct' : 'onboard-direct'} onClick={onDirect}>
        <span className="flux-route-title">
          <span className="flux-route-icon"><Server aria-hidden size={20}/></span>
          <span><strong>{t('flow.direct')}</strong><span className="mt-1 block text-caption text-muted-foreground">{t('flow.address')}</span></span>
          <ChevronRight size={18} aria-hidden/>
        </span>
      </button>
    </div>
  );
}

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
  const density = isMobile ? 'mobile' : 'desktop';
  const back = (): void => setScreen('connect');
  const step = screen === 'cloud-auth' ? 0 : screen === 'plugin-wizard' ? 1 : 2;
  const stages = ['flow.account', 'flow.gateway', 'flow.connect'] as const;
  return (
    <div className="flux-onboard" data-mobile={isMobile} data-flux-island="" data-testid="gateway-onboarding-flow" data-screen={screen}>
      {screen === 'connect' ? (
        <Arrival onCloud={handleOpenCloudEntry} onDirect={() => setScreen('direct')} mobile={isMobile} signedIn={relay?.status === 'signed_in' ? relay.email : undefined} />
      ) : screen === 'direct' ? (
        <div className="flux-onboard-step" data-testid={isMobile ? 'onboard-mobile-direct-screen' : 'onboard-direct-screen'}>
          <Button type="button" variant="ghost" density={density} size="sm" className="self-start" data-testid="onboard-back-direct-btn" onClick={back}>
            <ArrowLeft size={16} aria-hidden/>{t('flow.back')}
          </Button>
          <div><h1>{t('flow.direct')}</h1><p className="mt-2 text-body text-muted-foreground">{t('flow.address')}</p></div>
          <GatewayOnboardingDirectForm snapshot={snapshot} actions={actions} compact={isMobile} submitVariant="default" />
          <p className="text-center text-caption text-muted-foreground">{t('settings.onboardLocalCredNotice')}</p>
        </div>
      ) : (
        <div className="flux-onboard-step">
          <ol className="flux-progress">
            {stages.map((label, i) => <li key={label} aria-current={i===step ? 'step' : undefined}><span>{i<step ? <Check size={14} aria-hidden/> : i+1}</span>{t(label)}</li>)}
          </ol>
          {screen === 'cloud-auth' ? (
            <OnboardingCloudAuthStep snapshot={snapshot} actions={actions} isMobile={isMobile} onBack={back}
              backLabel={t('settings.onboardMobileBackWelcome')} onAuthenticated={handleAuthenticated}/>
          ) : screen === 'plugin-wizard' ? (
            <OnboardingPluginWizardStep snapshot={snapshot} actions={actions} isMobile={isMobile}
              onSkip={onDismissOnboarding ?? back} onSelectGatewayForLogin={(id) => { setTargetGatewayId(id); setScreen('gateway-login'); }}/>
          ) : (
            <OnboardingGatewayLoginStep snapshot={snapshot} actions={actions} isMobile={isMobile}
              initialTargetGatewayId={targetGatewayId} onBindNew={() => setScreen('plugin-wizard')}/>
          )}
          {screen !== 'cloud-auth' ? <Button variant="ghost" type="button" density={density} onClick={back}>{t('settings.onboardMobileBackWelcome')}</Button> : null}
        </div>
      )}
    </div>
  );
}
