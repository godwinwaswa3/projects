ALTER TABLE drn_house_backing_config
  ADD COLUMN loss_buy_pressure_percent DECIMAL(5,2)
    NOT NULL DEFAULT 100.00
    AFTER reward_spread_percent,
  ADD COLUMN win_sell_pressure_percent DECIMAL(5,2)
    NOT NULL DEFAULT 100.00
    AFTER loss_buy_pressure_percent,
  ADD CONSTRAINT chk_drn_loss_buy_pressure
    CHECK (loss_buy_pressure_percent >= 0 AND loss_buy_pressure_percent <= 100),
  ADD CONSTRAINT chk_drn_win_sell_pressure
    CHECK (win_sell_pressure_percent >= 0 AND win_sell_pressure_percent <= 100);

UPDATE drn_house_backing_config
SET loss_buy_pressure_percent = 100.00,
    win_sell_pressure_percent = 100.00
WHERE wallet_type IN ('demo', 'real');
