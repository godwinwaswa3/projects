-- Allow multiple wallet records per player
ALTER TABLE player_wallets
  DROP INDEX unique_player_wallet;

ALTER TABLE player_wallets
  ADD COLUMN wallet_type ENUM('demo','real') NOT NULL DEFAULT 'real'
    AFTER player_id,
  ADD COLUMN wallet_name VARCHAR(80) NOT NULL DEFAULT 'Wallet'
    AFTER wallet_type,
  ADD COLUMN status ENUM('active','suspended','closed') NOT NULL DEFAULT 'active'
    AFTER currency;

ALTER TABLE player_wallets
  ADD INDEX idx_player_wallet_type (player_id, wallet_type);

ALTER TABLE economy_sessions
  ADD COLUMN wallet_id CHAR(36) NULL AFTER player_id,
  ADD INDEX idx_economy_wallet (wallet_id);

ALTER TABLE economy_sessions
  ADD CONSTRAINT fk_economy_wallet
  FOREIGN KEY (wallet_id) REFERENCES player_wallets(id)
  ON DELETE SET NULL;
