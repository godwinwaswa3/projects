const express = require('express');
const pool = require('../db');

const {
  requireRegisteredUser,
  requireAdmin
} = require('../middleware/game-explorer-auth');

const router = express.Router();

router.use(requireRegisteredUser);

function pagination(req) {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(
    100,
    Math.max(1, Number.parseInt(req.query.limit, 10) || 20)
  );

  return {
    page,
    limit,
    offset: (page - 1) * limit
  };
}

function validUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    .test(String(value || ''));
}

// =====================================================
// PLAYER: OVERVIEW
// GET /api/game-explorer/overview
// =====================================================

router.get('/overview', async (req, res) => {
  try {
    const playerId = req.playerId;

    const [[playerRows], [statsRows], [gameRows], [gasRows], [ledgerRows]] =
      await Promise.all([
        pool.execute(
          `SELECT credits
           FROM players
           WHERE id = ?
           LIMIT 1`,
          [playerId]
        ),

        pool.execute(
          `SELECT level, xp, high_score, games_played,
                  games_won, best_combo
           FROM player_stats
           WHERE player_id = ?
           LIMIT 1`,
          [playerId]
        ),

        pool.execute(
          `SELECT
             COUNT(*) AS total_games,
             SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END)
               AS completed_games,
             SUM(CASE WHEN completed_at IS NULL THEN 1 ELSE 0 END)
               AS unfinished_games,
             SUM(CASE WHEN game_won = 1 THEN 1 ELSE 0 END) AS games_won,
             COALESCE(MAX(final_score), 0) AS best_final_score,
             COALESCE(MAX(current_score), 0) AS best_current_score
           FROM game_sessions
           WHERE player_id = ?`,
          [playerId]
        ),

        pool.execute(
          `SELECT
             COUNT(*) AS economy_sessions,
             COALESCE(SUM(gas_purchased), 0) AS gas_issued,
             COALESCE(SUM(gas_consumed), 0) AS gas_consumed,
             COALESCE(SUM(gas_balance), 0) AS stored_gas_balance
           FROM economy_sessions
           WHERE player_id = ?`,
          [playerId]
        ),

        pool.execute(
          `SELECT
             COALESCE(SUM(
               CASE
                 WHEN reason = 'gas_purchase'
                 THEN CAST(
                   JSON_UNQUOTE(JSON_EXTRACT(meta, '$.gasAmount'))
                   AS DECIMAL(20,6)
                 )
                 ELSE 0
               END
             ), 0) AS paid_gas,
             COALESCE(SUM(
               CASE WHEN reason = 'gas_purchase' THEN 1 ELSE 0 END
             ), 0) AS gas_purchase_count,
             COALESCE(SUM(
               CASE WHEN reason = 'score-bonus'
                    THEN change_amount ELSE 0 END
             ), 0) AS score_bonus_credits
           FROM credit_ledger
           WHERE player_id = ?`,
          [playerId]
        )
      ]);

    if (!playerRows.length) {
      return res.status(404).json({
        success: false,
        message: 'Player account not found'
      });
    }

    return res.json({
      success: true,
      player: {
        credits: Number(playerRows[0].credits || 0),
        stats: statsRows[0] || null
      },
      games: gameRows[0],
      gas: {
        paidGas: Number(ledgerRows[0].paid_gas || 0),
        paidGasPurchases: Number(ledgerRows[0].gas_purchase_count || 0),
        gasIssued: Number(gasRows[0].gas_issued || 0),
        gasConsumed: Number(gasRows[0].gas_consumed || 0),
        storedGasBalance: Number(gasRows[0].stored_gas_balance || 0),
        scoreBonusCredits: Number(ledgerRows[0].score_bonus_credits || 0),
        accountingNote:
          'Gas issued includes paid and score-earned gas, but excludes carried gas. Paid gas is independently derived from the credit ledger. Historical purchases cannot be allocated reliably to individual sessions.'
      },
      economy: {
        sessions: Number(gasRows[0].economy_sessions || 0)
      }
    });
  } catch (err) {
    console.error('Game Explorer player overview error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not load Game Explorer overview'
    });
  }
});

// =====================================================
// PLAYER: GAME HISTORY
// GET /api/game-explorer/history?page=1&limit=20
// =====================================================

router.get('/history', async (req, res) => {
  try {
    const { page, limit, offset } = pagination(req);

    const [[countRows], [rows]] = await Promise.all([
      pool.execute(
        `SELECT COUNT(*) AS total
         FROM game_sessions
         WHERE player_id = ?`,
        [req.playerId]
      ),

      pool.execute(
        `SELECT
           g.id AS game_session_id,
           g.final_score,
           g.current_score,
           g.gas_score_checkpoint,
           g.reward_claimed,
           g.game_won,
           g.game_over,
           g.started_at,
           g.completed_at,
           e.id AS economy_session_id,
           e.status AS economy_status,
           e.duration_seconds,
           e.gas_purchased AS gas_issued,
           e.gas_consumed,
           e.gas_balance,
           e.started_at AS economy_started_at,
           e.ended_at AS economy_ended_at
         FROM game_sessions g
         LEFT JOIN economy_sessions e
           ON e.game_session_id = g.id
          AND e.player_id = g.player_id
         WHERE g.player_id = ?
         ORDER BY g.started_at DESC, g.id DESC
         LIMIT ? OFFSET ?`,
        [req.playerId, limit, offset]
      )
    ]);

    return res.json({
      success: true,
      pagination: {
        page,
        limit,
        total: Number(countRows[0].total),
        totalPages: Math.ceil(Number(countRows[0].total) / limit)
      },
      sessions: rows.map(row => ({
        ...row,
        final_score: Number(row.final_score || 0),
        current_score: Number(row.current_score || 0),
        gas_score_checkpoint: Number(row.gas_score_checkpoint || 0),
        duration_seconds: Number(row.duration_seconds || 0),
        gas_issued: Number(row.gas_issued || 0),
        gas_consumed: Number(row.gas_consumed || 0),
        gas_balance: Number(row.gas_balance || 0),
        game_status: row.completed_at
          ? 'completed'
          : 'unfinished'
      }))
    });
  } catch (err) {
    console.error('Game Explorer player history error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not load game history'
    });
  }
});

// =====================================================
// PLAYER: SINGLE GAME SESSION
// GET /api/game-explorer/session/:id
// =====================================================

router.get('/session/:id', async (req, res) => {
  try {
    const sessionId = String(req.params.id || '');

    if (!validUuid(sessionId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid game session ID'
      });
    }

    const [rows] = await pool.execute(
      `SELECT
         g.id AS game_session_id,
         g.player_id,
         g.final_score,
         g.current_score,
         g.gas_score_checkpoint,
         g.reward_claimed,
         g.game_won,
         g.game_over,
         g.started_at,
         g.completed_at,
         e.id AS economy_session_id,
         e.status AS economy_status,
         e.started_at AS economy_started_at,
         e.expires_at,
         e.ended_at AS economy_ended_at,
         e.duration_seconds,
         e.base_balance,
         e.final_balance,
         e.gas_purchased AS gas_issued,
         e.gas_consumed,
         e.gas_balance
       FROM game_sessions g
       LEFT JOIN economy_sessions e
         ON e.game_session_id = g.id
        AND e.player_id = g.player_id
       WHERE g.id = ?
         AND g.player_id = ?
       LIMIT 1`,
      [sessionId, req.playerId]
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        message: 'Game session not found'
      });
    }

    const row = rows[0];

    return res.json({
      success: true,
      session: {
        ...row,
        final_score: Number(row.final_score || 0),
        current_score: Number(row.current_score || 0),
        gas_score_checkpoint: Number(row.gas_score_checkpoint || 0),
        duration_seconds: Number(row.duration_seconds || 0),
        gas_issued: Number(row.gas_issued || 0),
        gas_consumed: Number(row.gas_consumed || 0),
        gas_balance: Number(row.gas_balance || 0),
        game_status: row.completed_at ? 'completed' : 'unfinished'
      }
    });
  } catch (err) {
    console.error('Game Explorer session detail error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not load game session'
    });
  }
});

// =====================================================
// ADMIN: PLATFORM OVERVIEW
// GET /api/game-explorer/admin/overview
// =====================================================

router.get('/admin/overview', requireAdmin, async (req, res) => {
  try {
    const [[players], [games], [economy], [ledger]] = await Promise.all([
      pool.execute(
        `SELECT COUNT(*) AS registered_players
         FROM players`
      ),

      pool.execute(
        `SELECT
           COUNT(*) AS total_games,
           SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END)
             AS completed_games,
           SUM(CASE WHEN completed_at IS NULL THEN 1 ELSE 0 END)
             AS unfinished_games,
           SUM(CASE WHEN game_won = 1 THEN 1 ELSE 0 END)
             AS games_won,
           COALESCE(AVG(
             CASE WHEN completed_at IS NOT NULL
                  THEN final_score END
           ), 0) AS average_completed_score
         FROM game_sessions`
      ),

      pool.execute(
        `SELECT
           COUNT(*) AS economy_sessions,
           COALESCE(SUM(gas_purchased), 0) AS gas_issued,
           COALESCE(SUM(gas_consumed), 0) AS gas_consumed,
           COALESCE(SUM(gas_balance), 0) AS stored_gas_balance,
           SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END)
             AS active_economy_sessions
         FROM economy_sessions`
      ),

      pool.execute(
        `SELECT
           COALESCE(SUM(
             CASE
               WHEN reason = 'gas_purchase'
               THEN CAST(
                 JSON_UNQUOTE(JSON_EXTRACT(meta, '$.gasAmount'))
                 AS DECIMAL(20,6)
               )
               ELSE 0
             END
           ), 0) AS paid_gas,
           SUM(CASE WHEN reason = 'gas_purchase' THEN 1 ELSE 0 END)
             AS paid_gas_purchases,
           COALESCE(SUM(
             CASE WHEN reason = 'gas_purchase'
                  THEN -change_amount ELSE 0 END
           ), 0) AS credits_spent_on_gas,
           COALESCE(SUM(
             CASE WHEN reason = 'score-bonus'
                  THEN change_amount ELSE 0 END
           ), 0) AS score_bonus_credits
         FROM credit_ledger`
      )
    ]);

    return res.json({
      success: true,
      players: players[0],
      games: games[0],
      economy: {
        ...economy[0],
        gas_issued: Number(economy[0].gas_issued || 0),
        gas_consumed: Number(economy[0].gas_consumed || 0),
        stored_gas_balance: Number(economy[0].stored_gas_balance || 0)
      },
      gasPurchases: {
        paidGas: Number(ledger[0].paid_gas || 0),
        purchaseCount: Number(ledger[0].paid_gas_purchases || 0),
        creditsSpent: Number(ledger[0].credits_spent_on_gas || 0)
      },
      rewards: {
        scoreBonusCredits: Number(ledger[0].score_bonus_credits || 0)
      },
      accountingNote:
        'Gas issued is paid plus score-earned gas recorded in economy sessions. Paid gas is independently sourced from the ledger. Carry-forward is not new gas and is excluded from gas issued.'
    });
  } catch (err) {
    console.error('Game Explorer admin overview error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not load platform analytics'
    });
  }
});

// =====================================================
// ADMIN: SEARCHABLE PLATFORM GAME HISTORY
// GET /api/game-explorer/admin/history
// =====================================================

router.get('/admin/history', requireAdmin, async (req, res) => {
  try {
    const { page, limit, offset } = pagination(req);
    const search = String(req.query.search || '').trim().slice(0, 100);

    if (search && !validUuid(search)) {
      // Search may also be an email address.
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(search)) {
        return res.status(400).json({
          success: false,
          message: 'Search must be a player UUID or email address'
        });
      }
    }

    let filter = '';
    const params = [];

    if (search) {
      filter = `AND (g.player_id = ? OR u.email = ?)`;
      params.push(search, search);
    }

    const [[countRows], [rows]] = await Promise.all([
      pool.execute(
        `SELECT COUNT(*) AS total
         FROM game_sessions g
         INNER JOIN players p ON p.id = g.player_id
         INNER JOIN users u ON u.id = p.user_id
         WHERE 1 = 1 ${filter}`,
        params
      ),

      pool.execute(
        `SELECT
           g.id AS game_session_id,
           g.player_id,
           u.email,
           g.final_score,
           g.current_score,
           g.gas_score_checkpoint,
           g.reward_claimed,
           g.game_won,
           g.game_over,
           g.started_at,
           g.completed_at,
           e.id AS economy_session_id,
           e.status AS economy_status,
           e.duration_seconds,
           e.gas_purchased AS gas_issued,
           e.gas_consumed,
           e.gas_balance
         FROM game_sessions g
         INNER JOIN players p ON p.id = g.player_id
         INNER JOIN users u ON u.id = p.user_id
         LEFT JOIN economy_sessions e
           ON e.game_session_id = g.id
          AND e.player_id = g.player_id
         WHERE 1 = 1 ${filter}
         ORDER BY g.started_at DESC, g.id DESC
         LIMIT ? OFFSET ?`,
        [...params, limit, offset]
      )
    ]);

    return res.json({
      success: true,
      pagination: {
        page,
        limit,
        total: Number(countRows[0].total),
        totalPages: Math.ceil(Number(countRows[0].total) / limit)
      },
      sessions: rows.map(row => ({
        ...row,
        final_score: Number(row.final_score || 0),
        current_score: Number(row.current_score || 0),
        gas_score_checkpoint: Number(row.gas_score_checkpoint || 0),
        duration_seconds: Number(row.duration_seconds || 0),
        gas_issued: Number(row.gas_issued || 0),
        gas_consumed: Number(row.gas_consumed || 0),
        gas_balance: Number(row.gas_balance || 0),
        game_status: row.completed_at
          ? 'completed'
          : 'unfinished'
      }))
    });
  } catch (err) {
    console.error('Game Explorer admin history error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not load platform game history'
    });
  }
});


router.get('/admin/session/:id', requireAdmin, async (req, res) => {
  try {
    const sessionId = String(req.params.id || '');

    if (!validUuid(sessionId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid game session ID'
      });
    }

    const [rows] = await pool.execute(
      `SELECT
         g.id AS game_session_id,
         g.player_id,
         u.email,
         g.final_score,
         g.current_score,
         g.gas_score_checkpoint,
         g.reward_claimed,
         g.game_won,
         g.game_over,
         g.started_at,
         g.completed_at,
         e.id AS economy_session_id,
         e.status AS economy_status,
         e.started_at AS economy_started_at,
         e.expires_at,
         e.ended_at AS economy_ended_at,
         e.duration_seconds,
         e.base_balance,
         e.final_balance,
         e.gas_purchased AS gas_issued,
         e.gas_consumed,
         e.gas_balance
       FROM game_sessions g
       INNER JOIN players p ON p.id = g.player_id
       INNER JOIN users u ON u.id = p.user_id
       LEFT JOIN economy_sessions e
         ON e.game_session_id = g.id
        AND e.player_id = g.player_id
       WHERE g.id = ?
       LIMIT 1`,
      [sessionId]
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        message: 'Game session not found'
      });
    }

    const row = rows[0];

    return res.json({
      success: true,
      session: {
        ...row,
        final_score: Number(row.final_score || 0),
        current_score: Number(row.current_score || 0),
        gas_score_checkpoint: Number(row.gas_score_checkpoint || 0),
        duration_seconds: Number(row.duration_seconds || 0),
        gas_issued: Number(row.gas_issued || 0),
        gas_consumed: Number(row.gas_consumed || 0),
        gas_balance: Number(row.gas_balance || 0),
        game_status: row.completed_at ? 'completed' : 'unfinished'
      }
    });
  } catch (err) {
    console.error('Game Explorer admin session error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not load platform game session'
    });
  }
});

module.exports = router;
