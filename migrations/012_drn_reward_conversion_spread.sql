ALTER TABLE drn_house_backing_config
  ADD COLUMN reward_spread_percent DECIMAL(5,2)
    NOT NULL DEFAULT 5.00
    AFTER minimum_pool_kes,
  ADD CONSTRAINT chk_drn_reward_spread
    CHECK (reward_spread_percent >= 0 AND reward_spread_percent < 100);

UPDATE drn_house_backing_config
SET reward_spread_percent = 5.00
WHERE wallet_type IN ('demo', 'real');

ALTER TABLE house_drn_treasury_transactions
  ADD COLUMN reward_kes_value DECIMAL(18,2) DEFAULT NULL
    AFTER kes_value,
  ADD COLUMN reward_spread_percent DECIMAL(5,2) DEFAULT NULL
    AFTER reward_kes_value,
  ADD CONSTRAINT chk_drn_reward_transaction_spread
    CHECK (
      reward_spread_percent IS NULL OR
      (reward_spread_percent >= 0 AND reward_spread_percent < 100)
    );
