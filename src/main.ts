import '@fontsource/gowun-batang/400.css';
import '@fontsource/gowun-batang/700.css';
import '@fontsource/noto-serif-kr/500.css';
import '@fontsource/noto-serif-kr/700.css';
import '@fontsource/noto-serif-kr/900.css';
import './styles/app.css';
import { ensureNativeGlobals, notifyNativeWebBootHealthy } from './native/androidBridge.ts';
import { initDesktopBridge } from './native/desktopBridge.ts';
import { MahjongPartyApp } from './ui/app.ts';
import { initMobileViewportAndPwa } from './ui/mobileViewport.ts';

async function bootstrap(): Promise<void> {
  ensureNativeGlobals();
  await initDesktopBridge();
  initMobileViewportAndPwa();

  const root = document.getElementById('app');
  if (root) {
    new MahjongPartyApp(root);
  }

  // Confirm healthy SPA boot to Android WebBundleManager OTA watchdog
  notifyNativeWebBootHealthy();
}

void bootstrap();
