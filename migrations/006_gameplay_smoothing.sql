CREATE TABLE IF NOT EXISTS game_move_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  game_session_id CHAR(36) NOT NULL,
  event_id CHAR(36) NOT NULL,
  move_sequence INT UNSIGNED NOT NULL,
  merge_count INT UNSIGNED NOT NULL DEFAULT 0,
  period_index INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_move_event (game_session_id, event_id),
  UNIQUE KEY uq_move_sequence (game_session_id, move_sequence),
  KEY idx_move_session_period (game_session_id, period_index)
) ENGINE=InnoDB;

ALTER TABLE economy_rate_periods
  ADD COLUMN IF NOT EXISTS smoothing_factor DECIMAL(8,6) NOT NULL DEFAULT 0.300000,
  ADD COLUMN IF NOT EXISTS move_count INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS merge_efficiency DECIMAL(8,6) NOT NULL DEFAULT 0.000000;

ALTER TABLE provably_fair_periods
  ADD COLUMN IF NOT EXISTS smoothing_factor DECIMAL(8,6) NOT NULL DEFAULT 0.300000,
  ADD COLUMN IF NOT EXISTS move_count INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS merge_efficiency DECIMAL(8,6) NOT NULL DEFAULT 0.000000;
