-- 1. Store the player's immutable trading position.
ALTER TABLE game_sessions
ADD COLUMN trading_position ENUM('odd','even') NULL DEFAULT NULL;

-- 2. Record actual 2048 merge events and their Collatz trajectories.
CREATE TABLE IF NOT EXISTS game_merge_events (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    game_session_id CHAR(36) NOT NULL,
    event_id CHAR(36) NOT NULL,
    merge_sequence INT UNSIGNED NOT NULL,
    merged_tile BIGINT UNSIGNED NOT NULL,
    collatz_seed BIGINT UNSIGNED NOT NULL,
    odd_transitions INT UNSIGNED NOT NULL DEFAULT 0,
    even_transitions INT UNSIGNED NOT NULL DEFAULT 0,
    collatz_steps INT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE KEY uq_merge_event (game_session_id, event_id),
    UNIQUE KEY uq_merge_sequence (game_session_id, merge_sequence),
    KEY idx_merge_session_created (game_session_id, created_at),

    CONSTRAINT fk_merge_game_session
      FOREIGN KEY (game_session_id)
      REFERENCES game_sessions(id)
      ON DELETE CASCADE
) ENGINE=InnoDB;

-- 3. Store the parity totals used to calculate each trading period.
ALTER TABLE economy_rate_periods
ADD COLUMN odd_transitions INT UNSIGNED NOT NULL DEFAULT 0,
ADD COLUMN even_transitions INT UNSIGNED NOT NULL DEFAULT 0;
