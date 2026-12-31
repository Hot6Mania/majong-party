/**
 * Phase 2 Netplay Scaffold (`RemoteWsMcrSession`).
 *
 * Implements the exact same `McrGameSession` interface as `LocalMcrSession`,
 * aligned with `MCR-Masters-Game` WebSocket event types so online human-vs-human
 * and mixed human+AI rooms can be plugged in without rewriting any UI code.
 */

import type { McrGameSession, McrPlayerIntent, McrTableSnapshot } from './types.ts';

export type RemoteWsEventType =
  | 'game_start_info'
  | 'init_event'
  | 'tsumo_actions'
  | 'discard_actions'
  | 'robbing_kong_actions'
  | 'discard'
  | 'tsumo'
  | 'chii'
  | 'pon'
  | 'daimin_kan'
  | 'shomin_kan'
  | 'an_kan'
  | 'flower'
  | 'hu_hand'
  | 'draw'
  | 'reload_data'
  | 'end_game';

export interface RemoteWsConfig {
  wsUrl: string;
  roomId: string;
  token?: string;
}

export class RemoteWsMcrSession implements McrGameSession {
  readonly kind = 'remote_ws' as const;
  readonly config: RemoteWsConfig;

  constructor(config: RemoteWsConfig) {
    this.config = config;
  }

  getSnapshot(): McrTableSnapshot {
    throw new Error('온라인 넷플(RemoteWsMcrSession)은 Phase 2에서 활성화 예정입니다.');
  }

  subscribe(): () => void {
    return () => {};
  }

  async dispatch(_intent: McrPlayerIntent): Promise<void> {
    throw new Error('온라인 넷플(RemoteWsMcrSession)은 Phase 2에서 활성화 예정입니다.');
  }

  setOptions(): void {
    // no-op in Phase 2 scaffold
  }

  exportBotzoneJsonl(): string {
    return '';
  }

  dispose(): void {
    // no-op
  }
}
