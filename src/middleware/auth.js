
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

    connection = await pool.getConnection();
    await connection.beginTransaction();

    // Check whether this player already exists.
    const [players] = await connection.execute(
      'SELECT id, user_id FROM players WHERE id = ?',
      [playerId]
    );

    if (players.length === 0) {
      // For anonymous users, use the same UUID as the user ID.
      const userId = playerId;

      // Ensure a matching user exists first.
      const [users] = await connection.execute(
        'SELECT id FROM users WHERE id = ?',
        [userId]
      );

if (users.length === 0) {
  const anonymousEmail = `${userId}@anonymous.local`;
  const passwordHash = uuidv4();

  await connection.execute(
    'INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)',
    [userId, anonymousEmail, passwordHash]
  );
}
      // Create player linked to the user.
      await connection.execute(
        'INSERT INTO players (id, user_id, credits) VALUES (?, ?, 0)',
        [playerId, userId]
      );
    }

    await connection.commit();

    req.playerId = playerId;

    res.setHeader('X-Player-Id', playerId);

    next();
  } catch (err) {
    if (connection) {
      await connection.rollback();
    }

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
