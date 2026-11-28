
USE peanut_game;

-- --------------------------------------------------
-- Mock redemption codes for development/testing
-- Compatible with src/routes/credits.js
-- --------------------------------------------------

CREATE TABLE IF NOT EXISTS codes (
    code VARCHAR(32) NOT NULL,
    amount BIGINT UNSIGNED NOT NULL,
    economy_value DECIMAL(12,2) NOT NULL,
    duration_seconds INT UNSIGNED NOT NULL,
    max_uses INT UNSIGNED NOT NULL DEFAULT 1,
    used_count INT UNSIGNED NOT NULL DEFAULT 0,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (code)
) ENGINE=InnoDB
DEFAULT CHARSET=utf8mb4
COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------
-- Seed test codes
-- --------------------------------------------------

INSERT INTO codes (
    code,
    amount,
    economy_value,
    duration_seconds,
    max_uses,
    used_count,
    active
)
VALUES
    ('PEANUT-TEST-100', 100, 10.00, 300, 100, 0, TRUE),
    ('PEANUT-TEST-250', 250, 25.00, 600, 100, 0, TRUE),
    ('PEANUT-TEST-500', 500, 50.00, 900, 100, 0, TRUE),
    ('PEANUT-TEST-1000', 1000, 100.00, 1800, 100, 0, TRUE),
    ('PEANUT-DEMO-50', 50, 5.00, 120, 100, 0, TRUE),
    ('PEANUT-UNLIMITED-DEMO', 200, 20.00, 600, 1000, 0, TRUE)
ON DUPLICATE KEY UPDATE
    amount = VALUES(amount),
    economy_value = VALUES(economy_value),
    duration_seconds = VALUES(duration_seconds),
    max_uses = VALUES(max_uses),
    active = VALUES(active);

