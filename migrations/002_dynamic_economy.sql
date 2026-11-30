-- Dynamic Collatz economy settings.
ALTER TABLE economy_sessions
  ADD COLUMN IF NOT EXISTS interest_mode
    ENUM('fixed', 'collatz') NOT NULL DEFAULT 'fixed',
  ADD COLUMN IF NOT EXISTS collatz_min_rate
    DECIMAL(12,8) NOT NULL DEFAULT 0.50000000,
  ADD COLUMN IF NOT EXISTS collatz_max_rate
    DECIMAL(12,8) NOT NULL DEFAULT 12.00000000,
  ADD COLUMN IF NOT EXISTS collatz_smooth_factor
    DECIMAL(12,8) NOT NULL DEFAULT 0.30000000,
  ADD COLUMN IF NOT EXISTS collatz_current_rate
    DECIMAL(12,8) NOT NULL DEFAULT 0.00000000;

-- Each row represents one independently compounded five-second period.
CREATE TABLE IF NOT EXISTS economy_rate_periods (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  session_id BIGINT UNSIGNED NOT NULL,
  period_index INT UNSIGNED NOT NULL,
  seed INT UNSIGNED NOT NULL,
  collatz_steps INT UNSIGNED NOT NULL,
  rate_percent DECIMAL(12,8) NOT NULL,
  balance_before DECIMAL(24,8) NOT NULL,
  balance_after DECIMAL(24,8) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_economy_rate_period (
    session_id,
    period_index
  ),
  CONSTRAINT fk_rate_period_session
    FOREIGN KEY (session_id)
    REFERENCES economy_sessions(id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB;

-- Prevent duplicate allocation/return transactions for the same reference.
ALTER TABLE wallet_transactions
  ADD UNIQUE KEY uq_wallet_transaction_reference (
    transaction_type,
    reference_id
  );
