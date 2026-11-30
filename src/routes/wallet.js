const express = require('express');
const { v4: uuidv4 } = require('uuid');
const pool = require('../db');

const router = express.Router();

async function getOrCreateWallet(playerId) {
  await pool.execute(
    `INSERT IGNORE INTO player_wallets
      (id, player_id, balance, currency)
     VALUES (?, ?, 0.00, 'KES')`,
    [uuidv4(), playerId]
  );

  const [rows] = await pool.execute(
    `SELECT id, player_id, balance, currency, created_at, updated_at
     FROM player_wallets
     WHERE player_id = ?
     LIMIT 1`,
    [playerId]
  );

  return rows[0];
}

// GET /api/wallet
router.get('/', async (req, res) => {
  try {
    const wallet = await getOrCreateWallet(req.playerId);

    return res.json({
      success: true,
      wallet
    });
  } catch (err) {
    console.error('Get wallet error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not retrieve wallet'
    });
  }
});

// GET /api/wallet/transactions
router.get('/transactions', async (req, res) => {
  try {
    const wallet = await getOrCreateWallet(req.playerId);

    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), 100)
      : 50;

    const [transactions] = await pool.execute(
      `SELECT id, transaction_type, amount,
              balance_before, balance_after,
              reference_id, description, status, created_at
       FROM wallet_transactions
       WHERE wallet_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      [wallet.id, limit]
    );

    return res.json({
      success: true,
      walletId: wallet.id,
      transactions
    });
  } catch (err) {
    console.error('Get wallet transactions error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not retrieve wallet transactions'
    });
  }
});

module.exports = router;
