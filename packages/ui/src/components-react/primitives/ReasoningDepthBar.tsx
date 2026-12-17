import * as React from 'react';
import { t, type I18nKey } from '../../i18n/index.js';
import {
  mountReasoningDepthScrubber,
  normalizeReasoningScrubLevel,
  REASONING_SCRUB_STOPS,
  reasoningLevelToIndex,
  type ReasoningDepthScrubberHandle,
  type ReasoningScrubLevel,
} from '../../lib/reasoningDepthScrubber.js';

const LEVEL_LABEL_KEY: Readonly<Record<ReasoningScrubLevel, I18nKey>> = {
  none: 'dock.reasoningNone',
  default: 'dock.reasoningDefault',
  low: 'dock.reasoningLow',
  high: 'dock.reasoningHigh',
  max: 'dock.reasoningMax',
};

export interface ReasoningDepthBarProps {
  id?: string;
  active?: boolean;
  level?: string;
  supported?: boolean;
  canDisable?: boolean;
  onChange: (level: ReasoningScrubLevel) => void;
  className?: string;
}

/**
 * 极简思考深度推拉条（React 壳，与桌面端 InputDock 共用同一物理弹簧与 Apple Intelligence 极光棱镜环引擎）。
 */
export function ReasoningDepthBar({
  id,
  active = true,
  level,
  supported = true,
  canDisable = true,
  onChange,
  className,
}: ReasoningDepthBarProps): React.ReactElement {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const handleRef = React.useRef<ReasoningDepthScrubberHandle | null>(null);
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;

  const activeLevel = supported
    ? !canDisable && normalizeReasoningScrubLevel(level) === 'none'
      ? 'default'
      : normalizeReasoningScrubLevel(level)
    : 'none';
  const activeIdx = reasoningLevelToIndex(activeLevel);
  const activePct = supported ? Math.max(0, Math.min(4, activeIdx)) * 25 : 0;
  const hint = !supported
    ? t('dock.reasoningUnsupported')
    : !canDisable
      ? t('dock.reasoningRequired')
      : '';

  React.useEffect(() => {
    const el = rootRef.current;
    if (!el || !active) return undefined;
    const handle = mountReasoningDepthScrubber(el, {
      initialLevel: activeLevel,
      supported,
      canDisable,
      onSelectLevel: (next) => onChangeRef.current(next),
    });
    handleRef.current = handle;
    return () => {
      handle.dispose();
      handleRef.current = null;
    };
  }, [active]);

  React.useEffect(() => {
    handleRef.current?.setCapability({ supported, canDisable });
    handleRef.current?.setLevel(activeLevel);
  }, [activeLevel, supported, canDisable]);

  return (
    <div
      ref={rootRef}
      id={id}
      className={[
        'reasoning-scrub',
        !supported ? 'is-unsupported' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-reasoning-scrubber="true"
    >
      <div className="reasoning-scrub__head">
        <span className="reasoning-scrub__title">{t('dock.reasoningDepth')}</span>
        {hint ? <span className="reasoning-scrub__hint">{hint}</span> : null}
      </div>
      <div className="reasoning-scrub__body">
        <canvas className="reasoning-scrub__canvas" aria-hidden="true" />
        <div
          className="reasoning-scrub__core"
          aria-hidden="true"
          title={t('dock.reasoningDepth')}
        />
        <div
          className="reasoning-scrub__track"
          role="slider"
          tabIndex={0}
          aria-label={t('dock.reasoningDepth')}
          aria-valuemin={0}
          aria-valuemax={4}
          aria-valuenow={activeIdx}
          aria-valuetext={activeLevel}
          aria-disabled={supported ? 'false' : 'true'}
          data-level={activeLevel}
        >
          <div className="reasoning-scrub__stops">
            {REASONING_SCRUB_STOPS.map((stop) => {
              const locked = !supported || (!canDisable && stop.level === 'none');
              const isActive = supported && stop.level === activeLevel;
              return (
                <button
                  key={stop.level}
                  type="button"
                  disabled={locked}
                  className={isActive ? 'reasoning-scrub__stop is-active' : 'reasoning-scrub__stop'}
                  data-level={stop.level}
                  aria-pressed={isActive ? 'true' : 'false'}
                >
                  {t(LEVEL_LABEL_KEY[stop.level])}
                </button>
              );
            })}
          </div>
          <div className="reasoning-scrub__hairline-wrap">
            <div className="reasoning-scrub__hairline">
              <div className="reasoning-scrub__fill" style={{ width: `${activePct}%` }} />
              {REASONING_SCRUB_STOPS.map((stop) => (
                <span
                  key={stop.level}
                  className="reasoning-scrub__tick"
                  data-tick={stop.index}
                  style={{ left: `${stop.index * 25}%` }}
                />
              ))}
              <div className="reasoning-scrub__needle" style={{ left: `${activePct}%` }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
