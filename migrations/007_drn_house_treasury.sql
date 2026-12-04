-- DRN house treasury: independent from market liquidity.
-- This migration creates accounting structures only.
-- It does not mint, transfer, or allocate tokens.

CREATE TABLE IF NOT EXISTS house_drn_treasury_wallets (
  wallet_type ENUM('demo','real') NOT NULL,
  balance DECIMAL(24,8) NOT NULL DEFAULT 0.00000000,
  reserved_balance DECIMAL(24,8) NOT NULL DEFAULT 0.00000000,
  created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (wallet_type),
  CONSTRAINT chk_drn_house_balance
    CHECK (balance >= 0),
  CONSTRAINT chk_drn_house_reserved
    CHECK (reserved_balance >= 0 AND reserved_balance <= balance)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS house_drn_treasury_reservations (
  id CHAR(36) NOT NULL,
  game_session_id CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  wallet_type ENUM('demo','real') NOT NULL,
  reserved_amount DECIMAL(24,8) NOT NULL,
  actual_payout DECIMAL(24,8) NOT NULL DEFAULT 0.00000000,
  kes_per_drn DECIMAL(24,12) DEFAULT NULL,
  kes_liability DECIMAL(18,2) DEFAULT NULL,
  status ENUM('reserved','settled','released')
    NOT NULL DEFAULT 'reserved',
  created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_drn_reservation_game (game_session_id),
  KEY idx_drn_reservation_wallet (wallet_type,status),
  CONSTRAINT fk_drn_reservation_game
    FOREIGN KEY (game_session_id)
    REFERENCES game_sessions(id),
  CONSTRAINT fk_drn_reservation_wallet
    FOREIGN KEY (wallet_type)
    REFERENCES house_drn_treasury_wallets(wallet_type),
  CONSTRAINT chk_drn_reservation_amount
    CHECK (reserved_amount >= 0 AND actual_payout >= 0
      AND actual_payout <= reserved_amount),
  CONSTRAINT chk_drn_reservation_price
    CHECK (kes_per_drn IS NULL OR kes_per_drn > 0),
  CONSTRAINT chk_drn_reservation_liability
    CHECK (kes_liability IS NULL OR kes_liability >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS house_drn_treasury_transactions (
  id CHAR(36) NOT NULL,
  wallet_type ENUM('demo','real') NOT NULL,
  entry_type ENUM(
    'pool_transfer_in',
    'pool_transfer_out',
    'settlement_out',
    'adjustment_in',
    'adjustment_out'
  ) NOT NULL,
  amount DECIMAL(24,8) NOT NULL,
  balance_before DECIMAL(24,8) NOT NULL,
  balance_after DECIMAL(24,8) NOT NULL,
  reserved_before DECIMAL(24,8) NOT NULL DEFAULT 0.00000000,
  reserved_after DECIMAL(24,8) NOT NULL DEFAULT 0.00000000,
  kes_per_drn DECIMAL(24,12) DEFAULT NULL,
  kes_value DECIMAL(18,2) DEFAULT NULL,
  reference_id VARCHAR(100) NOT NULL,
  description VARCHAR(255) DEFAULT NULL,
  created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_drn_house_entry_reference
    (wallet_type,entry_type,reference_id),
  KEY idx_drn_house_history (wallet_type,created_at),
  CONSTRAINT fk_drn_house_transaction_wallet
    FOREIGN KEY (wallet_type)
    REFERENCES house_drn_treasury_wallets(wallet_type),
  CONSTRAINT chk_drn_house_transaction_amount
    CHECK (amount > 0),
  CONSTRAINT chk_drn_house_transaction_balances
    CHECK (
      balance_before >= 0 AND balance_after >= 0
      AND reserved_before >= 0 AND reserved_after >= 0
      AND reserved_before <= balance_before
      AND reserved_after <= balance_after
    ),
  CONSTRAINT chk_drn_house_transaction_price
    CHECK (kes_per_drn IS NULL OR kes_per_drn > 0),
  CONSTRAINT chk_drn_house_transaction_value
    CHECK (kes_value IS NULL OR kes_value >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
