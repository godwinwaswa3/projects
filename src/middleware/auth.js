const { v4: uuidv4 } = require('uuid');
const pool = require('../db');

/**
 * Anonymous device-token auth.
 * Client sends: X-Player-Id: <uuid>
 *
 * users.id -> players.user_id
 * players.id -> independent player UUID
 */
async function auth(req, res, next) {
  let connection;

  try {
    let playerId = req.headers['x-player-id'];

    if (
      !playerId ||
      typeof playerId !== 'string' ||
      playerId.length !== 36
    ) {
      playerId = uuidv4();
    }

    const userId = playerId;
    const anonymousEmail = `${userId}@anonymous.local`;
    const passwordHash = uuidv4();

    connection = await pool.getConnection();

    // Ensure anonymous user exists without a read-before-insert transaction.
    await connection.execute(
      'INSERT IGNORE INTO users (id, email, password_hash) VALUES (?, ?, ?)',
      [userId, anonymousEmail, passwordHash]
    );

    // Ensure player exists without resetting existing credits.
    await connection.execute(
      'INSERT IGNORE INTO players (id, user_id, credits) VALUES (?, ?, 0)',
      [playerId, userId]
    );

    req.playerId = playerId;

    res.setHeader('X-Player-Id', playerId);

    return next();
  } catch (err) {
    console.error('auth middleware error:', err);

    return res.status(500).json({
      success: false,
      message: 'Server error'
    });
  } finally {
    if (connection) {
      connection.release();
    }
  }
}

module.exports = auth;
