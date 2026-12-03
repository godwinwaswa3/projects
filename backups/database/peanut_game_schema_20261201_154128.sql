/*M!999999\- enable the sandbox mode */ 
-- MariaDB dump 10.20-13.1.2-MariaDB, for Android (aarch64)
--
-- Host: localhost    Database: peanut_game
-- ------------------------------------------------------
-- Server version	13.1.2-MariaDB

SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT;
SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS;
SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION;
SET NAMES utf8mb4;
SET @OLD_TIME_ZONE=@@TIME_ZONE;
SET TIME_ZONE='+00:00';
SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0;
SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0;
SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO';
/*M!100616 SET @OLD_NOTE_VERBOSITY=@@NOTE_VERBOSITY, NOTE_VERBOSITY=0 */;

--
-- Current Database: `peanut_game`
--

CREATE DATABASE IF NOT EXISTS `peanut_game` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_ai_ci;

USE `peanut_game`;

--
-- Table structure for table `auth_sessions`
--

DROP TABLE IF EXISTS `auth_sessions`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `auth_sessions` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` char(36) NOT NULL,
  `token_hash` varchar(255) NOT NULL,
  `expires_at` datetime NOT NULL,
  `revoked_at` datetime DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_auth_token_hash` (`token_hash`),
  KEY `idx_auth_user` (`user_id`),
  KEY `idx_auth_expiry` (`expires_at`),
  CONSTRAINT `fk_auth_session_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=5 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `codes`
--

DROP TABLE IF EXISTS `codes`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `codes` (
  `code` varchar(32) NOT NULL,
  `amount` bigint(20) unsigned NOT NULL,
  `economy_value` decimal(12,2) NOT NULL DEFAULT 0.00,
  `duration_seconds` int(10) unsigned NOT NULL DEFAULT 0,
  `max_uses` int(10) unsigned NOT NULL DEFAULT 1,
  `used_count` int(10) unsigned NOT NULL DEFAULT 0,
  `active` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `credit_ledger`
--

DROP TABLE IF EXISTS `credit_ledger`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `credit_ledger` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `player_id` char(36) NOT NULL,
  `change_amount` bigint(20) NOT NULL,
  `reason` varchar(64) NOT NULL,
  `meta` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`meta`)),
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_credit_ledger_player` (`player_id`),
  KEY `idx_credit_ledger_created` (`created_at`),
  CONSTRAINT `fk_credit_ledger_player` FOREIGN KEY (`player_id`) REFERENCES `players` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=24 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `economy_config`
--

DROP TABLE IF EXISTS `economy_config`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `economy_config` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `interest_rate` decimal(12,8) NOT NULL DEFAULT 1.00000000,
  `compound_seconds` int(10) unsigned NOT NULL DEFAULT 30,
  `plot_interval_seconds` int(10) unsigned NOT NULL DEFAULT 5,
  `gas_cost` bigint(20) unsigned NOT NULL DEFAULT 10,
  `gas_interval_seconds` int(10) unsigned NOT NULL DEFAULT 30,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `initial_balance` decimal(24,8) NOT NULL DEFAULT 0.00000000,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `economy_rate_periods`
--

DROP TABLE IF EXISTS `economy_rate_periods`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `economy_rate_periods` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `session_id` bigint(20) unsigned NOT NULL,
  `period_index` int(10) unsigned NOT NULL,
  `seed` int(10) unsigned NOT NULL,
  `collatz_steps` int(10) unsigned NOT NULL,
  `rate_percent` decimal(12,8) NOT NULL,
  `balance_before` decimal(24,8) NOT NULL,
  `balance_after` decimal(24,8) NOT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `odd_transitions` int(10) unsigned NOT NULL DEFAULT 0,
  `even_transitions` int(10) unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_economy_rate_period` (`session_id`,`period_index`),
  CONSTRAINT `fk_rate_period_session` FOREIGN KEY (`session_id`) REFERENCES `economy_sessions` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=195 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `economy_sessions`
--

DROP TABLE IF EXISTS `economy_sessions`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `economy_sessions` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `player_id` char(36) NOT NULL,
  `game_session_id` char(36) DEFAULT NULL,
  `wallet_id` char(36) DEFAULT NULL,
  `started_at` datetime NOT NULL DEFAULT current_timestamp(),
  `expires_at` datetime(6) DEFAULT NULL,
  `ended_at` datetime DEFAULT NULL,
  `base_balance` decimal(24,8) NOT NULL DEFAULT 0.00000000,
  `current_balance` decimal(24,8) NOT NULL DEFAULT 0.00000000,
  `final_balance` decimal(24,8) DEFAULT NULL,
  `interest_rate` decimal(12,8) NOT NULL DEFAULT 1.00000000,
  `interest_mode` enum('fixed','collatz') NOT NULL DEFAULT 'fixed',
  `collatz_min_rate` decimal(12,8) NOT NULL DEFAULT 0.50000000,
  `collatz_max_rate` decimal(12,8) NOT NULL DEFAULT 12.00000000,
  `collatz_smooth_factor` decimal(12,8) NOT NULL DEFAULT 0.30000000,
  `collatz_current_rate` decimal(12,8) NOT NULL DEFAULT 0.00000000,
  `compound_seconds` int(10) unsigned NOT NULL DEFAULT 30,
  `plot_interval_seconds` int(10) unsigned NOT NULL DEFAULT 5,
  `duration_seconds` int(10) unsigned NOT NULL DEFAULT 300,
  `gas_purchased` bigint(20) unsigned NOT NULL DEFAULT 0,
  `gas_consumed` bigint(20) unsigned NOT NULL DEFAULT 0,
  `gas_balance` bigint(20) unsigned NOT NULL DEFAULT 0,
  `last_gas_update` datetime DEFAULT NULL,
  `score` bigint(20) unsigned NOT NULL DEFAULT 0,
  `last_processed_score` bigint(20) unsigned NOT NULL DEFAULT 0,
  `status` enum('active','completed','settled','cancelled','failed') NOT NULL DEFAULT 'active',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_economy_player` (`player_id`),
  KEY `idx_economy_game_session` (`game_session_id`),
  KEY `idx_economy_status` (`status`),
  KEY `idx_economy_wallet` (`wallet_id`),
  KEY `idx_economy_player_status` (`player_id`,`status`),
  CONSTRAINT `fk_economy_game_session` FOREIGN KEY (`game_session_id`) REFERENCES `game_sessions` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_economy_player` FOREIGN KEY (`player_id`) REFERENCES `players` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_economy_wallet` FOREIGN KEY (`wallet_id`) REFERENCES `player_wallets` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=17 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `economy_snapshots`
--

DROP TABLE IF EXISTS `economy_snapshots`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `economy_snapshots` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `session_id` bigint(20) unsigned NOT NULL,
  `elapsed_seconds` int(10) unsigned NOT NULL DEFAULT 0,
  `amount` decimal(24,8) NOT NULL DEFAULT 0.00000000,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_snapshot_session` (`session_id`),
  KEY `idx_snapshot_session_elapsed` (`session_id`,`elapsed_seconds`),
  CONSTRAINT `fk_snapshot_session` FOREIGN KEY (`session_id`) REFERENCES `economy_sessions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=34 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `game_merge_events`
--

DROP TABLE IF EXISTS `game_merge_events`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `game_merge_events` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `game_session_id` char(36) NOT NULL,
  `event_id` char(36) NOT NULL,
  `merge_sequence` int(10) unsigned NOT NULL,
  `merged_tile` bigint(20) unsigned NOT NULL,
  `collatz_seed` bigint(20) unsigned NOT NULL,
  `odd_transitions` int(10) unsigned NOT NULL DEFAULT 0,
  `even_transitions` int(10) unsigned NOT NULL DEFAULT 0,
  `collatz_steps` int(10) unsigned NOT NULL DEFAULT 0,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `period_index` int(10) unsigned NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_merge_event` (`game_session_id`,`event_id`),
  UNIQUE KEY `uq_merge_sequence` (`game_session_id`,`merge_sequence`),
  KEY `idx_merge_session_created` (`game_session_id`,`created_at`),
  KEY `idx_game_merge_period` (`game_session_id`,`period_index`),
  CONSTRAINT `fk_merge_game_session` FOREIGN KEY (`game_session_id`) REFERENCES `game_sessions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=535 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `game_sessions`
--

DROP TABLE IF EXISTS `game_sessions`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `game_sessions` (
  `id` char(36) NOT NULL,
  `player_id` char(36) NOT NULL,
  `game` varchar(80) NOT NULL DEFAULT '2048',
  `score` bigint(20) unsigned NOT NULL DEFAULT 0,
  `status` enum('active','completed','cancelled','abandoned') NOT NULL DEFAULT 'active',
  `started_at` timestamp NULL DEFAULT current_timestamp(),
  `ended_at` datetime DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `board_state` longtext DEFAULT NULL,
  `current_score` bigint(20) unsigned NOT NULL DEFAULT 0,
  `game_won` tinyint(1) NOT NULL DEFAULT 0,
  `game_over` tinyint(1) NOT NULL DEFAULT 0,
  `completed_at` datetime DEFAULT NULL,
  `gas_score_checkpoint` bigint(20) unsigned NOT NULL DEFAULT 0,
  `final_score` bigint(20) unsigned NOT NULL DEFAULT 0,
  `reward_claimed` tinyint(1) NOT NULL DEFAULT 0,
  `trading_position` enum('odd','even') DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_game_player` (`player_id`),
  KEY `idx_game_status` (`status`),
  KEY `idx_game_player_status` (`player_id`,`status`),
  CONSTRAINT `fk_game_session_player` FOREIGN KEY (`player_id`) REFERENCES `players` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `milestones`
--

DROP TABLE IF EXISTS `milestones`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `milestones` (
  `player_id` char(36) NOT NULL,
  `value` bigint(20) unsigned NOT NULL,
  `awarded_at` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`player_id`,`value`),
  CONSTRAINT `fk_milestone_player` FOREIGN KEY (`player_id`) REFERENCES `players` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `player_stats`
--

DROP TABLE IF EXISTS `player_stats`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `player_stats` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `player_id` char(36) NOT NULL,
  `games_played` bigint(20) unsigned NOT NULL DEFAULT 0,
  `games_won` bigint(20) unsigned NOT NULL DEFAULT 0,
  `high_score` bigint(20) unsigned NOT NULL DEFAULT 0,
  `total_score` bigint(20) unsigned NOT NULL DEFAULT 0,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `level` int(10) unsigned NOT NULL DEFAULT 1,
  `xp` bigint(20) unsigned NOT NULL DEFAULT 0,
  `best_combo` int(10) unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_player_stats_player` (`player_id`),
  CONSTRAINT `fk_player_stats_player` FOREIGN KEY (`player_id`) REFERENCES `players` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `player_wallets`
--

DROP TABLE IF EXISTS `player_wallets`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `player_wallets` (
  `id` char(36) NOT NULL,
  `player_id` char(36) NOT NULL,
  `wallet_type` enum('demo','real') NOT NULL DEFAULT 'real',
  `wallet_name` varchar(80) NOT NULL DEFAULT 'Wallet',
  `balance` decimal(18,2) NOT NULL DEFAULT 0.00,
  `currency` char(3) NOT NULL DEFAULT 'KES',
  `status` enum('active','suspended','closed') NOT NULL DEFAULT 'active',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_player_wallet_type` (`player_id`,`wallet_type`),
  KEY `idx_wallet_status` (`status`),
  CONSTRAINT `fk_wallet_player` FOREIGN KEY (`player_id`) REFERENCES `players` (`id`) ON DELETE CASCADE,
  CONSTRAINT `chk_wallet_balance` CHECK (`balance` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `players`
--

DROP TABLE IF EXISTS `players`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `players` (
  `id` char(36) NOT NULL,
  `user_id` char(36) NOT NULL,
  `credits` bigint(20) unsigned NOT NULL DEFAULT 0,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_players_user` (`user_id`),
  CONSTRAINT `fk_players_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `redeemed_codes`
--

DROP TABLE IF EXISTS `redeemed_codes`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `redeemed_codes` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `code` varchar(32) NOT NULL,
  `player_id` char(36) NOT NULL,
  `amount` bigint(20) unsigned NOT NULL,
  `redeemed_at` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_player_code` (`player_id`,`code`),
  KEY `idx_redeemed_code` (`code`),
  CONSTRAINT `fk_redeemed_code` FOREIGN KEY (`code`) REFERENCES `codes` (`code`),
  CONSTRAINT `fk_redeemed_player` FOREIGN KEY (`player_id`) REFERENCES `players` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `users`
--

DROP TABLE IF EXISTS `users`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `users` (
  `id` char(36) NOT NULL,
  `email` varchar(255) NOT NULL,
  `password_hash` varchar(255) NOT NULL,
  `role` varchar(20) NOT NULL DEFAULT 'player',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`),
  KEY `idx_users_role` (`role`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `wallet_transactions`
--

DROP TABLE IF EXISTS `wallet_transactions`;
SET @saved_cs_client     = @@character_set_client;
SET character_set_client = utf8mb4;
CREATE TABLE `wallet_transactions` (
  `id` char(36) NOT NULL,
  `wallet_id` char(36) NOT NULL,
  `transaction_type` enum('deposit','withdrawal','economy_allocation','economy_return','refund','adjustment','transfer_out','transfer_in') NOT NULL,
  `amount` decimal(18,2) NOT NULL,
  `balance_before` decimal(18,2) NOT NULL,
  `balance_after` decimal(18,2) NOT NULL,
  `reference_id` varchar(100) DEFAULT NULL,
  `description` varchar(255) DEFAULT NULL,
  `status` enum('pending','completed','failed','reversed') NOT NULL DEFAULT 'completed',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wallet_transaction_reference` (`transaction_type`,`reference_id`),
  KEY `idx_wallet_transactions` (`wallet_id`,`created_at`),
  KEY `idx_wallet_reference` (`reference_id`),
  CONSTRAINT `fk_wallet_transaction` FOREIGN KEY (`wallet_id`) REFERENCES `player_wallets` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SET character_set_client = @saved_cs_client;

--
-- Dumping events for database 'peanut_game'
--

--
-- Dumping routines for database 'peanut_game'
--
SET TIME_ZONE=@OLD_TIME_ZONE;

SET SQL_MODE=@OLD_SQL_MODE;
SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS;
SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS;
SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT;
SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS;
SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION;
/*M!100616 SET NOTE_VERBOSITY=@OLD_NOTE_VERBOSITY */;

-- Dump completed on 2026-12-01 15:41:29
