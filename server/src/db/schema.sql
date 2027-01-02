-- 작연 (雀宴 · Mahjong Party) Online Multiplayer SQLite WAL Schema

PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  friend_code TEXT UNIQUE NOT NULL,
  nickname TEXT NOT NULL,
  nickname_norm TEXT NOT NULL,
  nickname_tag TEXT NOT NULL,
  nickname_changed_at INTEGER NOT NULL DEFAULT 0,
  avatar_voice_id TEXT NOT NULL DEFAULT 'zundamon',
  title_id TEXT NOT NULL DEFAULT 'novice',
  is_guest INTEGER NOT NULL DEFAULT 1,
  rating INTEGER NOT NULL DEFAULT 1500,
  peak_rating INTEGER NOT NULL DEFAULT 1500,
  tier_code TEXT NOT NULL DEFAULT 'silver_2',
  current_season_id TEXT NOT NULL DEFAULT 'S0',
  ranked_games INTEGER NOT NULL DEFAULT 0,
  full_games INTEGER NOT NULL DEFAULT 0,
  rank1_count INTEGER NOT NULL DEFAULT 0,
  rank2_count INTEGER NOT NULL DEFAULT 0,
  rank3_count INTEGER NOT NULL DEFAULT 0,
  rank4_count INTEGER NOT NULL DEFAULT 0,
  total_table_points REAL NOT NULL DEFAULT 0,
  abandon_count INTEGER NOT NULL DEFAULT 0,
  match_ban_until INTEGER NOT NULL DEFAULT 0,
  account_status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  UNIQUE(nickname_norm, nickname_tag)
);

CREATE TABLE IF NOT EXISTS auth_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_subject TEXT NOT NULL,
  password_hash TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(provider, provider_subject)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_label TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nickname_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  old_nickname TEXT NOT NULL,
  new_nickname TEXT NOT NULL,
  changed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS friendships (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, peer_id)
);

CREATE TABLE IF NOT EXISTS seasons (
  id TEXT PRIMARY KEY,
  season_number INTEGER NOT NULL,
  label_ko TEXT NOT NULL,
  sub_label_ko TEXT NOT NULL DEFAULT '',
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  is_active INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS season_archives (
  season_id TEXT NOT NULL REFERENCES seasons(id),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  final_rating INTEGER NOT NULL,
  peak_rating INTEGER NOT NULL,
  final_tier_code TEXT NOT NULL,
  ranked_games INTEGER NOT NULL DEFAULT 0,
  full_games INTEGER NOT NULL DEFAULT 0,
  final_rank INTEGER,
  PRIMARY KEY (season_id, user_id)
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  season_id TEXT NOT NULL DEFAULT 'S0',
  mode TEXT NOT NULL,
  tournament_id TEXT,
  match_length TEXT NOT NULL,
  time_base_sec INTEGER NOT NULL DEFAULT 5,
  time_bank_sec INTEGER NOT NULL DEFAULT 20,
  human_count INTEGER NOT NULL,
  spectate_delay_sec INTEGER NOT NULL DEFAULT 600,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE IF NOT EXISTS match_players (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  player_idx INTEGER NOT NULL,
  user_id TEXT REFERENCES users(id),
  display_name TEXT NOT NULL,
  voice_id TEXT NOT NULL,
  is_ai INTEGER NOT NULL DEFAULT 0,
  ai_model_id TEXT,
  final_score INTEGER NOT NULL DEFAULT 0,
  placement INTEGER,
  table_points REAL NOT NULL DEFAULT 0,
  rating_before INTEGER,
  rating_after INTEGER,
  rating_delta INTEGER NOT NULL DEFAULT 0,
  disconnect_turns INTEGER NOT NULL DEFAULT 0,
  total_turns INTEGER NOT NULL DEFAULT 0,
  abandoned INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (match_id, player_idx)
);

CREATE TABLE IF NOT EXISTS match_paipu_blobs (
  match_id TEXT PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
  rounds_gzip BLOB NOT NULL,
  botzone_jsonl_gzip BLOB NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS active_match_checkpoints (
  match_id TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tournaments (
  id TEXT PRIMARY KEY,
  join_code TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  host_user_id TEXT NOT NULL REFERENCES users(id),
  match_length TEXT NOT NULL DEFAULT 'full',
  time_base_sec INTEGER NOT NULL DEFAULT 5,
  time_bank_sec INTEGER NOT NULL DEFAULT 20,
  scoring_rule TEXT NOT NULL DEFAULT 'mcr_official',
  is_public INTEGER NOT NULL DEFAULT 1,
  auto_match INTEGER NOT NULL DEFAULT 1,
  allow_stamps INTEGER NOT NULL DEFAULT 1,
  spectate_delay_sec INTEGER NOT NULL DEFAULT 420,
  min_tier_code TEXT NOT NULL DEFAULT 'bronze_3',
  max_tier_code TEXT NOT NULL DEFAULT 'grandmaster',
  max_games_per_player INTEGER NOT NULL DEFAULT 0,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tournament_entries (
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  games_played INTEGER NOT NULL DEFAULT 0,
  best_score INTEGER NOT NULL DEFAULT 0,
  total_score INTEGER NOT NULL DEFAULT 0,
  best_mp REAL NOT NULL DEFAULT 0,
  total_mp REAL NOT NULL DEFAULT 0,
  recent_scores_json TEXT NOT NULL DEFAULT '[]',
  recent_mps_json TEXT NOT NULL DEFAULT '[]',
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (tournament_id, user_id)
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id),
  target_user_id TEXT NOT NULL REFERENCES users(id),
  match_id TEXT REFERENCES matches(id),
  round_index INTEGER,
  category TEXT NOT NULL,
  detail TEXT NOT NULL,
  telemetry_json TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_cloud_state (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  state_brotli BLOB NOT NULL,
  raw_bytes INTEGER NOT NULL DEFAULT 0,
  compressed_bytes INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_cloud_matches (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL,
  match_length TEXT NOT NULL DEFAULT 'full',
  saved_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  final_scores_json TEXT NOT NULL DEFAULT '[0,0,0,0]',
  review_count INTEGER NOT NULL DEFAULT 0,
  review_keys_json TEXT NOT NULL DEFAULT '[]',
  codec TEXT NOT NULL DEFAULT 'mcrz1+br11',
  raw_bytes INTEGER NOT NULL DEFAULT 0,
  compressed_bytes INTEGER NOT NULL DEFAULT 0,
  payload_brotli BLOB,
  deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, match_id)
);

CREATE TABLE IF NOT EXISTS shared_paipus (
  share_id TEXT PRIMARY KEY,
  content_hash TEXT NOT NULL UNIQUE,
  created_by_user_id TEXT,
  match_length TEXT NOT NULL DEFAULT 'full',
  round_count INTEGER NOT NULL DEFAULT 0,
  review_count INTEGER NOT NULL DEFAULT 0,
  codec TEXT NOT NULL DEFAULT 'mcrz1+br11',
  raw_bytes INTEGER NOT NULL DEFAULT 0,
  compressed_bytes INTEGER NOT NULL DEFAULT 0,
  payload_brotli BLOB NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_mode_stats (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  match_length TEXT NOT NULL,
  games INTEGER NOT NULL DEFAULT 0,
  rank1 INTEGER NOT NULL DEFAULT 0,
  rank2 INTEGER NOT NULL DEFAULT 0,
  rank3 INTEGER NOT NULL DEFAULT 0,
  rank4 INTEGER NOT NULL DEFAULT 0,
  total_table_points REAL NOT NULL DEFAULT 0,
  total_final_score INTEGER NOT NULL DEFAULT 0,
  max_match_score INTEGER NOT NULL DEFAULT 0,
  rounds INTEGER NOT NULL DEFAULT 0,
  hu_count INTEGER NOT NULL DEFAULT 0,
  tsumo_count INTEGER NOT NULL DEFAULT 0,
  ron_count INTEGER NOT NULL DEFAULT 0,
  menzen_hu_count INTEGER NOT NULL DEFAULT 0,
  deal_in_count INTEGER NOT NULL DEFAULT 0,
  draw_count INTEGER NOT NULL DEFAULT 0,
  call_rounds INTEGER NOT NULL DEFAULT 0,
  hu_after_call INTEGER NOT NULL DEFAULT 0,
  deal_in_after_call INTEGER NOT NULL DEFAULT 0,
  draw_after_call INTEGER NOT NULL DEFAULT 0,
  hu_fan_sum INTEGER NOT NULL DEFAULT 0,
  hu_total_pts_sum INTEGER NOT NULL DEFAULT 0,
  hu_gain_sum INTEGER NOT NULL DEFAULT 0,
  deal_in_fan_sum INTEGER NOT NULL DEFAULT 0,
  deal_in_loss_sum INTEGER NOT NULL DEFAULT 0,
  round_delta_sum INTEGER NOT NULL DEFAULT 0,
  hu_turn_sum INTEGER NOT NULL DEFAULT 0,
  flower_sum INTEGER NOT NULL DEFAULT 0,
  high_fan_16 INTEGER NOT NULL DEFAULT 0,
  high_fan_24 INTEGER NOT NULL DEFAULT 0,
  high_fan_32 INTEGER NOT NULL DEFAULT 0,
  high_fan_64 INTEGER NOT NULL DEFAULT 0,
  high_fan_88 INTEGER NOT NULL DEFAULT 0,
  max_hu_fan INTEGER NOT NULL DEFAULT 0,
  max_hu_total_pts INTEGER NOT NULL DEFAULT 0,
  max_hu_streak INTEGER NOT NULL DEFAULT 0,
  cur_hu_streak INTEGER NOT NULL DEFAULT 0,
  yaku_counts_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, mode, match_length)
);

CREATE INDEX IF NOT EXISTS idx_users_rating ON users(rating DESC);
CREATE INDEX IF NOT EXISTS idx_matches_mode_status ON matches(mode, status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_match_players_user ON match_players(user_id, match_id);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_cloud_matches_user ON user_cloud_matches(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_mode_stats_user ON user_mode_stats(user_id);
