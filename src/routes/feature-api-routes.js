
const express = require('express');
const pool = require('../db');

const router = express.Router();

// ============================================================
// PLAYER HELPERS
// ============================================================

function requirePlayerId(req, res) {
    const playerId = req.playerId || req.get('X-Player-Id');

    if (
        typeof playerId !== 'string' ||
        !/^[a-f0-9-]{36}$/i.test(playerId)
    ) {
        res.status(400).json({
            success: false,
            message: 'A valid player ID is required'
        });

        return null;
    }

    return playerId;
}

async function ensurePlayer(playerId) {
    const [rows] = await pool.execute(
        'SELECT id FROM players WHERE id = ? LIMIT 1',
        [playerId]
    );

    if (!rows.length) {
        throw new Error('Player record not found');
    }
}

// ============================================================
// ECONOMY HELPERS
// ============================================================


async function getEconomyConfig() {
    const [rows] = await pool.execute(
        'SELECT * FROM economy_config WHERE id = 1 LIMIT 1'
    );

    if (!rows.length) {
        throw new Error('Economy configuration not found');
    }

    const config = rows[0];

    const values = [
        Number(config.initial_balance),
        Number(config.interest_rate),
        Number(config.compound_seconds),
        Number(config.plot_interval_seconds),
        Number(config.duration_seconds)
    ];

    if (
        values.some(value => !Number.isFinite(value)) ||
        values[0] < 0 ||
        values[1] < 0 ||
        values[2] <= 0 ||
        values[3] <= 0 ||
        values[4] <= 0
    ) {
        throw new Error('Invalid economy configuration');
    }

    return config;
}

function calculateBalance(
    base,
    rate,
    compoundSeconds,
    elapsedSeconds
) {
    return Number(base) * Math.pow(
        1 + Number(rate),
        Math.max(0, Number(elapsedSeconds)) /
            Number(compoundSeconds)
    );
}

async function getSession(sessionId, playerId) {
    const [rows] = await pool.execute(
        `SELECT *,
            UNIX_TIMESTAMP(started_at) * 1000 AS started_at_ms
         FROM economy_sessions
         WHERE id = ? AND player_id = ?
         LIMIT 1`,
        [sessionId, playerId]
    );

    return rows[0] || null;
}

async function getLatestSession(playerId) {
    const [rows] = await pool.execute(
        `SELECT *,
            UNIX_TIMESTAMP(started_at) * 1000 AS started_at_ms
         FROM economy_sessions
         WHERE player_id = ?
         ORDER BY id DESC
         LIMIT 1`,
        [playerId]
    );

    return rows[0] || null;
}

async function getElapsedSeconds(session) {
    const [rows] = await pool.execute(
        `SELECT GREATEST(
            0,
            TIMESTAMPDIFF(
                MICROSECOND,
                started_at,
                NOW(6)
            ) / 1000000
         ) AS elapsed
         FROM economy_sessions
         WHERE id = ?`,
        [session.id]
    );

    return Math.min(
        Number(session.duration_seconds),
        Number(rows[0]?.elapsed || 0)
    );
}

function sessionConfig(session) {
    return {
        initialBalance: Number(session.base_balance),
        interestRate: Number(session.interest_rate),
        compoundSeconds: Number(session.compound_seconds),
        plotIntervalSeconds: Number(session.plot_interval_seconds),
        durationSeconds: Number(session.duration_seconds)
    };
}

function sendError(res, error, label) {
    console.error(`${label}:`, error);

    return res.status(500).json({
        success: false,
        message: error.message || 'Server error'
    });
}

// ============================================================
// GET ECONOMY CONFIGURATION
// ============================================================

router.get('/economy/config', async (req, res) => {
    try {
        const config = await getEconomyConfig();

        res.json({
            success: true,
            config: {
                initialBalance: Number(config.initial_balance),
                interestRate: Number(config.interest_rate),
                compoundSeconds: Number(config.compound_seconds),
                plotIntervalSeconds: Number(config.plot_interval_seconds),
                durationSeconds: Number(config.duration_seconds)
            }
        });

    } catch (error) {
        sendError(res, error, 'Economy config error');
    }
});

// ============================================================
// START ECONOMY SESSION
// ============================================================


router.post('/economy/start', async (req, res) => {
    let connection;

    try {
        const playerId = requirePlayerId(req, res);
        if (!playerId) return;

        await ensurePlayer(playerId);

const config = await getEconomyConfig();

const requestedBalance = req.body?.initialBalance;
const requestedDuration = req.body?.durationSeconds;

const baseBalance =
    requestedBalance === undefined
        ? Number(config.initial_balance)
        : Number(requestedBalance);

const durationSeconds =
    requestedDuration === undefined
        ? Number(config.duration_seconds)
        : Number(requestedDuration);

if (
    !Number.isFinite(baseBalance) ||
    baseBalance <= 0 ||
    !Number.isInteger(durationSeconds) ||
    durationSeconds <= 0
) {
    throw new Error('INVALID_ECONOMY_START_PARAMETERS');
}
        connection = await pool.getConnection();
        await connection.beginTransaction();

        // Lock the player row to prevent simultaneous duplicate starts.
        await connection.execute(
            'SELECT id FROM players WHERE id = ? FOR UPDATE',
            [playerId]
        );

        // Look for an existing active session.
        const [activeSessions] = await connection.execute(
            `SELECT id
             FROM economy_sessions
             WHERE player_id = ?
               AND status = 'active'
             ORDER BY id DESC
             FOR UPDATE`,
            [playerId]
        );

      
        
let sessionId;
let created = false;

const forceNew = req.body?.forceNew === true;

if (activeSessions.length > 0 && !forceNew) {
    // Normal start: reuse the latest active session.
    sessionId = Number(activeSessions[0].id);

    // Cancel accidental duplicate active sessions.
    await connection.execute(
        `UPDATE economy_sessions
         SET status = 'cancelled',
             ended_at = NOW(6)
         WHERE player_id = ?
           AND status = 'active'
           AND id <> ?`,
        [playerId, sessionId]
    );

} else {
    // Fresh start: cancel all existing active sessions.
    await connection.execute(
        `UPDATE economy_sessions
         SET status = 'cancelled',
             ended_at = NOW(6)
         WHERE player_id = ?
           AND status = 'active'`,
        [playerId]
    );

    // Create the new economy session.
    const [result] = await connection.execute(
        `INSERT INTO economy_sessions (
            player_id,
            started_at,
            base_balance,
            interest_rate,
            compound_seconds,
            plot_interval_seconds,
            duration_seconds,
            status
        )
        VALUES (?, NOW(6), ?, ?, ?, ?, ?, 'active')`,
        [
            playerId,
            baseBalance,
            Number(config.interest_rate),
            Number(config.compound_seconds),
            Number(config.plot_interval_seconds),
            durationSeconds
        ]
    );

    sessionId = Number(result.insertId);
    created = true;

    // Initial snapshot.
    await connection.execute(
        `INSERT INTO economy_snapshots (
            session_id,
            elapsed_seconds,
            amount
        )
        VALUES (?, 0, ?)`,
        [sessionId, baseBalance]
    );
}


        await connection.commit();

        const session = await getSession(sessionId, playerId);

        if (!session) {
            throw new Error('Could not retrieve economy session');
        }

        const elapsedSeconds = created
            ? 0
            : await getElapsedSeconds(session);

        const balance = calculateBalance(
            session.base_balance,
            session.interest_rate,
            session.compound_seconds,
            elapsedSeconds
        );

        return res.status(created ? 201 : 200).json({
            success: true,
            message: created
                ? 'Economy session started'
                : 'Existing economy session retrieved',
            created,
            playerId,
            sessionId,
            status: session.status,
            startedAt: session.started_at,
            startedAtMs: Number(session.started_at_ms),
            elapsedSeconds,
            balance,
            amount: balance,
            baseBalance: Number(session.base_balance),
            config: sessionConfig(session)
        });

    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error('Rollback error:', rollbackError);
            }
        }

        return sendError(res, error, 'Economy start error');

    } finally {
        if (connection) {
            connection.release();
        }
    }
});

// ============================================================
// GET CURRENT ECONOMY SESSION
// This endpoint only reads. It does not create sessions.
// ============================================================

router.post('/economy/current', async (req, res) => {
    try {
        const playerId = requirePlayerId(req, res);
        if (!playerId) return;

        const session = await getLatestSession(playerId);

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'No economy session found'
            });
        }

        // Already settled.
        if (session.status === 'settled') {
            const balance = Number(session.final_balance);

            return res.json({
                success: true,
                playerId,
                sessionId: Number(session.id),
                status: 'settled',
                balance,
                amount: balance,
                finalBalance: balance
            });
        }

        // Cancelled or another non-active state.
        if (session.status !== 'active') {
            return res.status(409).json({
                success: false,
                message: 'Latest economy session is not active',
                status: session.status,
                sessionId: Number(session.id)
            });
        }

        const elapsedSeconds = await getElapsedSeconds(session);

        const balance = calculateBalance(
            session.base_balance,
            session.interest_rate,
            session.compound_seconds,
            elapsedSeconds
        );

        res.json({
            success: true,
            playerId,
            sessionId: Number(session.id),
            status: 'active',
            elapsedSeconds,
            balance,
            amount: balance,
            baseBalance: Number(session.base_balance),
            durationSeconds: Number(session.duration_seconds),
            startedAt: session.started_at,
            config: sessionConfig(session)
        });

    } catch (error) {
        sendError(res, error, 'Economy current error');
    }
});

// ============================================================
// RESUME ECONOMY SESSION
// ============================================================

router.post('/economy/resume', async (req, res) => {
    try {
        const playerId = requirePlayerId(req, res);
        if (!playerId) return;

        const sessionId = Number(req.body?.sessionId);

        if (!Number.isInteger(sessionId) || sessionId <= 0) {
            return res.status(400).json({
                success: false,
                message: 'Valid sessionId required'
            });
        }

        const session = await getSession(sessionId, playerId);

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'Session not found'
            });
        }

        const elapsedSeconds = await getElapsedSeconds(session);

        const balance = session.final_balance !== null
            ? Number(session.final_balance)
            : calculateBalance(
                session.base_balance,
                session.interest_rate,
                session.compound_seconds,
                elapsedSeconds
            );

        res.json({
            success: true,
            playerId,
            sessionId,
            status: session.status,
            startedAt: session.started_at,
            startedAtMs: Number(session.started_at_ms),
            elapsedSeconds,
            balance,
            amount: balance,
            config: sessionConfig(session)
        });

    } catch (error) {
        sendError(res, error, 'Economy resume error');
    }
});

// ============================================================
// GET SESSION DETAILS
// ============================================================

router.post('/economy/session', async (req, res) => {
    try {
        const playerId = requirePlayerId(req, res);
        if (!playerId) return;

        const sessionId = Number(req.body?.sessionId);
        const session = await getSession(sessionId, playerId);

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'Session not found'
            });
        }

        const elapsedSeconds = session.status === 'active'
            ? await getElapsedSeconds(session)
            : Number(session.duration_seconds);

        const balance = session.final_balance !== null
            ? Number(session.final_balance)
            : calculateBalance(
                session.base_balance,
                session.interest_rate,
                session.compound_seconds,
                elapsedSeconds
            );

        res.json({
            success: true,
            playerId,
            sessionId,
            status: session.status,
            elapsedSeconds,
            balance,
            amount: balance,
            finalBalance: session.final_balance === null
                ? null
                : Number(session.final_balance),
            config: sessionConfig(session)
        });

    } catch (error) {
        sendError(res, error, 'Economy session error');
    }
});

// ============================================================
// SAVE ECONOMY SNAPSHOT
// ============================================================

router.post('/economy/snapshot', async (req, res) => {
    try {
        const playerId = requirePlayerId(req, res);
        if (!playerId) return;

        const sessionId = Number(req.body?.sessionId);
        const session = await getSession(sessionId, playerId);

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'Session not found'
            });
        }

        if (session.status !== 'active') {
            return res.status(409).json({
                success: false,
                message: 'Session is not active'
            });
        }

        const elapsedSeconds = await getElapsedSeconds(session);
        const interval = Number(session.plot_interval_seconds);

        const plotTime = Math.floor(
            elapsedSeconds / interval
        ) * interval;

        const amount = calculateBalance(
            session.base_balance,
            session.interest_rate,
            session.compound_seconds,
            plotTime
        );

        await pool.execute(
            `INSERT INTO economy_snapshots (
                session_id,
                elapsed_seconds,
                amount
            )
            VALUES (?, ?, ?)
            ON DUPLICATE KEY UPDATE
                amount = VALUES(amount)`,
            [sessionId, plotTime, amount]
        );

        res.json({
            success: true,
            sessionId,
            elapsedSeconds,
            amount
        });

    } catch (error) {
        sendError(res, error, 'Snapshot error');
    }
});

// ============================================================
// GET ECONOMY SNAPSHOTS
// ============================================================

router.post('/economy/snapshots', async (req, res) => {
    try {
        const playerId = requirePlayerId(req, res);
        if (!playerId) return;

        const sessionId = Number(req.body?.sessionId);
        const session = await getSession(sessionId, playerId);

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'Session not found'
            });
        }

        const [snapshots] = await pool.execute(
            `SELECT elapsed_seconds, amount, created_at
             FROM economy_snapshots
             WHERE session_id = ?
             ORDER BY elapsed_seconds ASC`,
            [sessionId]
        );

        res.json({
            success: true,
            sessionId,
            snapshots: snapshots.map(row => ({
                elapsedSeconds: Number(row.elapsed_seconds),
                amount: Number(row.amount),
                createdAt: row.created_at
            }))
        });

    } catch (error) {
        sendError(res, error, 'Snapshots error');
    }
});

// ============================================================
// SETTLE ECONOMY SESSION
// ============================================================

router.post('/economy/settle', async (req, res) => {
    let connection;

    try {
        const playerId = requirePlayerId(req, res);
        if (!playerId) return;

        const sessionId = Number(req.body?.sessionId);

        if (!Number.isInteger(sessionId) || sessionId <= 0) {
            return res.status(400).json({
                success: false,
                message: 'Valid sessionId required'
            });
        }

        connection = await pool.getConnection();
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT *,
                TIMESTAMPDIFF(
                    MICROSECOND,
                    started_at,
                    NOW(6)
                ) / 1000000 AS elapsed
             FROM economy_sessions
             WHERE id = ? AND player_id = ?
             FOR UPDATE`,
            [sessionId, playerId]
        );

        if (!rows.length) {
            await connection.rollback();

            return res.status(404).json({
                success: false,
                message: 'Session not found'
            });
        }

        const session = rows[0];

        // Idempotent settlement.
        if (session.status === 'settled') {
            await connection.commit();

            return res.json({
                success: true,
                alreadySettled: true,
                sessionId,
                finalBalance: Number(session.final_balance)
            });
        }

        if (session.status !== 'active') {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: 'Session is not active'
            });
        }

        const elapsedSeconds = Math.min(
            Number(session.duration_seconds),
            Math.max(0, Number(session.elapsed))
        );

        const finalBalance = calculateBalance(
            session.base_balance,
            session.interest_rate,
            session.compound_seconds,
            elapsedSeconds
        );

        await connection.execute(
            `INSERT INTO economy_snapshots (
                session_id,
                elapsed_seconds,
                amount
            )
            VALUES (?, ?, ?)
            ON DUPLICATE KEY UPDATE
                amount = VALUES(amount)`,
            [sessionId, Math.floor(elapsedSeconds), finalBalance]
        );

        await connection.execute(
            `UPDATE economy_sessions
             SET status = 'settled',
                 final_balance = ?,
                 ended_at = NOW(6)
             WHERE id = ? AND player_id = ?`,
            [finalBalance, sessionId, playerId]
        );

        await connection.commit();

        res.json({
            success: true,
            playerId,
            sessionId,
            status: 'settled',
            elapsedSeconds,
            finalBalance,
            balance: finalBalance
        });

    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error('Settlement rollback error:', rollbackError);
            }
        }

        sendError(res, error, 'Settlement error');

    } finally {
        if (connection) {
            connection.release();
        }
    }
});

// ============================================================
// EXPORT ROUTER
// ============================================================

module.exports = router;
