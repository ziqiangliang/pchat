import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../stores/store';
import { ttsManager, TTSProvider } from '../services/ttsManager';
import { ttsService } from '../services/ttsService';
import { systemTTSService, SystemTTSVoice } from '../services/systemTTSService';

interface PlaybackControlsProps {
  totalSteps: number;
  currentStep: number;
  onJumpToStep: (stepIndex: number) => void;
  onPrevStep: () => void;
  onNextStep: () => void;
  currentText?: string;
}

export const PlaybackControls: React.FC<PlaybackControlsProps> = ({
  totalSteps,
  currentStep,
  onJumpToStep,
  onPrevStep,
  onNextStep,
  currentText = ''
}) => {
  const { t } = useTranslation();
  const { isPaused, setIsPaused, playbackSpeed } = useStore();
  const { ttsEnabled, setTtsEnabled, ttsState, setTtsState, ttsAutoPlay, setTtsAutoPlay } = useStore();
  const [showTtsSettings, setShowTtsSettings] = useState(false);
  const [ttsProvider, setTtsProvider] = useState<TTSProvider>(() => ttsManager.getProvider());
  const [ttsManagerState, setTtsManagerState] = useState(() => ttsManager.getState());
  const [systemVoices, setSystemVoices] = useState<SystemTTSVoice[]>([]);
  const [systemVoiceURI, setSystemVoiceURI] = useState('');
  const [systemRate, setSystemRate] = useState(1.3);

  useEffect(() => {
    if (ttsProvider !== 'system') return;

    let cancelled = false;
    void systemTTSService.getVoices().then(voices => {
      if (cancelled) return;
      setSystemVoices(voices);
      const preferred = voices.find(v => v.lang.toLowerCase().startsWith('zh')) || voices[0];
      if (preferred) {
        setSystemVoiceURI(preferred.voiceURI);
        systemTTSService.setVoice(preferred.voiceURI);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [ttsProvider]);

  useEffect(() => {
    const unsubscribe = ttsManager.subscribe((state) => {
      setTtsManagerState(state);
      setTtsProvider(state.provider);
    });

    ttsService.setStateChangeCallback((state) => {
      setTtsState(state);
    });

    ttsManager.setTTSErrorCallback(() => {
      setTtsEnabled(false);
    });

    return () => {
      unsubscribe();
    };
  }, [setTtsState, setTtsEnabled]);

  useEffect(() => {
    if (isPaused) {
      ttsManager.pause();
    } else if (ttsEnabled && ttsManagerState.isPaused) {
      ttsManager.resume();
    }
  }, [isPaused, ttsEnabled, ttsManagerState.isPaused]);

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const stepIndex = parseInt(e.target.value, 10);
    onJumpToStep(stepIndex);
  };

  const handleTtsToggle = () => {
    if (ttsEnabled) {
      ttsManager.stop();
      setTtsEnabled(false);
    } else {
      setTtsEnabled(true);
      if (currentText) {
        ttsManager.speak(currentText, { rate: playbackSpeed });
      }
    }
  };

  const handleTtsPauseResume = () => {
    if (ttsManagerState.isPaused) {
      ttsManager.resume();
    } else {
      ttsManager.pause();
    }
  };

  const handleTtsStop = () => {
    ttsManager.stop();
  };

  const handleVoiceChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    ttsService.setVoice(e.target.value);
  };

  const handleTtsRateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    ttsService.setRate(parseFloat(e.target.value));
  };

  const handleSystemVoiceChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setSystemVoiceURI(e.target.value);
    systemTTSService.setVoice(e.target.value);
  };

  const handleSystemRateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rate = parseFloat(e.target.value);
    setSystemRate(rate);
    ttsManager.setRate(rate);
  };

  const handleProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newProvider = e.target.value as TTSProvider;
    ttsManager.setProvider(newProvider);
  };

  const getProgressPercentage = () => {
    if (totalSteps === 0) return 0;
    return ((currentStep + 1) / totalSteps) * 100;
  };

  return (
    <div className="playback-controls">
      <div className="playback-controls__header">
        <div className="playback-controls__main">
          <button
            className="playback-btn"
            onClick={onPrevStep}
            disabled={currentStep <= 0}
            title={t('playback.prevStep')}
          >
            ⏮
          </button>

          <button
            className="playback-btn playback-btn--pause"
            onClick={() => setIsPaused(!isPaused)}
            title={isPaused ? t('playback.resume') : t('playback.pause')}
          >
            {isPaused ? '▶' : '⏸'}
          </button>

          <button
            className="playback-btn"
            onClick={onNextStep}
            disabled={currentStep >= totalSteps - 1}
            title={t('playback.nextStep')}
          >
            ⏭
          </button>

          <div className="playback-divider" />

          <button
            className={`playback-btn tts-btn ${ttsEnabled ? 'active' : ''}`}
            onClick={handleTtsToggle}
            title={ttsEnabled ? t('tts.disable') : t('tts.enable')}
          >
            🔊
          </button>

          {ttsEnabled && ttsManagerState.isPlaying && (
            <>
              <button
                className="playback-btn"
                onClick={handleTtsPauseResume}
                title={ttsManagerState.isPaused ? t('tts.resumeVoice') : t('tts.pauseVoice')}
              >
                {ttsManagerState.isPaused ? '▶' : '⏸'}
              </button>
              <button
                className="playback-btn"
                onClick={handleTtsStop}
                title={t('tts.stopVoice')}
              >
                ⏹
              </button>
            </>
          )}

          {ttsEnabled && (
            <button
              className="playback-btn"
              onClick={() => setShowTtsSettings(!showTtsSettings)}
              title={t('tts.settings')}
            >
              ⚙
            </button>
          )}
        </div>

        <div className="playback-controls__progress">
          <span className="playback-step-info">
            {t('playback.stepInfo', { current: currentStep + 1, total: totalSteps })}
          </span>
          <div className="playback-slider-container">
            <input
              type="range"
              min="0"
              max={totalSteps - 1}
              value={currentStep}
              onChange={handleSliderChange}
              className="playback-slider"
            />
            <div
              className="playback-slider-progress"
              style={{ width: `${getProgressPercentage()}%` }}
            />
          </div>
        </div>

        {showTtsSettings && ttsEnabled && (
          <div className="tts-settings">
            {(ttsManager.isSystemSupported || ttsManager.isAliyunSupported) && (
              <div className="tts-settings__row">
                <label className="tts-settings__label">{t('tts.provider')}</label>
                <select
                  className="tts-settings__select"
                  value={ttsProvider}
                  onChange={handleProviderChange}
                >
                  {ttsManager.isSystemSupported && (
                    <option value="system">{t('tts.system')}</option>
                  )}
                  <option value="native">{t('tts.native')}</option>
                  {ttsManager.isAliyunSupported && (
                    <option value="aliyun">{t('tts.aliyun')}</option>
                  )}
                </select>
              </div>
            )}

            {ttsProvider === 'system' && (
              <>
                <div className="tts-settings__row">
                  <label className="tts-settings__label">{t('tts.voice')}</label>
                  {systemVoices.length > 0 ? (
                    <select
                      className="tts-settings__select"
                      value={systemVoiceURI}
                      onChange={handleSystemVoiceChange}
                    >
                      {systemVoices.map(voice => (
                        <option key={voice.voiceURI} value={voice.voiceURI}>
                          {voice.name} ({voice.lang})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="tts-settings__value">{t('tts.noVoicePack')}</span>
                  )}
                </div>

                <div className="tts-settings__row">
                  <label className="tts-settings__label">{t('tts.rate')}</label>
                  <input
                    type="range"
                    min="0.5"
                    max="2"
                    step="0.1"
                    value={systemRate}
                    onChange={handleSystemRateChange}
                    className="tts-settings__slider"
                  />
                  <span className="tts-settings__value">{systemRate.toFixed(1)}x</span>
                </div>
              </>
            )}

            {ttsProvider === 'native' && (
              <>
                <div className="tts-settings__row">
                  <label className="tts-settings__label">{t('tts.voice')}</label>
                  <select
                    className="tts-settings__select"
                    value={ttsState.selectedVoice?.voiceURI || ''}
                    onChange={handleVoiceChange}
                  >
                    {ttsState.availableVoices
                      .filter(voice => voice.lang.includes('zh') || voice.lang.includes('en'))
                      .map(voice => (
                        <option key={voice.voiceURI} value={voice.voiceURI}>
                          {voice.name} ({voice.lang})
                        </option>
                      ))}
                  </select>
                </div>

                <div className="tts-settings__row">
                  <label className="tts-settings__label">{t('tts.rate')}</label>
                  <input
                    type="range"
                    min="0.5"
                    max="2"
                    step="0.1"
                    value={ttsState.rate}
                    onChange={handleTtsRateChange}
                    className="tts-settings__slider"
                  />
                  <span className="tts-settings__value">{ttsState.rate.toFixed(1)}x</span>
                </div>
              </>
            )}

            {ttsProvider === 'aliyun' && (
              <div className="tts-settings__row">
                <label className="tts-settings__label">{t('tts.voice')}</label>
                <span className="tts-settings__value">{ttsManager.getConfig().voice}</span>
              </div>
            )}

            <div className="tts-settings__row">
              <label className="tts-settings__label">{t('tts.autoPlay')}</label>
              <button
                className={`tts-settings__toggle ${ttsAutoPlay ? 'active' : ''}`}
                onClick={() => setTtsAutoPlay(!ttsAutoPlay)}
              >
                {ttsAutoPlay ? t('tts.on') : t('tts.off')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default PlaybackControls;
