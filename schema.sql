CREATE DATABASE IF NOT EXISTS peanut_game
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE peanut_game;

SET FOREIGN_KEY_CHECKS = 0;

DROP TABLE IF EXISTS economy_rate_periods;
DROP TABLE IF EXISTS economy_snapshots;
DROP TABLE IF EXISTS wallet_transactions;
DROP TABLE IF EXISTS redeemed_codes;
DROP TABLE IF EXISTS milestones;
DROP TABLE IF EXISTS credit_ledger;
DROP TABLE IF EXISTS economy_sessions;
DROP TABLE IF EXISTS game_sessions;
DROP TABLE IF EXISTS player_stats;
DROP TABLE IF EXISTS economy_config;
DROP TABLE IF EXISTS player_wallets;
DROP TABLE IF EXISTS auth_sessions;
DROP TABLE IF EXISTS codes;
DROP TABLE IF EXISTS players;
DROP TABLE IF EXISTS users;

SET FOREIGN_KEY_CHECKS = 1;

-- =====================================================
-- 1. USERS
-- =====================================================

CREATE TABLE users (
    id CHAR(36) NOT NULL,
    email VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'player',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_users_email (email),
    KEY idx_users_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 2. PLAYERS
-- =====================================================

CREATE TABLE players (
    id CHAR(36) NOT NULL,
    user_id CHAR(36) NOT NULL,
    credits BIGINT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_players_user (user_id),
    CONSTRAINT fk_players_user
        FOREIGN KEY (user_id) REFERENCES users(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 3. AUTH SESSIONS
-- =====================================================

CREATE TABLE auth_sessions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id CHAR(36) NOT NULL,
    token_hash VARCHAR(255) NOT NULL,
    expires_at DATETIME NOT NULL,
    revoked_at DATETIME NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_auth_token_hash (token_hash),
    KEY idx_auth_user (user_id),
    KEY idx_auth_expiry (expires_at),
    CONSTRAINT fk_auth_session_user
        FOREIGN KEY (user_id) REFERENCES users(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 4. PLAYER WALLETS
-- =====================================================

CREATE TABLE player_wallets (
    id CHAR(36) NOT NULL,
    player_id CHAR(36) NOT NULL,
    wallet_type ENUM('demo','real') NOT NULL DEFAULT 'real',
    wallet_name VARCHAR(80) NOT NULL DEFAULT 'Wallet',
    balance DECIMAL(18,2) NOT NULL DEFAULT 0.00,
    currency CHAR(3) NOT NULL DEFAULT 'KES',
    status ENUM('active','suspended','closed') NOT NULL DEFAULT 'active',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_player_wallet_type (player_id, wallet_type),
    KEY idx_wallet_status (status),
    CONSTRAINT fk_wallet_player
        FOREIGN KEY (player_id) REFERENCES players(id)
        ON DELETE CASCADE,
    CONSTRAINT chk_wallet_balance CHECK (balance >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 5. WALLET TRANSACTIONS
-- =====================================================

CREATE TABLE wallet_transactions (
    id CHAR(36) NOT NULL,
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
    status ENUM('pending','completed','failed','reversed')
        NOT NULL DEFAULT 'completed',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_wallet_transactions (wallet_id, created_at),
    KEY idx_wallet_reference (reference_id),
    UNIQUE KEY uq_wallet_transaction_reference
        (transaction_type, reference_id),
    CONSTRAINT fk_wallet_transaction
        FOREIGN KEY (wallet_id) REFERENCES player_wallets(id)
        ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 6. CREDIT LEDGER
-- =====================================================

CREATE TABLE credit_ledger (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    player_id CHAR(36) NOT NULL,
    change_amount BIGINT NOT NULL,
    reason VARCHAR(64) NOT NULL,
    meta JSON NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_credit_ledger_player (player_id),
    KEY idx_credit_ledger_created (created_at),
    CONSTRAINT fk_credit_ledger_player
        FOREIGN KEY (player_id) REFERENCES players(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 7. REDEMPTION CODES
-- =====================================================

CREATE TABLE codes (
    code VARCHAR(32) NOT NULL,
    amount BIGINT UNSIGNED NOT NULL,
    economy_value DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    duration_seconds INT UNSIGNED NOT NULL DEFAULT 0,
    max_uses INT UNSIGNED NOT NULL DEFAULT 1,
    used_count INT UNSIGNED NOT NULL DEFAULT 0,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 8. REDEEMED CODES
-- =====================================================

CREATE TABLE redeemed_codes (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    code VARCHAR(32) NOT NULL,
    player_id CHAR(36) NOT NULL,
    amount BIGINT UNSIGNED NOT NULL,
    redeemed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY unique_player_code (player_id, code),
    KEY idx_redeemed_code (code),
    CONSTRAINT fk_redeemed_player
        FOREIGN KEY (player_id) REFERENCES players(id),
    CONSTRAINT fk_redeemed_code
        FOREIGN KEY (code) REFERENCES codes(code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 9. MILESTONES
-- =====================================================

CREATE TABLE milestones (
    player_id CHAR(36) NOT NULL,
    value BIGINT UNSIGNED NOT NULL,
    awarded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (player_id, value),
    CONSTRAINT fk_milestone_player
        FOREIGN KEY (player_id) REFERENCES players(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 10. GAME SESSIONS
-- =====================================================

CREATE TABLE game_sessions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    player_id CHAR(36) NOT NULL,
    game VARCHAR(80) NOT NULL DEFAULT '2048',
    score BIGINT UNSIGNED NOT NULL DEFAULT 0,
    status ENUM('active','completed','cancelled','abandoned')
        NOT NULL DEFAULT 'active',
    started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    ended_at DATETIME NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_game_player (player_id),
    KEY idx_game_status (status),
    KEY idx_game_player_status (player_id, status),
    CONSTRAINT fk_game_session_player
        FOREIGN KEY (player_id) REFERENCES players(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 11. ECONOMY CONFIGURATION
-- =====================================================

CREATE TABLE economy_config (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    interest_rate DECIMAL(12,8) NOT NULL DEFAULT 1.00000000,
    compound_seconds INT UNSIGNED NOT NULL DEFAULT 30,
    plot_interval_seconds INT UNSIGNED NOT NULL DEFAULT 5,
    gas_cost BIGINT UNSIGNED NOT NULL DEFAULT 10,
    gas_interval_seconds INT UNSIGNED NOT NULL DEFAULT 30,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 12. ECONOMY SESSIONS
-- =====================================================

CREATE TABLE economy_sessions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    player_id CHAR(36) NOT NULL,
    game_session_id BIGINT UNSIGNED NULL,
    wallet_id CHAR(36) NULL,

    started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ended_at DATETIME NULL,

    base_balance DECIMAL(24,8) NOT NULL DEFAULT 0.00000000,
    current_balance DECIMAL(24,8) NOT NULL DEFAULT 0.00000000,
    final_balance DECIMAL(24,8) NULL,

    interest_rate DECIMAL(12,8) NOT NULL DEFAULT 1.00000000,
    interest_mode ENUM('fixed','collatz') NOT NULL DEFAULT 'fixed',

    collatz_min_rate DECIMAL(12,8) NOT NULL DEFAULT 0.50000000,
    collatz_max_rate DECIMAL(12,8) NOT NULL DEFAULT 12.00000000,
    collatz_smooth_factor DECIMAL(12,8) NOT NULL DEFAULT 0.30000000,
    collatz_current_rate DECIMAL(12,8) NOT NULL DEFAULT 0.00000000,

    compound_seconds INT UNSIGNED NOT NULL DEFAULT 30,
    plot_interval_seconds INT UNSIGNED NOT NULL DEFAULT 5,
    duration_seconds INT UNSIGNED NOT NULL DEFAULT 300,

    gas_purchased BIGINT UNSIGNED NOT NULL DEFAULT 0,
    gas_consumed BIGINT UNSIGNED NOT NULL DEFAULT 0,
    gas_balance BIGINT UNSIGNED NOT NULL DEFAULT 0,
    last_gas_update DATETIME NULL,

    score BIGINT UNSIGNED NOT NULL DEFAULT 0,
    last_processed_score BIGINT UNSIGNED NOT NULL DEFAULT 0,

    status ENUM('active','completed','cancelled','failed')
        NOT NULL DEFAULT 'active',

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    KEY idx_economy_player (player_id),
    KEY idx_economy_game_session (game_session_id),
    KEY idx_economy_status (status),
    KEY idx_economy_wallet (wallet_id),
    KEY idx_economy_player_status (player_id, status),

    CONSTRAINT fk_economy_player
        FOREIGN KEY (player_id) REFERENCES players(id)
        ON DELETE CASCADE,

    CONSTRAINT fk_economy_game_session
        FOREIGN KEY (game_session_id) REFERENCES game_sessions(id)
        ON DELETE SET NULL,

    CONSTRAINT fk_economy_wallet
        FOREIGN KEY (wallet_id) REFERENCES player_wallets(id)
        ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 13. ECONOMY SNAPSHOTS
-- =====================================================

CREATE TABLE economy_snapshots (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    session_id BIGINT UNSIGNED NOT NULL,
    elapsed_seconds INT UNSIGNED NOT NULL DEFAULT 0,
    amount DECIMAL(24,8) NOT NULL DEFAULT 0.00000000,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_snapshot_session (session_id),
    KEY idx_snapshot_session_elapsed (session_id, elapsed_seconds),
    CONSTRAINT fk_snapshot_session
        FOREIGN KEY (session_id) REFERENCES economy_sessions(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 14. ECONOMY RATE PERIODS
-- =====================================================

CREATE TABLE economy_rate_periods (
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
    UNIQUE KEY uq_economy_rate_period (session_id, period_index),
    CONSTRAINT fk_rate_period_session
        FOREIGN KEY (session_id) REFERENCES economy_sessions(id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- 15. PLAYER STATS
-- =====================================================

CREATE TABLE player_stats (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    player_id CHAR(36) NOT NULL,
    games_played BIGINT UNSIGNED NOT NULL DEFAULT 0,
    games_won BIGINT UNSIGNED NOT NULL DEFAULT 0,
    highest_score BIGINT UNSIGNED NOT NULL DEFAULT 0,
    total_score BIGINT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_player_stats_player (player_id),
    CONSTRAINT fk_player_stats_player
        FOREIGN KEY (player_id) REFERENCES players(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================
-- INITIAL ECONOMY CONFIG
-- =====================================================

INSERT INTO economy_config (
    interest_rate,
    compound_seconds,
    plot_interval_seconds,
    gas_cost,
    gas_interval_seconds
)
SELECT 1.00000000, 30, 5, 10, 30
WHERE NOT EXISTS (SELECT 1 FROM economy_config);

-- =====================================================
-- TEST / DEMO REDEMPTION CODES
-- =====================================================

INSERT IGNORE INTO codes
(code, amount, economy_value, duration_seconds, max_uses, used_count, active)
VALUES
('PEANUT-TEST-100', 100, 10.00, 300, 100, 0, TRUE),
('PEANUT-TEST-250', 250, 25.00, 600, 100, 0, TRUE),
('PEANUT-TEST-500', 500, 50.00, 900, 100, 0, TRUE),
('PEANUT-TEST-1000', 1000, 100.00, 1800, 100, 0, TRUE),
('PEANUT-DEMO-50', 50, 5.00, 120, 100, 0, TRUE),
('PEANUT-UNLIMITED-DEMO', 200, 20.00, 600, 1000, 0, TRUE);
