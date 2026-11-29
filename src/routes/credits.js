const http = require('http');
const express = require('express');
const rateLimit = require('express-rate-limit');
const pool = require('../db');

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

        // 8. Cancel previous active economy session.
        // Commit this before calling the proxy so the
        // economy endpoint can lock the player safely.

        await conn.execute(
            `UPDATE economy_sessions
             SET status = 'cancelled',
                 ended_at = NOW(6)
             WHERE player_id = ?
               AND status = 'active'`,
            [playerId]
        );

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
// POST /api/credits/score-bonus
// =====================================================

router.post('/score-bonus', async (req, res) => {
  const score = Math.max(
    0,
    Number(req.body.score) || 0
  );

  const rate = 300;
  const maxCredits = 25;

  const bonus = Math.min(
    maxCredits,
    Math.floor(score / rate)
  );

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

    const [creditsBefore] = await conn.execute(
      `SELECT credits
       FROM players
       WHERE id = ?
       FOR UPDATE`,
      [playerId]
    );

    if (!creditsBefore.length) {
      await conn.rollback();

      return res.status(400).json({
        success: false,
        message: 'Player not found'
      });
    }

    if (bonus > 0) {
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
          'score-bonus',
          JSON.stringify({ score })
        ]
      );
    }

    await conn.commit();

    const [credits] = await pool.execute(
      `SELECT credits
       FROM players
       WHERE id = ?`,
      [playerId]
    );

    return res.json({
      success: true,
      bonus,
      credits: Number(credits[0].credits)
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

module.exports = router;
