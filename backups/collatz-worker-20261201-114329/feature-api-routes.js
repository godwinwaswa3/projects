
const express = require('express');
const pool = require('../db');

const router = express.Router();
const { processCollatzPeriods, PERIOD_SECONDS } = require('../services/collatz-engine');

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
// ECONOMY CONFIGURATION
// Duration is deliberately NOT read from economy_config.
// Each session receives durationSeconds from the redeemed code.
// ============================================================

async function getEconomyConfig() {
    const [rows] = await pool.execute(
        `SELECT
            initial_balance,
            interest_rate,
            compound_seconds,
            plot_interval_seconds
         FROM economy_config
         WHERE id = 1
         LIMIT 1`
    );

    if (!rows.length) {
        throw new Error('Economy configuration not found');
    }

    const config = rows[0];

    const initialBalance = Number(config.initial_balance);
    const interestRate = Number(config.interest_rate);
    const compoundSeconds = Number(config.compound_seconds);
    const plotIntervalSeconds = Number(config.plot_interval_seconds);

    if (
        !Number.isFinite(initialBalance) ||
        initialBalance < 0 ||
        !Number.isFinite(interestRate) ||
        interestRate < 0 ||
        !Number.isInteger(compoundSeconds) ||
        compoundSeconds <= 0 ||
        !Number.isInteger(plotIntervalSeconds) ||
        plotIntervalSeconds <= 0
    ) {
        throw new Error('Invalid economy configuration');
    }

    return {
        initial_balance: initialBalance,
        interest_rate: interestRate,
        compound_seconds: compoundSeconds,
        plot_interval_seconds: plotIntervalSeconds
    };
}

// ============================================================
// BALANCE CALCULATION
// ============================================================

function calculateBalance(
    baseBalance,
    interestRate,
    compoundSeconds,
    elapsedSeconds
) {
    const base = Number(baseBalance);
    const rate = Number(interestRate);
    const interval = Number(compoundSeconds);
    const elapsed = Math.max(0, Number(elapsedSeconds) || 0);

    if (
        !Number.isFinite(base) ||
        !Number.isFinite(rate) ||
        !Number.isFinite(interval) ||
        interval <= 0
    ) {
        throw new Error('Invalid balance calculation parameters');
    }

    return base * Math.pow(
        1 + rate,
        elapsed / interval
    );
}

// ============================================================
// SESSION QUERIES
// ============================================================

async function getSession(sessionId, playerId) {
    const [rows] = await pool.execute(
        `SELECT
            *,
            game_session_id AS gameSessionId,
            UNIX_TIMESTAMP(started_at) * 1000 AS started_at_ms,
            UNIX_TIMESTAMP(expires_at) * 1000 AS expires_at_ms
         FROM economy_sessions
         WHERE id = ?
           AND player_id = ?
         LIMIT 1`,
        [sessionId, playerId]
    );

    return rows[0] || null;
}

async function getLatestSession(playerId) {
    const [rows] = await pool.execute(
        `SELECT
            *,
            UNIX_TIMESTAMP(started_at) * 1000 AS started_at_ms,
            UNIX_TIMESTAMP(expires_at) * 1000 AS expires_at_ms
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
                LEAST(NOW(6), expires_at)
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

function sessionTimes(session) {
    const startedAtMs = Number(session.started_at_ms);
    const expiresAtMs = Number(session.expires_at_ms);

    return {
        startedAt: session.started_at,
        startedAtMs,
        expiresAt: session.expires_at,
        expiresAtMs,
        roundEndTimeMs: expiresAtMs
    };
}

// ============================================================
// EXPIRY / AUTOMATIC SETTLEMENT
// ============================================================

async function finalizeExpiredSession(connection, session) {
    if (session.status !== 'active') {
        return false;
    }

    // Never automatically settle game-linked sessions.
    // They must remain eligible for score-earned gas.
    // Non-game sessions with unspent gas must also remain unsettled
    // until their gas is transferred to a newer session.
    if (
        session.game_session_id ||
        Number(session.gas_balance || 0) > 0
    ) {
        return false;
    }

    const durationSeconds = Number(session.duration_seconds);

    const finalBalance = calculateBalance(
        session.base_balance,
        session.interest_rate,
        session.compound_seconds,
        durationSeconds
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
        [session.id, durationSeconds, finalBalance]
    );

    const [updateResult] = await connection.execute(
        `UPDATE economy_sessions
 SET status = 'settled',
     final_balance = ?,
     gas_consumed = COALESCE(gas_consumed, 0) +
         LEAST(
             GREATEST(COALESCE(gas_balance, 0), 0),
             GREATEST(
                 0,
                 TIMESTAMPDIFF(
                     SECOND,
                     COALESCE(last_gas_update, started_at),
                     LEAST(NOW(6), expires_at)
                 )
             )
         ),
     gas_balance = GREATEST(
         0,
         COALESCE(gas_balance, 0) -
         LEAST(
             GREATEST(COALESCE(gas_balance, 0), 0),
             GREATEST(
                 0,
                 TIMESTAMPDIFF(
                     SECOND,
                     COALESCE(last_gas_update, started_at),
                     LEAST(NOW(6), expires_at)
                 )
             )
         )
     ),
     last_gas_update = LEAST(NOW(6), expires_at),
     ended_at = expires_at
 WHERE id = ?
   AND status = 'active'
   AND expires_at <= NOW(6)`,
        [finalBalance, session.id]
    );

    return updateResult.affectedRows > 0;
}

async function finalizeExpiredSessionsForPlayer(
    connection,
    playerId
) {
    const [sessions] = await connection.execute(
        `SELECT *
         FROM economy_sessions
         WHERE player_id = ?
           AND status = 'active'
           AND expires_at <= NOW(6)
           AND game_session_id IS NULL
           AND COALESCE(gas_balance, 0) <= 0
         ORDER BY id ASC
         FOR UPDATE`,
        [playerId]
    );

    for (const session of sessions) {
        await finalizeExpiredSession(connection, session);
    }
}

async function finalizeSessionIfExpired(sessionId, playerId) {
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT *,
                (expires_at <= NOW(6)) AS is_expired
             FROM economy_sessions
             WHERE id = ?
               AND player_id = ?
             LIMIT 1
             FOR UPDATE`,
            [sessionId, playerId]
        );

        if (!rows.length) {
            await connection.commit();
            return null;
        }

        const session = rows[0];

        if (
            session.status === 'active' &&
            Number(session.is_expired) === 1
        ) {
            await finalizeExpiredSession(connection, session);
        }

        await connection.commit();

        return await getSession(sessionId, playerId);

    } catch (error) {
        await connection.rollback();
        throw error;

    } finally {
        connection.release();
    }
}

// ============================================================
// RESPONSE HELPERS
// ============================================================

function sendError(res, error, label) {
    console.error(`${label}:`, error);

    return res.status(500).json({
        success: false,
        message: error.message || 'Server error'
    });
}

function sessionBalance(session, elapsedSeconds) {
    if (session.final_balance !== null) {
        return Number(session.final_balance);
    }

    return calculateBalance(
        session.base_balance,
        session.interest_rate,
        session.compound_seconds,
        elapsedSeconds
    );
}


// ============================================================
// COLLatz BALANCE RESOLVER
// ============================================================

async function resolveEconomyBalance(session, elapsedSeconds) {
    if (session.interest_mode !== 'collatz') {
        return sessionBalance(session, elapsedSeconds);
    }

    if (session.final_balance !== null) {
        return Number(session.final_balance);
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT *
               FROM economy_sessions
              WHERE id = ?
              FOR UPDATE`,
            [session.id]
        );

        if (!rows.length) {
            throw new Error('Economy session not found');
        }

        const lockedSession = rows[0];

        const result = await processCollatzPeriods(
            connection,
            lockedSession,
            elapsedSeconds
        );

        await connection.commit();
        return result.balance;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

// ============================================================
// GET ECONOMY CONFIGURATION
// ============================================================

router.get('/economy/config', async (req, res) => {
    try {
        const config = await getEconomyConfig();

        return res.json({
            success: true,
            config: {
                initialBalance: config.initial_balance,
                interestRate: config.interest_rate,
                compoundSeconds: config.compound_seconds,
                plotIntervalSeconds: config.plot_interval_seconds
            }
        });

    } catch (error) {
        return sendError(res, error, 'Economy config error');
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

        // Balance comes from the request or financial config.
        const rawBalance =
            req.body?.initialBalance ?? config.initial_balance;

        const baseBalance = Number(rawBalance);

        if (
            !Number.isFinite(baseBalance) ||
            baseBalance < 0
        ) {
            return res.status(400).json({
                success: false,
                message: 'Invalid initial balance',
                received: rawBalance
            });
        }

        // Duration MUST come from the redeemed code.
        // Never fall back to economy_config.duration_seconds.
        const durationSeconds = Number(req.body?.durationSeconds);

        if (
            !Number.isInteger(durationSeconds) ||
            durationSeconds <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: 'A valid durationSeconds value from the redeemed code is required'
            });
        }

        connection = await pool.getConnection();
        await connection.beginTransaction();

        // Serialize session creation for this player.
        await connection.execute(
            `SELECT id
             FROM players
             WHERE id = ?
             FOR UPDATE`,
            [playerId]
        );

        // Settle expired sessions before looking for an active one.
        await finalizeExpiredSessionsForPlayer(
            connection,
            playerId
        );

        const [activeSessions] = await connection.execute(
            `SELECT id
             FROM economy_sessions
             WHERE player_id = ?
               AND status = 'active'
               AND expires_at > NOW(6)
             ORDER BY id DESC
             FOR UPDATE`,
            [playerId]
        );

        const forceNew = req.body?.forceNew === true;

        let sessionId;
        let created = false;

        if (activeSessions.length > 0 && !forceNew) {
            // Reuse the existing active session.
            sessionId = Number(activeSessions[0].id);

        } else {
            // Create an independent session.
            // Never cancel other active economy sessions.
            // Create the session with its own authoritative expiry.
            const [insertResult] = await connection.execute(
                `INSERT INTO economy_sessions (
                    player_id,
                    started_at,
                    expires_at,
                    base_balance,
                    interest_rate,
                    compound_seconds,
                    plot_interval_seconds,
                    duration_seconds,
                    status
                 )
                 VALUES (
                    ?,
                    NOW(6),
                    TIMESTAMPADD(SECOND, ?, NOW(6)),
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    'active'
                 )`,
                [
                    playerId,
                    durationSeconds,
                    baseBalance,
                    config.interest_rate,
                    config.compound_seconds,
                    config.plot_interval_seconds,
                    durationSeconds
                ]
            );

            sessionId = Number(insertResult.insertId);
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

        const balance = await resolveEconomyBalance(
            session,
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
            ...sessionTimes(session),
            elapsedSeconds,
            balance,
            amount: balance,
            baseBalance: Number(session.base_balance),
            durationSeconds: Number(session.duration_seconds),
            config: sessionConfig(session)
        });

    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error('Economy start rollback error:', rollbackError);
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
// This endpoint never creates a session.
// ============================================================

router.post('/economy/current', async (req, res) => {
    try {
        const playerId = requirePlayerId(req, res);
        if (!playerId) return;

        let session = await getLatestSession(playerId);

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'No economy session found'
            });
        }

        session = await finalizeSessionIfExpired(
            session.id,
            playerId
        );

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'Economy session not found'
            });
        }

        if (session.status === 'settled') {
            const balance = Number(session.final_balance);

            return res.json({
                success: true,
                playerId,
                sessionId: Number(session.id),
                gameSessionId: Number(session.game_session_id),
                baseBalance: Number(session.base_balance),
                interestMode: session.interest_mode || 'fixed',
                collatzCurrentRate: Number(session.collatz_current_rate || 0),
                status: 'settled',
                ...sessionTimes(session),
                elapsedSeconds: Number(session.duration_seconds),
                balance,
                amount: balance,
                finalBalance: balance,
                durationSeconds: Number(session.duration_seconds),
                config: sessionConfig(session)
            });
        }

        if (session.status !== 'active') {
            return res.status(409).json({
                success: false,
                message: 'Latest economy session is not active',
                status: session.status,
                sessionId: Number(session.id)
            });
        }

        const elapsedSeconds = await getElapsedSeconds(session);
        const balance = await resolveEconomyBalance(session, elapsedSeconds);

        return res.json({
            success: true,
            playerId,
            sessionId: Number(session.id),
            gameSessionId: Number(session.game_session_id),
                interestMode: session.interest_mode || 'fixed',
                collatzCurrentRate: Number(session.collatz_current_rate || 0),
            status: session.status,
            ...sessionTimes(session),
            elapsedSeconds,
            balance,
            amount: balance,
            baseBalance: Number(session.base_balance),
            durationSeconds: Number(session.duration_seconds),
            config: sessionConfig(session)
        });

    } catch (error) {
        return sendError(res, error, 'Economy current error');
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

        const session = await finalizeSessionIfExpired(
            sessionId,
            playerId
        );

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'Session not found'
            });
        }

        const elapsedSeconds = session.status === 'settled'
            ? Number(session.duration_seconds)
            : await getElapsedSeconds(session);

        const balance = await resolveEconomyBalance(
            session,
            elapsedSeconds
        );

        return res.json({
            success: true,
            playerId,
            sessionId,
            status: session.status,
            ...sessionTimes(session),
            elapsedSeconds,
            balance,
            amount: balance,
            finalBalance: session.final_balance === null
                ? null
                : Number(session.final_balance),
            durationSeconds: Number(session.duration_seconds),
            config: sessionConfig(session)
        });

    } catch (error) {
        return sendError(res, error, 'Economy resume error');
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

        if (!Number.isInteger(sessionId) || sessionId <= 0) {
            return res.status(400).json({
                success: false,
                message: 'Valid sessionId required'
            });
        }

        const session = await finalizeSessionIfExpired(
            sessionId,
            playerId
        );

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'Session not found'
            });
        }

        const elapsedSeconds = session.status === 'settled'
            ? Number(session.duration_seconds)
            : await getElapsedSeconds(session);

        const balance = sessionBalance(
            session,
            elapsedSeconds
        );

        return res.json({
            success: true,
            playerId,
            sessionId,
            status: session.status,
            ...sessionTimes(session),
            elapsedSeconds,
            balance,
            amount: balance,
            finalBalance: session.final_balance === null
                ? null
                : Number(session.final_balance),
            durationSeconds: Number(session.duration_seconds),
            config: sessionConfig(session)
        });

    } catch (error) {
        return sendError(res, error, 'Economy session error');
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

        if (!Number.isInteger(sessionId) || sessionId <= 0) {
            return res.status(400).json({
                success: false,
                message: 'Valid sessionId required'
            });
        }

        const session = await finalizeSessionIfExpired(
            sessionId,
            playerId
        );

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'Session not found'
            });
        }

        if (session.status !== 'active') {
            return res.status(409).json({
                success: false,
                message: 'Session is not active',
                status: session.status
            });
        }

        const elapsedSeconds = await getElapsedSeconds(session);
        const plotTime = session.interest_mode === 'collatz'
            ? Math.floor(elapsedSeconds / PERIOD_SECONDS) * PERIOD_SECONDS
            : Math.floor(elapsedSeconds / Number(session.plot_interval_seconds))
                * Number(session.plot_interval_seconds);

        const amount = await resolveEconomyBalance(
            session,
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

        return res.json({
            success: true,
            sessionId,
            elapsedSeconds,
            amount
        });

    } catch (error) {
        return sendError(res, error, 'Snapshot error');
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

        const [snapshots] = await pool.execute(
            `SELECT elapsed_seconds, amount, created_at
             FROM economy_snapshots
             WHERE session_id = ?
             ORDER BY elapsed_seconds ASC`,
            [sessionId]
        );

        return res.json({
            success: true,
            sessionId,
            snapshots: snapshots.map(row => ({
                elapsedSeconds: Number(row.elapsed_seconds),
                amount: Number(row.amount),
                createdAt: row.created_at
            }))
        });

    } catch (error) {
        return sendError(res, error, 'Snapshots error');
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
                GREATEST(
                    0,
                    TIMESTAMPDIFF(
                        MICROSECOND,
                        started_at,
                        LEAST(NOW(6), expires_at)
                    ) / 1000000
                ) AS elapsed,
                (expires_at <= NOW(6)) AS is_expired
             FROM economy_sessions
             WHERE id = ?
               AND player_id = ?
             LIMIT 1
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

        if (session.status === 'settled') {
            await connection.commit();

            return res.json({
                success: true,
                alreadySettled: true,
                playerId,
                sessionId,
                status: 'settled',
                finalBalance: Number(session.final_balance),
                balance: Number(session.final_balance)
            });
        }

        if (session.status !== 'active') {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: 'Session is not active',
                status: session.status
            });
        }

        // Game-linked sessions must remain eligible for score-earned gas.
        // Sessions with remaining gas must be rolled over, not manually settled.
        if (
            session.game_session_id ||
            Number(session.gas_balance || 0) > 0
        ) {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: 'Session cannot be manually settled while game-linked or holding remaining gas',
                status: session.status,
                gameSessionId: session.game_session_id,
                gasBalance: Number(session.gas_balance || 0)
            });
        }

        const expired = Number(session.is_expired) === 1;

        const elapsedSeconds = expired
            ? Number(session.duration_seconds)
            : Math.min(
                Number(session.duration_seconds),
                Math.max(0, Number(session.elapsed))
            );

        const finalBalance = session.interest_mode === 'collatz'
            ? (await processCollatzPeriods(
                connection,
                session,
                elapsedSeconds
            )).balance
            : calculateBalance(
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
            [
                sessionId,
                expired
                    ? Number(session.duration_seconds)
                    : Math.floor(elapsedSeconds),
                finalBalance
            ]
        );

        await connection.execute(
            `UPDATE economy_sessions
 SET status = 'settled',
     final_balance = ?,
     gas_consumed = COALESCE(gas_consumed, 0) +
         LEAST(
             GREATEST(COALESCE(gas_balance, 0), 0),
             GREATEST(
                 0,
                 TIMESTAMPDIFF(
                     SECOND,
                     COALESCE(last_gas_update, started_at),
                     LEAST(NOW(6), expires_at)
                 )
             )
         ),
     gas_balance = GREATEST(
         0,
         COALESCE(gas_balance, 0) -
         LEAST(
             GREATEST(COALESCE(gas_balance, 0), 0),
             GREATEST(
                 0,
                 TIMESTAMPDIFF(
                     SECOND,
                     COALESCE(last_gas_update, started_at),
                     LEAST(NOW(6), expires_at)
                 )
             )
         )
     ),
     last_gas_update = LEAST(NOW(6), expires_at),
     ended_at = ${expired ? 'expires_at' : 'NOW(6)'}
 WHERE id = ?
   AND player_id = ?
   AND status = 'active'`,
            [finalBalance, sessionId, playerId]
        );

        await connection.commit();

        return res.json({
            success: true,
            playerId,
            sessionId,
            status: 'settled',
            elapsedSeconds,
            durationSeconds: Number(session.duration_seconds),
            finalBalance,
            balance: finalBalance,
            expiresAt: session.expires_at,
            expiresAtMs: Number(
                session.expires_at_ms ||
                new Date(session.expires_at).getTime()
            )
        });

    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error(
                    'Settlement rollback error:',
                    rollbackError
                );
            }
        }

        return sendError(res, error, 'Settlement error');

    } finally {
        if (connection) {
            connection.release();
        }
    }
});

// ============================================================
// EXPORT ROUTER
// ============================================================


// ============================================================
// COLLatz RATE STATE / HISTORY
// ============================================================

router.post('/economy/collatz/state', async (req, res) => {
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

        let session = await getSession(sessionId, playerId);

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'Session not found'
            });
        }

        session = await finalizeSessionIfExpired(sessionId, playerId);

        if (!session) {
            return res.status(404).json({
                success: false,
                message: 'Session not found'
            });
        }

        if (session.interest_mode !== 'collatz') {
            return res.status(409).json({
                success: false,
                message: 'This session is not using Collatz interest'
            });
        }

        const elapsedSeconds = session.status === 'settled'
            ? Number(session.duration_seconds)
            : await getElapsedSeconds(session);

        const balance = await resolveEconomyBalance(
            session,
            elapsedSeconds
        );

        const [periods] = await pool.execute(
            `SELECT period_index, seed, collatz_steps,
                    rate_percent, balance_before, balance_after,
                    created_at
               FROM economy_rate_periods
              WHERE session_id = ?
              ORDER BY period_index ASC`,
            [sessionId]
        );

        return res.json({
            success: true,
            sessionId,
            status: session.status,
            elapsedSeconds,
            balance,
            currentRate: periods.length
                ? Number(periods[periods.length - 1].rate_percent)
                : Number(session.collatz_current_rate ?? 6.25),
            periods: periods.map(row => ({
                periodIndex: Number(row.period_index),
                seed: Number(row.seed),
                steps: Number(row.collatz_steps),
                ratePercent: Number(row.rate_percent),
                balanceBefore: Number(row.balance_before),
                balanceAfter: Number(row.balance_after),
                createdAt: row.created_at
            }))
        });
    } catch (error) {
        return sendError(res, error, 'Collatz state error');
    }
});

module.exports = router;
