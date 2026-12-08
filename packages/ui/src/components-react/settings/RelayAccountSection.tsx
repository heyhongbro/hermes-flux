import * as React from 'react';
import { Cloud, LogOut, RefreshCw, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';
import { Input } from '../primitives/Input.js';
import { SettingField, SettingTwoColumn } from './SettingRow.js';
import type { RelayAccountSnapshot, SettingsActions } from './settingsModel.js';

export function RelayAccountSection({
  snapshot,
  actions,
}: {
  snapshot: RelayAccountSnapshot;
  actions: Pick<
    SettingsActions,
    'onRelayLogin' | 'onRelayLogout' | 'onRelayRefreshInstances' | 'onRelayConnectInstance'
  >;
}): React.ReactElement {
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [authMode, setAuthMode] = React.useState<'login' | 'register'>('login');
  const [controlPlaneUrl, setControlPlaneUrl] = React.useState(snapshot.controlPlaneUrl);
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [showServerUrl, setShowServerUrl] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setControlPlaneUrl(snapshot.controlPlaneUrl);
  }, [snapshot.controlPlaneUrl]);

  React.useEffect(() => {
    if (snapshot.status === 'signed_in') {
      setDialogOpen(false);
      setDialogError(null);
      setPassword('');
    }
  }, [snapshot.status]);

  const onlineCount = snapshot.instances.filter((inst) => inst.activePopHealthy).length;
  const effectiveError = dialogError || snapshot.error;

  const handleLoginSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!actions.onRelayLogin || snapshot.busy) return;
    setDialogError(null);
    const res = await actions.onRelayLogin({
      controlPlaneUrl: controlPlaneUrl.trim(),
      email: email.trim(),
      password,
    });
    if (res.ok) {
      setPassword('');
      setDialogError(null);
      setDialogOpen(false);
    } else {
      setDialogError(res.message || t('settings.relayLoginFailed'));
    }
  };

  return (
    <div
      className="flex flex-col gap-2 border-b border-border-subtle pb-4"
      data-testid="relay-account-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <Cloud size={15} className="text-accent" aria-hidden="true" />
            <span className="text-body font-medium text-foreground">
              {t('settings.relayAccountTitle')}
            </span>
            <Badge variant="secondary">{t('settings.relayAccountBadge')}</Badge>
            {snapshot.status === 'signed_in' && snapshot.email ? (
              <span className="text-caption text-muted-foreground">{snapshot.email}</span>
            ) : null}
          </div>
          {snapshot.status !== 'signed_in' ? (
            <p className="text-caption text-muted-foreground">{t('settings.relayAccountDesc')}</p>
          ) : snapshot.instances.length === 0 ? (
            <p className="text-caption text-muted-foreground" data-testid="relay-empty-instances">
              {t('settings.relayEmptyInstances')}
            </p>
          ) : (
            <p className="text-caption text-muted-foreground" data-testid="relay-synced-summary">
              {t('settings.relaySyncedOnlineSummary', {
                total: snapshot.instances.length,
                online: onlineCount,
              })}
            </p>
          )}
        </div>

        {snapshot.status !== 'signed_in' ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="relay-open-auth-btn"
            onClick={() => {
              setAuthMode('login');
              setDialogError(null);
              setDialogOpen(true);
            }}
          >
            {t('settings.relaySignInTriggerBtn')}
          </Button>
        ) : (
          <div className="flex shrink-0 items-center gap-2">
            {actions.onRelayRefreshInstances ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={snapshot.busy}
                data-testid="relay-refresh-btn"
                onClick={() => {
                  void actions.onRelayRefreshInstances?.();
                }}
              >
                <RefreshCw
                  size={12}
                  className={snapshot.busy ? 'animate-spin' : undefined}
                  aria-hidden="true"
                />
                {t('settings.relayRefreshBtn')}
              </Button>
            ) : null}
            {actions.onRelayLogout ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={snapshot.busy}
                data-testid="relay-logout-btn"
                onClick={() => {
                  void actions.onRelayLogout?.();
                }}
              >
                <LogOut size={12} aria-hidden="true" />
                {t('settings.relayLogoutBtn')}
              </Button>
            ) : null}
          </div>
        )}
      </div>

      {!dialogOpen && snapshot.error ? (
        <p className="text-caption text-destructive" data-testid="relay-account-error">
          {snapshot.error}
        </p>
      ) : null}

      {dialogOpen && snapshot.status !== 'signed_in' ? (
        <Dialog
          open
          onOpenChange={(next) => {
            if (!next && !snapshot.busy) setDialogOpen(false);
          }}
        >
          <DialogContent
            portal={false}
            data-testid="relay-auth-dialog"
            className="flex w-full max-w-md flex-col gap-4 rounded-window p-5"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <DialogTitle className="text-section font-semibold text-foreground">
                  {t('settings.relayAccountTitle')}
                </DialogTitle>
                <DialogDescription className="mt-1 text-caption text-muted-foreground">
                  {t('settings.relayAuthDialogDesc')}
                </DialogDescription>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={snapshot.busy}
                aria-label={t('settings.close')}
                onClick={() => setDialogOpen(false)}
              >
                <X size={14} aria-hidden="true" />
              </Button>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="xs"
                variant={authMode === 'login' ? 'secondary' : 'ghost'}
                data-testid="relay-tab-login"
                onClick={() => {
                  setAuthMode('login');
                  setDialogError(null);
                }}
              >
                {t('settings.relayTabLogin')}
              </Button>
              <Button
                type="button"
                size="xs"
                variant={authMode === 'register' ? 'secondary' : 'ghost'}
                data-testid="relay-tab-register"
                onClick={() => {
                  setAuthMode('register');
                  setDialogError(null);
                }}
              >
                {t('settings.relayTabRegister')}
              </Button>
            </div>

            {authMode === 'login' ? (
              <form className="flex flex-col gap-3" onSubmit={(e) => void handleLoginSubmit(e)}>
                {effectiveError ? (
                  <p className="text-caption text-destructive" data-testid="relay-dialog-error">
                    {effectiveError}
                  </p>
                ) : null}
                <SettingTwoColumn>
                  <SettingField label={t('settings.relayEmail')} htmlFor="relay-email">
                    <Input
                      id="relay-email"
                      type="email"
                      data-testid="relay-email-input"
                      value={email}
                      disabled={snapshot.busy}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </SettingField>
                  <SettingField label={t('settings.relayPassword')} htmlFor="relay-password">
                    <Input
                      id="relay-password"
                      type="password"
                      data-testid="relay-password-input"
                      value={password}
                      disabled={snapshot.busy}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                  </SettingField>
                </SettingTwoColumn>
                {showServerUrl ? (
                  <SettingField label={t('settings.relayControlPlaneUrl')} htmlFor="relay-cp-url">
                    <Input
                      id="relay-cp-url"
                      data-testid="relay-cp-url-input"
                      value={controlPlaneUrl}
                      disabled={snapshot.busy}
                      onChange={(e) => setControlPlaneUrl(e.target.value)}
                      className="font-code"
                    />
                  </SettingField>
                ) : null}
                <div className="flex items-center justify-between gap-2 pt-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-testid="relay-toggle-server-btn"
                    onClick={() => setShowServerUrl((v) => !v)}
                  >
                    {t('settings.relayAdvancedServer')}
                  </Button>
                  <Button
                    type="submit"
                    size="xs"
                    disabled={snapshot.busy || !email.trim() || !password}
                    data-testid="relay-login-btn"
                  >
                    {t('settings.relayLoginBtn')}
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex flex-col gap-3" data-testid="relay-register-notice">
                <p className="text-body font-medium text-foreground">
                  {t('settings.relayRegisterBetaTitle')}
                </p>
                <p className="text-caption text-muted-foreground">
                  {t('settings.relayRegisterBetaDesc')}
                </p>
                <div className="flex justify-end pt-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-testid="relay-back-to-login-btn"
                    onClick={() => setAuthMode('login')}
                  >
                    {t('settings.relayBackToLogin')}
                  </Button>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
