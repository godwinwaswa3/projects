const express = require('express');
const { v4: uuidv4 } = require('uuid');
const pool = require('../db');

const router = express.Router();
const DEMO_STARTING_BALANCE = 10000;

router.get('/', async (req, res) => {
  try {
    const [wallets] = await pool.execute(
      `SELECT id, player_id, wallet_type, wallet_name,
              balance, currency, status, created_at, updated_at
       FROM player_wallets
       WHERE player_id = ?
       ORDER BY created_at DESC`,
      [req.playerId]
    );

    return res.json({ success: true, wallets });
  } catch (err) {
    console.error('List wallets error:', err);
    return res.status(500).json({
      success: false, message: 'Could not retrieve wallets'
    });
  }
});

router.post('/', async (req, res) => {
  const type = String(req.body?.wallet_type || '').toLowerCase();
  const name = String(req.body?.wallet_name || '').trim();

  if (!['demo', 'real'].includes(type)) {
    return res.status(400).json({
      success: false, message: 'Wallet type must be demo or real'
    });
  }

  if (!name || name.length > 80) {
    return res.status(400).json({
      success: false, message: 'Wallet name must be 1-80 characters'
    });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    // Serialize wallet creation requests for this player.
    await connection.execute(
      `SELECT id FROM players WHERE id = ? FOR UPDATE`,
      [req.playerId]
    );

    if (type === 'demo') {
      const [existingDemoWallets] = await connection.execute(
        `SELECT id
         FROM player_wallets
         WHERE player_id = ?
           AND wallet_type = 'demo'
         LIMIT 1`,
        [req.playerId]
      );

      if (existingDemoWallets.length) {
        await connection.rollback();

        return res.status(409).json({
          success: false,
          message: 'You already have a DEMO wallet. You can only create one.'
        });
      }
    }

    if (type === 'real') {
      const [realWalletCount] = await connection.execute(
        `SELECT COUNT(*) AS total
         FROM player_wallets
         WHERE player_id = ?
           AND wallet_type = 'real'`,
        [req.playerId]
      );

      if (Number(realWalletCount[0].total) >= 2) {
        await connection.rollback();

        return res.status(409).json({
          success: false,
          message: 'You can only have a maximum of 2 REAL wallets.'
        });
      }
    }

    const walletId = uuidv4();
    const startingBalance = type === 'demo' ? DEMO_STARTING_BALANCE : 0;

    await connection.execute(
      `INSERT INTO player_wallets
        (id, player_id, wallet_type, wallet_name, balance, currency, status)
       VALUES (?, ?, ?, ?, ?, 'KES', 'active')`,
      [walletId, req.playerId, type, name, startingBalance]
    );

    if (type === 'demo') {
      await connection.execute(
        `INSERT INTO wallet_transactions
          (id, wallet_id, transaction_type, amount,
           balance_before, balance_after, reference_id,
           description, status)
         VALUES (?, ?, 'deposit', ?, 0, ?, ?, ?, 'completed')`,
        [
          uuidv4(),
          walletId,
          startingBalance,
          startingBalance,
          `demo_initial_${walletId}`,
          'Initial demo wallet funds'
        ]
      );
    }

    await connection.commit();

    return res.status(201).json({
      success: true,
      wallet: {
        id: walletId,
        player_id: req.playerId,
        wallet_type: type,
        wallet_name: name,
        balance: startingBalance,
        currency: 'KES',
        status: 'active'
      }
    });
  } catch (err) {
    await connection.rollback();
    console.error('Create wallet error:', err);

    return res.status(500).json({
      success: false, message: 'Could not create wallet'
    });
  } finally {
    connection.release();
  }
});


// Convert monetary values to integer cents without floating-point arithmetic.
function moneyToCents(value) {
  const text = String(value ?? '').trim();

  if (!/^\d{1,16}(\.\d{1,2})?$/.test(text)) {
    return null;
  }

  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
}

function centsToMoney(cents) {
  const whole = cents / 100n;
  const fraction = String(cents % 100n).padStart(2, '0');
  return `${whole}.${fraction}`;
}


// SIMULATED REAL-WALLET DEPOSIT
// This does not initiate or verify an actual M-Pesa payment.
router.post('/deposit', async (req, res) => {
  const walletId = String(req.body?.wallet_id || '').trim();
  const amountCents = moneyToCents(req.body?.amount);
  const idempotencyKey = String(req.body?.idempotency_key || '').trim();

  if (!walletId) {
    return res.status(400).json({
      success: false,
      message: 'Wallet ID is required'
    });
  }

  if (amountCents === null || amountCents <= 0n ||
      amountCents > 100000000n) {
    return res.status(400).json({
      success: false,
      message: 'Deposit must be between KSh 0.01 and KSh 1,000,000'
    });
  }

  if (!idempotencyKey || idempotencyKey.length > 80) {
    return res.status(400).json({
      success: false,
      message: 'A valid idempotency key is required'
    });
  }

  const referenceId = `dummy_deposit:${idempotencyKey}`;
  const connection = await pool.getConnection();
  let transactionStarted = false;

  try {
    await connection.beginTransaction();
    transactionStarted = true;

    const [walletRows] = await connection.execute(
      `SELECT id, player_id, wallet_type, balance, currency, status
       FROM player_wallets
       WHERE id = ? AND player_id = ?
       FOR UPDATE`,
      [walletId, req.playerId]
    );

    if (!walletRows.length ||
        walletRows[0].wallet_type !== 'real' ||
        walletRows[0].status !== 'active') {
      await connection.rollback();
      transactionStarted = false;

      return res.status(404).json({
        success: false,
        message: 'Active REAL wallet not found'
      });
    }

    const [existing] = await connection.execute(
      `SELECT id FROM wallet_transactions
       WHERE transaction_type = 'deposit'
         AND reference_id = ?
       LIMIT 1`,
      [referenceId]
    );

    if (existing.length) {
      await connection.rollback();
      transactionStarted = false;

      return res.status(409).json({
        success: false,
        message: 'This deposit has already been processed'
      });
    }

    const wallet = walletRows[0];
    const balanceBefore = moneyToCents(wallet.balance);

    if (balanceBefore === null) {
      throw new Error('Invalid wallet balance');
    }

    const balanceAfter = balanceBefore + amountCents;

    if (balanceAfter > 999999999999999999n) {
      throw new Error('Wallet balance exceeds the permitted limit');
    }

    await connection.execute(
      `UPDATE player_wallets
       SET balance = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND player_id = ?`,
      [centsToMoney(balanceAfter), walletId, req.playerId]
    );

    await connection.execute(
      `INSERT INTO wallet_transactions
       (id, wallet_id, transaction_type, amount,
        balance_before, balance_after, reference_id,
        description, status)
       VALUES (?, ?, 'deposit', ?, ?, ?, ?, ?, 'completed')`,
      [
        uuidv4(),
        walletId,
        centsToMoney(amountCents),
        centsToMoney(balanceBefore),
        centsToMoney(balanceAfter),
        referenceId,
        'SIMULATED deposit - no actual M-Pesa payment received'
      ]
    );

    await connection.commit();
    transactionStarted = false;

    return res.status(200).json({
      success: true,
      simulated: true,
      payment_status: 'simulated',
      message: 'Simulated deposit credited successfully',
      wallet_id: walletId,
      amount: centsToMoney(amountCents),
      balance: centsToMoney(balanceAfter),
      currency: wallet.currency
    });

  } catch (err) {
    if (transactionStarted) {
      await connection.rollback();
    }

    console.error('Simulated wallet deposit error:', err);

    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        success: false,
        message: 'This deposit has already been processed'
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Could not process simulated deposit'
    });

  } finally {
    connection.release();
  }
});

router.post('/transfer', async (req, res) => {
  const fromWalletId = String(req.body?.from_wallet_id || '').trim();
  const toWalletId = String(req.body?.to_wallet_id || '').trim();
  const amountCents = moneyToCents(req.body?.amount);
  const idempotencyKey = String(req.body?.idempotency_key || '').trim();

  if (!fromWalletId || !toWalletId || fromWalletId === toWalletId) {
    return res.status(400).json({
      success: false,
      message: 'Provide two different wallet IDs'
    });
  }

  if (amountCents === null || amountCents <= 0n) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid positive amount with up to two decimal places'
    });
  }

  if (!idempotencyKey || idempotencyKey.length > 80) {
    return res.status(400).json({
      success: false,
      message: 'A unique idempotency_key is required (maximum 80 characters)'
    });
  }

  const connection = await pool.getConnection();
  let transactionStarted = false;

  try {
    await connection.beginTransaction();
    transactionStarted = true;

    // Lock both wallets in a consistent order to reduce deadlocks.
    const [walletRows] = await connection.execute(
      `SELECT id, player_id, wallet_type, wallet_name,
              balance, currency, status
       FROM player_wallets
       WHERE id IN (?, ?)
         AND player_id = ?
         AND wallet_type = 'real'
         AND status = 'active'
       ORDER BY id
       FOR UPDATE`,
      [fromWalletId, toWalletId, req.playerId]
    );

    if (walletRows.length !== 2) {
      await connection.rollback();
      transactionStarted = false;

      return res.status(404).json({
        success: false,
        message: 'Both wallets must exist, belong to you, and be active REAL wallets'
      });
    }

    const sender = walletRows.find(w => w.id === fromWalletId);
    const receiver = walletRows.find(w => w.id === toWalletId);

    if (!sender || !receiver) {
      await connection.rollback();
      transactionStarted = false;

      return res.status(400).json({
        success: false,
        message: 'Invalid wallet selection'
      });
    }

    if (sender.currency !== receiver.currency) {
      await connection.rollback();
      transactionStarted = false;

      return res.status(400).json({
        success: false,
        message: 'Wallet currencies must match'
      });
    }

    const senderBalance = moneyToCents(sender.balance);

    if (senderBalance === null || senderBalance < amountCents) {
      await connection.rollback();
      transactionStarted = false;

      return res.status(400).json({
        success: false,
        message: 'Insufficient wallet balance'
      });
    }

    const receiverBalance = moneyToCents(receiver.balance);

    if (receiverBalance === null) {
      throw new Error('Invalid receiver wallet balance');
    }

    const senderAfter = senderBalance - amountCents;
    const receiverAfter = receiverBalance + amountCents;

    // The same reference is used by both sides of the transfer.
    const referenceId = `wallet_transfer:${idempotencyKey}`;
    const amount = centsToMoney(amountCents);

    await connection.execute(
      `UPDATE player_wallets
       SET balance = balance - ?
       WHERE id = ? AND player_id = ?`,
      [amount, sender.id, req.playerId]
    );

    await connection.execute(
      `UPDATE player_wallets
       SET balance = balance + ?
       WHERE id = ? AND player_id = ?`,
      [amount, receiver.id, req.playerId]
    );

    await connection.execute(
      `INSERT INTO wallet_transactions
        (id, wallet_id, transaction_type, amount,
         balance_before, balance_after, reference_id,
         description, status)
       VALUES (?, ?, 'transfer_out', ?, ?, ?, ?, ?, 'completed')`,
      [
        uuidv4(),
        sender.id,
        amount,
        centsToMoney(senderBalance),
        centsToMoney(senderAfter),
        referenceId,
        `Transfer to ${receiver.wallet_name}`
      ]
    );

    await connection.execute(
      `INSERT INTO wallet_transactions
        (id, wallet_id, transaction_type, amount,
         balance_before, balance_after, reference_id,
         description, status)
       VALUES (?, ?, 'transfer_in', ?, ?, ?, ?, ?, 'completed')`,
      [
        uuidv4(),
        receiver.id,
        amount,
        centsToMoney(receiverBalance),
        centsToMoney(receiverAfter),
        referenceId,
        `Transfer from ${sender.wallet_name}`
      ]
    );

    await connection.commit();
    transactionStarted = false;

    return res.json({
      success: true,
      message: 'REAL wallet transfer completed',
      transfer: {
        reference_id: referenceId,
        amount,
        currency: sender.currency,
        from_wallet_id: sender.id,
        to_wallet_id: receiver.id,
        sender_balance: centsToMoney(senderAfter),
        receiver_balance: centsToMoney(receiverAfter)
      }
    });
  } catch (err) {
    if (transactionStarted) {
      await connection.rollback();
    }

    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        success: false,
        message: 'This transfer request has already been processed'
      });
    }

    console.error('Wallet transfer error:', err);

    return res.status(500).json({
      success: false,
      message: 'Could not complete wallet transfer'
    });
  } finally {
    connection.release();
  }
});

router.get('/transactions', async (req, res) => {
  try {
    const walletId = String(req.query.wallet_id || '');

    if (!walletId) {
      return res.status(400).json({
        success: false, message: 'wallet_id is required'
      });
    }

    const [wallets] = await pool.execute(
      `SELECT id, wallet_type, wallet_name, balance, currency
       FROM player_wallets
       WHERE id = ? AND player_id = ?`,
      [walletId, req.playerId]
    );

    if (!wallets.length) {
      return res.status(404).json({
        success: false, message: 'Wallet not found'
      });
    }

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
      [walletId, limit]
    );

    return res.json({
      success: true,
      wallet: wallets[0],
      transactions
    });
  } catch (err) {
    console.error('Wallet transaction history error:', err);
    return res.status(500).json({
      success: false, message: 'Could not retrieve transactions'
    });
  }
});


router.get('/native', async (req, res) => {
  const walletType = String(req.query.wallet_type || 'demo').toLowerCase();

  if (!['demo', 'real'].includes(walletType)) {
    return res.status(400).json({ success: false, message: 'wallet_type must be demo or real' });
  }

  try {
    const [walletRows] = await pool.execute(
      "SELECT id, balance, created_at, updated_at FROM native_token_wallets WHERE player_id = ? AND wallet_type = ? LIMIT 1",
      [req.playerId, walletType]
    );

    const [poolRows] = await pool.execute(
      "SELECT kes_reserve, drn_reserve FROM network_liquidity_pools WHERE wallet_type = ? AND quote_currency = 'KES' LIMIT 1",
      [walletType]
    );

    const [configRows] = await pool.execute(
      "SELECT symbol, name, max_supply, total_minted, total_burned FROM native_token_config WHERE id = 1"
    );

    const [economyRows] = await pool.execute(
      "SELECT current_demo_gas_price, current_real_gas_price FROM network_economy_config WHERE id = 1"
    );

    const wallet = walletRows[0] || null;
    const poolRow = poolRows[0] || {};
    const config = configRows[0] || {};
    const economy = economyRows[0] || {};

    const poolKes = Number(poolRow.kes_reserve || 0);
    const poolDrn = Number(poolRow.drn_reserve || 0);
    const priceKes = poolKes > 0 && poolDrn > 0 ? poolKes / poolDrn : null;

    return res.json({
      success: true,
      wallet: {
        id: wallet?.id || null,
        wallet_type: walletType,
        balance: wallet?.balance || '0.00000000',
        symbol: config.symbol || 'DRN',
        name: config.name || 'DrissNow Network Token'
      },
      market: {
        quote_currency: 'KES',
        price_kes: priceKes,
        price_status: priceKes === null ? 'unpriced_pool' : 'priced',
        pool_kes_reserve: poolRow.kes_reserve || '0.00',
        pool_drn_reserve: poolRow.drn_reserve || '0.00000000',
        gas_price_drn_per_second: walletType === 'demo'
          ? economy.current_demo_gas_price || '0.01000000'
          : economy.current_real_gas_price || '0.01000000'
      },
      supply: {
        max_supply: config.max_supply || '0',
        total_minted: config.total_minted || '0',
        total_burned: config.total_burned || '0'
      }
    });
  } catch (err) {
    console.error('Native wallet balance error:', err);
    return res.status(500).json({ success: false, message: 'Could not retrieve native-token wallet' });
  }
});

router.get('/native/transactions', async (req, res) => {
  const walletType = String(req.query.wallet_type || 'demo').toLowerCase();

  if (!['demo', 'real'].includes(walletType)) {
    return res.status(400).json({ success: false, message: 'wallet_type must be demo or real' });
  }

  const requestedPage = Number.parseInt(req.query.page, 10);
  const requestedLimit = Number.parseInt(req.query.limit, 10);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const limit = Number.isInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 20;
  const offset = (page - 1) * limit;

  try {
    const [countRows] = await pool.execute(
      "SELECT COUNT(*) AS total FROM native_token_transactions WHERE player_id = ? AND wallet_type = ?",
      [req.playerId, walletType]
    );

    const [transactions] = await pool.execute(
      "SELECT id, entry_type, amount, balance_before, balance_after, reference_id, description, created_at FROM native_token_transactions WHERE player_id = ? AND wallet_type = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
      [req.playerId, walletType, limit, offset]
    );

    const total = Number(countRows[0]?.total || 0);

    return res.json({
      success: true,
      wallet_type: walletType,
      transactions,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) }
    });
  } catch (err) {
    console.error('Native wallet transaction history error:', err);
    return res.status(500).json({ success: false, message: 'Could not retrieve native-token transactions' });
  }
});

module.exports = router;
