import './styles/app.css';
import { MahjongPartyApp } from './ui/app.ts';
import { initMobileViewportAndPwa } from './ui/mobileViewport.ts';

initMobileViewportAndPwa();

const root = document.getElementById('app');
if (root) {
  new MahjongPartyApp(root);
}
