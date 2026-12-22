import * as React from 'react';
import { t, type I18nKey } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { ACTIVITY_INDICATOR_VARIANTS, resolveActivityIndicatorVariant, type ActivityIndicatorVariant } from '../../tokens/activityIndicator.js';
import { getUiFontSelectOptions, MONO_FONT_OPTIONS } from '../../tokens/fonts.js';
import { fluxAppearance, fluxSurface, type FluxAppearance, type FluxDensity } from '../../tokens/flux.js';
import type { SkinId } from '../../tokens/skins.js';
import { ActivityIndicator } from '../primitives/ActivityIndicator.js';
import { Select } from '../primitives/Select.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { SettingGroup, SettingRow, SettingSection, settingsStack, settingSectionGap } from './SettingRow.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';
import type { SettingsActions, SettingsSnapshot } from './settingsModel.js';

type Preference = FluxAppearance | 'system';
interface AppearanceProps {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  mobile?: { preference: Preference; onChange: (value: Preference) => void };
}
const THEME_IDS = {dark: 'obsidian-gold', light: 'jade-white'} as const satisfies Record<FluxAppearance, SkinId>;
const THEME_LABELS = {dark:'settings.themeDark', light:'settings.themeLight', system:'mobile.settings.skinSystem'} as const;
const ACTIVITY_TEXT: Record<ActivityIndicatorVariant, [I18nKey, I18nKey]> = {
  'surf-ribbon': ['settings.activitySurfRibbon', 'settings.activitySurfRibbonHint'],
  'torus-mesh': ['settings.activityTorusMesh', 'settings.activityTorusMeshHint'],
  'mobius-band': ['settings.activityMobiusBand', 'settings.activityMobiusBandHint'],
};

/** A miniature of the rail, message and composer. Both halves use the actual theme slots. */
function WorkspaceSample({ tone }: {tone: FluxAppearance}) {
  return (
    <span className="flux-workspace-sample" style={fluxSurface(THEME_IDS[tone], 'desktop')}>
      <span className="flux-sample-rail"><i /><i /><i /><i /></span>
      <span className="flux-sample-thread"><i /><i /><i /><i /><i /></span>
    </span>
  );
}

function PreviewChoice({active, disabled, onSelect, className, children, ...attrs}: {
  active: boolean;
  disabled: boolean;
  onSelect: () => void;
  className: string;
  children: React.ReactNode;
  'data-theme-option'?: SkinId;
  'data-appearance-opt'?: Preference;
  'data-activity-variant'?: ActivityIndicatorVariant;
}) {
  const navigate = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const {key, currentTarget: button} = event;
    const group = button.parentElement;
    if (!group || !['ArrowRight','ArrowDown','ArrowLeft','ArrowUp','Home','End'].includes(key)) return;
    const choices = Array.from(group.querySelectorAll<HTMLButtonElement>('button[role="radio"]:enabled'));
    if (!choices.length) return;
    event.preventDefault();
    const step = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
    const index = key === 'Home' ? 0 : key === 'End' ? choices.length - 1 :
      (choices.indexOf(button) + step + choices.length) % choices.length;
    const next = choices[index];
    if (next && next !== button) {
      next.focus();
      next.click();
    }
  };
  return (
    <button type="button" role="radio" aria-checked={active} {...attrs}
      tabIndex={active ? 0 : -1} disabled={disabled} onClick={onSelect} onKeyDown={navigate}
      className={cn('flex min-w-0 cursor-pointer items-center rounded-panel transition-colors motion-reduce:transition-none active:bg-card-active disabled:cursor-not-allowed disabled:opacity-60',
        className, active ? 'bg-card-active text-foreground' : 'hover:bg-card-hover')}>
      {children}
    </button>
  );
}

function ChoiceMark({active}: {active:boolean}) {
  return <span aria-hidden="true" className={cn('size-3 shrink-0 rounded-full',
    active ? 'border-4 border-info' : 'border border-muted-foreground')} />;
}

function ThemePicker({snapshot, actions, mobile}: AppearanceProps) {
  const selected = mobile?.preference ?? fluxAppearance(snapshot.theme);
  const choices: Preference[] = mobile ? ['dark','light','system'] : ['dark','light'];
  return (
    <div role="radiogroup" aria-label={t('settings.themeTitle')}
      className={cn('grid', mobile ? 'grid-cols-3 gap-2' : 'grid-cols-2 gap-4')}>
      {choices.map(value => {
        const active = selected === value;
        return (
          <PreviewChoice key={value} active={active}
            data-theme-option={!mobile && value !== 'system' ? THEME_IDS[value] : undefined}
            data-appearance-opt={mobile ? value : undefined}
            className="flex-col gap-2 p-1" disabled={mobile ? !mobile.onChange : !actions.onThemeChange}
            onSelect={() => {
              if (mobile) mobile.onChange(value);
              else if (value !== 'system') actions.onThemeChange(THEME_IDS[value]);
            }}>
            <span aria-hidden="true" data-theme-preview={value}
              className={cn('relative w-full overflow-hidden rounded-card', mobile ? 'h-16' : 'h-20 tall:h-24',
                active ? 'outline-2 outline-info' : 'outline-1 outline-border')}>
              <WorkspaceSample tone={value === 'light' ? 'light' : 'dark'} />
              {value === 'system' && <WorkspaceSample tone="light" />}
            </span>
            <span className={cn('flex items-center gap-2 pb-1 font-medium text-foreground',mobile ? 'text-aux' : 'text-body')}>
              {t(THEME_LABELS[value])}
              {(!mobile || active) && <ChoiceMark active={active} />}
            </span>
          </PreviewChoice>
        );
      })}
    </div>
  );
}

function MotionPicker({snapshot,actions,mobile}: AppearanceProps) {
  const current = resolveActivityIndicatorVariant(snapshot.activityVariant);
  return (
    <div role="radiogroup" aria-label={t('settings.activityTitle')}
      className={mobile ? 'flex flex-col divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card' : 'grid grid-cols-1 gap-3 xl:grid-cols-3'}>
      {ACTIVITY_INDICATOR_VARIANTS.map(variant => {
        const active = variant === current;
        const [label, hint] = ACTIVITY_TEXT[variant];
        return (
          <PreviewChoice key={variant} active={active} data-activity-variant={variant}
            className={mobile ? 'gap-3 rounded-none px-3 py-3 text-left' : 'relative gap-3 p-2 text-left xl:flex-col xl:gap-1 xl:text-center'}
            disabled={!actions.onActivityVariantChange} onSelect={() => actions.onActivityVariantChange(variant)}>
            <span className="activity-variant-preview" aria-hidden="true" data-activity-preview={variant}>
              <ActivityIndicator state="running" placement="inline" entityKind="session" variant={variant} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span data-activity-text="label" className="text-body font-medium text-foreground">{t(label)}</span>
              <span data-activity-text="hint" className="text-aux text-muted-foreground">{t(hint)}</span>
            </span>
            <span className={mobile ? 'flex' : 'right-3 top-3 flex xl:absolute'}><ChoiceMark active={active} /></span>
          </PreviewChoice>
        );
      })}
    </div>
  );
}

function fontOption({ id, label }: {id: string; label: string}) {
  if (id === 'system') return { value: id, label: t('settings.systemFont') };
  if (id === 'system-mono') return { value: id, label: t('settings.systemMono') };
  return { value: id, label };
}

function Typography({snapshot,actions,mobile}: AppearanceProps) {
  const {fontPrefs} = snapshot;
  const density: FluxDensity = mobile ? 'mobile' : 'desktop';
  const size = (
    <SegmentedControl density={density} fullWidth={!!mobile}
      value={fontPrefs.sizeScale} ariaLabel={t('settings.textSize')} disabled={!actions.onFontPrefsChange}
      onChange={sizeScale => actions.onFontPrefsChange({...fontPrefs,sizeScale})}
      options={[
        {value:'small',label:t('settings.sizeSmall')},
        {value:'medium',label:t('settings.sizeMedium')},
        {value:'large',label:t('settings.sizeLarge')},
      ]} />
  );
  const sample = (
    <span className="flux-reading-sample" data-reading-preview={fontPrefs.sizeScale}>
      {t('settings.readingSample')}
    </span>
  );
  if (mobile) return (
    <SettingSection anchorId="font-size" className="gap-3">
      <SettingsSectionHeading density={density} title={t('settings.textSize')} action={sample} />
      {size}
    </SettingSection>
  );
  const uiFonts = getUiFontSelectOptions();
  return (
    <SettingGroup title={t('settings.typographyTitle')} density={density}>
      <SettingRow density={density} label={t('settings.uiFont')} hint={sample} htmlFor="settings-ui-font" anchorId="ui-font">
        <Select id="settings-ui-font" size="sm" className="w-52" menuTheme={snapshot.theme}
          ariaLabel={t('settings.uiFont')} value={fontPrefs.uiFont} disabled={!actions.onFontPrefsChange}
          groups={[{label:'', options:uiFonts.map(fontOption)}]}
          onChange={value => {
            const font = uiFonts.find(option => option.id === value);
            if (font) actions.onFontPrefsChange({...fontPrefs,uiFont:font.id});
          }} />
      </SettingRow>
      <SettingRow density={density} label={t('settings.codeFont')} htmlFor="settings-mono-font" anchorId="code-font"
        hint={<span className="flux-code-sample font-code">Aa Bb Cc　0O 1Il　() =&gt; {'{}'}</span>}>
        <Select id="settings-mono-font" size="sm" className="w-52" menuTheme={snapshot.theme}
          ariaLabel={t('settings.codeFont')} value={fontPrefs.monoFont} disabled={!actions.onFontPrefsChange}
          groups={[{label:'',options:MONO_FONT_OPTIONS.map(fontOption)}]}
          onChange={value => {
            const font = MONO_FONT_OPTIONS.find(option => option.id === value);
            if (font) actions.onFontPrefsChange({...fontPrefs,monoFont:font.id});
          }} />
      </SettingRow>
      <SettingRow density={density} label={t('settings.textSize')} anchorId="font-size">{size}</SettingRow>
      <SettingRow density={density} label={t('settings.conversationWidth')} anchorId="conversation-width">
        <SegmentedControl ariaLabel={t('settings.conversationWidth')} value={snapshot.conversationWidth}
          onChange={actions.onConversationWidthChange} disabled={!actions.onConversationWidthChange}
          options={[
            {value:'narrow',label:t('settings.conversationWidthNarrow')},
            {value:'wide',label:t('settings.conversationWidthWide')},
            {value:'full',label:t('settings.conversationWidthFull')},
          ]} />
      </SettingRow>
    </SettingGroup>
  );
}

export function AppearanceSettingsPanel(props: AppearanceProps) {
  const density = props.mobile ? 'mobile' : 'desktop';
  return (
    <div data-appearance-settings={density} className={settingsStack(density)}>
      <SettingSection anchorId="theme" className={settingSectionGap(density)}>
        <SettingsSectionHeading density={density} title={t('settings.themeTitle')} />
        <ThemePicker {...props} />
      </SettingSection>
      {props.mobile && <Typography {...props} />}
      <SettingSection anchorId="activity" className={settingSectionGap(density)}>
        <SettingsSectionHeading density={density} title={t('settings.activityTitle')} />
        <MotionPicker {...props} />
      </SettingSection>
      {!props.mobile && <Typography {...props} />}
    </div>
  );
}
