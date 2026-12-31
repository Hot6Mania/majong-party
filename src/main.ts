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
