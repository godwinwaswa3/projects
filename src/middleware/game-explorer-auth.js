const crypto = require('crypto');
const pool = require('../db');

async function requireRegisteredUser(req, res, next) {
  try {
    const header = String(req.get('Authorization') || '');
    const match = header.match(/^Bearer\s+(.+)$/i);

    if (!match || !match[1].trim()) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const tokenHash = crypto
      .createHash('sha256')
      .update(match[1].trim())
      .digest('hex');

    const [rows] = await pool.execute(
      `SELECT
         u.id AS user_id,
         u.email,
         u.role,
         p.id AS player_id
       FROM auth_sessions s
       INNER JOIN users u
         ON u.id = s.user_id
       INNER JOIN players p
         ON p.user_id = u.id
       WHERE s.token_hash = ?
         AND s.expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );

    if (!rows.length) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired authentication session'
      });
    }

    const account = rows[0];

    req.authUser = {
      id: account.user_id,
      email: account.email,
      role: account.role
    };

    req.userId = account.user_id;
    req.playerId = account.player_id;

    return next();
  } catch (err) {
    console.error('Game Explorer authentication error:', err);

    return res.status(500).json({
      success: false,
      message: 'Authentication service error'
    });
  }
}

function requireAdmin(req, res, next) {
  if (!req.authUser || req.authUser.role !== 'admin') {
    return res.status(403).json({
      success: false,
      message: 'Administrator access required'
    });
  }

  return next();
}

module.exports = {
  requireRegisteredUser,
  requireAdmin
};
