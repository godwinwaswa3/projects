-- Preserve old lifetime claims as historical records.
-- New claims are unique per game session and milestone value.
ALTER TABLE milestones
  DROP PRIMARY KEY,
  ADD COLUMN id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT FIRST,
  ADD COLUMN game_session_id CHAR(36) NULL AFTER player_id,
  ADD PRIMARY KEY (id),
  ADD UNIQUE KEY uq_milestone_session_value (game_session_id, value),
  ADD KEY idx_milestone_player_session (player_id, game_session_id),
  ADD CONSTRAINT fk_milestone_game_session
    FOREIGN KEY (game_session_id) REFERENCES game_sessions(id)
    ON DELETE SET NULL;
