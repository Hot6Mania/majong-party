import './styles/app.css';
import { MahjongPartyApp } from './ui/app.ts';

const root = document.getElementById('app');
if (root) {
  new MahjongPartyApp(root);
}
