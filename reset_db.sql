USE peanut_game;

SET FOREIGN_KEY_CHECKS = 0;

SET @tables = NULL;

SELECT GROUP_CONCAT(
    CONCAT('`', TABLE_NAME, '`')
    SEPARATOR ', '
)
INTO @tables
FROM information_schema.tables
WHERE table_schema = DATABASE()
AND table_type = 'BASE TABLE';

SET @sql = IF(
    @tables IS NULL,
    'SELECT "No tables found" AS message',
    CONCAT('DROP TABLE IF EXISTS ', @tables)
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET FOREIGN_KEY_CHECKS = 1;
