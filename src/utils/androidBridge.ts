declare global {
  interface Window {
    ReaderAndroid?: {
      setImmersive?: (enabled: boolean) => void;
    };
    /** Foreground "media playback" service so audio survives screen-off / app switch. */
    ReaderTts?: {
      start?: (title: string) => void;
      update?: (title: string, playing: boolean) => void;
      stop?: () => void;
    };
  }
}

export function setAndroidImmersiveMode(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.ReaderAndroid?.setImmersive?.(Boolean(enabled));
  } catch {
    // Safe no-op on web preview, desktop, or older Android builds without the native bridge
  }
}

export function startAndroidTtsService(title: string): void {
  try {
    window.ReaderTts?.start?.(title);
  } catch {
    // older APK without the TTS service — playback still works in foreground
  }
}

export function updateAndroidTtsService(title: string, playing: boolean): void {
  try {
    window.ReaderTts?.update?.(title, playing);
  } catch {
    // ignore
  }
}

export function stopAndroidTtsService(): void {
  try {
    window.ReaderTts?.stop?.();
  } catch {
    // ignore
  }
}
