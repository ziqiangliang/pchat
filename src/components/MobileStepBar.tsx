import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

interface MobileStepBarProps {
  totalSteps: number;
  currentStep: number;
  isPlaying: boolean;
  muted: boolean;
  onPlay: () => void;
  onPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onJumpToStep: (step: number) => void;
  onReplay: () => void;
  onToggleMute: () => void;
  onOpenMenu: () => void;
}

/** 步骤过多时不再画点，改用「当前 / 总数」 */
const MAX_DOTS = 9;

export const MobileStepBar: React.FC<MobileStepBarProps> = ({
  totalSteps,
  currentStep,
  isPlaying,
  muted,
  onPlay,
  onPause,
  onPrev,
  onNext,
  onJumpToStep,
  onReplay,
  onToggleMute,
  onOpenMenu
}) => {
  const { t } = useTranslation();
  const [moreOpen, setMoreOpen] = useState(false);

  const hasSteps = totalSteps > 0;

  return (
    <div className="mobile-step-bar">
      {moreOpen && (
        <div className="msb-more-menu">
          <button
            className="msb-more-item"
            onClick={() => { onReplay(); setMoreOpen(false); }}
          >
            <span className="msb-more-icon">↺</span>
            <span>{t('mobile.replay')}</span>
          </button>
          <button
            className="msb-more-item"
            onClick={() => { onToggleMute(); setMoreOpen(false); }}
          >
            <span className="msb-more-icon">{muted ? '🔇' : '🔊'}</span>
            <span>{muted ? t('mobile.sound') : t('mobile.mute')}</span>
          </button>
          <button
            className="msb-more-item"
            onClick={() => { onOpenMenu(); setMoreOpen(false); }}
          >
            <span className="msb-more-icon">☰</span>
            <span>{t('mobile.openMenu')}</span>
          </button>
        </div>
      )}

      <button
        type="button"
        className="msb-nav"
        onClick={onPrev}
        disabled={!hasSteps || currentStep <= 0}
        aria-label={t('mobile.prev')}
      >
        ‹
      </button>

      <button
        type="button"
        className="msb-play"
        onClick={isPlaying ? onPause : onPlay}
        disabled={!hasSteps}
        aria-label={isPlaying ? t('mobile.pause') : t('mobile.play')}
      >
        {isPlaying ? '❚❚' : '▶'}
      </button>

      <button
        type="button"
        className="msb-nav"
        onClick={onNext}
        disabled={!hasSteps || currentStep >= totalSteps - 1}
        aria-label={t('mobile.next')}
      >
        ›
      </button>

      <div className="msb-progress">
        {hasSteps && totalSteps <= MAX_DOTS && (
          <div className="msb-dots">
            {Array.from({ length: totalSteps }).map((_, index) => (
              <button
                key={index}
                type="button"
                className={`msb-dot ${index === currentStep ? 'active' : ''} ${index < currentStep ? 'passed' : ''}`}
                onClick={() => onJumpToStep(index)}
                aria-label={`${index + 1}`}
              />
            ))}
          </div>
        )}
        {hasSteps && totalSteps > MAX_DOTS && (
          <span className="msb-count">{currentStep + 1} / {totalSteps}</span>
        )}
        {hasSteps && (
          <span className="msb-landscape-count">
            {currentStep >= 0 ? currentStep + 1 : 0} / {totalSteps}
          </span>
        )}
      </div>

      <button
        type="button"
        className={`msb-more ${moreOpen ? 'active' : ''}`}
        onClick={() => setMoreOpen(prev => !prev)}
        aria-label={t('mobile.openMenu')}
      >
        ⋯
      </button>
    </div>
  );
};

export default MobileStepBar;
