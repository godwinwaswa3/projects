CREATE TABLE IF NOT EXISTS drn_market_engine_config (
  wallet_type ENUM('demo','real') NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 0,
  target_price_kes_per_drn DECIMAL(24,12) DEFAULT NULL,
  normal_band_percent DECIMAL(5,2) NOT NULL DEFAULT 2.00,
  correction_band_percent DECIMAL(5,2) NOT NULL DEFAULT 5.00,
  emergency_band_percent DECIMAL(5,2) NOT NULL DEFAULT 10.00,
  max_adjustment_percent DECIMAL(5,2) NOT NULL DEFAULT 1.00,
  max_mint_per_cycle DECIMAL(24,8) NOT NULL DEFAULT 0.00000000,
  max_burn_per_cycle DECIMAL(24,8) NOT NULL DEFAULT 0.00000000,
  minimum_pool_kes DECIMAL(18,2) NOT NULL DEFAULT 1000.00,
  max_price_age_seconds INT UNSIGNED NOT NULL DEFAULT 60,
  interval_ms INT UNSIGNED NOT NULL DEFAULT 5000,
  last_tick_at TIMESTAMP NULL DEFAULT NULL,
  lock_token CHAR(36) DEFAULT NULL,
  lock_until TIMESTAMP NULL DEFAULT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (wallet_type),
  CONSTRAINT chk_drn_market_enabled CHECK (enabled IN (0,1)),
  CONSTRAINT chk_drn_market_target CHECK (
    target_price_kes_per_drn IS NULL OR target_price_kes_per_drn > 0
  ),
  CONSTRAINT chk_drn_market_bands CHECK (
    normal_band_percent > 0
    AND correction_band_percent > normal_band_percent
    AND emergency_band_percent > correction_band_percent
    AND max_adjustment_percent > 0
    AND max_adjustment_percent <= 10
  ),
  CONSTRAINT chk_drn_market_limits CHECK (
    max_mint_per_cycle >= 0
    AND max_burn_per_cycle >= 0
    AND minimum_pool_kes >= 0
    AND interval_ms >= 1000
  )
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS drn_market_backing_wallets (
  wallet_type ENUM('demo','real') NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'KES',
  balance DECIMAL(18,2) NOT NULL DEFAULT 0.00,
  reserved_balance DECIMAL(18,2) NOT NULL DEFAULT 0.00,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (wallet_type,currency),
  CONSTRAINT chk_drn_market_backing_balance CHECK (
    balance >= 0 AND reserved_balance >= 0
    AND reserved_balance <= balance
  )
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS drn_market_backing_transactions (
  id CHAR(36) NOT NULL,
  wallet_type ENUM('demo','real') NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'KES',
  entry_type ENUM(
    'funding_in',
    'funding_out',
    'mint_backing_lock',
    'burn_backing_release',
    'adjustment_in',
    'adjustment_out'
  ) NOT NULL,
  amount DECIMAL(18,2) NOT NULL,
  balance_before DECIMAL(18,2) NOT NULL,
  balance_after DECIMAL(18,2) NOT NULL,
  reference_id VARCHAR(100) NOT NULL,
  description VARCHAR(255) DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_drn_market_backing_reference
    (wallet_type,entry_type,reference_id),
  KEY idx_drn_market_backing_created (wallet_type,created_at),
  CONSTRAINT chk_drn_market_backing_tx_amount CHECK (
    amount > 0 AND balance_before >= 0 AND balance_after >= 0
  )
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS drn_market_supply_events (
  id CHAR(36) NOT NULL,
  wallet_type ENUM('demo','real') NOT NULL,
  event_type ENUM('mint','burn') NOT NULL,
  amount DECIMAL(24,8) NOT NULL,
  supply_before DECIMAL(24,8) NOT NULL,
  supply_after DECIMAL(24,8) NOT NULL,
  backing_kes DECIMAL(18,2) NOT NULL DEFAULT 0.00,
  reference_id VARCHAR(100) NOT NULL,
  reason VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_drn_market_supply_reference
    (wallet_type,event_type,reference_id),
  KEY idx_drn_market_supply_created (wallet_type,created_at),
  CONSTRAINT chk_drn_market_supply_amount CHECK (
    amount > 0 AND supply_before >= 0 AND supply_after >= 0
    AND backing_kes >= 0
  )
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS drn_market_engine_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  wallet_type ENUM('demo','real') NOT NULL,
  event_type VARCHAR(40) NOT NULL,
  status ENUM('observed','applied','skipped','blocked','failed') NOT NULL,
  market_price DECIMAL(24,12) DEFAULT NULL,
  target_price DECIMAL(24,12) DEFAULT NULL,
  price_deviation_percent DECIMAL(12,6) DEFAULT NULL,
  kes_reserve DECIMAL(18,2) DEFAULT NULL,
  drn_reserve DECIMAL(24,8) DEFAULT NULL,
  amount_kes DECIMAL(18,2) DEFAULT NULL,
  amount_drn DECIMAL(24,8) DEFAULT NULL,
  reference_id VARCHAR(100) DEFAULT NULL,
  details JSON DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_drn_market_events_type_time (wallet_type,event_type,created_at),
  KEY idx_drn_market_events_status_time (status,created_at)
) ENGINE=InnoDB;

INSERT IGNORE INTO drn_market_engine_config (wallet_type)
VALUES ('demo'), ('real');

INSERT IGNORE INTO drn_market_backing_wallets (wallet_type,currency)
VALUES ('demo','KES'), ('real','KES');
