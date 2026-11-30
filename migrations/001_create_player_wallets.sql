USE peanut_game;

CREATE TABLE IF NOT EXISTS player_wallets (
  id CHAR(36) PRIMARY KEY,
  player_id CHAR(36) NOT NULL,
  balance DECIMAL(18,2) NOT NULL DEFAULT 0.00,
  currency CHAR(3) NOT NULL DEFAULT 'KES',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY unique_player_wallet (player_id),

  CONSTRAINT fk_wallet_player
    FOREIGN KEY (player_id) REFERENCES players(id),

  CONSTRAINT chk_wallet_balance
    CHECK (balance >= 0)
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id CHAR(36) PRIMARY KEY,
  wallet_id CHAR(36) NOT NULL,
  transaction_type ENUM(
    'deposit',
    'withdrawal',
    'economy_allocation',
    'economy_return',
    'refund',
    'adjustment'
  ) NOT NULL,
  amount DECIMAL(18,2) NOT NULL,
  balance_before DECIMAL(18,2) NOT NULL,
  balance_after DECIMAL(18,2) NOT NULL,
  reference_id VARCHAR(100) NULL,
  description VARCHAR(255) NULL,
  status ENUM('pending', 'completed', 'failed', 'reversed')
    NOT NULL DEFAULT 'completed',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT fk_wallet_transaction
    FOREIGN KEY (wallet_id) REFERENCES player_wallets(id),

  INDEX idx_wallet_transactions (wallet_id, created_at),
  INDEX idx_wallet_reference (reference_id)
);
