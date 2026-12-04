const express = require('express');
const pool = require('../db');

const {
  requireRegisteredUser,
  requireAdmin
} = require('../middleware/game-explorer-auth');

const router = express.Router();

router.use((req, res, next) => {
  if (/^\/network\/economy\/?$/.test(req.path)) {
    return next();
  }

  return requireRegisteredUser(req, res, next);
});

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
         g.trading_position,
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
    const economySessionId = row.economy_session_id;

    const [
      [moves],
      [merges],
      [periods],
      [fairnessRows],
      [fairnessPeriods]
    ] = await Promise.all([
      pool.execute(
        `SELECT
           move_sequence,
           merge_count,
           period_index,
           created_at
         FROM game_move_events
         WHERE game_session_id = ?
         ORDER BY move_sequence ASC`,
        [sessionId]
      ),

      pool.execute(
        `SELECT
           merge_sequence,
           merged_tile,
           collatz_seed,
           odd_transitions,
           even_transitions,
           collatz_steps,
           period_index,
           created_at
         FROM game_merge_events
         WHERE game_session_id = ?
         ORDER BY merge_sequence ASC`,
        [sessionId]
      ),

      economySessionId
        ? pool.execute(
            `SELECT
               period_index,
               seed,
               collatz_steps,
               rate_percent,
               balance_before,
               balance_after,
               odd_transitions,
               even_transitions,
               smoothing_factor,
               move_count,
               merge_efficiency,
               created_at
             FROM economy_rate_periods
             WHERE session_id = ?
             ORDER BY period_index ASC`,
            [economySessionId]
          )
        : Promise.resolve([[]]),

      pool.execute(
        `SELECT
           id,
           server_seed_hash,
           client_seed,
           trading_position,
           status,
           created_at,
           locked_at,
           revealed_at
         FROM provably_fair_sessions
         WHERE game_session_id = ?
           AND player_id = ?
         ORDER BY created_at DESC
         LIMIT 1`,
        [sessionId, req.playerId]
      ),

      pool.execute(
        `SELECT
           period_index,
           nonce,
           commitment_hash,
           client_seed,
           event_count,
           event_digest,
           hmac_digest,
           random_byte,
           outcome,
           player_position,
           risk_percent,
           rate_percent,
           balance_before,
           balance_after,
           smoothing_factor,
           move_count,
           merge_efficiency,
           created_at
         FROM provably_fair_periods
         WHERE game_session_id = ?
         ORDER BY period_index ASC`,
        [sessionId]
      )
    ]);

    const toNumber = value =>
      value === null || value === undefined ? null : Number(value);

    const normalizedMoves = moves.map(item => ({
      ...item,
      move_sequence: toNumber(item.move_sequence),
      merge_count: toNumber(item.merge_count),
      period_index: toNumber(item.period_index)
    }));

    const normalizedMerges = merges.map(item => ({
      ...item,
      merged_tile: toNumber(item.merged_tile),
      collatz_seed: toNumber(item.collatz_seed),
      merge_sequence: toNumber(item.merge_sequence),
      odd_transitions: toNumber(item.odd_transitions),
      even_transitions: toNumber(item.even_transitions),
      collatz_steps: toNumber(item.collatz_steps),
      period_index: toNumber(item.period_index)
    }));

    const normalizedPeriods = periods.map(item => ({
      ...item,
      period_index: toNumber(item.period_index),
      seed: toNumber(item.seed),
      collatz_steps: toNumber(item.collatz_steps),
      rate_percent: toNumber(item.rate_percent),
      balance_before: toNumber(item.balance_before),
      balance_after: toNumber(item.balance_after),
      odd_transitions: toNumber(item.odd_transitions),
      even_transitions: toNumber(item.even_transitions),
      smoothing_factor: toNumber(item.smoothing_factor),
      move_count: toNumber(item.move_count),
      merge_efficiency: toNumber(item.merge_efficiency)
    }));

    const normalizedFairnessPeriods = fairnessPeriods.map(item => ({
      ...item,
      period_index: toNumber(item.period_index),
      nonce: toNumber(item.nonce),
      event_count: toNumber(item.event_count),
      random_byte: toNumber(item.random_byte),
      risk_percent: toNumber(item.risk_percent),
      rate_percent: toNumber(item.rate_percent),
      balance_before: toNumber(item.balance_before),
      balance_after: toNumber(item.balance_after),
      smoothing_factor: toNumber(item.smoothing_factor),
      move_count: toNumber(item.move_count),
      merge_efficiency: toNumber(item.merge_efficiency)
    }));

    const fairness = fairnessRows[0] || null;

    const totalMoves = normalizedMoves.length;
    const totalMerges = normalizedMerges.length;
    const movesWithMerges = normalizedMoves.filter(
      item => item.merge_count > 0
    ).length;

    const rates = normalizedPeriods
      .map(item => item.rate_percent)
      .filter(Number.isFinite);

    const balanceChanges = normalizedPeriods
      .filter(item =>
        Number.isFinite(item.balance_before) &&
        Number.isFinite(item.balance_after)
      )
      .map(item => item.balance_after - item.balance_before);

    const analytics = {
      summary: {
        total_moves: totalMoves,
        total_merges: totalMerges,
        moves_with_merges: movesWithMerges,
        merge_move_percentage: totalMoves
          ? Number((movesWithMerges / totalMoves * 100).toFixed(2))
          : 0,
        average_merges_per_move: totalMoves
          ? Number((totalMerges / totalMoves).toFixed(3))
          : 0,
        average_rate_percent: rates.length
          ? Number((rates.reduce((sum, value) => sum + value, 0) / rates.length).toFixed(6))
          : null,
        minimum_rate_percent: rates.length ? Math.min(...rates) : null,
        maximum_rate_percent: rates.length ? Math.max(...rates) : null,
        total_period_balance_change: balanceChanges.length
          ? Number(balanceChanges.reduce((sum, value) => sum + value, 0).toFixed(8))
          : null
      },
      moves: normalizedMoves,
      merges: normalizedMerges,
      periods: normalizedPeriods,
      fairness,
      fairnessPeriods: normalizedFairnessPeriods
    };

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
        game_status: row.completed_at ? 'completed' : 'unfinished',
        analytics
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


// =====================================================

// =====================================================
// DRISSNOW NETWORK ECONOMY: LIVE LIQUIDITY AND GAS
// =====================================================

async function refreshNetworkEconomy(conn, walletType) {
  const [rows] = await conn.execute(
    `SELECT
       t.balance AS treasury_balance,
       t.reserved_balance,
       (t.balance - t.reserved_balance) AS treasury_available,
       p.kes_reserve,
       p.drn_reserve,
       c.base_gas_price,
       c.min_gas_multiplier,
       c.max_gas_multiplier,
       c.liquidity_sensitivity,
       c.target_kes_liquidity,
       c.gas_smoothing_factor,
       c.current_demo_gas_price,
       c.current_real_gas_price
     FROM house_treasury_wallets t
     JOIN network_liquidity_pools p
       ON p.wallet_type = t.wallet_type
      AND p.quote_currency = t.currency
     JOIN network_economy_config c ON c.id = 1
     WHERE t.currency = 'KES' AND t.wallet_type = ?`,
    [walletType]
  );

  if (!rows.length) {
    throw new Error('Network treasury or liquidity pool is not configured.');
  }

  const row = rows[0];
  const treasuryAvailable = Number(row.treasury_available);
  const poolKes = Number(row.kes_reserve);
  const reserved = Number(row.reserved_balance);
  const poolDrn = Number(row.drn_reserve);

  // Pool KES has already been removed from treasury, so add it once.
  const networkAvailableKes = treasuryAvailable + poolKes;
  const target = Number(row.target_kes_liquidity);
  const sensitivity = Number(row.liquidity_sensitivity);
  const minMultiplier = Number(row.min_gas_multiplier);
  const maxMultiplier = Number(row.max_gas_multiplier);
  const base = Number(row.base_gas_price);
  const smoothing = Number(row.gas_smoothing_factor);

  const rawMultiplier = networkAvailableKes > 0
    ? Math.pow(target / networkAvailableKes, sensitivity)
    : maxMultiplier;

  const multiplier = Math.max(
    minMultiplier,
    Math.min(maxMultiplier, rawMultiplier)
  );

  const targetGas = base * multiplier;
  const previousGas = Number(
    walletType === 'demo'
      ? row.current_demo_gas_price
      : row.current_real_gas_price
  );

  const gasPrice = previousGas +
    (targetGas - previousGas) * smoothing;

  const drnPrice = poolKes > 0 && poolDrn > 0
    ? poolKes / poolDrn
    : null;

  await conn.execute(
    `INSERT INTO network_economy_history (
       wallet_type, quote_currency, available_kes_liquidity,
       reserved_kes_liquidity, drn_reserve, drn_price_kes,
       gas_price_drn
     ) VALUES (?, 'KES', ?, ?, ?, ?, ?)`,
    [
      walletType,
      networkAvailableKes.toFixed(2),
      reserved.toFixed(2),
      poolDrn.toFixed(8),
      drnPrice === null ? null : drnPrice.toFixed(8),
      gasPrice.toFixed(8)
    ]
  );

    const [drnHouseRows] = await conn.execute(
    `SELECT
       balance,
       reserved_balance,
       CAST(balance - reserved_balance AS DECIMAL(24,8)) AS available_balance
     FROM house_drn_treasury_wallets
     WHERE wallet_type = ?
     LIMIT 1`,
    [walletType]
  );

  const drnHouse = drnHouseRows[0] || {
    balance: '0.00000000',
    reserved_balance: '0.00000000',
    available_balance: '0.00000000'
  };

return {
    walletType,
    currency: 'KES',
    token: 'DRN',
    drnHouseReserve: {
      balanceDrn: drnHouse.balance,
      reservedDrn: drnHouse.reserved_balance,
      availableDrn: drnHouse.available_balance,
      kesEquivalent: null,
      valuationStatus: 'awaiting_validated_price'
    },
    treasuryAvailableKes: treasuryAvailable,
    reservedKes: reserved,
    poolKes,
    poolDrn,
    totalNetworkAvailableKes: networkAvailableKes,
    drnPriceKes: drnPrice,
    gasPriceDrnPerSecond: gasPrice,
    priceStatus: drnPrice === null ? 'unpriced_pool' : 'indicative_pool_price'
  };
}

router.get('/network/economy', async (req, res) => {
  const walletType = String(req.query.walletType || 'demo').toLowerCase();

  if (!['demo', 'real'].includes(walletType)) {
    return res.status(400).json({
      success: false,
      message: 'walletType must be demo or real'
    });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const snapshot = await refreshNetworkEconomy(conn, walletType);
    await conn.commit();

    const [history] = await pool.execute(
      `SELECT available_kes_liquidity, reserved_kes_liquidity,
              drn_reserve, drn_price_kes, gas_price_drn, created_at
       FROM network_economy_history
       WHERE wallet_type = ?
       ORDER BY id DESC LIMIT 50`,
      [walletType]
    );

    return res.json({
      success: true,
      network: snapshot,
      history
    });
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    console.error('Network economy overview error:', err);
    return res.status(500).json({
      success: false,
      message: 'Could not load network economy'
    });
  } finally {
    conn.release();
  }
});


// =====================================================
// ADMIN: TRANSFER EXISTING DRN FROM MARKET POOL TO HOUSE
// POST /api/game-explorer/admin/network/pool/allocate-house
// =====================================================


// Enable or disable DRN collateral only after validating reserve backing.
router.post('/admin/network/drn-backing', requireAdmin, async (req, res) => {
  const walletType = String(req.body?.walletType || '').toLowerCase();
  const enabledValue = req.body?.enabled;

  if (!['demo', 'real'].includes(walletType) ||
      ![true, false, 0, 1, '0', '1'].includes(enabledValue)) {
    return res.status(400).json({
      success: false,
      message: 'Provide walletType (demo/real) and enabled (true/false).'
    });
  }

  const enabled = enabledValue === true || enabledValue === 1 || enabledValue === '1';
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [configRows] = await conn.execute(
      `SELECT enabled, haircut_percent, max_price_age_seconds,
              minimum_pool_kes
       FROM drn_house_backing_config
       WHERE wallet_type = ?
       FOR UPDATE`,
      [walletType]
    );

    if (!configRows.length) {
      throw new Error('DRN backing configuration is not initialized.');
    }

    if (!enabled) {
      await conn.execute(
        `UPDATE drn_house_backing_config
         SET enabled = 0
         WHERE wallet_type = ?`,
        [walletType]
      );

      await conn.commit();
      return res.json({
        success: true,
        walletType,
        enabled: false,
        message: 'New DRN collateral reservations disabled. Existing reservations remain tracked.'
      });
    }

    const haircutPercent = Number(req.body?.haircutPercent);
    const minimumPoolKes = Number(req.body?.minimumPoolKes);
    const maxPriceAgeSeconds = Number(req.body?.maxPriceAgeSeconds);

    if (!Number.isFinite(haircutPercent) ||
        haircutPercent < 1 || haircutPercent > 50 ||
        !Number.isFinite(minimumPoolKes) || minimumPoolKes <= 0 ||
        !Number.isInteger(maxPriceAgeSeconds) ||
        maxPriceAgeSeconds < 10 || maxPriceAgeSeconds > 3600) {
      throw new Error(
        'Activation requires haircutPercent (1–50), minimumPoolKes (>0), and maxPriceAgeSeconds (10–3600).'
      );
    }

    const [poolRows] = await conn.execute(
      `SELECT kes_reserve, drn_reserve
       FROM network_liquidity_pools
       WHERE wallet_type = ? AND quote_currency = 'KES'
       FOR UPDATE`,
      [walletType]
    );

    const [reserveRows] = await conn.execute(
      `SELECT balance, reserved_balance
       FROM house_drn_treasury_wallets
       WHERE wallet_type = ?
       FOR UPDATE`,
      [walletType]
    );

    if (!poolRows.length || !reserveRows.length) {
      throw new Error('Market pool or house DRN reserve is missing.');
    }

    const poolKes = Number(poolRows[0].kes_reserve);
    const poolDrn = Number(poolRows[0].drn_reserve);
    const houseBalance = Number(reserveRows[0].balance);
    const houseReserved = Number(reserveRows[0].reserved_balance);

    if (!Number.isFinite(poolKes) || poolKes < minimumPoolKes || poolDrn <= 0) {
      throw new Error('Market pool does not meet the minimum KES and DRN liquidity requirements.');
    }

    if (!Number.isFinite(houseBalance) || houseBalance <= houseReserved) {
      throw new Error('House reserve has no available DRN collateral.');
    }

    const [priceRows] = await conn.execute(
      `SELECT drn_price_kes,
              TIMESTAMPDIFF(SECOND, created_at, CURRENT_TIMESTAMP) AS age_seconds
       FROM network_economy_history
       WHERE wallet_type = ?
         AND quote_currency = 'KES'
         AND drn_price_kes > 0
       ORDER BY id DESC
       LIMIT 1`,
      [walletType]
    );

    if (!priceRows.length ||
        Number(priceRows[0].age_seconds) > maxPriceAgeSeconds) {
      throw new Error('A fresh, positive DRN/KES price snapshot is required before activation.');
    }

    await conn.execute(
      `UPDATE drn_house_backing_config
       SET enabled = 1,
           haircut_percent = ?,
           minimum_pool_kes = ?,
           max_price_age_seconds = ?
       WHERE wallet_type = ?`,
      [
        haircutPercent,
        minimumPoolKes.toFixed(2),
        maxPriceAgeSeconds,
        walletType
      ]
    );

    await conn.commit();

    return res.json({
      success: true,
      walletType,
      enabled: true,
      haircutPercent,
      minimumPoolKes,
      maxPriceAgeSeconds,
      marketPriceKes: String(priceRows[0].drn_price_kes),
      message: 'DRN collateral backing enabled for this wallet.'
    });
  } catch (err) {
    await conn.rollback();
    return res.status(409).json({
      success: false,
      message: err.message || 'Unable to update DRN backing configuration.'
    });
  } finally {
    conn.release();
  }
});

router.post('/admin/network/pool/allocate-house', requireAdmin, async (req, res) => {
  const walletType = String(req.body?.walletType || '').toLowerCase();
  const amountText = String(req.body?.drnAmount ?? '').trim();
  const requestId = String(req.body?.requestId || '').trim();
  const description = String(req.body?.description || '').trim().slice(0, 255);

  const drnPattern = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/;

  if (!['demo', 'real'].includes(walletType) ||
      !drnPattern.test(amountText) ||
      !Number.isFinite(Number(amountText)) ||
      Number(amountText) <= 0 ||
      !validUuid(requestId) ||
      !description) {
    return res.status(400).json({
      success: false,
      message: 'Provide walletType, positive DRN amount, UUID requestId and description.'
    });
  }

  const referenceId = `house-allocation:${requestId}`;
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    // Lock the market pool first, then the house reserve.
    const [poolRows] = await conn.execute(
      `SELECT kes_reserve, drn_reserve
       FROM network_liquidity_pools
       WHERE wallet_type = ? AND quote_currency = 'KES'
       FOR UPDATE`,
      [walletType]
    );

    const [houseRows] = await conn.execute(
      `SELECT balance, reserved_balance
       FROM house_drn_treasury_wallets
       WHERE wallet_type = ?
       FOR UPDATE`,
      [walletType]
    );

    if (!poolRows.length || !houseRows.length) {
      throw new Error('Market pool or house DRN reserve is not initialized.');
    }

    const [duplicateRows] = await conn.execute(
      `SELECT id
       FROM network_liquidity_transactions
       WHERE wallet_type = ?
         AND entry_type = 'house_transfer'
         AND reference_id = ?
       FOR UPDATE`,
      [walletType, referenceId]
    );

    if (duplicateRows.length) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: 'This allocation request has already been processed.'
      });
    }

    const poolKes = String(poolRows[0].kes_reserve);
    const poolDrn = String(poolRows[0].drn_reserve);
    const houseBefore = String(houseRows[0].balance);
    const reservedBefore = String(houseRows[0].reserved_balance);

    if (Number(poolKes) <= 0 || Number(poolDrn) <= 0) {
      throw new Error('A funded, priced DRN/KES market pool is required.');
    }

    // Capture the indicative pre-transfer pool price.
    const [priceRows] = await conn.execute(
      `SELECT CAST(
         kes_reserve / drn_reserve AS DECIMAL(24,12)
       ) AS kes_per_drn
       FROM network_liquidity_pools
       WHERE wallet_type = ? AND quote_currency = 'KES'`,
      [walletType]
    );

    const price = String(priceRows[0].kes_per_drn);

    const [valueRows] = await conn.execute(
      `SELECT CAST(
         ROUND(
           CAST(? AS DECIMAL(24,8)) *
           CAST(? AS DECIMAL(24,12)),
           2
         ) AS DECIMAL(18,2)
       ) AS kes_value`,
      [amountText, price]
    );

    const kesValue = String(valueRows[0].kes_value);

    // Remove only existing, unreserved market-pool inventory.
    const [poolUpdate] = await conn.execute(
      `UPDATE network_liquidity_pools
       SET drn_reserve = drn_reserve - CAST(? AS DECIMAL(24,8)),
           total_drn_removed = total_drn_removed + CAST(? AS DECIMAL(24,8))
       WHERE wallet_type = ?
         AND quote_currency = 'KES'
         AND drn_reserve >= CAST(? AS DECIMAL(24,8))`,
      [amountText, amountText, walletType, amountText]
    );

    if (poolUpdate.affectedRows !== 1) {
      throw new Error('Insufficient DRN inventory in the market pool.');
    }

    const [houseUpdate] = await conn.execute(
      `UPDATE house_drn_treasury_wallets
       SET balance = balance + CAST(? AS DECIMAL(24,8))
       WHERE wallet_type = ?`,
      [amountText, walletType]
    );

    if (houseUpdate.affectedRows !== 1) {
      throw new Error('Could not credit the house DRN reserve.');
    }

    const [poolAfterRows] = await conn.execute(
      `SELECT kes_reserve, drn_reserve
       FROM network_liquidity_pools
       WHERE wallet_type = ? AND quote_currency = 'KES'`,
      [walletType]
    );

    const [houseAfterRows] = await conn.execute(
      `SELECT balance, reserved_balance
       FROM house_drn_treasury_wallets
       WHERE wallet_type = ?`,
      [walletType]
    );

    const poolAfter = poolAfterRows[0];
    const houseAfter = houseAfterRows[0];

    // Market-pool side of the double-entry movement.
    await conn.execute(
      `INSERT INTO network_liquidity_transactions (
         id, wallet_type, quote_currency, entry_type,
         kes_amount, drn_amount,
         kes_before, kes_after, drn_before, drn_after,
         reference_id, description
       ) VALUES (?, ?, 'KES', 'house_transfer',
                 0.00, ?, ?, ?, ?, ?, ?, ?)`,
      [
        require('crypto').randomUUID(),
        walletType,
        amountText,
        poolKes,
        String(poolAfter.kes_reserve),
        poolDrn,
        String(poolAfter.drn_reserve),
        referenceId,
        `DRN transferred from market pool to house reserve: ${description}`.slice(0, 255)
      ]
    );

    // House-reserve side of the same movement.
    await conn.execute(
      `INSERT INTO house_drn_treasury_transactions (
         id, wallet_type, entry_type, amount,
         balance_before, balance_after,
         reserved_before, reserved_after,
         kes_per_drn, kes_value,
         reference_id, description
       ) VALUES (?, ?, 'pool_transfer_in', ?,
                 ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        require('crypto').randomUUID(),
        walletType,
        amountText,
        houseBefore,
        String(houseAfter.balance),
        reservedBefore,
        String(houseAfter.reserved_balance),
        price,
        kesValue,
        referenceId,
        description
      ]
    );

    await conn.commit();

    return res.status(201).json({
      success: true,
      message: 'Existing DRN inventory transferred to the house reserve.',
      referenceId,
      walletType,
      drnTransferred: amountText,
      indicativeKesPerDrn: price,
      indicativeKesValue: kesValue,
      houseReserveBalance: String(houseAfter.balance),
      houseReservedBalance: String(houseAfter.reserved_balance),
      remainingPoolDrn: String(poolAfter.drn_reserve)
    });
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    console.error('House DRN allocation error:', err);

    return res.status(409).json({
      success: false,
      message: err.message || 'Could not allocate DRN to house reserve.'
    });
  } finally {
    conn.release();
  }
});

router.post('/admin/network/pool/fund', requireAdmin, async (req, res) => {
  const walletType = String(req.body?.walletType || '').toLowerCase();
  const kesText = String(req.body?.kesAmount ?? '').trim();
  const drnText = String(req.body?.drnAmount ?? '').trim();
  const description = String(req.body?.description || '')
    .trim().slice(0, 255);

  const decimalPattern = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/;
  const drnPattern = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/;

  if (!['demo', 'real'].includes(walletType) ||
      !decimalPattern.test(kesText) ||
      !drnPattern.test(drnText) ||
      !description ||
      Number(kesText) <= 0 ||
      Number(drnText) <= 0) {
    return res.status(400).json({
      success: false,
      message: 'Provide walletType, positive KES and DRN amounts, and a description'
    });
  }

  const kesAmount = Number(kesText);
  const drnAmount = Number(drnText);

  if (!Number.isFinite(kesAmount) || !Number.isFinite(drnAmount)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid pool funding amounts'
    });
  }

  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [treasuryRows] = await conn.execute(
      `SELECT balance, reserved_balance
       FROM house_treasury_wallets
       WHERE currency = 'KES' AND wallet_type = ?
       FOR UPDATE`,
      [walletType]
    );

    const [poolRows] = await conn.execute(
      `SELECT kes_reserve, drn_reserve
       FROM network_liquidity_pools
       WHERE wallet_type = ? AND quote_currency = 'KES'
       FOR UPDATE`,
      [walletType]
    );

    const [configRows] = await conn.execute(
      `SELECT max_supply, total_minted, total_burned
       FROM native_token_config WHERE id = 1 FOR UPDATE`
    );

    if (!treasuryRows.length || !poolRows.length || !configRows.length) {
      throw new Error('Treasury, network pool or native-token configuration is missing.');
    }

    const treasuryBalance = Number(treasuryRows[0].balance);
    const treasuryReserved = Number(treasuryRows[0].reserved_balance);
    const available = treasuryBalance - treasuryReserved;

    if (available + 0.000001 < kesAmount) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: 'Pool funding exceeds unreserved treasury liquidity.'
      });
    }

    const config = configRows[0];
    const remainingSupply =
      Number(config.max_supply) - Number(config.total_minted);

    if (drnAmount > remainingSupply + 0.000000001) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: 'DRN seed exceeds the remaining native-token supply cap.'
      });
    }

    const oldKes = Number(poolRows[0].kes_reserve);
    const oldDrn = Number(poolRows[0].drn_reserve);
    const newKes = oldKes + kesAmount;
    const newDrn = oldDrn + drnAmount;

    const [treasuryUpdate] = await conn.execute(
      `UPDATE house_treasury_wallets
       SET balance = balance - ?
       WHERE currency = 'KES' AND wallet_type = ?
         AND balance - reserved_balance >= ?`,
      [kesText, walletType, kesText]
    );

    if (treasuryUpdate.affectedRows !== 1) {
      throw new Error('Treasury liquidity transfer failed.');
    }

    await conn.execute(
      `UPDATE network_liquidity_pools
       SET kes_reserve = kes_reserve + ?,
           drn_reserve = drn_reserve + ?,
           total_kes_added = total_kes_added + ?,
           total_drn_added = total_drn_added + ?
       WHERE wallet_type = ? AND quote_currency = 'KES'`,
      [kesText, drnText, kesText, drnText, walletType]
    );

    const [supplyUpdate] = await conn.execute(
      `UPDATE native_token_config
       SET total_minted = total_minted + ?
       WHERE id = 1 AND total_minted + ? <= max_supply`,
      [drnText, drnText]
    );

    if (supplyUpdate.affectedRows !== 1) {
      throw new Error('Native-token supply cap prevented DRN pool seeding.');
    }

    const referenceId = `pool-fund:${require('crypto').randomUUID()}`;

    // Record the minted DRN entering network pool inventory.
    await conn.execute(
      `INSERT INTO native_token_transactions (
         id, player_id, wallet_type, entry_type, amount,
         balance_before, balance_after, reference_id, description
       ) VALUES (?, NULL, ?, 'admin_credit', ?, ?, ?, ?, ?)`,
      [
        require('crypto').randomUUID(),
        walletType,
        drnText,
        Number(config.total_minted).toFixed(8),
        (Number(config.total_minted) + drnAmount).toFixed(8),
        referenceId,
        `DRN pool seed: ${description}`.slice(0, 255)
      ]
    );

    await conn.execute(
      `INSERT INTO network_liquidity_transactions (
         id, wallet_type, quote_currency, entry_type,
         kes_amount, drn_amount, kes_before, kes_after,
         drn_before, drn_after, reference_id, description
       ) VALUES (?, ?, 'KES', 'treasury_allocation', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        require('crypto').randomUUID(),
        walletType,
        kesText,
        drnText,
        oldKes.toFixed(2),
        newKes.toFixed(2),
        oldDrn.toFixed(8),
        newDrn.toFixed(8),
        referenceId,
        description
      ]
    );

    const snapshot = await refreshNetworkEconomy(conn, walletType);
    await conn.commit();

    return res.status(201).json({
      success: true,
      message: 'Network pool funded and DRN seeded.',
      referenceId,
      network: snapshot
    });
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    console.error('Network pool funding error:', err);
    return res.status(500).json({
      success: false,
      message: 'Could not fund network pool'
    });
  } finally {
    conn.release();
  }
});


// ADMIN: HOUSE TREASURY MONITORING AND CONFIGURATION
// =====================================================

router.get('/admin/treasury', requireAdmin, async (req, res) => {
  try {
    const [[wallets], [trend], [transactions]] = await Promise.all([
      pool.execute(`
        SELECT
          w.currency,
          w.wallet_type,
          w.balance,
          w.reserved_balance,
          (w.balance - w.reserved_balance) AS available_balance,
          w.created_at,
          w.updated_at,
          COALESCE(SUM(CASE WHEN t.entry_type = 'stake_in'
            THEN t.amount ELSE 0 END), 0) AS total_stakes,
          COALESCE(SUM(CASE WHEN t.entry_type = 'settlement_out'
            THEN t.amount ELSE 0 END), 0) AS total_payouts,
          COALESCE(SUM(CASE WHEN t.entry_type = 'adjustment_in'
            THEN t.amount ELSE 0 END), 0) AS reserve_funding,
          COALESCE(SUM(CASE WHEN t.entry_type = 'adjustment_out'
            THEN t.amount ELSE 0 END), 0) AS reserve_withdrawals,
          COALESCE(SUM(CASE
            WHEN t.entry_type = 'stake_in' THEN t.amount
            WHEN t.entry_type = 'settlement_out' THEN -t.amount
            ELSE 0 END), 0) AS game_profit_loss
        FROM house_treasury_wallets w
        LEFT JOIN house_treasury_transactions t
          ON t.currency = w.currency AND t.wallet_type = w.wallet_type
        GROUP BY w.currency, w.wallet_type, w.balance,
                 w.reserved_balance, w.created_at, w.updated_at
        ORDER BY w.currency, w.wallet_type
      `),
      pool.execute(`
        SELECT
          DATE(created_at) AS day,
          currency,
          wallet_type,
          COALESCE(SUM(CASE WHEN entry_type = 'stake_in'
            THEN amount WHEN entry_type = 'settlement_out'
            THEN -amount ELSE 0 END), 0) AS game_profit_loss,
          COALESCE(SUM(CASE WHEN entry_type = 'stake_in'
            THEN amount ELSE 0 END), 0) AS stakes,
          COALESCE(SUM(CASE WHEN entry_type = 'settlement_out'
            THEN amount ELSE 0 END), 0) AS payouts
        FROM house_treasury_transactions
        WHERE created_at >= DATE_SUB(CURRENT_DATE, INTERVAL 29 DAY)
        GROUP BY DATE(created_at), currency, wallet_type
        ORDER BY day ASC
      `),
      pool.execute(`
        SELECT id, currency, wallet_type, entry_type, amount,
               balance_before, balance_after, reference_id,
               description, created_at
        FROM house_treasury_transactions
        ORDER BY created_at DESC
        LIMIT 100
      `)
    ]);

    res.json({
      success: true,
      wallets: wallets.map(row => ({
        ...row,
        balance: Number(row.balance || 0),
        reserved_balance: Number(row.reserved_balance || 0),
        available_balance: Number(row.available_balance || 0),
        total_stakes: Number(row.total_stakes || 0),
        total_payouts: Number(row.total_payouts || 0),
        reserve_funding: Number(row.reserve_funding || 0),
        reserve_withdrawals: Number(row.reserve_withdrawals || 0),
        game_profit_loss: Number(row.game_profit_loss || 0)
      })),
      trend: trend.map(row => ({
        ...row,
        game_profit_loss: Number(row.game_profit_loss || 0),
        stakes: Number(row.stakes || 0),
        payouts: Number(row.payouts || 0)
      })),
      transactions
    });
  } catch (err) {
    console.error('Admin treasury overview error:', err);
    res.status(500).json({
      success: false,
      message: 'Could not load house treasury'
    });
  }
});

router.post('/admin/treasury/wallet', requireAdmin, async (req, res) => {
  try {
    const currency = String(req.body.currency || '').trim().toUpperCase();
    const walletType = String(req.body.walletType || '').trim().toLowerCase();

    if (!/^[A-Z]{3}$/.test(currency) ||
        !['demo', 'real'].includes(walletType)) {
      return res.status(400).json({
        success: false,
        message: 'Provide a valid three-letter currency and demo or real wallet type'
      });
    }

    await pool.execute(
      `INSERT IGNORE INTO house_treasury_wallets
       (currency, wallet_type, balance) VALUES (?, ?, 0.00)`,
      [currency, walletType]
    );

    const [rows] = await pool.execute(
      `SELECT currency, wallet_type, balance, reserved_balance,
              (balance - reserved_balance) AS available_balance,
              created_at, updated_at
       FROM house_treasury_wallets
       WHERE currency = ? AND wallet_type = ?`,
      [currency, walletType]
    );

    res.json({ success: true, wallet: rows[0] });
  } catch (err) {
    console.error('Admin treasury wallet configuration error:', err);
    res.status(500).json({
      success: false,
      message: 'Could not configure treasury wallet'
    });
  }
});

router.post('/admin/treasury/adjustment', requireAdmin, async (req, res) => {
  const currency = String(req.body.currency || '').trim().toUpperCase();
  const walletType = String(req.body.walletType || '').trim().toLowerCase();
  const direction = String(req.body.direction || '').trim().toLowerCase();
  const amountText = String(req.body.amount ?? '').trim();
  const description = String(req.body.description || '').trim().slice(0, 255);

  if (!/^[A-Z]{3}$/.test(currency) ||
      !['demo', 'real'].includes(walletType) ||
      !['in', 'out'].includes(direction) ||
      !/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(amountText) ||
      Number(amountText) <= 0 || !description) {
    return res.status(400).json({
      success: false,
      message: 'Valid wallet, positive amount, direction and adjustment description are required'
    });
  }

  const amount = Number(amountText);
  if (!Number.isFinite(amount)) {
    return res.status(400).json({ success: false, message: 'Invalid amount' });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [walletRows] = await connection.execute(
      `SELECT balance, reserved_balance FROM house_treasury_wallets
       WHERE currency = ? AND wallet_type = ? FOR UPDATE`,
      [currency, walletType]
    );

    if (!walletRows.length) {
      await connection.rollback();
      return res.status(404).json({
        success: false,
        message: 'Treasury wallet does not exist. Configure it first.'
      });
    }

    const before = Number(walletRows[0].balance);
    const reserved = Number(walletRows[0].reserved_balance);
    const available = before - reserved;

    if (direction === 'out' && available + 0.000001 < amount) {
      await connection.rollback();
      return res.status(409).json({
        success: false,
        message: 'Withdrawal exceeds the available treasury balance'
      });
    }

    const entryType = direction === 'in' ? 'adjustment_in' : 'adjustment_out';
    const referenceId = `admin-adjustment:${require('crypto').randomUUID()}`;

    const [update] = await connection.execute(
      `UPDATE house_treasury_wallets
       SET balance = balance ${direction === 'in' ? '+' : '-'} ?
       WHERE currency = ? AND wallet_type = ?
         ${direction === 'out' ? 'AND balance - reserved_balance >= ?' : ''}`,
      direction === 'out'
        ? [amountText, currency, walletType, amountText]
        : [amountText, currency, walletType]
    );

    if (update.affectedRows !== 1) {
      throw new Error('Treasury balance update did not complete');
    }

    const after = Number((before + (direction === 'in' ? amount : -amount)).toFixed(2));

    await connection.execute(
      `INSERT INTO house_treasury_transactions
       (id, currency, wallet_type, entry_type, amount,
        balance_before, balance_after, reference_id, description)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        require('crypto').randomUUID(),
        currency,
        walletType,
        entryType,
        amountText,
        before.toFixed(2),
        after.toFixed(2),
        referenceId,
        description
      ]
    );

    await connection.commit();
    res.json({
      success: true,
      adjustment: {
        currency, wallet_type: walletType, entry_type: entryType,
        amount: amountText, balance_before: before.toFixed(2),
        balance_after: after.toFixed(2), reference_id: referenceId
      }
    });
  } catch (err) {
    await connection.rollback();
    console.error('Admin treasury adjustment error:', err);
    res.status(500).json({
      success: false,
      message: 'Treasury adjustment failed; no change was committed'
    });
  } finally {
    connection.release();
  }
});


module.exports = router;
