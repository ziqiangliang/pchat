import { aliyunTTSService } from './aliyunTTSService';
import { systemTTSService } from './systemTTSService';
import { ttsService } from './ttsService';

export type TTSProvider = 'system' | 'native' | 'aliyun';

export interface TTSManagerState {
  provider: TTSProvider;
  isPlaying: boolean;
  isPaused: boolean;
  currentText: string;
  error: string | null;
}

class TTSManager {
  private currentProvider: TTSProvider;
  private listeners: Array<(state: TTSManagerState) => void> = [];
  private onSpeakEndCallback: (() => void) | null = null;
  private onTTSErrorCallback: (() => void) | null = null;
  private lastSpeakText: string = '';
  private speakPromise: Promise<void> | null = null;

  constructor() {
    // 有原生插件时优先系统语音：华为等机型会禁用 Web Speech，原生 TTS 才能出声
    this.currentProvider = systemTTSService.isSupported
      ? 'system'
      : (aliyunTTSService.isSupported ? 'aliyun' : 'native');

    ttsService.setStateChangeCallback(() => {
      if (this.currentProvider === 'native') {
        this.notifyListeners();
      }
    });

    ttsService.setSpeakEndCallback(() => {
      if (this.onSpeakEndCallback) {
        this.onSpeakEndCallback();
      }
    });

    ttsService.setTTSErrorCallback(() => {
      if (this.onTTSErrorCallback) {
        this.onTTSErrorCallback();
      }
    });

    aliyunTTSService.subscribe(() => {
      if (this.currentProvider === 'aliyun') {
        this.notifyListeners();
      }
    });

    aliyunTTSService.setSpeakEndCallback(() => {
      if (this.onSpeakEndCallback) {
        this.onSpeakEndCallback();
      }
    });

    aliyunTTSService.setTTSErrorCallback(() => {
      if (this.onTTSErrorCallback) {
        this.onTTSErrorCallback();
      }
    });

    systemTTSService.subscribe(() => {
      if (this.currentProvider === 'system') {
        this.notifyListeners();
      }
    });

    systemTTSService.setSpeakEndCallback(() => {
      if (this.onSpeakEndCallback) {
        this.onSpeakEndCallback();
      }
    });

    systemTTSService.setTTSErrorCallback(() => {
      if (this.onTTSErrorCallback) {
        this.onTTSErrorCallback();
      }
    });
  }

  public subscribe(listener: (state: TTSManagerState) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  private notifyListeners(): void {
    const state = this.getState();
    this.listeners.forEach(listener => listener(state));
  }

  public getState(): TTSManagerState {
    const nativeState = ttsService.getState();
    const aliyunState = aliyunTTSService.currentState;

    if (this.currentProvider === 'system') {
      const systemState = systemTTSService.currentState;
      return {
        provider: this.currentProvider,
        isPlaying: systemState.isPlaying,
        isPaused: systemState.isPaused,
        currentText: systemState.currentText,
        error: systemState.error,
      };
    }

    if (this.currentProvider === 'aliyun') {
      return {
        provider: this.currentProvider,
        isPlaying: aliyunState.isPlaying,
        isPaused: aliyunState.isPaused,
        currentText: aliyunState.currentText,
        error: aliyunState.error,
      };
    } else {
      return {
        provider: this.currentProvider,
        isPlaying: nativeState.isSpeaking,
        isPaused: nativeState.isPaused,
        currentText: nativeState.currentText,
        error: null,
      };
    }
  }

  public get isAliyunSupported(): boolean {
    return aliyunTTSService.isSupported;
  }

  public get isSystemSupported(): boolean {
    return systemTTSService.isSupported;
  }

  public get isNativeSupported(): boolean {
    return ttsService.isSupported();
  }

  private stopAll(): void {
    systemTTSService.stop();
    aliyunTTSService.stop();
    ttsService.stop(true);
  }

  public setProvider(provider: TTSProvider): void {
    if (provider === 'aliyun' && !aliyunTTSService.isSupported) {
      console.warn('阿里云 TTS 未配置，请检查环境变量');
      return;
    }

    if (provider === 'system' && !systemTTSService.isSupported) {
      console.warn('系统语音仅在 App 内可用');
      return;
    }

    this.stopAll();

    this.currentProvider = provider;
    this.notifyListeners();
  }

  public getProvider(): TTSProvider {
    return this.currentProvider;
  }

  public getConfig(): { voice: string } {
    if (this.currentProvider === 'system') {
      return systemTTSService.getConfig();
    }
    if (this.currentProvider === 'aliyun') {
      return aliyunTTSService.getConfig();
    }
    return { voice: ttsService.getState().selectedVoice?.name || 'default' };
  }

  public setSpeakEndCallback(callback: (() => void) | null): void {
    this.onSpeakEndCallback = callback;
  }

  public setTTSErrorCallback(callback: (() => void) | null): void {
    this.onTTSErrorCallback = callback;
  }

  public setRate(rate: number): void {
    if (this.currentProvider === 'system') {
      systemTTSService.setRate(rate);
    } else if (this.currentProvider === 'aliyun') {
      aliyunTTSService.setSpeechRate(rate * 100);
    } else {
      ttsService.setRate(rate);
    }
  }

  public setVolume(volume: number): void {
    systemTTSService.setVolume(volume);
    aliyunTTSService.setVolume(volume * 100);
    ttsService.setVolume(volume);
  }

  public async speak(text: string, options?: { rate?: number }): Promise<void> {
    if (text === this.lastSpeakText && this.getState().isPlaying) {
      return;
    }

    if (this.speakPromise) {
      this.stopAll();
      try {
        await this.speakPromise;
      } catch {}
    }

    this.lastSpeakText = text;

    this.speakPromise = this.doSpeak(text, options);

    try {
      await this.speakPromise;
    } finally {
      this.speakPromise = null;
    }
  }

  /** 当前不可用时依次尝试的 provider 顺序 */
  private buildFallbackChain(): TTSProvider[] {
    const available: TTSProvider[] = [];
    if (systemTTSService.isSupported) available.push('system');
    if (aliyunTTSService.isSupported) available.push('aliyun');
    if (ttsService.isSupported()) available.push('native');

    if (available.length === 0) return [this.currentProvider];

    const index = available.indexOf(this.currentProvider);
    if (index <= 0) return available;

    return [this.currentProvider, ...available.filter(p => p !== this.currentProvider)];
  }

  private async speakWith(
    provider: TTSProvider,
    text: string,
    options?: { rate?: number }
  ): Promise<void> {
    if (provider === 'system') {
      if (options?.rate) {
        systemTTSService.setRate(options.rate);
      }
      await systemTTSService.speak(text, { rate: options?.rate });
      return;
    }

    if (provider === 'aliyun') {
      if (options?.rate) {
        aliyunTTSService.setSpeechRate(options.rate * 100);
      }
      await aliyunTTSService.speak(text);
      return;
    }

    if (options?.rate) {
      ttsService.setRate(options.rate);
    }
    ttsService.speak(text, { rate: options?.rate });
  }

  private async doSpeak(text: string, options?: { rate?: number }): Promise<void> {
    this.stopAll();

    const chain = this.buildFallbackChain();
    let lastError: unknown = null;

    for (const provider of chain) {
      try {
        await this.speakWith(provider, text, options);
        if (provider !== this.currentProvider) {
          console.warn(`[TTS] ${this.currentProvider} 不可用，已降级到 ${provider}`);
        }
        return;
      } catch (error) {
        lastError = error;
        console.warn(`[TTS] ${provider} 播报失败，尝试下一个:`, error);
      }
    }

    throw lastError instanceof Error ? lastError : new Error('TTS 播报失败');
  }

  public pause(): void {
    if (this.currentProvider === 'system') {
      systemTTSService.pause();
    } else if (this.currentProvider === 'aliyun') {
      aliyunTTSService.pause();
    } else {
      ttsService.pause();
    }
  }

  public resume(): void {
    if (this.currentProvider === 'system') {
      systemTTSService.resume();
    } else if (this.currentProvider === 'aliyun') {
      aliyunTTSService.resume();
    } else {
      ttsService.resume();
    }
  }

  public stop(): void {
    this.stopAll();
    this.lastSpeakText = '';
  }
}

export const ttsManager = new TTSManager();
export default ttsManager;
