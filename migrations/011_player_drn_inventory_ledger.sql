CREATE TABLE IF NOT EXISTS player_drn_inventory_transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  player_id CHAR(36) NOT NULL,
  wallet_type ENUM('demo','real') NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'KES',
  game_session_id CHAR(36) DEFAULT NULL,
  entry_type ENUM(
    'game_reward',
    'transfer_in',
    'transfer_out',
    'sale',
    'adjustment'
  ) NOT NULL,
  amount DECIMAL(24,8) NOT NULL,
  balance_before DECIMAL(24,8) NOT NULL,
  balance_after DECIMAL(24,8) NOT NULL,
  cost_basis_before DECIMAL(18,2) NOT NULL DEFAULT 0.00,
  cost_basis_after DECIMAL(18,2) NOT NULL DEFAULT 0.00,
  cost_basis_change DECIMAL(18,2) NOT NULL DEFAULT 0.00,
  reference_id VARCHAR(191) NOT NULL,
  description VARCHAR(255) DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_player_drn_inventory_tx_reference (reference_id),
  KEY idx_player_drn_inventory_tx_history
    (player_id, wallet_type, currency, created_at),
  KEY idx_player_drn_inventory_tx_session (game_session_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
