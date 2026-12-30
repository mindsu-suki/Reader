declare global {
  interface Window {
    ReaderAndroid?: {
      setImmersive?: (enabled: boolean) => void;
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
