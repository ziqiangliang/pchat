import { Capacitor } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';

export interface SystemTTSVoice {
  name: string;
  lang: string;
  voiceURI: string;
  /** 传给插件 speak() 的音色下标 */
  index: number;
}

export interface SystemTTSState {
  isPlaying: boolean;
  isPaused: boolean;
  currentText: string;
  error: string | null;
}

/** 优先选中的语言，按顺序匹配 */
const PREFERRED_LANGS = ['zh-CN', 'zh_CN', 'zh-Hans', 'zh'];
const DEFAULT_LANG = 'zh-CN';

/**
 * 基于 Capacitor 原生插件的系统语音合成。
 * 用于华为等禁用 Web Speech 的设备：直接调用 Android TextToSpeech，
 * 离线可用、不需要任何密钥。
 */
class SystemTTSService {
  private state: SystemTTSState = {
    isPlaying: false,
    isPaused: false,
    currentText: '',
    error: null
  };
  private listeners: Array<(state: SystemTTSState) => void> = [];
  private onSpeakEnd: (() => void) | null = null;
  private onTTSError: (() => void) | null = null;
  private voices: SystemTTSVoice[] = [];
  private voicesPromise: Promise<SystemTTSVoice[]> | null = null;
  private selectedVoiceURI: string | null = null;
  private rate = 1.3;
  private volume = 1;
  /** 每次停止 / 重新播报都自增，用于丢弃过期的回调 */
  private generation = 0;

  public get isSupported(): boolean {
    if (!Capacitor.isNativePlatform()) return false;
    try {
      return Capacitor.isPluginAvailable('TextToSpeech');
    } catch {
      return false;
    }
  }

  public get currentState(): SystemTTSState {
    return { ...this.state };
  }

  public subscribe(listener: (state: SystemTTSState) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  private notify(): void {
    const snapshot = this.currentState;
    this.listeners.forEach(listener => listener(snapshot));
  }

  public setSpeakEndCallback(callback: (() => void) | null): void {
    this.onSpeakEnd = callback;
  }

  public setTTSErrorCallback(callback: (() => void) | null): void {
    this.onTTSError = callback;
  }

  public setRate(rate: number): void {
    this.rate = Math.max(0.1, Math.min(3, rate));
  }

  public setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
  }

  public getRate(): number {
    return this.rate;
  }

  public getConfig(): { voice: string } {
    const voice = this.voices.find(v => v.voiceURI === this.selectedVoiceURI) || this.voices[0];
    return { voice: voice ? `${voice.name} (${voice.lang})` : '系统默认' };
  }

  public async getVoices(): Promise<SystemTTSVoice[]> {
    if (this.voices.length > 0) return this.voices;
    if (this.voicesPromise) return this.voicesPromise;

    this.voicesPromise = (async () => {
      try {
        const { voices } = await TextToSpeech.getSupportedVoices();
        this.voices = voices.map((voice, index) => ({
          name: voice.name,
          lang: voice.lang,
          voiceURI: voice.voiceURI,
          index
        }));
      } catch (error) {
        console.warn('[SystemTTS] 获取音色失败:', error);
        this.voices = [];
      } finally {
        this.voicesPromise = null;
      }
      return this.voices;
    })();

    return this.voicesPromise;
  }

  public setVoice(voiceURI: string): void {
    this.selectedVoiceURI = voiceURI;
    this.notify();
  }

  private pickVoice(voices: SystemTTSVoice[]): SystemTTSVoice | null {
    if (voices.length === 0) return null;

    if (this.selectedVoiceURI) {
      const selected = voices.find(v => v.voiceURI === this.selectedVoiceURI);
      if (selected) return selected;
    }

    for (const lang of PREFERRED_LANGS) {
      const matched = voices.find(v => v.lang.replace('_', '-').startsWith(lang));
      if (matched) return matched;
    }

    return voices.find(v => v.lang.toLowerCase().startsWith('zh')) || null;
  }

  public async speak(text: string, options?: { rate?: number }): Promise<void> {
    if (!text.trim()) return;

    const generation = ++this.generation;
    this.state = {
      isPlaying: true,
      isPaused: false,
      currentText: text,
      error: null
    };
    this.notify();

    try {
      const voices = await this.getVoices();
      if (generation !== this.generation) return;

      const voice = this.pickVoice(voices);
      if (voice) {
        const supported = await TextToSpeech.isLanguageSupported({ lang: voice.lang }).catch(() => null);
        if (supported && !supported.supported) {
          console.warn('[SystemTTS] 系统未安装对应语音包:', voice.lang);
        }
      }

      if (generation !== this.generation) return;

      await TextToSpeech.speak({
        text,
        lang: voice?.lang || DEFAULT_LANG,
        rate: options?.rate ?? this.rate,
        pitch: 1,
        volume: this.volume,
        ...(voice ? { voice: voice.index } : {})
      });

      if (generation !== this.generation) return;

      this.state = { isPlaying: false, isPaused: false, currentText: '', error: null };
      this.notify();
      this.onSpeakEnd?.();
    } catch (error) {
      if (generation !== this.generation) return;

      const message = error instanceof Error ? error.message : String(error);
      console.warn('[SystemTTS] 播报失败:', message);
      this.state = { isPlaying: false, isPaused: false, currentText: '', error: message };
      this.notify();
      this.onTTSError?.();
      this.onSpeakEnd?.();
    }
  }

  public pause(): void {
    if (!this.state.isPlaying || this.state.isPaused) return;

    const pausedText = this.state.currentText;
    this.generation++;
    TextToSpeech.stop().catch(() => {});

    this.state = { isPlaying: false, isPaused: true, currentText: pausedText, error: null };
    this.notify();
  }

  public resume(): void {
    if (!this.state.isPaused) return;
    const text = this.state.currentText;
    if (!text) return;
    void this.speak(text);
  }

  public stop(): void {
    this.generation++;
    TextToSpeech.stop().catch(() => {});

    if (!this.state.isPlaying && !this.state.isPaused && !this.state.currentText) return;

    this.state = { isPlaying: false, isPaused: false, currentText: '', error: null };
    this.notify();
  }
}

export const systemTTSService = new SystemTTSService();
export default systemTTSService;
