const AUDIO_CACHE_NAME = 'english-word-audio-v1';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || (window as any).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/**
 * 复用单例 AudioContext 播放交互提示音（避免连续敲击耗尽浏览器 AudioContext 实例上限）
 */
export function playUiSfx(type: 'type' | 'success' | 'error' | 'homophone'): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    const now = ctx.currentTime;
    if (type === 'type') {
      osc.frequency.setValueAtTime(600, now);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.start(now);
      osc.stop(now + 0.05);
    } else if (type === 'success') {
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.08);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.start(now);
      osc.stop(now + 0.2);
    } else if (type === 'homophone') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.setValueAtTime(523.25, now + 0.07);
      gain.gain.setValueAtTime(0.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.start(now);
      osc.stop(now + 0.16);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(150, now);
      gain.gain.setValueAtTime(0.15, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      osc.start(now);
      osc.stop(now + 0.15);
    }
  } catch {
    // 忽略音频上下文静音或浏览器自动播放策略限制
  }
}

/**
 * 静默预拉取并存入浏览器 Cache Storage
 */
export async function prefetchWordAudio(urls: string[]): Promise<void> {
  if (typeof caches === 'undefined' || typeof navigator === 'undefined' || !navigator.onLine) return;

  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    for (const url of urls) {
      if (!url) continue;
      const matched = await cache.match(url);
      if (!matched) {
        fetch(url)
          .then((resp) => {
            if (resp.ok) cache.put(url, resp);
          })
          .catch(() => {});
      }
    }
  } catch {
    // 忽略缓存异常
  }
}

/**
 * 播放音频，支持 Cache Storage 离线命中、ObjectURL 及时释放与 SpeechSynthesis 降级
 */
export async function playWordAudio(
  audioUrl?: string,
  fallbackText?: string,
  accent: 'us' | 'uk' = 'us'
): Promise<void> {
  if (audioUrl && typeof Audio !== 'undefined') {
    try {
      if (typeof caches !== 'undefined') {
        const cache = await caches.open(AUDIO_CACHE_NAME);
        const cachedResp = await cache.match(audioUrl);
        if (cachedResp) {
          const blob = await cachedResp.blob();
          const blobUrl = URL.createObjectURL(blob);
          const audio = new Audio(blobUrl);
          const cleanup = () => URL.revokeObjectURL(blobUrl);
          audio.addEventListener('ended', cleanup, { once: true });
          audio.addEventListener('error', cleanup, { once: true });
          try {
            await audio.play();
            return;
          } catch (playErr) {
            cleanup();
            throw playErr;
          }
        }
      }

      const audio = new Audio(audioUrl);
      await audio.play();
      return;
    } catch {
      // 网络不可达或音频播放失败，继续降级
    }
  }

  if (fallbackText && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(fallbackText);
      utterance.lang = accent === 'uk' ? 'en-GB' : 'en-US';
      utterance.rate = 0.9;
      window.speechSynthesis.speak(utterance);
    } catch {
      // 忽略语音合成不可用异常
    }
  }
}
