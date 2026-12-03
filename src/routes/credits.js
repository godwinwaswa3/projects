const { createCommitment, lockCommitment, revealServerSeed } = require('../services/provably-fair');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const pool = require('../db');
const { processCollatzPeriods } = require('../services/collatz-engine');

const router = express.Router();

// =====================================================
// START ECONOMY THROUGH CURL PROXY
// =====================================================

function startEconomyThroughProxy(options) {
    return new Promise((resolve, reject) => {

        const body = JSON.stringify({
            path: '/game/economy/start',
            method: 'POST',
            playerId: options.playerId,
            authorization: options.authorization || '',
            body: {
    initialBalance: options.initialBalance,
    durationSeconds: options.durationSeconds,
    forceNew: true
}
        });

        const request = http.request({
            hostname: '127.0.0.1',
            port: 3001,
            path: '/curl',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)
            },
            timeout: 20000
        }, response => {

            let chunks = '';

            response.setEncoding('utf8');

            response.on('data', chunk => {
                chunks += chunk;
            });

            response.on('end', () => {
                try {
                    resolve({
                        statusCode: response.statusCode,
                        payload: JSON.parse(chunks)
                    });
                } catch (error) {
                    reject(new Error(
                        'Invalid response from economy curl proxy'
                    ));
                }
            });
        });

        request.on('timeout', () => {
            request.destroy(
                new Error('Economy curl proxy timed out')
            );
        });

        request.on('error', reject);

        request.write(body);
        request.end();
    });
}

const redeemLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false
});

// =====================================================
// GET /api/credits
// =====================================================

router.get('/', async (req, res) => {
  try {
    const playerId = req.playerId;

    if (!playerId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const [rows] = await pool.execute(
      'SELECT credits FROM players WHERE id = ?',
      [playerId]
    );

    if (!rows.length) {
      await pool.execute(
        'INSERT INTO players (id, credits) VALUES (?, 0)',
        [playerId]
      );

      return res.json({
        success: true,
        credits: 0
      });
    }

    return res.json({
      success: true,
      credits: Number(rows[0].credits)
    });

  } catch (err) {
    console.error('Credits GET error:', err);

    return res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
});

// =====================================================
// POST /api/credits/use
// =====================================================

router.post('/use', async (req, res) => {
  const conn = await pool.getConnection();

  try {
    const playerId = req.playerId;

    if (!playerId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    await conn.beginTransaction();

    const [rows] = await conn.execute(
      `SELECT credits
       FROM players
       WHERE id = ?
       FOR UPDATE`,
      [playerId]
    );

    if (!rows.length || Number(rows[0].credits) <= 0) {
      await conn.rollback();

      return res.status(400).json({
        success: false,
        message: 'No credits available'
      });
    }

    const newCredits = Number(rows[0].credits) - 1;

    await conn.execute(
      `UPDATE players
       SET credits = ?
       WHERE id = ?`,
      [newCredits, playerId]
    );

    await conn.execute(
      `INSERT INTO credit_ledger
       (player_id, change_amount, reason, meta)
       VALUES (?, ?, ?, ?)`,
      [
        playerId,
        -1,
        'use',
        JSON.stringify({})
      ]
    );

    await conn.commit();

    return res.json({
      success: true,
      credits: newCredits
    });

  } catch (err) {
    await conn.rollback();

    console.error('Credits use error:', err);

    return res.status(500).json({
      success: false,
      message: 'Server error'
    });

  } finally {
    conn.release();
  }
});

// =====================================================
// POST /api/credits/redeem
//
// Redemption transaction:
// 1. Validate player
// 2. Validate redeem code
// 3. Prevent duplicate redemption
// 4. Increment code usage
// 5. Record redemption
// 6. Add player credits
// 7. Record credit ledger
// 8. Cancel previous active economy session
// 9. Create new economy session
// 10. Create initial economy snapshot
// =====================================================


// =====================================================
// POST /api/credits/redeem
//
// Redeem code, update credits, then start economy
// through the curl proxy on port 3001.
// =====================================================

router.post('/redeem', redeemLimiter, async (req, res) => {

    let conn;
    let transactionStarted = false;

    try {

        const playerId = req.playerId;

        const code = String(req.body.code || '')
            .trim()
            .toUpperCase();

        if (!playerId) {
            return res.status(401).json({
                success: false,
                message: 'Authentication required'
            });
        }

        if (!code) {
            return res.status(400).json({
                success: false,
                message: 'Redeem code is required'
            });
        }

        conn = await pool.getConnection();

        await conn.beginTransaction();
        transactionStarted = true;

        // 1. Lock player

        const [players] = await conn.execute(
            `SELECT id, credits
             FROM players
             WHERE id = ?
             FOR UPDATE`,
            [playerId]
        );

        if (!players.length) {
            throw new Error('PLAYER_NOT_FOUND');
        }

        // 2. Lock redeem code

        const [codes] = await conn.execute(
            `SELECT
                amount,
                economy_value,
                duration_seconds,
                max_uses,
                used_count,
                active
             FROM codes
             WHERE code = ?
             FOR UPDATE`,
            [code]
        );

        if (!codes.length) {
            throw new Error('INVALID_CODE');
        }

        const redeem = codes[0];

        if (!redeem.active) {
            throw new Error('CODE_INACTIVE');
        }

        if (
            redeem.max_uses !== null &&
            Number(redeem.used_count) >= Number(redeem.max_uses)
        ) {
            throw new Error('CODE_EXHAUSTED');
        }

        const amount = Number(redeem.amount);
        const economyValue = Number(redeem.economy_value);
        const durationSeconds = Number(redeem.duration_seconds);

        if (
            !Number.isFinite(amount) ||
            amount <= 0 ||
            !Number.isFinite(economyValue) ||
            economyValue <= 0 ||
            !Number.isInteger(durationSeconds) ||
            durationSeconds <= 0
        ) {
            throw new Error('INVALID_CODE_CONFIGURATION');
        }

        // 3. Prevent duplicate redemption

        const [previousRedemptions] = await conn.execute(
            `SELECT id
             FROM redeemed_codes
             WHERE player_id = ?
               AND code = ?
             LIMIT 1`,
            [playerId, code]
        );

        if (previousRedemptions.length) {
            throw new Error('CODE_ALREADY_REDEEMED');
        }

        // 4. Increment code usage

        await conn.execute(
            `UPDATE codes
             SET used_count = used_count + 1
             WHERE code = ?`,
            [code]
        );

        // 5. Record redemption

        await conn.execute(
            `INSERT INTO redeemed_codes
             (code, player_id, amount)
             VALUES (?, ?, ?)`,
            [code, playerId, amount]
        );

        // 6. Add player credits

        await conn.execute(
            `UPDATE players
             SET credits = credits + ?
             WHERE id = ?`,
            [amount, playerId]
        );

        // 7. Record credit ledger

        await conn.execute(
            `INSERT INTO credit_ledger
             (player_id, change_amount, reason, meta)
             VALUES (?, ?, ?, ?)`,
            [
                playerId,
                amount,
                'redeem',
                JSON.stringify({
                    code,
                    economyValue,
                    durationSeconds
                })
            ]
        );

        // 8. Preserve all existing economy sessions.
        // Redemption must not cancel another session.

        // 9. Read updated credits

        const [updatedPlayers] = await conn.execute(
            `SELECT credits
             FROM players
             WHERE id = ?`,
            [playerId]
        );

        const updatedCredits = Number(updatedPlayers[0].credits);

        const usedCount = Number(redeem.used_count) + 1;

        // 10. Commit redemption

        await conn.commit();
        transactionStarted = false;

        console.log('[REDEEM] Redemption committed:', {
            playerId,
            code,
            economyValue,
            durationSeconds
        });

        // 11. Start economy through curl proxy

        let proxyResult;

        try {

            proxyResult = await startEconomyThroughProxy({
                playerId,
                authorization: req.headers.authorization || '',
                initialBalance: economyValue,
                durationSeconds
            });

        } catch (proxyError) {

            console.error(
                '[REDEEM] Economy proxy request failed:',
                proxyError
            );

            return res.status(502).json({
                success: false,
                redeemed: true,
                message: 'Code redeemed, but economy session could not be started',
                playerId,
                code,
                credits: updatedCredits,
                economyError: proxyError.message
            });
        }

        const proxyPayload = proxyResult.payload || {};
        const economy = proxyPayload.data || {};

        if (
            proxyResult.statusCode < 200 ||
            proxyResult.statusCode >= 300 ||
            proxyPayload.success !== true ||
            economy.success === false
        ) {

            console.error(
                '[REDEEM] Economy start rejected:',
                proxyPayload
            );

            return res.status(502).json({
                success: false,
                redeemed: true,
                message: 'Code redeemed, but economy session could not be started',
                playerId,
                code,
                credits: updatedCredits,
                economyError: proxyPayload.message ||
                    economy.message ||
                    'Economy start failed'
            });
        }

        console.log('[REDEEM] Economy session started:', {
            playerId,
            sessionId: economy.sessionId,
            balance: economy.balance
        });

        // 12. Return final result

        return res.status(201).json({

            success: true,

            message: 'Code redeemed and economy session started',

            playerId,
            code,
            amount,
            credits: updatedCredits,

            usedCount,
            maxUses: redeem.max_uses,

            remainingUses: redeem.max_uses === null
                ? null
                : Number(redeem.max_uses) - usedCount,

            economy: {
                created: economy.created,
                sessionId: economy.sessionId,
                status: economy.status,
                balance: economy.balance,
                baseBalance: economy.baseBalance,
                elapsedSeconds: economy.elapsedSeconds,
                config: economy.config
            }

        });

    } catch (err) {

        if (transactionStarted && conn) {
            await conn.rollback();
        }

        const errors = {
            PLAYER_NOT_FOUND: [404, 'Player not found'],
            INVALID_CODE: [404, 'Invalid redeem code'],
            CODE_INACTIVE: [400, 'This code is inactive'],
            CODE_EXHAUSTED: [400, 'This code has reached its usage limit'],
            CODE_ALREADY_REDEEMED: [409, 'You have already redeemed this code'],
            INVALID_CODE_CONFIGURATION: [400, 'Invalid redeem code configuration']
        };

        const [status, message] = errors[err.message] || [
            500,
            'Redemption failed'
        ];

        console.error('[REDEEM] Error:', err);

        return res.status(status).json({
            success: false,
            message
        });

    } finally {

        if (conn) {
            conn.release();
        }

    }

});

// =====================================================
// POST /api/credits/milestones
// =====================================================

router.post('/milestones', async (req, res) => {
  const value = Number(req.body.value);

  const milestoneBonuses = {
    16: 1,
    32: 1,
    64: 2,
    128: 2,
    256: 3,
    512: 5,
    1024: 8,
    2048: 15
  };

  const baseBonus = milestoneBonuses[value];

  if (!baseBonus) {
    return res.json({
      success: true,
      firstTime: false,
      bonus: 0
    });
  }

  const conn = await pool.getConnection();

  try {
    const playerId = req.playerId;

    if (!playerId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    await conn.beginTransaction();

    const [existing] = await conn.execute(
      `SELECT player_id
       FROM milestones
       WHERE player_id = ?
         AND value = ?
       FOR UPDATE`,
      [playerId, value]
    );

    if (existing.length) {
      await conn.rollback();

      const [credits] = await pool.execute(
        `SELECT credits
         FROM players
         WHERE id = ?`,
        [playerId]
      );

      return res.json({
        success: true,
        firstTime: false,
        bonus: 0,
        credits: credits.length
          ? Number(credits[0].credits)
          : 0
      });
    }

    await conn.execute(
      `INSERT INTO milestones
       (player_id, value)
       VALUES (?, ?)`,
      [playerId, value]
    );

    const bonus = baseBonus;

    await conn.execute(
      `UPDATE players
       SET credits = credits + ?
       WHERE id = ?`,
      [bonus, playerId]
    );

    await conn.execute(
      `INSERT INTO credit_ledger
       (player_id, change_amount, reason, meta)
       VALUES (?, ?, ?, ?)`,
      [
        playerId,
        bonus,
        'milestone',
        JSON.stringify({ value })
      ]
    );

    await conn.commit();

    const [credits] = await pool.execute(
      `SELECT credits
       FROM players
       WHERE id = ?`,
      [playerId]
    );

    return res.json({
      success: true,
      firstTime: true,
      bonus,
      credits: Number(credits[0].credits)
    });

  } catch (err) {
    await conn.rollback();

    console.error('Milestone error:', err);

    return res.status(500).json({
      success: false,
      message: 'Server error'
    });

  } finally {
    conn.release();
  }
});


// =====================================================
// GET /api/credits/game/current
// Recover latest unfinished game without charging
// =====================================================

router.get('/game/current', async (req, res) => {
  try {
    const playerId = req.playerId;

    if (!playerId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const [sessions] = await pool.execute(
      `SELECT
         g.id AS gameSessionId,
         g.trading_position AS tradingPosition,
         e.id AS economySessionId,
         g.board_state AS boardState,
         g.current_score AS currentScore,
         g.game_won AS gameWon,
         g.game_over AS gameOver,
         e.collatz_max_rate AS riskPercent
       FROM game_sessions g
       INNER JOIN economy_sessions e
         ON e.game_session_id = g.id
        AND e.player_id = g.player_id
       WHERE g.player_id = ?
         AND g.completed_at IS NULL
         AND g.trading_position IS NOT NULL
         AND (e.status = 'active' OR g.game_over = 1)
       ORDER BY g.started_at DESC, g.id DESC, e.id DESC
       LIMIT 1`,
      [playerId]
    );

    if (!sessions.length) {
      return res.json({
        success: true,
        session: null
      });
    }

    let savedBoard = null;

    if (sessions[0].boardState) {
      try {
        savedBoard = typeof sessions[0].boardState === 'string'
          ? JSON.parse(sessions[0].boardState)
          : sessions[0].boardState;
      } catch (parseError) {
        console.error('Saved game board is invalid:', parseError);
      }
    }

    return res.json({
      success: true,
      session: {
        sessionId: sessions[0].gameSessionId,
        gameSessionId: sessions[0].gameSessionId,
        tradingPosition: sessions[0].tradingPosition,
        riskPercent: Number(sessions[0].riskPercent || 12),
        economySessionId: sessions[0].economySessionId,
        board: savedBoard,
        score: Number(sessions[0].currentScore || 0),
        won: Boolean(sessions[0].gameWon),
        gameOver: Boolean(sessions[0].gameOver)
      }
    });

  } catch (err) {
    console.error('Current game session error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not recover game session'
    });
  }
});


// =====================================================
// SAVE GAME BOARD AND SCORE
// =====================================================

router.put('/game/state', async (req, res) => {
  const playerId = req.playerId;
  const { sessionId, board, score, won, gameOver } = req.body || {};

  if (!playerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required'
    });
  }

  const validBoard =
    Array.isArray(board) &&
    board.length === 4 &&
    board.every(row =>
      Array.isArray(row) &&
      row.length === 4 &&
      row.every(value =>
        Number.isInteger(value) &&
        value >= 0 &&
        (value === 0 || (value & (value - 1)) === 0)
      )
    );

  if (
    typeof sessionId !== 'string' ||
    !sessionId ||
    !validBoard ||
    !Number.isSafeInteger(score) ||
    score < 0 ||
    typeof won !== 'boolean' ||
    typeof gameOver !== 'boolean'
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid game state'
    });
  }

  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [sessions] = await conn.execute(
      `SELECT id, completed_at
       FROM game_sessions
       WHERE id = ?
         AND player_id = ?
       FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!sessions.length) {
      await conn.rollback();
      return res.status(404).json({
        success: false,
        message: 'Game session not found'
      });
    }

    if (sessions[0].completed_at) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: 'Game session is already completed'
      });
    }

    await conn.execute(
      `UPDATE game_sessions
       SET board_state = ?,
           current_score = ?,
           game_won = ?,
           game_over = ?
       WHERE id = ?
         AND player_id = ?
         AND completed_at IS NULL`,
      [
        JSON.stringify(board),
        score,
        won ? 1 : 0,
        gameOver ? 1 : 0,
        sessionId,
        playerId
      ]
    );

    await conn.commit();

    return res.json({
      success: true,
      sessionId,
      score
    });

  } catch (err) {
    await conn.rollback();
    console.error('Game state save error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not save game state'
    });

  } finally {
    conn.release();
  }
});

// =====================================================
// POST /api/credits/game/start
// Create a unique game session
// =====================================================


router.post('/game/start', async (req, res) => {
  const conn = await pool.getConnection();

  try {
    const playerId = req.playerId;

    if (!playerId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    await conn.beginTransaction();

    // 1. Lock player to prevent concurrent spending.
    const [players] = await conn.execute(
      `SELECT id, credits
       FROM players
       WHERE id = ?
       FOR UPDATE`,
      [playerId]
    );

    if (!players.length) {
      await conn.rollback();

      return res.status(404).json({
        success: false,
        message: 'Player not found'
      });
    }

    const credits = Number(players[0].credits);

    // Reuse the latest unfinished game instead of creating duplicates.
    // This check happens while the player row is locked.
    const [existingSessions] = await conn.execute(
      `SELECT
         g.id AS game_session_id,
         g.trading_position,
         e.id AS economy_session_id,
         e.status,
         e.gas_balance,
         e.base_balance,
         e.duration_seconds,
         e.expires_at,
         e.interest_rate,
         e.compound_seconds,
         e.plot_interval_seconds,
         e.collatz_max_rate AS risk_percent
       FROM game_sessions g
       INNER JOIN economy_sessions e
         ON e.game_session_id = g.id
        AND e.player_id = g.player_id
       WHERE g.player_id = ?
         AND g.completed_at IS NULL
         AND g.trading_position IS NOT NULL
         AND (e.status = 'active' OR g.game_over = 1)
       ORDER BY g.started_at DESC, g.id DESC, e.id DESC
       LIMIT 1
       FOR UPDATE`,
      [playerId]
    );

    if (existingSessions.length) {
      const existing = existingSessions[0];
      const existingGasBalance = Math.max(
        0,
        Number(existing.gas_balance || 0)
      );

      await conn.commit();

      return res.status(200).json({
        success: true,
        message: 'Existing game session restored',
        sessionId: existing.game_session_id,
        gameSessionId: existing.game_session_id,
        tradingPosition: existing.trading_position,
        riskPercent: Number(existing.risk_percent || 12),
        economySessionId: Number(existing.economy_session_id),
        gasPurchased: 0,
        gasCarriedForward: 0,
        gasBalance: existingGasBalance,
        credits,
        economy: {
          sessionId: Number(existing.economy_session_id),
          status: existing.status,
          balance: Number(existing.base_balance),
          baseBalance: Number(existing.base_balance),
          durationSeconds: Number(existing.duration_seconds || 0),
          expiresAt: existing.expires_at,
          config: {
            initialBalance: Number(existing.base_balance),
            interestRate: Number(existing.interest_rate),
            compoundSeconds: Number(existing.compound_seconds),
            plotIntervalSeconds: Number(existing.plot_interval_seconds),
            durationSeconds: Number(existing.duration_seconds || 0),
            riskPercent: Number(existing.risk_percent || 12)
          }
        }
      });
    }

    // 3. Validate the immutable ODD/EVEN trading position.
    const tradingPosition = String(req.body?.tradingPosition || '').toLowerCase();

    if (!['odd', 'even'].includes(tradingPosition)) {
      await conn.rollback();
      return res.status(400).json({
        success: false,
        message: 'Choose either ODD or EVEN before starting.'
      });
    }

    const riskPercent = Number(req.body?.riskPercent ?? 12);

    if (!Number.isInteger(riskPercent) || riskPercent < 1 || riskPercent > 100) {
      await conn.rollback();
      return res.status(400).json({
        success: false,
        message: 'Risk must be a whole number between 1 and 100.'
      });
    }

    // 4. Validate the requested wallet allocation.
    const initialAmount = String(req.body?.initialAmount ?? '').trim();
    const walletId = String(
      req.body?.wallet_id ?? req.body?.walletId ?? ''
    ).trim();

    if (!walletId) {
      await conn.rollback();
      return res.status(400).json({
        success: false,
        message: 'Select a wallet before starting the economy session.'
      });
    }

    if (
      !/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(initialAmount) ||
      Number(initialAmount) <= 0
    ) {
      await conn.rollback();

      return res.status(400).json({
        success: false,
        message: 'Enter a valid positive initial investment amount (maximum 2 decimal places)'
      });
    }

    // 4. The selected wallet allocation is the session's
    // authoritative starting balance. No global economy config.
    const baseBalance = Number(initialAmount);

    // These legacy session fields remain populated for schema/API
    // compatibility. Game-linked Collatz uses its own 5-second
    // gameplay-driven periods and collatz_max_rate below.
    const interestRate = 1;
    const compoundSeconds = 5;
    const plotIntervalSeconds = 5;

    if (!Number.isFinite(baseBalance) || baseBalance <= 0) {
      throw new Error('Invalid wallet allocation amount');
    }

    // 4. Purchase starting gas only when at least 10 credits exist.
    const purchasedGasAmount = credits >= 10 ? 30 : 0;
    const newCredits = credits >= 10 ? credits - 10 : credits;

    if (purchasedGasAmount > 0) {
      await conn.execute(
        `UPDATE players
         SET credits = ?
         WHERE id = ?`,
        [newCredits, playerId]
      );

      // Record the purchase only when credits are actually deducted.
      await conn.execute(
        `INSERT INTO credit_ledger
         (player_id, change_amount, reason, meta)
         VALUES (?, ?, ?, ?)`,
        [
          playerId,
          -10,
          'gas_purchase',
          JSON.stringify({
            gasAmount: purchasedGasAmount,
            gameStartPurchase: true,
            price: 10
          })
        ]
      );
    }

    // 5. Transfer all remaining gas from older sessions.
    const [oldGasSessions] = await conn.execute(
      `SELECT
         id,
         status,
         gas_balance,
         CASE
           WHEN status = 'active' THEN
             GREATEST(
               0,
               TIMESTAMPDIFF(
                 SECOND,
                 COALESCE(last_gas_update, started_at),
                 LEAST(NOW(6), expires_at)
               )
             )
           ELSE 0
         END AS elapsed_seconds
       FROM economy_sessions
       WHERE player_id = ?
         AND status IN ('active', 'settled')
         AND COALESCE(gas_balance, 0) > 0
       ORDER BY id ASC
       FOR UPDATE`,
      [playerId]
    );

    let carriedGas = 0;

    for (const oldSession of oldGasSessions) {
      const oldBalance = Math.max(
        0,
        Number(oldSession.gas_balance || 0)
      );

      // Reconcile elapsed gas for both active and legacy settled sessions.
      // Previously reconciled settled sessions have an updated last_gas_update.
      const elapsed = Math.min(
        oldBalance,
        Math.max(0, Number(oldSession.elapsed_seconds || 0))
      );

      const remainingGas = Math.max(0, oldBalance - elapsed);
      carriedGas += remainingGas;

      await conn.execute(
        `UPDATE economy_sessions
         SET gas_consumed = COALESCE(gas_consumed, 0) + ?,
             gas_balance = 0,
             last_gas_update = NOW(6),
             status = 'settled',
             ended_at = COALESCE(ended_at, NOW(6))
         WHERE id = ?
           AND player_id = ?
           AND status IN ('active', 'settled')
           AND COALESCE(gas_balance, 0) > 0`,
        [elapsed, oldSession.id, playerId]
      );
    }

    // New session receives purchased gas plus carried-forward gas.
    const gasAmount = purchasedGasAmount + carriedGas;

    // 6. Allocate funds from the exact wallet selected by the player.
    const [wallets] = await conn.execute(
      `SELECT id, balance, currency, wallet_type, status
       FROM player_wallets
       WHERE id = ?
         AND player_id = ?
         AND status = 'active'
       FOR UPDATE`,
      [walletId, playerId]
    );

    if (!wallets.length) {
      await conn.rollback();
      return res.status(400).json({
        success: false,
        message: 'Selected wallet was not found or is inactive.'
      });
    }

    const wallet = wallets[0];

    const [walletChecks] = await conn.execute(
      `SELECT
         balance,
         balance < CAST(? AS DECIMAL(18,2)) AS insufficient
       FROM player_wallets
       WHERE id = ?`,
      [initialAmount, wallet.id]
    );

    if (!walletChecks.length || Number(walletChecks[0].insufficient)) {
      const availableBalance = walletChecks.length
        ? String(walletChecks[0].balance)
        : String(wallet.balance);

      await conn.rollback();

      return res.status(400).json({
        success: false,
        message: 'Insufficient wallet balance',
        availableBalance,
        requestedAmount: initialAmount,
        currency: wallet.currency
      });
    }

    const walletBalanceBefore = String(walletChecks[0].balance);

    // Create the game ID before recording allocation so it can
    // serve as the unique transaction reference.
    const gameSessionId = crypto.randomUUID();

    const [walletDebit] = await conn.execute(
      `UPDATE player_wallets
       SET balance = balance - CAST(? AS DECIMAL(18,2))
       WHERE id = ?
         AND balance >= CAST(? AS DECIMAL(18,2))`,
      [initialAmount, wallet.id, initialAmount]
    );

    if (walletDebit.affectedRows !== 1) {
      await conn.rollback();

      return res.status(400).json({
        success: false,
        message: 'Wallet balance changed or is insufficient. Please try again.'
      });
    }

    const [walletAfterRows] = await conn.execute(
      `SELECT balance
       FROM player_wallets
       WHERE id = ?`,
      [wallet.id]
    );

    const walletBalanceAfter = String(walletAfterRows[0].balance);

    await conn.execute(
      `INSERT INTO wallet_transactions (
         id,
         wallet_id,
         transaction_type,
         amount,
         balance_before,
         balance_after,
         reference_id,
         description,
         status
       )
       VALUES (?, ?, 'economy_allocation', ?, ?, ?, ?, ?, 'completed')`,
      [
        crypto.randomUUID(),
        wallet.id,
        initialAmount,
        walletBalanceBefore,
        walletBalanceAfter,
        gameSessionId,
        'Initial allocation to game economy session'
      ]
    );

    // 7. Lock the previously committed fairness seed to this game.
    const commitmentId = req.body.commitmentId;
    const clientSeed = req.body.clientSeed;

    if (!commitmentId || !clientSeed) {
      throw new Error('A fairness commitment and client seed are required');
    }

    await lockCommitment(conn, {
      commitmentId,
      playerId,
      gameSessionId,
      clientSeed,
      tradingPosition
    });

    // 8. Create unique game session.
    await conn.execute(
      `INSERT INTO game_sessions (
         id, player_id, trading_position
       )
       VALUES (?, ?, ?)`,
      [gameSessionId, playerId, tradingPosition]
    );

    // 7. Create its independent economy session.
    const [economyResult] = await conn.execute(
      `INSERT INTO economy_sessions (
         player_id,
         wallet_id,
         game_session_id,
         started_at,
         expires_at,
         base_balance,
         interest_rate,
         compound_seconds,
         plot_interval_seconds,
         duration_seconds,
         gas_purchased,
         gas_consumed,
         gas_balance,
         last_gas_update,
         status,
         interest_mode,
         collatz_min_rate,
         collatz_max_rate,
         collatz_smooth_factor,
         collatz_current_rate
       )
       VALUES (
         ?,
         ?,
         ?,
         NOW(6),
         TIMESTAMPADD(SECOND, ?, NOW(6)),
         ?,
         ?,
         ?,
         ?,
         ?,
         ?,
         0,
         ?,
         NOW(6),
         'active',
         'collatz',
         0.50000000,
         ?,
         0.30000000,
         6.25000000
       )`,
      [
        playerId,
        wallet.id,
        gameSessionId,
        gasAmount,
        baseBalance,
        interestRate,
        compoundSeconds,
        plotIntervalSeconds,
        gasAmount,
        purchasedGasAmount,
        gasAmount,
        riskPercent
      ]
    );

    const economySessionId = Number(economyResult.insertId);

    // 8. Save initial economy snapshot.
    await conn.execute(
      `INSERT INTO economy_snapshots (
         session_id,
         elapsed_seconds,
         amount
       )
       VALUES (?, 0, ?)`,
      [economySessionId, baseBalance]
    );

    // 9. Commit all operations together.
    await conn.commit();

    console.log('[GAME START] Created funded sessions:', {
      playerId,
      gameSessionId,
      economySessionId,
      gas: gasAmount,
      creditsRemaining: newCredits
    });

    return res.status(201).json({
      success: true,
      message: 'Game and economy sessions started',
      sessionId: gameSessionId,
      gameSessionId,
      economySessionId,
      riskPercent,
      gasPurchased: purchasedGasAmount,
      gasCarriedForward: carriedGas,
      gasBalance: gasAmount,
      credits: newCredits,
      wallet: {
        balance: walletBalanceAfter,
        allocated: initialAmount,
        currency: wallet.currency
      },
      economy: {
        sessionId: economySessionId,
        status: 'active',
        balance: baseBalance,
        baseBalance,
        durationSeconds: gasAmount,
        expiresAt: null,
        config: {
          initialBalance: baseBalance,
          interestRate,
          compoundSeconds,
          plotIntervalSeconds,
          durationSeconds: gasAmount,
          riskPercent
        }
      }
    });

  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackError) {
      console.error('Game start rollback error:', rollbackError);
    }

    console.error('Game session start error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not start game session'
    });

  } finally {
    conn.release();
  }
});
// =====================================================

// =====================================================
// POST /api/credits/game/score-gas
// Convert cumulative game score into gas incrementally
// 10 NEW score points = 1 gas
// =====================================================

router.post('/game/score-gas', async (req, res) => {
  const playerId = req.playerId;
  const sessionId = String(req.body.sessionId || '').trim();
  const score = Number(req.body.score);

  if (!playerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required'
    });
  }

  if (
    !/^[a-f0-9-]{36}$/i.test(sessionId) ||
    !Number.isSafeInteger(score) ||
    score < 0
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid session ID or score'
    });
  }

  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    // 1. Lock the unfinished game session.
    const [games] = await conn.execute(
      `SELECT id, gas_score_checkpoint, completed_at
       FROM game_sessions
       WHERE id = ?
         AND player_id = ?
       FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!games.length) {
      await conn.rollback();

      return res.status(404).json({
        success: false,
        message: 'Game session not found'
      });
    }

    const game = games[0];

    if (game.completed_at !== null) {
      await conn.rollback();

      return res.status(409).json({
        success: false,
        message: 'Game session already completed'
      });
    }

    const checkpoint = Number(game.gas_score_checkpoint);

    if (score < checkpoint) {
      await conn.rollback();

      return res.status(409).json({
        success: false,
        message: 'Score cannot move backwards',
        checkpoint
      });
    }

    // 2. Award 1 gas for every newly completed 10-point block.
    const previousBlocks = Math.floor(checkpoint / 10);
    const currentBlocks = Math.floor(score / 10);
    const newBlocks = currentBlocks - previousBlocks;
    const earnedGas = newBlocks;

    // 3. Update the checkpoint even if no gas is earned.
    await conn.execute(
      `UPDATE game_sessions
       SET gas_score_checkpoint = ?
       WHERE id = ?
         AND player_id = ?`,
      [score, sessionId, playerId]
    );

    // 4. Lock this game's linked economy session.
    const [economies] = await conn.execute(
      `SELECT *
       FROM economy_sessions
       WHERE game_session_id = ?
         AND player_id = ?
       FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!economies.length) {
      await conn.rollback();

      return res.status(404).json({
        success: false,
        message: 'Linked economy session not found'
      });
    }

    const economy = economies[0];

    if (earnedGas === 0) {
      await conn.commit();

      return res.json({
        success: true,
        sessionId,
        score,
        checkpoint: score,
        earnedGas: 0,
        gasBalance: Number(economy.gas_balance),
        message: 'No new gas earned yet'
      });
    }

    // Save newly earned gas on settled game-linked sessions.
    // The next game start will carry this gas into the new session.
    if (economy.status === 'settled') {
      const updatedGasBalance =
        Math.max(0, Number(economy.gas_balance || 0)) + earnedGas;

      await conn.execute(
        `UPDATE economy_sessions
         SET gas_purchased = COALESCE(gas_purchased, 0) + ?,
             gas_balance = ?,
             duration_seconds = COALESCE(duration_seconds, 0) + ?,
             last_gas_update = NOW(6),
             expires_at = NOW(6)
         WHERE id = ?
           AND player_id = ?
           AND game_session_id = ?
           AND status = 'settled'`,
        [
          earnedGas,
          updatedGasBalance,
          earnedGas,
          economy.id,
          playerId,
          sessionId
        ]
      );

      await conn.commit();

      return res.json({
        success: true,
        sessionId,
        score,
        checkpoint: score,
        earnedGas,
        gasConsumed: 0,
        gasBalance: updatedGasBalance,
        status: 'settled',
        message: 'Gas earned and saved for the next session'
      });
    }

    if (economy.status !== 'active') {
      await conn.rollback();

      return res.status(409).json({
        success: false,
        message: 'Economy session is no longer active',
        status: economy.status
      });
    }

    // 5. Reconcile elapsed gas before adding new gas.
    const [elapsedRows] = await conn.execute(
      `SELECT GREATEST(
          0,
          TIMESTAMPDIFF(
            SECOND,
            COALESCE(last_gas_update, started_at),
            LEAST(NOW(6), expires_at)
          )
       ) AS elapsedSeconds
       FROM economy_sessions
       WHERE id = ?
         AND player_id = ?
         AND game_session_id = ?
         AND status = 'active'`,
      [economy.id, playerId, sessionId]
    );

    const elapsedSeconds = Math.max(
      0,
      Number(elapsedRows[0]?.elapsedSeconds || 0)
    );

    const oldGasBalance = Math.max(
      0,
      Number(economy.gas_balance || 0)
    );

    const consumed = Math.min(oldGasBalance, elapsedSeconds);
    const remainingGas = oldGasBalance - consumed;
    const updatedGasBalance = remainingGas + earnedGas;

    const totalConsumed =
      Number(economy.gas_consumed || 0) + consumed;

    // Process all Collatz periods funded by the gas being consumed.
    // The economy row is already locked by this transaction.
    await processCollatzPeriods(
      conn,
      economy,
      totalConsumed
    );

    // 6. Extend this economy session only.
    // Preserve fractional elapsed time while gas remains.
    // If gas was exhausted, restart its clock from now.
    await conn.execute(
      `UPDATE economy_sessions
       SET gas_consumed = COALESCE(gas_consumed, 0) + ?,
           gas_purchased = COALESCE(gas_purchased, 0) + ?,
           gas_balance = ?,
           last_gas_update = CASE
             WHEN ? > 0 THEN TIMESTAMPADD(
               SECOND,
               ?,
               COALESCE(last_gas_update, started_at)
             )
             ELSE NOW(6)
           END,
           duration_seconds = COALESCE(duration_seconds, 0) + ?,
           expires_at = TIMESTAMPADD(
             SECOND,
             ?,
             GREATEST(expires_at, NOW(6))
           )
       WHERE id = ?
         AND player_id = ?
         AND game_session_id = ?
         AND status = 'active'`,
      [
        consumed,
        earnedGas,
        updatedGasBalance,
        remainingGas,
        consumed,
        earnedGas,
        earnedGas,
        economy.id,
        playerId,
        sessionId
      ]
    );

    // 7. Commit checkpoint and gas award together.
    await conn.commit();

    return res.json({
      success: true,
      sessionId,
      score,
      checkpoint: score,
      earnedGas,
      gasConsumed: consumed,
      gasBalance: updatedGasBalance,
      status: 'active'
    });

  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackError) {
      console.error('Score-gas rollback error:', rollbackError);
    }

    console.error('Score-gas error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not convert score into gas'
    });

  } finally {
    conn.release();
  }
});

// POST /api/credits/score-bonus
// =====================================================


// =====================================================
// POST /api/credits/score-bonus
// Claim score reward once per game session
// =====================================================

router.post('/score-bonus', async (req, res) => {

  const playerId = req.playerId;
  const sessionId = String(req.body.sessionId || '').trim();
  const score = Number(req.body.score);

  if (!playerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required'
    });
  }

  if (
    !/^[a-f0-9-]{36}$/i.test(sessionId) ||
    !Number.isSafeInteger(score) ||
    score < 0
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid session ID or score'
    });
  }

  const rate = 300;
  const maxCredits = 25;

  const bonus = Math.min(
    maxCredits,
    Math.floor(score / rate)
  );

  const conn = await pool.getConnection();

  try {

    await conn.beginTransaction();

    // 1. Lock the game session.
    // This prevents two simultaneous claims.

    const [sessions] = await conn.execute(
      `SELECT id, final_score, reward_claimed, current_score, game_over
       FROM game_sessions
       WHERE id = ?
         AND player_id = ?
       FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!sessions.length) {
      await conn.rollback();

      return res.status(404).json({
        success: false,
        message: 'Game session not found'
      });
    }

    const session = sessions[0];

    if (Number(session.game_over) !== 1) {
      await conn.rollback();

      return res.status(409).json({
        success: false,
        message: 'Game is not marked as over yet'
      });
    }

    if (score < Number(session.current_score || 0)) {
      await conn.rollback();

      return res.status(409).json({
        success: false,
        message: 'Final score is lower than the saved game score',
        savedScore: Number(session.current_score || 0),
        submittedScore: score
      });
    }

    // 2. Prevent repeated claims.

    if (Number(session.reward_claimed) === 1) {
      const [returns] = await conn.execute(
        `SELECT wt.amount, pw.balance AS wallet_balance
         FROM wallet_transactions wt
         INNER JOIN player_wallets pw ON pw.id = wt.wallet_id
         WHERE wt.transaction_type = 'economy_return'
           AND wt.reference_id = ?
           AND wt.status = 'completed'
         LIMIT 1`,
        [sessionId]
      );

      const [playerRows] = await conn.execute(
        'SELECT credits FROM players WHERE id = ?',
        [playerId]
      );

      await conn.commit();

      if (returns.length) {
        return res.json({
          success: true,
          alreadyCompleted: true,
          sessionId,
          credits: Number(playerRows[0].credits),
          economyReturn: Number(returns[0].amount),
          walletBalance: Number(returns[0].wallet_balance)
        });
      }

      return res.status(409).json({
        success: false,
        message: 'Reward already claimed, but its economy return is missing.'
      });
    }

    // 3. Lock player record.

    const [players] = await conn.execute(
      `SELECT credits
       FROM players
       WHERE id = ?
       FOR UPDATE`,
      [playerId]
    );

    if (!players.length) {
      await conn.rollback();

      return res.status(404).json({
        success: false,
        message: 'Player not found'
      });
    }

    // 4. Mark the game session as completed.
    // This happens even when the reward is zero.

    await conn.execute(
      `UPDATE game_sessions
       SET final_score = ?,
           reward_claimed = 1,
           completed_at = NOW()
       WHERE id = ?
         AND player_id = ?`,
      [score, sessionId, playerId]
    );

    // 5. Award credits if eligible.

    let newCredits = Number(players[0].credits);

    if (bonus > 0) {

      newCredits += bonus;

      await conn.execute(
        `UPDATE players
         SET credits = ?
         WHERE id = ?`,
        [newCredits, playerId]
      );

      await conn.execute(
        `INSERT INTO credit_ledger
         (player_id, change_amount, reason, meta)
         VALUES (?, ?, ?, ?)`,
        [
          playerId,
          bonus,
          'score-bonus',
          JSON.stringify({
            score,
            sessionId
          })
        ]
      );
    }


    // 6. Settle the linked economy and return its balance atomically.

    const [economyRows] = await conn.execute(
      `SELECT *
       FROM economy_sessions
       WHERE game_session_id = ?
         AND player_id = ?
       FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!economyRows.length) {
      throw new Error('Linked economy session not found.');
    }

    const economy = economyRows[0];

    if (economy.status !== 'active') {
      throw new Error('Linked economy session is not active.');
    }

    const [elapsedRows] = await conn.execute(
      `SELECT GREATEST(
         0,
         TIMESTAMPDIFF(
           SECOND,
           COALESCE(last_gas_update, started_at),
           LEAST(NOW(6), expires_at)
         )
       ) AS elapsed_seconds
       FROM economy_sessions
       WHERE id = ?`,
      [economy.id]
    );

    const elapsedSinceUpdate = Math.max(
      0,
      Number(elapsedRows[0]?.elapsed_seconds || 0)
    );

    const gasBefore = Math.max(0, Number(economy.gas_balance || 0));
    const consumedNow = Math.min(gasBefore, elapsedSinceUpdate);
    const remainingGas = Math.max(0, gasBefore - consumedNow);
    const totalConsumed = Math.max(
      0,
      Number(economy.gas_consumed || 0) + consumedNow
    );

    const result = await processCollatzPeriods(
      conn,
      economy,
      totalConsumed
    );

    const finalBalance = Number(result.balance);

    if (!Number.isFinite(finalBalance) || finalBalance < 0) {
      throw new Error('Invalid final economy balance.');
    }

    const economyReturn = finalBalance.toFixed(2);

    await conn.execute(
      `INSERT INTO economy_snapshots (
         session_id, elapsed_seconds, amount
       )
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE amount = VALUES(amount)`,
      [economy.id, totalConsumed, finalBalance]
    );

    await conn.execute(
      `UPDATE economy_sessions
       SET status = 'settled',
           final_balance = ?,
           gas_consumed = ?,
           gas_balance = ?,
           last_gas_update = LEAST(NOW(6), expires_at),
           ended_at = NOW(6)
       WHERE id = ?
         AND status = 'active'`,
      [finalBalance, totalConsumed, remainingGas, economy.id]
    );

    if (!economy.wallet_id) {
      throw new Error('Economy session has no linked wallet.');
    }

    const [walletRows] = await conn.execute(
      `SELECT id, balance
       FROM player_wallets
       WHERE id = ?
         AND player_id = ?
         AND status = 'active'
       FOR UPDATE`,
      [economy.wallet_id, playerId]
    );

    if (!walletRows.length) {
      throw new Error('Linked economy wallet not found or inactive.');
    }

    const wallet = walletRows[0];

    const [balanceRows] = await conn.execute(
      `SELECT CAST(balance + ? AS DECIMAL(18,2)) AS balance_after
       FROM player_wallets
       WHERE id = ?`,
      [economyReturn, wallet.id]
    );

    const balanceBefore = wallet.balance;
    const balanceAfter = balanceRows[0].balance_after;

    await conn.execute(
      `INSERT INTO wallet_transactions (
         id, wallet_id, transaction_type, amount,
         balance_before, balance_after, reference_id,
         description, status
       )
       VALUES (?, ?, 'economy_return', ?, ?, ?, ?, ?, 'completed')`,
      [
        crypto.randomUUID(),
        wallet.id,
        economyReturn,
        balanceBefore,
        balanceAfter,
        sessionId,
        'Final compounded balance returned from completed game economy'
      ]
    );

    await conn.execute(
      'UPDATE player_wallets SET balance = ? WHERE id = ?',
      [balanceAfter, wallet.id]
    );

    const walletBalance = Number(balanceAfter);


    // 6. Commit the economy settlement and wallet return first.
    await conn.commit();

    // 7. Reveal the provably-fair seed only after settlement succeeds.
    let seedRevealed = false;

    try {
      if (!economy.game_session_id) {
        throw new Error('Missing linked game session ID.');
      }

      await conn.beginTransaction();

      await revealServerSeed(conn, economy.game_session_id);

      await conn.commit();
      seedRevealed = true;
    } catch (revealError) {
      await conn.rollback();

      console.error(
        'Post-settlement seed revelation failed:',
        economy.game_session_id,
        revealError
      );
    }

    return res.json({
      success: true,
      firstTime: true,
      sessionId,
      score,
      bonus,
      credits: newCredits,
      economyReturn: Number(economyReturn),
      walletBalance,
      seedRevealed
    });

  } catch (err) {

    await conn.rollback();

    console.error('Score bonus error:', err);

    return res.status(500).json({
      success: false,
      message: 'Server error'
    });

  } finally {
    conn.release();
  }
});


// =====================================================
// RECORD ACTUAL 2048 MERGE EVENTS FOR ODD/EVEN TRADING
// =====================================================

router.post('/game/merge-events', async (req, res) => {
  const playerId = req.playerId;
  const { sessionId, eventId, mergedTile } = req.body || {};

  if (!playerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required'
    });
  }

  const validEventId =
    typeof eventId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId);

  if (
    typeof sessionId !== 'string' ||
    !sessionId ||
    !validEventId ||
    !Number.isSafeInteger(mergedTile) ||
    mergedTile < 2 ||
    mergedTile > 2 ** 30 ||
    !Number.isInteger(Math.log2(mergedTile))
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid merge event'
    });
  }

  const conn = await pool.getConnection();

  try {
    await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await conn.beginTransaction();

    const [games] = await conn.execute(
      `SELECT id, trading_position, completed_at
       FROM game_sessions
       WHERE id = ? AND player_id = ?
       FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!games.length) {
      await conn.rollback();
      return res.status(404).json({
        success: false,
        message: 'Game session not found'
      });
    }

    const game = games[0];

    if (game.completed_at || !game.trading_position) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: 'Game is completed or has no trading position'
      });
    }

    const [existing] = await conn.execute(
      `SELECT merge_sequence, merged_tile, collatz_seed,
              odd_transitions, even_transitions, collatz_steps
       FROM game_merge_events
       WHERE game_session_id = ? AND event_id = ?
       LIMIT 1`,
      [sessionId, eventId]
    );

    if (existing.length) {
      const saved = existing[0];

      if (Number(saved.merged_tile) !== mergedTile) {
        await conn.rollback();
        return res.status(409).json({
          success: false,
          message: 'Event ID already belongs to a different merge'
        });
      }

      await conn.commit();

      return res.json({
        success: true,
        duplicate: true,
        position: game.trading_position,
        event: {
          mergeSequence: Number(saved.merge_sequence),
          mergedTile: Number(saved.merged_tile),
          seed: String(saved.collatz_seed),
          oddTransitions: Number(saved.odd_transitions),
          evenTransitions: Number(saved.even_transitions),
          collatzSteps: Number(saved.collatz_steps)
        }
      });
    }

    const [sequenceRows] = await conn.execute(
      `SELECT COALESCE(MAX(merge_sequence), 0) + 1 AS next_sequence
       FROM game_merge_events
       WHERE game_session_id = ?`,
      [sessionId]
    );

    const mergeSequence = Number(sequenceRows[0].next_sequence);

    const {
      calculateMergeTrajectory
    } = require('../services/game-merge-trading');

    // Every new ODD/EVEN merge uses accelerated Collatz transitions:
    // odd: n = (3n + 1) / 2
    // even: n = n / 2
    const trajectory = calculateMergeTrajectory(
      mergedTile,
      mergeSequence
    );

    // Lock the linked economy session, using the same lock as the gas worker.
    const [economyRows] = await conn.execute(
      `SELECT *
         FROM economy_sessions
        WHERE game_session_id = ?
          AND player_id = ?
          AND status = 'active'
          AND interest_mode = 'collatz'
        ORDER BY id DESC
        LIMIT 1
        FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!economyRows.length) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: 'No active Collatz economy session exists for this game'
      });
    }

    const economy = economyRows[0];

    // Find the next period that has not already been compounded.
    const [periodRows] = await conn.execute(
      `SELECT COALESCE(MAX(period_index), 0) AS latest_period
         FROM economy_rate_periods
        WHERE session_id = ?`,
      [economy.id]
    );

    const latestPeriod = Number(periodRows[0].latest_period || 0);
    const gasBalance = Number(economy.gas_balance || 0);
    let periodIndex;

    if (gasBalance > 0) {
      const [elapsedRows] = await conn.execute(
        `SELECT GREATEST(
            0,
            TIMESTAMPDIFF(
              SECOND,
              COALESCE(last_gas_update, started_at),
              LEAST(NOW(6), COALESCE(expires_at, NOW(6)))
            )
         ) AS elapsed_seconds
         FROM economy_sessions
         WHERE id = ?`,
        [economy.id]
      );

      const elapsed = Math.min(
        gasBalance,
        Math.max(0, Number(elapsedRows[0]?.elapsed_seconds || 0))
      );

      const effectiveRuntime =
        Number(economy.gas_consumed || 0) + elapsed;

      periodIndex = Math.max(
        latestPeriod + 1,
        Math.floor(effectiveRuntime / 5) + 1
      );
    } else {
      // No gas means the engine clock is paused.
      periodIndex = latestPeriod + 1;
    }

    await conn.execute(
      `INSERT INTO game_merge_events (
         game_session_id, event_id, merge_sequence,
         merged_tile, collatz_seed, odd_transitions,
         even_transitions, collatz_steps, period_index
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sessionId,
        eventId,
        mergeSequence,
        mergedTile,
        trajectory.seed,
        trajectory.oddTransitions,
        trajectory.evenTransitions,
        trajectory.collatzSteps,
        periodIndex
      ]
    );

    await conn.commit();

    return res.status(201).json({
      success: true,
      duplicate: false,
      position: game.trading_position,
      event: {
        mergeSequence,
        mergedTile,
        seed: trajectory.seed,
        oddTransitions: trajectory.oddTransitions,
        evenTransitions: trajectory.evenTransitions,
        collatzSteps: trajectory.collatzSteps,
        periodIndex
      }
    });

  } catch (err) {
    await conn.rollback();
    console.error('Merge event recording error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not record merge event'
    });

  } finally {
    conn.release();
  }
});




// Record every successful board move for gameplay-driven rate smoothing.
router.post('/game/move-events', async (req, res) => {
  let conn;

  try {
    const playerId =
      req.playerId ||
      req.user?.playerId ||
      req.user?.id ||
      req.auth?.playerId ||
      req.player?.id;

    const { sessionId, eventId, mergeCount } = req.body || {};

    if (!playerId || !sessionId || !eventId ||
        !Number.isInteger(mergeCount) || mergeCount < 0 || mergeCount > 64) {
      return res.status(400).json({
        success: false,
        message: 'Invalid move-event payload'
      });
    }

    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    if (!uuidPattern.test(sessionId) || !uuidPattern.test(eventId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid session or event ID'
      });
    }

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [games] = await conn.execute(
      `SELECT id, completed_at
         FROM game_sessions
        WHERE id = ? AND player_id = ?
        FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!games.length || games[0].completed_at) {
      await conn.rollback();
      return res.status(404).json({
        success: false,
        message: 'Active game session not found'
      });
    }

    const [duplicates] = await conn.execute(
      `SELECT event_id, merge_count, period_index
         FROM game_move_events
        WHERE game_session_id = ? AND event_id = ?`,
      [sessionId, eventId]
    );

    if (duplicates.length) {
      if (Number(duplicates[0].merge_count) !== mergeCount) {
        await conn.rollback();
        return res.status(409).json({
          success: false,
          message: 'Move event ID already used with different data'
        });
      }

      await conn.commit();
      return res.json({
        success: true,
        duplicate: true,
        periodIndex: Number(duplicates[0].period_index)
      });
    }

    const [economies] = await conn.execute(
      `SELECT id, gas_balance, gas_consumed, started_at,
              last_gas_update, expires_at
         FROM economy_sessions
        WHERE game_session_id = ?
          AND player_id = ?
          AND status = 'active'
          AND interest_mode = 'collatz'
        ORDER BY id DESC
        LIMIT 1`,
      [sessionId, playerId]
    );

    if (!economies.length) {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: 'No active Collatz economy session'
      });
    }

    const economy = economies[0];

    const [periodRows] = await conn.execute(
      `SELECT COALESCE(MAX(period_index), 0) AS latest_period
         FROM economy_rate_periods
        WHERE session_id = ?`,
      [economy.id]
    );

    const latestPeriod = Number(periodRows[0].latest_period || 0);
    const gasBalance = Number(economy.gas_balance || 0);
    let periodIndex;

    if (gasBalance > 0) {
      const [elapsedRows] = await conn.execute(
        `SELECT GREATEST(
            0,
            TIMESTAMPDIFF(
              SECOND,
              COALESCE(last_gas_update, started_at),
              LEAST(NOW(6), COALESCE(expires_at, NOW(6)))
            )
         ) AS elapsed_seconds
         FROM economy_sessions
        WHERE id = ?`,
        [economy.id]
      );

      const elapsed = Math.min(
        gasBalance,
        Math.max(0, Number(elapsedRows[0]?.elapsed_seconds || 0))
      );

      const runtime = Number(economy.gas_consumed || 0) + elapsed;
      periodIndex = Math.max(latestPeriod + 1, Math.floor(runtime / 5) + 1);
    } else {
      periodIndex = latestPeriod + 1;
    }

    const [sequenceRows] = await conn.execute(
      `SELECT COALESCE(MAX(move_sequence), 0) + 1 AS next_sequence
         FROM game_move_events
        WHERE game_session_id = ?`,
      [sessionId]
    );

    const moveSequence = Number(sequenceRows[0].next_sequence);

    await conn.execute(
      `INSERT INTO game_move_events (
         game_session_id, event_id, move_sequence,
         merge_count, period_index
       ) VALUES (?, ?, ?, ?, ?)`,
      [sessionId, eventId, moveSequence, mergeCount, periodIndex]
    );

    await conn.commit();

    return res.status(201).json({
      success: true,
      duplicate: false,
      moveSequence,
      periodIndex
    });

  } catch (err) {
    if (conn) await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        success: false,
        message: 'Duplicate move event'
      });
    }
    console.error('Move event recording error:', err);
    return res.status(500).json({
      success: false,
      message: 'Could not record move event'
    });
  } finally {
    if (conn) conn.release();
  }
});


// PROVABLY FAIR: create commitment before player selects ODD/EVEN.
router.post('/game/fairness/commit', async (req, res) => {
  let conn;

  try {
    const playerId =
      req.playerId ||
      req.user?.playerId ||
      req.user?.id ||
      req.auth?.playerId ||
      req.player?.id;

    if (!playerId) {
      return res.status(401).json({
        success: false,
        message: 'Authenticated player identity not found'
      });
    }

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const commitment = await createCommitment(conn, playerId);

    await conn.commit();

    return res.json({
      success: true,
      commitmentId: commitment.commitmentId,
      serverSeedHash: commitment.serverSeedHash,
      status: 'committed'
    });
  } catch (error) {
    if (conn) await conn.rollback();

    console.error('Fairness commitment error:', error);

    return res.status(500).json({
      success: false,
      message: 'Could not create fairness commitment'
    });
  } finally {
    if (conn) conn.release();
  }
});

module.exports = router;
