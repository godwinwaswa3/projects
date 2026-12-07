const { createCommitment, lockCommitment, revealServerSeed } = require('../services/provably-fair');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const pool = require('../db');
const { recordNativeTokenMarketPrice } = require('../services/native-token-market');
const { processCollatzPeriods } = require('../services/collatz-engine');
const { lockDrnCollateralForGame } = require('../services/drn-house-reserve');
const {
  releaseDrnCollateralForGame,
  payDrnCollateralForGame,
  applyDrnGamePricePressure
} = require('../services/drn-house-reserve');

const router = express.Router();

// Exact integer-cent treasury reservation calculations.
const TREASURY_MAX_CENTS = 999999999999999999n;
const TREASURY_PERIOD_SECONDS = 5;

function treasuryCents(value) {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(value ?? '').trim());
  if (!match) throw new Error('Invalid treasury decimal amount');

  const fraction = match[2] || '';
  let cents = BigInt(match[1]) * 100n +
    BigInt((fraction.slice(0, 2).padEnd(2, '0')) || '0');

  // Round upward: a reservation must never understate maximum exposure.
  if (/[1-9]/.test(fraction.slice(2))) cents += 1n;

  if (cents > TREASURY_MAX_CENTS) {
    throw new Error('Treasury amount exceeds DECIMAL(18,2)');
  }
  return cents;
}

function treasuryDecimal(cents) {
  const negative = cents < 0n;
  const value = negative ? -cents : cents;
  if (value > TREASURY_MAX_CENTS) {
    throw new Error('Treasury amount exceeds DECIMAL(18,2)');
  }
  return `${negative ? '-' : ''}${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}

function treasuryMaximumPayout(balance, riskPercent, periods) {
  if (!Number.isInteger(riskPercent) || riskPercent < 1 ||
      riskPercent > 100 || !Number.isSafeInteger(periods) || periods < 0) {
    throw new Error('Invalid treasury risk or period count');
  }

  let cents = treasuryCents(balance);
  const multiplier = BigInt(100 + riskPercent);

  for (let i = 0; i < periods; i++) {
    cents = (cents * multiplier + 99n) / 100n;
    if (cents > TREASURY_MAX_CENTS) return null;
  }

  return treasuryDecimal(cents);
}

function treasuryPayoutCapCents(initialBalance) {
  const raw = process.env.DRN_MAX_GAME_PAYOUT_MULTIPLIER_BPS ?? '20000';

  if (!/^\d+$/.test(String(raw))) {
    throw new Error('Invalid DRN_MAX_GAME_PAYOUT_MULTIPLIER_BPS');
  }

  const multiplierBps = BigInt(raw);

  if (multiplierBps < 10000n || multiplierBps > 100000n) {
    throw new Error('Game payout multiplier must be between 1x and 10x');
  }

  const baseCents = treasuryCents(initialBalance);
  const capCents = (baseCents * multiplierBps + 9999n) / 10000n;

  if (capCents > TREASURY_MAX_CENTS) return null;
  return capCents;
}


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
  const value = Number(req.body?.value);
  const gameSessionId = String(req.body?.gameSessionId || '').trim();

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

  const bonus = milestoneBonuses[value];

  if (!bonus) {
    return res.json({ success: true, firstTime: false, bonus: 0 });
  }

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(gameSessionId)) {
    return res.status(400).json({
      success: false,
      message: 'A valid game session ID is required'
    });
  }

  const playerId = req.playerId;

  if (!playerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required'
    });
  }

  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    // Verify ownership and serialize claims within this game session.
    const [sessions] = await conn.execute(
      `SELECT id
       FROM game_sessions
       WHERE id = ? AND player_id = ?
       FOR UPDATE`,
      [gameSessionId, playerId]
    );

    if (!sessions.length) {
      await conn.rollback();
      return res.status(404).json({
        success: false,
        message: 'Game session not found for this player'
      });
    }

    const [existing] = await conn.execute(
      `SELECT id
       FROM milestones
       WHERE game_session_id = ? AND value = ?
       LIMIT 1
       FOR UPDATE`,
      [gameSessionId, value]
    );

    if (existing.length) {
      await conn.rollback();

      const [credits] = await pool.execute(
        'SELECT credits FROM players WHERE id = ?',
        [playerId]
      );

      return res.json({
        success: true,
        firstTime: false,
        bonus: 0,
        credits: credits.length ? Number(credits[0].credits) : 0
      });
    }

    await conn.execute(
      `INSERT INTO milestones
       (player_id, game_session_id, value)
       VALUES (?, ?, ?)`,
      [playerId, gameSessionId, value]
    );

    await conn.execute(
      `UPDATE players
       SET credits = credits + ?
       WHERE id = ?`,
      [bonus, playerId]
    );

    await conn.execute(
      `INSERT INTO credit_ledger
       (player_id, change_amount, reason, meta)
       VALUES (?, ?, 'milestone', ?)`,
      [
        playerId,
        bonus,
        JSON.stringify({ value, gameSessionId })
      ]
    );

    const [credits] = await conn.execute(
      'SELECT credits FROM players WHERE id = ?',
      [playerId]
    );

    await conn.commit();

    return res.json({
      success: true,
      firstTime: true,
      bonus,
      credits: credits.length ? Number(credits[0].credits) : 0,
      gameSessionId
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
         AND EXISTS (
           SELECT 1
           FROM house_treasury_reservations r
           WHERE r.game_session_id = g.id
             AND r.status = 'reserved'
         )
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



router.get('/game/:sessionId/outcomes', async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || '').trim()
    const playerId = req.playerId

    if (!sessionId || !playerId) {
      return res.status(400).json({
        success: false,
        message: 'A valid game session is required.'
      })
    }

    const [sessions] = await pool.execute(
      `SELECT trading_position
       FROM game_sessions
       WHERE id = ? AND player_id = ?
       LIMIT 1`,
      [sessionId, playerId]
    )

    if (!sessions.length) {
      return res.status(404).json({
        success: false,
        message: 'Game session not found.'
      })
    }

    const [rows] = await pool.execute(
      `SELECT
         period_index AS periodIndex,
         outcome,
         player_position AS playerPosition,
         rate_percent AS ratePercent,
         smoothing_factor AS smoothingFactor,
         balance_before AS balanceBefore,
         balance_after AS balanceAfter,
         (balance_after - balance_before) AS tickProfitLoss,
         SUM(balance_after - balance_before) OVER (
           ORDER BY period_index
           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
         ) AS cumulativeProfitLoss
       FROM provably_fair_periods
       WHERE game_session_id = ?
       ORDER BY period_index DESC
       LIMIT 30`,
      [sessionId]
    )

    return res.json({
      success: true,
      tradingPosition: String(sessions[0].trading_position || 'odd').toLowerCase(),
      outcomes: rows.map(row => ({
        periodIndex: Number(row.periodIndex),
        outcome: String(row.outcome || '').toLowerCase(),
        playerPosition: String(
          row.playerPosition || sessions[0].trading_position || 'odd'
        ).toLowerCase(),
        ratePercent: Number(row.ratePercent || 0),
        smoothingFactor: Number(row.smoothingFactor || 0),
        balanceBefore: Number(row.balanceBefore || 0),
        balanceAfter: Number(row.balanceAfter || 0),
        tickProfitLoss: Number(row.tickProfitLoss || 0),
        cumulativeProfitLoss: Number(row.cumulativeProfitLoss || 0)
      }))
    })
  } catch (error) {
    console.error('Game outcomes fetch failed:', error)
    return res.status(500).json({
      success: false,
      message: 'Unable to load game outcomes.'
    })
  }
})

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
         AND EXISTS (
           SELECT 1
           FROM house_treasury_reservations r
           WHERE r.game_session_id = g.id
             AND r.status = 'reserved'
         )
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

    // HOUSE TREASURY: credit the matching demo/real wallet.
    await conn.execute(
      `INSERT IGNORE INTO house_treasury_wallets
       (currency, wallet_type, balance)
       VALUES (?, ?, 0.00)`,
      [wallet.currency, wallet.wallet_type]
    );

    const [houseRows] = await conn.execute(
      `SELECT balance, reserved_balance FROM house_treasury_wallets
       WHERE currency = ? AND wallet_type = ? FOR UPDATE`,
      [wallet.currency, wallet.wallet_type]
    );

    if (!houseRows.length) {
      throw new Error('Matching house treasury wallet could not be initialized.');
    }

    const houseBefore = String(houseRows[0].balance);

    const [houseCredit] = await conn.execute(
      `UPDATE house_treasury_wallets
       SET balance = balance + CAST(? AS DECIMAL(18,2))
       WHERE currency = ? AND wallet_type = ?`,
      [initialAmount, wallet.currency, wallet.wallet_type]
    );

    if (houseCredit.affectedRows !== 1) {
      throw new Error('House treasury stake credit failed.');
    }

    const [houseAfterRows] = await conn.execute(
      `SELECT balance, reserved_balance FROM house_treasury_wallets
       WHERE currency = ? AND wallet_type = ? FOR UPDATE`,
      [wallet.currency, wallet.wallet_type]
    );

    if (!houseAfterRows.length) {
      throw new Error('House treasury balance could not be verified.');
    }

    const payoutCapCents = treasuryPayoutCapCents(baseBalance);

    if (payoutCapCents === null) {
      throw new Error('Game payout cap exceeds treasury capacity.');
    }

    // KES covers the original stake for loss/break-even settlement.
    // The full payout cap is separately secured in backed DRN.
    const kesReservedAmount = treasuryDecimal(treasuryCents(baseBalance));
    const initialReservedAmount = treasuryDecimal(payoutCapCents);
    const payoutCap = initialReservedAmount;

    const availableAfterStake =
      treasuryCents(houseAfterRows[0].balance) -
      treasuryCents(houseAfterRows[0].reserved_balance);

    if (availableAfterStake < treasuryCents(kesReservedAmount)) {
      throw new Error('Insufficient unreserved treasury liquidity for this game.');
    }

    await conn.execute(
      `INSERT INTO house_treasury_transactions (
         id, currency, wallet_type, entry_type, amount,
         balance_before, balance_after, reference_id, description
       ) VALUES (?, ?, ?, 'stake_in', ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        wallet.currency,
        wallet.wallet_type,
        initialAmount,
        houseBefore,
        String(houseAfterRows[0].balance),
        gameSessionId,
        'Player game stake received by house treasury'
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

    const [reserveResult] = await conn.execute(
      `UPDATE house_treasury_wallets
       SET reserved_balance = reserved_balance + CAST(? AS DECIMAL(18,2))
       WHERE currency = ?
         AND wallet_type = ?
         AND balance - reserved_balance >= CAST(? AS DECIMAL(18,2))`,
      [
        kesReservedAmount,
        wallet.currency,
        wallet.wallet_type,
        kesReservedAmount
      ]
    );

    if (reserveResult.affectedRows !== 1) {
      throw new Error('Could not secure the maximum game payout reservation.');
    }

    await conn.execute(
      `INSERT INTO house_treasury_reservations (
         id, game_session_id, currency, wallet_type,
         reserved_amount, payout_cap, actual_payout, status
       ) VALUES (?, ?, ?, ?, ?, ?, 0.00, 'reserved')`,
      [
        crypto.randomUUID(),
        gameSessionId,
        wallet.currency,
        wallet.wallet_type,
        kesReservedAmount,
        payoutCap
      ]
    );

    // DRN collateral is reserved in the same transaction as the KES liability.
    // This remains a no-op while DRN backing is disabled.
    await lockDrnCollateralForGame(conn, {
      gameSessionId,
      kesLiability: initialReservedAmount
    });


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
    const collatzResult = await processCollatzPeriods(
      conn,
      economy,
      totalConsumed
    );

    if (!collatzResult || collatzResult.balance === undefined) {
      throw new Error('Collatz engine did not return the updated balance.');
    }

    const [linkedWalletRows] = await conn.execute(
      `SELECT currency, wallet_type
       FROM player_wallets
       WHERE id = ? AND player_id = ? AND status = 'active'`,
      [economy.wallet_id, playerId]
    );

    if (!linkedWalletRows.length) {
      throw new Error('Linked wallet for treasury reservation was not found.');
    }

    const linkedWallet = linkedWalletRows[0];

    const [reservationRows] = await conn.execute(
      `SELECT id, reserved_amount, payout_cap, status
       FROM house_treasury_reservations
       WHERE game_session_id = ?
       FOR UPDATE`,
      [sessionId]
    );

    if (!reservationRows.length ||
        reservationRows[0].status !== 'reserved') {
      await conn.rollback();
      return res.status(409).json({
        success: false,
        message: 'Active game has no valid payout reservation and requires reconciliation.'
      });
    }

    const payoutCapCents = treasuryCents(reservationRows[0].payout_cap);
    const reservedCents = treasuryCents(reservationRows[0].reserved_amount);

    // KES reserves the original stake; the full cap is secured separately
    // by the DRN collateral reservation.
    const originalStakeCents = treasuryCents(economy.base_balance);
    if (reservedCents !== originalStakeCents ||
        reservedCents > payoutCapCents) {
      throw new Error(
        'Game KES stake reservation is inconsistent; reconciliation required.'
      );
    }

    // Additional gas does not increase the original game's payout cap
    // or release any of its secured KES/DRN collateral.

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

    const [reservationRows] = await conn.execute(
      `SELECT id, reserved_amount, payout_cap, status
       FROM house_treasury_reservations
       WHERE game_session_id = ?
       FOR UPDATE`,
      [sessionId]
    );

    if (!reservationRows.length || reservationRows[0].status !== 'reserved') {
      throw new Error(
        'Game payout reservation missing; this legacy session requires reconciliation.'
      );
    }

    const reservation = reservationRows[0];
    const payoutCapCents = treasuryCents(reservation.payout_cap);
    const rawFinalBalance = Number(result.balance);

    if (!Number.isFinite(rawFinalBalance) || rawFinalBalance < 0) {
      throw new Error('Invalid final economy balance.');
    }

    const rawFinalCents = treasuryCents(rawFinalBalance.toFixed(8));
    const finalBalanceCents = rawFinalCents < payoutCapCents
      ? rawFinalCents
      : payoutCapCents;

    const economyReturn = treasuryDecimal(finalBalanceCents);
    const finalBalance = Number(economyReturn);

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

    // Lock order: DRN reservation -> backing config -> AMM pool
    // -> player wallet -> house KES wallet.
    const [walletTypeRows] = await conn.execute(
      `SELECT wallet_type
         FROM player_wallets
        WHERE id = ? AND player_id = ? AND status = 'active'`,
      [economy.wallet_id, playerId]
    );

    if (!walletTypeRows.length) {
      throw new Error('Linked economy wallet not found or inactive.');
    }

    const settlementWalletType = walletTypeRows[0].wallet_type;

    await conn.execute(
      `SELECT id
         FROM house_drn_treasury_reservations
        WHERE game_session_id = ?
          AND wallet_type = ?
          AND status = 'reserved'
        FOR UPDATE`,
      [sessionId, settlementWalletType]
    );

    const [backingConfigRows] = await conn.execute(
      `SELECT enabled
         FROM drn_house_backing_config
        WHERE wallet_type = ?
        FOR UPDATE`,
      [settlementWalletType]
    );

    if (!backingConfigRows.length) {
      throw new Error('DRN backing configuration is missing for settlement.');
    }

    if (Number(backingConfigRows[0].enabled) === 1) {
      const [settlementPoolRows] = await conn.execute(
        `SELECT kes_reserve, drn_reserve
           FROM network_liquidity_pools
          WHERE wallet_type = ? AND quote_currency = 'KES'
          FOR UPDATE`,
        [settlementWalletType]
      );

      if (!settlementPoolRows.length) {
        throw new Error('Enabled DRN backing has no KES market pool.');
      }
    }

    const [walletRows] = await conn.execute(
      `SELECT id, balance, currency, wallet_type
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

    // HOUSE TREASURY: require the original stake entry.
    const [stakeEntries] = await conn.execute(
      `SELECT id FROM house_treasury_transactions
       WHERE currency = ?
         AND wallet_type = ?
         AND entry_type = 'stake_in'
         AND reference_id = ?
       FOR UPDATE`,
      [wallet.currency, wallet.wallet_type, sessionId]
    );

    if (!stakeEntries.length) {
      throw new Error(
        'House stake record missing; this legacy session requires reconciliation.'
      );
    }

    const [alreadySettled] = await conn.execute(
      `SELECT id FROM house_treasury_transactions
       WHERE currency = ?
         AND wallet_type = ?
         AND entry_type = 'settlement_out'
         AND reference_id = ?
       FOR UPDATE`,
      [wallet.currency, wallet.wallet_type, sessionId]
    );

    if (alreadySettled.length) {
      throw new Error('House treasury settlement already recorded.');
    }

    const [treasuryRows] = await conn.execute(
      `SELECT balance, reserved_balance FROM house_treasury_wallets
       WHERE currency = ? AND wallet_type = ? FOR UPDATE`,
      [wallet.currency, wallet.wallet_type]
    );

    if (!treasuryRows.length) {
      throw new Error('House treasury wallet not found.');
    }

    const treasuryBefore = Number(treasuryRows[0].balance);
    const payoutCents = treasuryCents(economyReturn);

    const reservedCents = treasuryCents(reservation.reserved_amount);
    const treasuryBalanceCents = treasuryCents(treasuryRows[0].balance);
    const treasuryReservedCents = treasuryCents(treasuryRows[0].reserved_balance);

    if (reservedCents > treasuryReservedCents) {
      throw new Error('House treasury reservation accounting is inconsistent.');
    }

    if (payoutCents > payoutCapCents) {
      throw new Error('Final payout exceeds this game payout cap.');
    }

    const isProfitable =
      finalBalanceCents > treasuryCents(String(economy.base_balance));

    // Losses and break-even games pay KES, limited to the original stake.
    // Profitable games pay backed DRN and can exceed the KES stake reserve.
    if (!isProfitable && payoutCents > reservedCents) {
      throw new Error('KES payout exceeds the original stake reservation.');
    }

    let drnReward = null;
    let payoutCurrency = 'KES';

    if (isProfitable) {
      // A DRN-paid win releases the KES reservation without debiting KES.
      const [kesRelease] = await conn.execute(
        `UPDATE house_treasury_wallets
            SET reserved_balance = reserved_balance - ?
          WHERE currency = ?
            AND wallet_type = ?
            AND reserved_balance >= ?`,
        [
          reservation.reserved_amount,
          wallet.currency,
          wallet.wallet_type,
          reservation.reserved_amount
        ]
      );

      if (kesRelease.affectedRows !== 1) {
        throw new Error('Could not release the KES reservation for DRN payout.');
      }

      const [reservationReleased] = await conn.execute(
        `UPDATE house_treasury_reservations
            SET status = 'released',
                actual_payout = 0
          WHERE id = ?
            AND status = 'reserved'`,
        [reservation.id]
      );

      if (reservationReleased.affectedRows !== 1) {
        throw new Error('Could not release the KES payout reservation.');
      }

      // Zero-value marker preserves the existing duplicate-settlement guard.
      await conn.execute(
        `INSERT INTO house_treasury_transactions (
           id, currency, wallet_type, entry_type, amount,
           balance_before, balance_after, reference_id, description
         ) VALUES (?, ?, ?, 'settlement_out', 0, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          wallet.currency,
          wallet.wallet_type,
          String(treasuryRows[0].balance),
          String(treasuryRows[0].balance),
          sessionId,
          'KES payout was zero; profitable game reward settled in backed DRN'
        ]
      );

      payoutCurrency = 'DRN';
    } else {
      // Losses and break-even sessions retain the original KES settlement.
      if (payoutCents > treasuryBalanceCents) {
        throw new Error('House treasury cannot cover this reserved payout.');
      }

      const [treasuryDebit] = await conn.execute(
        `UPDATE house_treasury_wallets
         SET balance = balance - CAST(? AS DECIMAL(18,2)),
             reserved_balance = reserved_balance - CAST(? AS DECIMAL(18,2))
         WHERE currency = ?
           AND wallet_type = ?
           AND balance >= CAST(? AS DECIMAL(18,2))
           AND reserved_balance >= CAST(? AS DECIMAL(18,2))`,
        [
          economyReturn,
          reservation.reserved_amount,
          wallet.currency,
          wallet.wallet_type,
          economyReturn,
          reservation.reserved_amount
        ]
      );

      if (treasuryDebit.affectedRows !== 1) {
        throw new Error('House treasury debit failed.');
      }

      const [treasuryAfterRows] = await conn.execute(
        `SELECT balance FROM house_treasury_wallets
         WHERE currency = ? AND wallet_type = ?`,
        [wallet.currency, wallet.wallet_type]
      );

      const [reservationSettled] = await conn.execute(
        `UPDATE house_treasury_reservations
         SET status = 'settled', actual_payout = ?
         WHERE id = ? AND status = 'reserved'`,
        [economyReturn, reservation.id]
      );

      if (reservationSettled.affectedRows !== 1) {
        throw new Error('Could not mark treasury reservation as settled.');
      }

      await conn.execute(
        `INSERT INTO house_treasury_transactions (
           id, currency, wallet_type, entry_type, amount,
           balance_before, balance_after, reference_id, description
         ) VALUES (?, ?, ?, 'settlement_out', ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          wallet.currency,
          wallet.wallet_type,
          economyReturn,
          treasuryBefore.toFixed(2),
          String(treasuryAfterRows[0].balance),
          sessionId,
          'Final compounded balance paid from house treasury to player'
        ]
      );
    }


    // Carry unsold DRN and its remaining cost basis back to player inventory.
    // No AMM trade occurs during settlement.
    const [marketPositions] = await conn.execute(
      `SELECT id, wallet_type, drn_balance,
              drn_cost_basis_remaining, status, inventory_loaded
         FROM game_market_positions
        WHERE game_session_id = ? AND player_id = ?
        FOR UPDATE`,
      [sessionId, playerId]
    );

    if (marketPositions.length && marketPositions[0].status === 'active') {
      const position = marketPositions[0];

      if (Number(position.inventory_loaded) !== 1) {
        throw new Error('Cannot settle a game whose DRN inventory was not loaded');
      }

      await conn.execute(
        `INSERT IGNORE INTO player_drn_inventory
           (player_id, wallet_type, currency)
         VALUES (?, ?, 'KES')`,
        [playerId, position.wallet_type]
      );

      const [inventoryRows] = await conn.execute(
        `SELECT id, active_game_session_id
           FROM player_drn_inventory
          WHERE player_id = ? AND wallet_type = ? AND currency = 'KES'
          FOR UPDATE`,
        [playerId, position.wallet_type]
      );

      if (!inventoryRows.length ||
          inventoryRows[0].active_game_session_id !== sessionId) {
        throw new Error('Persistent DRN inventory reservation mismatch');
      }

      const [carried] = await conn.execute(
        `UPDATE player_drn_inventory
            SET drn_balance = drn_balance + ?,
                cost_basis_remaining =
                  cost_basis_remaining + ?,
                active_game_session_id = NULL
          WHERE id = ? AND active_game_session_id = ?`,
        [
          position.drn_balance,
          position.drn_cost_basis_remaining,
          inventoryRows[0].id,
          sessionId
        ]
      );

      if (carried.affectedRows !== 1) {
        throw new Error('Could not carry DRN inventory forward');
      }

      // Preserve the session's closing DRN balance and cost basis for history.
      const [closed] = await conn.execute(
        `UPDATE game_market_positions
            SET status = 'settled'
          WHERE id = ? AND status = 'active'`,
        [position.id]
      );

      if (closed.affectedRows !== 1) {
        throw new Error('Could not close game market position');
      }
    }

    if (isProfitable) {
      // Existing session DRN has now been carried into persistent inventory.
      // Pay the full final KES value from the reserved house DRN collateral.
      drnReward = await payDrnCollateralForGame(conn, {
        gameSessionId: sessionId,
        playerId,
        walletType: wallet.wallet_type,
        kesValue: economyReturn
      });

      await applyDrnGamePricePressure(conn, {
        gameSessionId: sessionId,
        walletType: wallet.wallet_type,
        outcome: 'win',
        rewardDrn: drnReward.drnAmount
      });
    } else {
      await releaseDrnCollateralForGame(conn, {
        gameSessionId: sessionId,
        actualKesPayout: economyReturn,
        finalStatus: 'settled'
      });

      const realizedLossCents =
        treasuryCents(String(economy.base_balance)) - payoutCents;

      if (realizedLossCents > 0n) {
        await applyDrnGamePricePressure(conn, {
          gameSessionId: sessionId,
          walletType: wallet.wallet_type,
          outcome: 'loss',
          realizedLossKes: treasuryDecimal(realizedLossCents)
        });
      }
    }

    let walletBalance = Number(wallet.balance);

    if (!isProfitable) {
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

      walletBalance = Number(balanceAfter);
    }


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
      payoutCurrency,
      kesPayout: isProfitable ? 0 : Number(economyReturn),
      drnPayout: drnReward ? Number(drnReward.drnAmount) : 0,
      exchangeRate: drnReward ? Number(drnReward.kesPerDrn) : null,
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
  let transactionStarted = false;

  const units = (value, decimals) => {
    const text = String(value ?? '0').trim();
    const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
    if (!match) throw new Error('Invalid decimal value');
    return BigInt(match[1]) * (10n ** BigInt(decimals)) +
      BigInt(((match[2] || '').slice(0, decimals)).padEnd(decimals, '0') || '0');
  };

  const fmt = (value, decimals) => {
    const negative = value < 0n;
    const n = negative ? -value : value;
    const scale = 10n ** BigInt(decimals);
    return `${negative ? '-' : ''}${n / scale}.${String(n % scale).padStart(decimals, '0')}`;
  };

  const minBig = (...values) => values.reduce((a, b) => a < b ? a : b);
  const price = (kes, drn) => drn > 0n
    ? ((Number(kes) / 100) / (Number(drn) / 1e8)).toFixed(12)
    : null;

  try {
    const playerId =
      req.playerId ||
      req.user?.playerId ||
      req.user?.id ||
      req.auth?.playerId ||
      req.player?.id;

    const { sessionId, eventId, mergeCount, mergedTiles = [] } = req.body || {};

    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    if (!playerId || !uuidPattern.test(String(sessionId || '')) ||
        !uuidPattern.test(String(eventId || '')) ||
        !Number.isInteger(mergeCount) || mergeCount < 0 || mergeCount > 64 ||
        !Array.isArray(mergedTiles) || mergedTiles.length !== mergeCount ||
        mergedTiles.some(v => !Number.isSafeInteger(v) || v < 2)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid move-event payload'
      });
    }

    const mergeValue = mergedTiles.reduce((sum, value) => sum + value, 0);
    if (!Number.isSafeInteger(mergeValue)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid merged tile total'
      });
    }

    conn = await pool.getConnection();

    // Avoid stale REPEATABLE READ snapshots when the Collatz worker
    // concurrently updates this economy session.
    await conn.query(
      'SET TRANSACTION ISOLATION LEVEL READ COMMITTED'
    );
    await conn.beginTransaction();
    transactionStarted = true;

    const [games] = await conn.execute(
      `SELECT id, completed_at
         FROM game_sessions
        WHERE id = ? AND player_id = ?
        FOR UPDATE`,
      [sessionId, playerId]
    );

    if (!games.length || games[0].completed_at) {
      await conn.rollback();
      transactionStarted = false;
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
        transactionStarted = false;
        return res.status(409).json({
          success: false,
          message: 'Move event ID already used with different data'
        });
      }

      await conn.commit();
      transactionStarted = false;
      return res.json({
        success: true,
        duplicate: true,
        periodIndex: Number(duplicates[0].period_index)
      });
    }

    // Lock the active Collatz session directly. READ COMMITTED ensures
    // this locking read sees the latest committed worker update.
    const [economies] = await conn.execute(
      `SELECT id, gas_balance, gas_consumed, started_at,
              last_gas_update, expires_at, current_balance, base_balance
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

    if (!economies.length) {
      await conn.rollback();
      transactionStarted = false;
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

    // Position and reservation are scoped to the same game and environment.
    const [reservations] = await conn.execute(
      `SELECT currency, wallet_type, payout_cap, status
         FROM house_treasury_reservations
        WHERE game_session_id = ?
        FOR UPDATE`,
      [sessionId]
    );

    let tradeSide = 'none';
    let kesAmount = 0n;
    let drnAmount = 0n;
    let priceBefore = null;
    let priceAfter = null;

    if (reservations.length && reservations[0].status === 'reserved' &&
        reservations[0].currency === 'KES') {
      const reservation = reservations[0];
      const walletType = reservation.wallet_type;

      await conn.execute(
        `INSERT IGNORE INTO game_market_positions
           (game_session_id, player_id, wallet_type, currency)
         VALUES (?, ?, ?, 'KES')`,
        [sessionId, playerId, walletType]
      );

      const [positions] = await conn.execute(
        `SELECT *
           FROM game_market_positions
          WHERE game_session_id = ? AND player_id = ?
          FOR UPDATE`,
        [sessionId, playerId]
      );

      let position = positions[0];
      if (!position) {
        throw new Error('Game market position was not created');
      }

      // Load persistent player DRN exactly once into this game session.
      if (Number(position.inventory_loaded) !== 1) {
        await conn.execute(
          `INSERT IGNORE INTO player_drn_inventory
             (player_id, wallet_type, currency)
           VALUES (?, ?, 'KES')`,
          [playerId, walletType]
        );

        const [inventoryRows] = await conn.execute(
          `SELECT id, drn_balance, cost_basis_remaining,
                  active_game_session_id
             FROM player_drn_inventory
            WHERE player_id = ? AND wallet_type = ? AND currency = 'KES'
            FOR UPDATE`,
          [playerId, walletType]
        );

        if (!inventoryRows.length) {
          throw new Error('Persistent DRN inventory could not be loaded');
        }

        const inventory = inventoryRows[0];
        if (inventory.active_game_session_id &&
            inventory.active_game_session_id !== sessionId) {
          throw new Error('DRN inventory is already reserved by another game');
        }

        const [claimed] = await conn.execute(
          `UPDATE player_drn_inventory
              SET active_game_session_id = ?
            WHERE id = ?
              AND (active_game_session_id IS NULL
                   OR active_game_session_id = ?)`,
          [sessionId, inventory.id, sessionId]
        );

        if (claimed.affectedRows !== 1) {
          throw new Error('Could not reserve persistent DRN inventory');
        }

        const [loaded] = await conn.execute(
          `UPDATE game_market_positions
              SET drn_balance = drn_balance + ?,
                  drn_cost_basis_remaining =
                    drn_cost_basis_remaining + ?,
                  drn_opening_balance = ?,
                  drn_opening_cost_basis = ?,
                  inventory_loaded = 1
            WHERE id = ? AND inventory_loaded = 0`,
          [
            inventory.drn_balance,
            inventory.cost_basis_remaining,
            inventory.drn_balance,
            inventory.cost_basis_remaining,
            position.id
          ]
        );

        if (loaded.affectedRows !== 1) {
          throw new Error('Could not load DRN into game position');
        }

        const [debitInventory] = await conn.execute(
          `UPDATE player_drn_inventory
              SET drn_balance = 0,
                  cost_basis_remaining = 0
            WHERE id = ? AND active_game_session_id = ?`,
          [inventory.id, sessionId]
        );

        if (debitInventory.affectedRows !== 1) {
          throw new Error('Could not transfer DRN inventory to game session');
        }

        const [refreshed] = await conn.execute(
          `SELECT *
             FROM game_market_positions
            WHERE id = ?
            FOR UPDATE`,
          [position.id]
        );
        position = refreshed[0];
      }

      const [treasuries] = await conn.execute(
        `SELECT balance, reserved_balance
           FROM house_treasury_wallets
          WHERE currency = 'KES' AND wallet_type = ?
          FOR UPDATE`,
        [walletType]
      );

      const [pools] = await conn.execute(
        `SELECT kes_reserve, drn_reserve
           FROM network_liquidity_pools
          WHERE wallet_type = ? AND quote_currency = 'KES'
          FOR UPDATE`,
        [walletType]
      );

      if (treasuries.length && pools.length) {
        const treasury = treasuries[0];
        const poolRow = pools[0];

        const kesBefore = units(poolRow.kes_reserve, 2);
        const drnBefore = units(poolRow.drn_reserve, 8);
        const treasuryBefore = units(treasury.balance, 2);
        const reservedTreasury = units(treasury.reserved_balance, 2);
        const treasuryAvailable = treasuryBefore > reservedTreasury
          ? treasuryBefore - reservedTreasury : 0n;

        priceBefore = price(kesBefore, drnBefore);

        // Use the original committed game investment as the total
        // market budget ceiling. Never debit the player's wallet again.
        const investmentBudget = units(economy.base_balance, 2);
        const alreadySpent = units(position.kes_spent, 2);
        const remainingInvestment = investmentBudget > alreadySpent
          ? investmentBudget - alreadySpent : 0n;
        const positionInventory = units(position.drn_balance, 8);

        const feeDenominator = 10000n;
        const feeMultiplier = 9970n;

        if ((mergeValue > 0 || positionInventory === 0n) &&
            kesBefore > 0n && drnBefore > 0n) {
          // Bootstrap the first move with 1% of committed investment,
          // with a KES 1 minimum. Later merges scale buys by merge value.
          // Dynamic buy percentage: merge count and average tile value.
          const averageMergeValue = mergeCount > 0
            ? mergeValue / mergeCount
            : 0;

          const buyPercent = mergeCount > 0
            ? Math.min(20, 1 + 2 * mergeCount +
                Math.max(0, Math.log2(Math.max(2, averageMergeValue) / 2)))
            : Math.min(5, 1 + Math.max(0, moveSequence - 1) * 0.5);

          const buyBps = BigInt(Math.round(buyPercent * 100));
          let requestedKes = remainingInvestment * buyBps / 10000n;

          if (remainingInvestment > 0n && requestedKes < 1n) {
            requestedKes = 1n;
          }

          // Treasury-first buy authorization:
          // never use reserved payout collateral or exceed this game's budget.
          const buyKes = minBig(
            requestedKes, remainingInvestment, treasuryAvailable
          );

          if (
            buyKes > 0n &&
            treasuryBefore - buyKes >= reservedTreasury
          ) {
            const netKes = buyKes * feeMultiplier / feeDenominator;
            const boughtDrn = drnBefore * netKes / (kesBefore + netKes);

            if (boughtDrn > 0n && boughtDrn < drnBefore) {
              const kesAfter = kesBefore + buyKes;
              const drnAfter = drnBefore - boughtDrn;
              const treasuryAfter = treasuryBefore - buyKes;

              const [debit] = await conn.execute(
                `UPDATE house_treasury_wallets
                    SET balance = ?
                  WHERE currency = 'KES'
                    AND wallet_type = ?
                    AND balance - reserved_balance >= ?`,
                [fmt(treasuryAfter, 2), walletType, fmt(buyKes, 2)]
              );

              if (debit.affectedRows !== 1) {
                throw new Error('Unreserved treasury liquidity changed during market funding');
              }

              await conn.execute(
                `UPDATE network_liquidity_pools
                    SET kes_reserve = ?, drn_reserve = ?
                  WHERE wallet_type = ? AND quote_currency = 'KES'`,
                [fmt(kesAfter, 2), fmt(drnAfter, 8), walletType]
              );

              await conn.execute(
                `INSERT INTO game_market_treasury_ledger
                   (game_session_id, event_id, wallet_type, entry_type,
                    amount, balance_before, balance_after)
                 VALUES (?, ?, ?, 'market_funding', ?, ?, ?)`,
                [sessionId, eventId, walletType, fmt(buyKes, 2),
                 fmt(treasuryBefore, 2), fmt(treasuryAfter, 2)]
              );

              await conn.execute(
                `UPDATE game_market_positions
                    SET kes_budget = GREATEST(kes_budget, ?),
                        kes_spent = kes_spent + ?,
                        drn_balance = drn_balance + ?,
                        drn_bought = drn_bought + ?,
                        drn_cost_basis_remaining =
                          drn_cost_basis_remaining + ?
                  WHERE game_session_id = ?`,
                [fmt(investmentBudget, 2), fmt(buyKes, 2),
                 fmt(boughtDrn, 8), fmt(boughtDrn, 8),
                 fmt(buyKes, 2), sessionId]
              );

              tradeSide = 'buy';
              kesAmount = buyKes;
              drnAmount = boughtDrn;

              await recordNativeTokenMarketPrice(conn, walletType, 'game_move_buy', eventId);
              priceAfter = price(kesAfter, drnAfter);
            }
          }
        } else if (drnBefore > 0n && kesBefore > 0n) {
          // A non-merge move trims 1% of this session's own DRN inventory.
          const inventory = positionInventory;

          // Count consecutive non-merge moves, including this move.
          const [recentMoves] = await conn.execute(
            `SELECT merge_count
               FROM game_market_events
              WHERE game_session_id = ?
                AND move_sequence < ?
              ORDER BY move_sequence DESC
              LIMIT 10`,
            [sessionId, moveSequence]
          );

          let nonMergeStreak = 1;
          for (const previousMove of recentMoves) {
            if (Number(previousMove.merge_count) === 0) {
              nonMergeStreak++;
            } else {
              break;
            }
          }

          // Dynamic sell pressure: 1% initially, +1.5 points per
          // consecutive non-merge, capped at 15%.
          const sellPercent = Math.min(15, 1 + (nonMergeStreak - 1) * 1.5);
          const sellBps = BigInt(Math.round(sellPercent * 100));
          const percentageSell = inventory * sellBps / 10000n;

          // Smallest gross DRN sale that can return at least KES 0.01.
          let minimumSellForCent = 0n;
          if (kesBefore > 1n) {
            const minimumNetDrn =
              (drnBefore + kesBefore - 2n) / (kesBefore - 1n);
            minimumSellForCent =
              (minimumNetDrn * feeDenominator + feeMultiplier - 1n) /
              feeMultiplier;
          }

          let sellDrn = percentageSell > minimumSellForCent
            ? percentageSell
            : minimumSellForCent;

          if (sellDrn > inventory) sellDrn = inventory;

          if (sellDrn > 0n && sellDrn < drnBefore) {
            const netDrn = sellDrn * feeMultiplier / feeDenominator;
            const receivedKes = kesBefore * netDrn / (drnBefore + netDrn);

            if (receivedKes > 0n && receivedKes < kesBefore) {
              const kesAfter = kesBefore - receivedKes;
              const drnAfter = drnBefore + sellDrn;
              const treasuryAfter = treasuryBefore + receivedKes;

              await conn.execute(
                `UPDATE network_liquidity_pools
                    SET kes_reserve = ?, drn_reserve = ?
                  WHERE wallet_type = ? AND quote_currency = 'KES'`,
                [fmt(kesAfter, 2), fmt(drnAfter, 8), walletType]
              );

              await conn.execute(
                `UPDATE house_treasury_wallets
                    SET balance = ?
                  WHERE currency = 'KES' AND wallet_type = ?`,
                [fmt(treasuryAfter, 2), walletType]
              );

              await conn.execute(
                `INSERT INTO game_market_treasury_ledger
                   (game_session_id, event_id, wallet_type, entry_type,
                    amount, balance_before, balance_after)
                 VALUES (?, ?, ?, 'market_return', ?, ?, ?)`,
                [sessionId, eventId, walletType, fmt(receivedKes, 2),
                 fmt(treasuryBefore, 2), fmt(treasuryAfter, 2)]
              );

              await conn.execute(
                `UPDATE game_market_positions
                    SET drn_balance = drn_balance - ?,
                        drn_sold = drn_sold + ?,
                        kes_returned = kes_returned + ?,
                        drn_cost_basis_remaining =
                          GREATEST(0, drn_cost_basis_remaining - ?),
                        realized_pnl = realized_pnl + ?
                  WHERE game_session_id = ?
                    AND drn_balance >= ?`,
                [
                  fmt(sellDrn, 8),
                  fmt(sellDrn, 8),
                  fmt(receivedKes, 2),
                  fmt(
                    units(position.drn_cost_basis_remaining, 2) * sellDrn /
                    (positionInventory || 1n),
                    2
                  ),
                  fmt(
                    receivedKes -
                    (
                      units(position.drn_cost_basis_remaining, 2) * sellDrn /
                      (positionInventory || 1n)
                    ),
                    2
                  ),
                  sessionId,
                  fmt(sellDrn, 8)
                ]
              );

              tradeSide = 'sell';
              kesAmount = receivedKes;
              drnAmount = sellDrn;

              await recordNativeTokenMarketPrice(conn, walletType, 'game_move_sell', eventId);
              priceAfter = price(kesAfter, drnAfter);
            }
          }
        }
      }
    }

    await conn.execute(
      `INSERT INTO game_market_events
         (game_session_id, event_id, move_sequence, merge_count,
          merge_value, efficiency_score, trade_side, kes_amount,
          drn_amount, price_before, price_after)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sessionId, eventId, moveSequence, mergeCount, mergeValue,
        mergeCount > 0 ? (mergeValue / mergeCount).toFixed(6) : '0.000000',
        tradeSide, fmt(kesAmount, 2), fmt(drnAmount, 8),
        priceBefore, priceAfter
      ]
    );

    await conn.commit();
    transactionStarted = false;

    return res.status(201).json({
      success: true,
      duplicate: false,
      moveSequence,
      periodIndex,
      market: {
        trade_side: tradeSide,
        merge_value: mergeValue,
        kes_amount: fmt(kesAmount, 2),
        drn_amount: fmt(drnAmount, 8),
        price_before: priceBefore,
        price_after: priceAfter
      }
    });
  } catch (err) {
    if (conn && transactionStarted) {
      await conn.rollback();
      transactionStarted = false;
    }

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
