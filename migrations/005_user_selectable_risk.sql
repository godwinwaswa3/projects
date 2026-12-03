ALTER TABLE provably_fair_periods
  ADD COLUMN risk_percent DECIMAL(5,2) NOT NULL DEFAULT 12.00
  AFTER player_position;
