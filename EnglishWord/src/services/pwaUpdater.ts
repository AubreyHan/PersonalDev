import { registerSW } from 'virtual:pwa-register';
import { triggerSync } from '../db/syncEngine';

const AUDIO_CACHE_NAME = 'english-word-audio-v1';

let initialized = false;
let hasUpdateAvailable = false;
let swRegistration: ServiceWorkerRegistration | null = null;
let updateSWFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
const updateListeners = new Set<(hasUpdate: boolean) => void>();

function notifyUpdateListeners(value: boolean) {
  hasUpdateAvailable = value;
  for (const listener of updateListeners) {
    try {
      listener(value);
    } catch {
      // 忽略订阅回调异常
    }
  }
}

export function getHasPwaUpdate(): boolean {
  return hasUpdateAvailable;
}

export function subscribePwaUpdate(listener: (hasUpdate: boolean) => void): () => void {
  updateListeners.add(listener);
  listener(hasUpdateAvailable);
  return () => {
    updateListeners.delete(listener);
  };
}

/**
 * 主动向服务端探测 sw.js 是否有新版本
 */
export async function checkForPwaUpdate(): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  try {
    if (swRegistration) {
      await swRegistration.update();
    } else if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        swRegistration = reg;
        await reg.update();
      }
    }
  } catch {
    // 忽略离线或网络抖动导致的更新检查失败
  }
}

/**
 * 初始化 PWA Service Worker 注册与后台自动版本检测
 */
export function initPwaUpdater(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const hadControllerAtBoot =
    'serviceWorker' in navigator && Boolean(navigator.serviceWorker.controller);

  if ('serviceWorker' in navigator) {
    // 当 autoUpdate 新版 SW 完成 skipWaiting 接管页面时，主动通知 UI 弹出刷新条
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadControllerAtBoot) {
        notifyUpdateListeners(true);
      }
    });
  }

  updateSWFn = registerSW({
    immediate: true,
    onNeedRefresh() {
      notifyUpdateListeners(true);
    },
    onOfflineReady() {
      console.log('[PWA] 离线缓存就绪，支持完全离线使用');
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      swRegistration = registration;

      if (registration.waiting) {
        notifyUpdateListeners(true);
      }

      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            notifyUpdateListeners(true);
          }
        });
      });
    },
  });

  // 切回前台或每 60 秒在线静默检测一次新版本
  const handleForegroundCheck = () => {
    if (document.visibilityState === 'visible') {
      checkForPwaUpdate();
    }
  };
  window.addEventListener('focus', () => checkForPwaUpdate());
  document.addEventListener('visibilitychange', handleForegroundCheck);
  window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      checkForPwaUpdate();
    }
  }, 60 * 1000);
}

/**
 * 一键安全强制更新：
 * 1. 先最佳努力推送未同步的本地学习/复习进度（最多等 1.2 秒，不丢失数据）；
 * 2. 清理静态资源缓存（保留单词发音缓存、IndexedDB 与登录态）；
 * 3. 注销旧 Service Worker 并重载页面，确保 iOS/iPad/Mac 桌面 PWA 100% 切到最新版本。
 */
export async function forceHardRefreshApp(): Promise<void> {
  // 1. 最佳努力同步未推送进度
  if (typeof navigator === 'undefined' || navigator.onLine) {
    try {
      await Promise.race([
        triggerSync().catch(() => false),
        new Promise((resolve) => setTimeout(resolve, 1200)),
      ]);
    } catch {
      // 忽略同步异常，继续刷新
    }
  }

  // 2. 若仅需在线拉取最新静态资源，先清理非音频的 Cache Storage（保留真人发音 MP3 缓存）
  if (typeof caches !== 'undefined' && (typeof navigator === 'undefined' || navigator.onLine)) {
    try {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => name !== AUDIO_CACHE_NAME)
          .map((name) => caches.delete(name))
      );
    } catch {
      // 忽略缓存清理异常
    }
  }

  // 3. 激活等待中的 SW 或注销旧 SW 后刷新
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.onLine) {
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((reg) => reg.unregister()));
    } catch {
      if (updateSWFn) {
        await updateSWFn(true).catch(() => {});
        return;
      }
    }
  } else if (updateSWFn && hasUpdateAvailable) {
    await updateSWFn(true).catch(() => {});
    return;
  }

  window.location.reload();
}
