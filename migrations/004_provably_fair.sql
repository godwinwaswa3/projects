CREATE TABLE IF NOT EXISTS provably_fair_sessions (
    id CHAR(36) NOT NULL,
    player_id CHAR(36) NOT NULL,
    game_session_id CHAR(36) DEFAULT NULL,

    server_seed_hash CHAR(64) NOT NULL,
    server_seed_ciphertext TEXT NOT NULL,
    server_seed_iv CHAR(24) NOT NULL,
    server_seed_tag CHAR(32) NOT NULL,

    client_seed VARCHAR(128) DEFAULT NULL,
    trading_position ENUM('odd','even') DEFAULT NULL,

    status ENUM('committed','locked','revealed','cancelled')
        NOT NULL DEFAULT 'committed',

    server_seed_revealed CHAR(64) DEFAULT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    locked_at DATETIME(6) DEFAULT NULL,
    revealed_at DATETIME(6) DEFAULT NULL,

    PRIMARY KEY (id),
    UNIQUE KEY uq_pf_game_session (game_session_id),
    KEY idx_pf_player_status (player_id, status)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS provably_fair_periods (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    game_session_id CHAR(36) NOT NULL,
    economy_session_id BIGINT UNSIGNED NOT NULL,
    period_index INT UNSIGNED NOT NULL,
    nonce BIGINT UNSIGNED NOT NULL,

    commitment_hash CHAR(64) NOT NULL,
    client_seed VARCHAR(128) NOT NULL,
    event_count INT UNSIGNED NOT NULL DEFAULT 0,
    event_digest CHAR(64) NOT NULL,

    hmac_digest CHAR(64) NOT NULL,
    random_byte TINYINT UNSIGNED NOT NULL,
    outcome ENUM('odd','even') NOT NULL,
    player_position ENUM('odd','even') NOT NULL,

    rate_percent DECIMAL(12,8) NOT NULL,
    balance_before DECIMAL(24,8) NOT NULL,
    balance_after DECIMAL(24,8) NOT NULL,

    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),

    PRIMARY KEY (id),
    UNIQUE KEY uq_pf_period (game_session_id, period_index),
    KEY idx_pf_economy (economy_session_id)
) ENGINE=InnoDB;
