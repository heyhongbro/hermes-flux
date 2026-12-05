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
  level?: string;
  onChange: (level: ReasoningScrubLevel) => void;
  className?: string;
}

/**
 * 48px 极简克制思考深度推拉条（React 壳，与桌面端 InputDock 共用同一物理弹簧与 38px 缩微星核引擎）。
 */
export function ReasoningDepthBar({
  level,
  onChange,
  className,
}: ReasoningDepthBarProps): React.ReactElement {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const handleRef = React.useRef<ReasoningDepthScrubberHandle | null>(null);
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;

  const activeLevel = normalizeReasoningScrubLevel(level);
  const activeIdx = reasoningLevelToIndex(activeLevel);

  React.useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const handle = mountReasoningDepthScrubber(el, {
      initialLevel: activeLevel,
      onSelectLevel: (next) => onChangeRef.current(next),
    });
    handleRef.current = handle;
    return () => {
      handle.dispose();
      handleRef.current = null;
    };
  }, []);

  React.useEffect(() => {
    handleRef.current?.setLevel(activeLevel);
  }, [activeLevel]);

  return (
    <div
      ref={rootRef}
      className={className ? `reasoning-scrub ${className}` : 'reasoning-scrub'}
      data-reasoning-scrubber="true"
    >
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
        data-level={activeLevel}
      >
        <div className="reasoning-scrub__stops">
          {REASONING_SCRUB_STOPS.map((stop) => {
            const isActive = stop.level === activeLevel;
            return (
              <button
                key={stop.level}
                type="button"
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
            <div className="reasoning-scrub__fill" />
            {REASONING_SCRUB_STOPS.map((stop) => (
              <span
                key={stop.level}
                className="reasoning-scrub__tick"
                data-tick={stop.index}
                style={{ left: `${stop.index * 25}%` }}
              />
            ))}
            <div className="reasoning-scrub__needle" />
          </div>
        </div>
      </div>
    </div>
  );
}
