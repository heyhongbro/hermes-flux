import * as React from 'react';
import { t } from '../../i18n/index.js';
import {
  mountReasoningDepthScrubber,
  resolveEffectiveReasoningLevel,
  reasoningLevelsForModel,
  reasoningScrubLabel,
  reasoningLevelToIndex,
  type ReasoningDepthScrubberHandle,
  type ReasoningScrubLevel,
} from '../../lib/reasoningDepthScrubber.js';

export interface ReasoningDepthBarProps {
  id?: string;
  active?: boolean;
  trackStyle?: 'solid' | 'aurora';
  level?: string;
  supported?: boolean;
  efforts?: readonly string[];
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
  trackStyle = 'aurora',
  level,
  supported = true,
  efforts,
  canDisable = true,
  onChange,
  className,
}: ReasoningDepthBarProps): React.ReactElement {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const handleRef = React.useRef<ReasoningDepthScrubberHandle | null>(null);
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;

  const levels = reasoningLevelsForModel(efforts);
  const levelKey = levels.join(',');
  const activeLevel = resolveEffectiveReasoningLevel(level, { supported, canDisable, efforts });
  const activeIdx = reasoningLevelToIndex(activeLevel, levels);
  const percent = (index: number) => index * 100 / (levels.length - 1);
  const activePct = percent(activeIdx);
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
  }, [active, levelKey, trackStyle]);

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
      data-track-style={trackStyle}
    >
      <div className="reasoning-scrub__head">
        <span className="reasoning-scrub__title">{t('dock.reasoningDepth')}</span>
        {hint ? <span className="reasoning-scrub__hint">{hint}</span> : null}
        {supported ? <span className="reasoning-scrub__value">{reasoningScrubLabel(activeLevel)}</span> : null}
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
          aria-valuemin={supported && !canDisable ? 1 : 0}
          aria-valuemax={levels.length - 1}
          aria-valuenow={activeIdx}
          aria-valuetext={activeLevel}
          aria-disabled={supported ? 'false' : 'true'}
          data-level={activeLevel}
        >
          <div className="reasoning-scrub__stops">
            {levels.map((stop, index) => {
              const locked = !supported || (!canDisable && stop === 'none');
              const isActive = supported && stop === activeLevel;
              return (
                <button
                  key={stop}
                  type="button"
                  disabled={locked}
                  className={isActive ? 'reasoning-scrub__stop is-active' : 'reasoning-scrub__stop'}
                  data-level={stop}
                  aria-pressed={isActive ? 'true' : 'false'}
                  style={{ left: `${percent(index)}%` }}
                >
                  {reasoningScrubLabel(stop)}
                </button>
              );
            })}
          </div>
          <div className="reasoning-scrub__hairline-wrap">
            <div className="reasoning-scrub__hairline">
              <div className="reasoning-scrub__fill" style={{ width: `${activePct}%` }} />
              {levels.map((stop, index) => (
                <span
                  key={stop}
                  className="reasoning-scrub__tick"
                  data-tick={index}
                  style={{ left: `${percent(index)}%` }}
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
