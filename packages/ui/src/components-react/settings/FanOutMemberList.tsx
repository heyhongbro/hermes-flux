import * as React from 'react';
import { t } from '../../i18n/index.js';
import type { SettingsBotRow } from './settingsModel.js';
import { BotAvatarToggle } from './BotAvatarToggle.js';

import { Switch } from '../primitives/Switch.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import type { FluxDensity } from '../../tokens/flux.js';

/** Page assignments share the access list layout. Compact dialogs keep their avatar picker. */
export function FanOutMemberList({
  bots,
  selected,
  lockedProfile,
  pageDensity,
  disabled,
  onToggle,
}: {
  bots: readonly SettingsBotRow[];
  selected: readonly string[];
  /** 可选：若指定则该 BOT 永远勾选且不可取消。 */
  lockedProfile?: string;
  pageDensity?: FluxDensity;
  disabled?: boolean;
  onToggle: (profile: string) => void;
}): React.ReactElement {
  if (pageDensity) return (
    <div className="provider-group">
      {bots.map(bot => (
        <label className="provider-line" key={bot.profile} data-agent-profile={bot.profile}>
          <span aria-hidden dangerouslySetInnerHTML={{__html:renderBotAvatar(bot.profile,bot.displayName,bot.avatar,32,'circle')}} />
          <span className="min-w-0 flex-1 truncate">{bot.displayName}</span>
          <Switch density={pageDensity} aria-label={bot.displayName}
            checked={bot.profile === lockedProfile || selected.includes(bot.profile)}
            disabled={disabled || bot.profile === lockedProfile} onCheckedChange={() => onToggle(bot.profile)} />
        </label>
      ))}
    </div>
  );
  return (
    <div className="flex flex-wrap gap-2">
      {bots.map((bot) => {
        const locked = Boolean(lockedProfile) && bot.profile === lockedProfile;
        return (
          <BotAvatarToggle
            key={bot.profile}
            profile={bot.profile}
            displayName={bot.displayName}
            avatar={bot.avatar}
            size="compact"
            checked={locked || selected.includes(bot.profile)}
            disabled={locked}
            badge={locked ? 'locked' : selected.includes(bot.profile) ? 'checked' : 'none'}
            statusText={locked ? t('settings.customEndpointApplyToLocked') : undefined}
            onToggle={() => {
              if (locked) return;
              onToggle(bot.profile);
            }}
          />
        );
      })}
    </div>
  );
}
