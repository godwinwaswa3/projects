CREATE TABLE IF NOT EXISTS drn_house_backing_config (
  wallet_type ENUM('demo','real') NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 0,
  haircut_percent DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  max_price_age_seconds INT UNSIGNED NOT NULL DEFAULT 60,
  minimum_pool_kes DECIMAL(18,2) NOT NULL DEFAULT 0.00,
  updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (wallet_type),
  CONSTRAINT chk_drn_backing_enabled
    CHECK (enabled IN (0,1)),
  CONSTRAINT chk_drn_backing_haircut
    CHECK (haircut_percent >= 0 AND haircut_percent < 100),
  CONSTRAINT chk_drn_backing_price_age
    CHECK (max_price_age_seconds > 0),
  CONSTRAINT chk_drn_backing_minimum_pool
    CHECK (minimum_pool_kes >= 0)
) ENGINE=InnoDB;

INSERT IGNORE INTO drn_house_backing_config
  (wallet_type, enabled, haircut_percent, max_price_age_seconds, minimum_pool_kes)
VALUES
  ('demo', 0, 0.00, 60, 0.00),
  ('real', 0, 0.00, 60, 0.00);

ALTER TABLE house_drn_treasury_transactions
MODIFY entry_type ENUM(
  'pool_transfer_in',
  'pool_transfer_out',
  'reservation_lock',
  'reservation_release',
  'settlement_out',
  'adjustment_in',
  'adjustment_out'
) NOT NULL;
