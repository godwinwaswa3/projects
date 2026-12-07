const {
  recordNativeTokenMarketPrice,
  getNativeTokenMarketRate
} = require('../services/native-token-market');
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

// DEMO wallet faucet: simulated funds only; never touches REAL treasury.
router.post('/demo/top-up', async (req, res) => {
  const walletId = String(req.body?.wallet_id || '').trim();
  const idempotencyKey = String(req.body?.idempotency_key || '').trim();

  if (!walletId || !idempotencyKey || idempotencyKey.length > 80) {
    return res.status(400).json({
      success: false,
      message: 'Wallet ID and valid idempotency key are required'
    });
  }

  const amountCents = 100000n; // KES 1,000.00
  const referenceId = `demo_faucet:${idempotencyKey}`;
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
        walletRows[0].wallet_type !== 'demo' ||
        walletRows[0].currency !== 'KES' ||
        walletRows[0].status !== 'active') {
      await connection.rollback();
      transactionStarted = false;
      return res.status(404).json({
        success: false,
        message: 'Active DEMO KES wallet not found'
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
        message: 'This DEMO top-up has already been processed'
      });
    }

    const wallet = walletRows[0];
    const balanceBefore = moneyToCents(wallet.balance);
    if (balanceBefore === null) {
      throw new Error('Invalid DEMO wallet balance');
    }

    const balanceAfter = balanceBefore + amountCents;

    await connection.execute(
      `UPDATE player_wallets
          SET balance = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND player_id = ? AND wallet_type = 'demo'`,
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
        'SIMULATED DEMO faucet top-up - no real funds involved'
      ]
    );

    await connection.commit();
    transactionStarted = false;

    return res.status(200).json({
      success: true,
      simulated: true,
      message: 'KES 1,000 DEMO funds credited successfully',
      wallet_id: walletId,
      amount: centsToMoney(amountCents),
      balance: centsToMoney(balanceAfter),
      currency: wallet.currency
    });
  } catch (err) {
    if (transactionStarted) await connection.rollback();
    console.error('DEMO wallet faucet error:', err);

    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        success: false,
        message: 'This DEMO top-up has already been processed'
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Unable to fund DEMO wallet'
    });
  } finally {
    connection.release();
  }
});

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


// Atomic DRN/KES constant-product market swap.
// Buy amount is KES; sell amount is DRN. Fee: 0.30%.
router.post('/native/swap', async (req, res) => {
  const side = String(req.body?.side || '').toLowerCase();
  const walletId = String(req.body?.wallet_id || '').trim();
  const idempotencyKey = String(req.body?.idempotency_key || '').trim();

  const parseUnits = (value, decimals) => {
    const text = String(value ?? '').trim();
    const pattern = decimals === 2
      ? /^\d{1,16}(\.\d{1,2})?$/
      : /^\d{1,16}(\.\d{1,8})?$/;

    if (!pattern.test(text)) return null;

    const [whole, fraction = ''] = text.split('.');
    return BigInt(whole) * (10n ** BigInt(decimals)) +
      BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals));
  };

  const formatUnits = (value, decimals) => {
    const scale = 10n ** BigInt(decimals);
    return `${value / scale}.${String(value % scale).padStart(decimals, '0')}`;
  };

  const formatPrice = (kesCents, drnAtoms) => {
    if (kesCents <= 0n || drnAtoms <= 0n) return null;
    const scaled = (kesCents * 1000000n * 10000000000n) / drnAtoms;
    return `${scaled / 10000000000n}.${String(scaled % 10000000000n).padStart(10, '0')}`;
  };

  if (!['buy', 'sell'].includes(side)) {
    return res.status(400).json({
      success: false, message: "side must be 'buy' or 'sell'"
    });
  }

  if (!walletId || !idempotencyKey || idempotencyKey.length > 80) {
    return res.status(400).json({
      success: false,
      message: 'A wallet_id and unique idempotency_key (maximum 80 characters) are required'
    });
  }

  const input = parseUnits(req.body?.amount, side === 'buy' ? 2 : 8);

  if (input === null || input <= 0n) {
    return res.status(400).json({
      success: false,
      message: side === 'buy'
        ? 'Enter a valid positive KES amount with up to 2 decimal places'
        : 'Enter a valid positive DRN amount with up to 8 decimal places'
    });
  }

  const referenceId = `drn_swap:${idempotencyKey}`;
  const connection = await pool.getConnection();
  let transactionStarted = false;

  const fail = (status, message) => {
    const error = new Error(message);
    error.status = status;
    throw error;
  };

  try {
    await connection.beginTransaction();
    transactionStarted = true;

    // Resolve the pool type from the player's own KES wallet.
    const [identityRows] = await connection.execute(
      `SELECT wallet_type
       FROM player_wallets
       WHERE id = ? AND player_id = ? AND currency = 'KES'
       LIMIT 1`,
      [walletId, req.playerId]
    );

    if (!identityRows.length) {
      fail(404, 'KES wallet not found');
    }

    const walletType = identityRows[0].wallet_type;

    if (!['demo', 'real'].includes(walletType)) {
      fail(400, 'Invalid wallet type');
    }

    // Lock order: market pool, KES wallet, then native DRN wallet.
    const [poolRows] = await connection.execute(
      `SELECT kes_reserve, drn_reserve
       FROM network_liquidity_pools
       WHERE wallet_type = ? AND quote_currency = 'KES'
       FOR UPDATE`,
      [walletType]
    );

    if (!poolRows.length) {
      fail(409, 'The DRN/KES market pool is not configured');
    }

    const [walletRows] = await connection.execute(
      `SELECT id, wallet_type, balance, currency, status
       FROM player_wallets
       WHERE id = ? AND player_id = ?
       FOR UPDATE`,
      [walletId, req.playerId]
    );

    if (!walletRows.length ||
        walletRows[0].wallet_type !== walletType ||
        walletRows[0].currency !== 'KES' ||
        walletRows[0].status !== 'active') {
      fail(404, 'Active KES wallet not found');
    }

    const [existing] = await connection.execute(
      `SELECT id
       FROM network_liquidity_transactions
       WHERE wallet_type = ? AND reference_id = ?
       LIMIT 1`,
      [walletType, referenceId]
    );

    if (existing.length) {
      fail(409, 'This exchange request has already been processed');
    }

    await connection.execute(
      `INSERT IGNORE INTO native_token_wallets
        (id, player_id, wallet_type, balance)
       VALUES (?, ?, ?, 0)`,
      [uuidv4(), req.playerId, walletType]
    );

    const [nativeRows] = await connection.execute(
      `SELECT id, balance
       FROM native_token_wallets
       WHERE player_id = ? AND wallet_type = ?
       FOR UPDATE`,
      [req.playerId, walletType]
    );

    if (!nativeRows.length) {
      throw new Error('Could not initialize native DRN wallet');
    }

    const kesBefore = parseUnits(poolRows[0].kes_reserve, 2);
    const drnBefore = parseUnits(poolRows[0].drn_reserve, 8);
    const kesWalletBefore = parseUnits(walletRows[0].balance, 2);
    const drnWalletBefore = parseUnits(nativeRows[0].balance, 8);

    if ([kesBefore, drnBefore, kesWalletBefore, drnWalletBefore].some(v => v === null)) {
      throw new Error('Invalid wallet or market reserve precision');
    }

    if (kesBefore <= 0n || drnBefore <= 0n) {
      fail(409, 'The selected DRN/KES pool has no usable liquidity');
    }

    const feeBps = 30n;
    const feeDenominator = 10000n;

    let kesAfter = kesBefore;
    let drnAfter = drnBefore;
    let kesWalletAfter = kesWalletBefore;
    let drnWalletAfter = drnWalletBefore;
    let kesAmount = 0n;
    let drnAmount = 0n;
    let feeAmount = 0n;
    let feeCurrency = '';

    if (side === 'buy') {
      kesAmount = input;

      if (kesWalletBefore < kesAmount) {
        fail(400, 'Insufficient KES wallet balance');
      }

      const netKes = (kesAmount * (feeDenominator - feeBps)) / feeDenominator;
      feeAmount = kesAmount - netKes;

      drnAmount = (drnBefore * netKes) / (kesBefore + netKes);

      if (drnAmount <= 0n || drnAmount >= drnBefore) {
        fail(400, 'Buy amount is too small or exceeds available DRN liquidity');
      }

      kesAfter = kesBefore + kesAmount;
      drnAfter = drnBefore - drnAmount;
      kesWalletAfter = kesWalletBefore - kesAmount;
      drnWalletAfter = drnWalletBefore + drnAmount;
      feeCurrency = 'KES';
    } else {
      drnAmount = input;

      if (drnWalletBefore < drnAmount) {
        fail(400, 'Insufficient DRN wallet balance');
      }

      const netDrn = (drnAmount * (feeDenominator - feeBps)) / feeDenominator;
      feeAmount = drnAmount - netDrn;

      kesAmount = (kesBefore * netDrn) / (drnBefore + netDrn);

      if (kesAmount <= 0n || kesAmount >= kesBefore) {
        fail(400, 'Sell amount is too small or exceeds available KES liquidity');
      }

      kesAfter = kesBefore - kesAmount;
      drnAfter = drnBefore + drnAmount;
      kesWalletAfter = kesWalletBefore + kesAmount;
      drnWalletAfter = drnWalletBefore - drnAmount;
      feeCurrency = 'DRN';
    }

    const kesAmountText = formatUnits(kesAmount, 2);
    const drnAmountText = formatUnits(drnAmount, 8);
    const feeText = formatUnits(feeAmount, feeCurrency === 'KES' ? 2 : 8);

    await connection.execute(
      `UPDATE network_liquidity_pools
       SET kes_reserve = ?, drn_reserve = ?
       WHERE wallet_type = ? AND quote_currency = 'KES'`,
      [
        formatUnits(kesAfter, 2),
        formatUnits(drnAfter, 8),
        walletType
      ]
    );

    await recordNativeTokenMarketPrice(
      connection,
      walletType,
      side === 'buy' ? 'pool_buy' : 'pool_sell'
    );

    await connection.execute(
      `UPDATE player_wallets
       SET balance = ?
       WHERE id = ? AND player_id = ?`,
      [formatUnits(kesWalletAfter, 2), walletId, req.playerId]
    );

    await connection.execute(
      `UPDATE native_token_wallets
       SET balance = ?
       WHERE id = ?`,
      [formatUnits(drnWalletAfter, 8), nativeRows[0].id]
    );

    await connection.execute(
      `INSERT INTO wallet_transactions
        (id, wallet_id, transaction_type, amount,
         balance_before, balance_after, reference_id,
         description, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed')`,
      [
        uuidv4(),
        walletId,
        side === 'buy' ? 'pool_buy' : 'pool_sell',
        kesAmountText,
        formatUnits(kesWalletBefore, 2),
        formatUnits(kesWalletAfter, 2),
        referenceId,
        side === 'buy' ? 'KES spent buying DRN' : 'KES received selling DRN'
      ]
    );

    await connection.execute(
      `INSERT INTO native_token_transactions
        (id, player_id, wallet_type, entry_type, amount,
         balance_before, balance_after, reference_id, description)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        req.playerId,
        walletType,
        side === 'buy' ? 'pool_buy' : 'pool_sell',
        drnAmountText,
        formatUnits(drnWalletBefore, 8),
        formatUnits(drnWalletAfter, 8),
        referenceId,
        side === 'buy' ? 'DRN purchased from market pool' : 'DRN sold to market pool'
      ]
    );

    await connection.execute(
      `INSERT INTO network_liquidity_transactions
        (id, wallet_type, quote_currency, entry_type,
         kes_amount, drn_amount, kes_before, kes_after,
         drn_before, drn_after, reference_id, description)
       VALUES (?, ?, 'KES', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        walletType,
        side === 'buy' ? 'pool_buy' : 'pool_sell',
        kesAmountText,
        drnAmountText,
        formatUnits(kesBefore, 2),
        formatUnits(kesAfter, 2),
        formatUnits(drnBefore, 8),
        formatUnits(drnAfter, 8),
        referenceId,
        `DRN/KES ${side}; 0.30% swap fee`
      ]
    );

    await connection.commit();
    transactionStarted = false;

    return res.json({
      success: true,
      message: `DRN ${side} completed`,
      trade: {
        reference_id: referenceId,
        side,
        wallet_type: walletType,
        kes_amount: kesAmountText,
        drn_amount: drnAmountText,
        fee_amount: feeText,
        fee_currency: feeCurrency,
        fee_percent: '0.30',
        kes_wallet_balance: formatUnits(kesWalletAfter, 2),
        drn_wallet_balance: formatUnits(drnWalletAfter, 8),
        pool_kes_reserve: formatUnits(kesAfter, 2),
        pool_drn_reserve: formatUnits(drnAfter, 8),
        spot_price_kes: formatPrice(kesAfter, drnAfter)
      }
    });
  } catch (err) {
    if (transactionStarted) {
      await connection.rollback();
    }

    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        success: false,
        message: 'This exchange request has already been processed'
      });
    }

    if (err.status) {
      return res.status(err.status).json({
        success: false,
        message: err.message
      });
    }

    console.error('DRN/KES swap error:', err);
    return res.status(500).json({
      success: false,
      message: 'Could not complete DRN/KES exchange'
    });
  } finally {
    connection.release();
  }
});


// BACKED DRN INVENTORY — separate from native_token_wallets.
router.get('/backed-drn', async (req, res) => {
  const walletType = String(req.query.wallet_type || 'demo').toLowerCase();

  if (!['demo', 'real'].includes(walletType)) {
    return res.status(400).json({
      success: false, message: 'wallet_type must be demo or real'
    });
  }

  try {
    const [inventoryRows] = await pool.execute(
      `SELECT drn_balance, cost_basis_remaining, active_game_session_id
       FROM player_drn_inventory
       WHERE player_id = ? AND wallet_type = ? AND currency = 'KES'
       LIMIT 1`,
      [req.playerId, walletType]
    );

    const [poolRows] = await pool.execute(
      `SELECT kes_reserve, drn_reserve
       FROM network_liquidity_pools
       WHERE wallet_type = ? AND quote_currency = 'KES'
       LIMIT 1`,
      [walletType]
    );

    const [transactions] = await pool.execute(
      `SELECT id, game_session_id, entry_type, amount,
              balance_before, balance_after,
              cost_basis_before, cost_basis_after,
              cost_basis_change, reference_id, description, created_at
       FROM player_drn_inventory_transactions
       WHERE player_id = ? AND wallet_type = ? AND currency = 'KES'
       ORDER BY id DESC
       LIMIT 30`,
      [req.playerId, walletType]
    );

    const inventory = inventoryRows[0] || {
      drn_balance: '0.00000000',
      cost_basis_remaining: '0.00',
      active_game_session_id: null
    };
    const market = poolRows[0] || null;

    return res.json({
      success: true,
      inventory,
      market,
      transactions
    });
  } catch (err) {
    console.error('Backed DRN inventory error:', err);
    return res.status(500).json({
      success: false, message: 'Could not retrieve backed DRN inventory'
    });
  }
});

router.post('/backed-drn/sell', async (req, res) => {
  const walletId = String(req.body?.wallet_id || '').trim();
  const idempotencyKey = String(req.body?.idempotency_key || '').trim();
  const amountText = String(req.body?.amount ?? '').trim();

  const parseUnits = (value, decimals) => {
    const text = String(value ?? '').trim();

    if (!/^\d{1,16}(?:\.\d+)?$/.test(text)) return null;

    const [whole, fraction = ''] = text.split('.');
    const normalizedFraction = fraction.slice(0, decimals);

    return BigInt(whole) * (10n ** BigInt(decimals)) +
      BigInt((normalizedFraction + '0'.repeat(decimals)).slice(0, decimals));
  };

  const formatUnits = (value, decimals) => {
    const scale = 10n ** BigInt(decimals);
    return `${value / scale}.${String(value % scale).padStart(decimals, '0')}`;
  };

  if (!walletId || !idempotencyKey || idempotencyKey.length > 80) {
    return res.status(400).json({
      success: false,
      message: 'A wallet_id and unique idempotency_key (maximum 80 characters) are required'
    });
  }

  const drnInput = parseUnits(amountText, 8);
  if (drnInput === null || drnInput <= 0n) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid positive DRN amount'
    });
  }

  const referenceId = `backed_drn_sale:${idempotencyKey}`;
  const connection = await pool.getConnection();
  let transactionStarted = false;

  const fail = (status, message) => {
    const error = new Error(message);
    error.status = status;
    throw error;
  };

  try {
    await connection.beginTransaction();
    transactionStarted = true;

    // Resolve wallet ownership and environment before locking market state.
    const [identityRows] = await connection.execute(
      `SELECT wallet_type
       FROM player_wallets
       WHERE id = ? AND player_id = ? AND currency = 'KES'
       LIMIT 1`,
      [walletId, req.playerId]
    );

    if (!identityRows.length) fail(404, 'KES wallet not found');

    const walletType = identityRows[0].wallet_type;
    if (!['demo', 'real'].includes(walletType)) {
      fail(400, 'Invalid wallet type');
    }

    // Consistent lock order: pool, KES wallet, then backed inventory.
    const [poolRows] = await connection.execute(
      `SELECT kes_reserve, drn_reserve
       FROM network_liquidity_pools
       WHERE wallet_type = ? AND quote_currency = 'KES'
       FOR UPDATE`,
      [walletType]
    );

    if (!poolRows.length) fail(409, 'The DRN/KES pool is not configured');

    const [walletRows] = await connection.execute(
      `SELECT id, wallet_type, balance, currency, status
       FROM player_wallets
       WHERE id = ? AND player_id = ?
       FOR UPDATE`,
      [walletId, req.playerId]
    );

    if (!walletRows.length ||
        walletRows[0].wallet_type !== walletType ||
        walletRows[0].currency !== 'KES' ||
        walletRows[0].status !== 'active') {
      fail(404, 'Active KES wallet not found');
    }

    const [inventoryRows] = await connection.execute(
      `SELECT id, drn_balance, cost_basis_remaining,
              active_game_session_id
       FROM player_drn_inventory
       WHERE player_id = ? AND wallet_type = ? AND currency = 'KES'
       FOR UPDATE`,
      [req.playerId, walletType]
    );

    if (!inventoryRows.length) fail(400, 'No backed DRN inventory is available');

    const inventory = inventoryRows[0];
    if (inventory.active_game_session_id) {
      fail(409, 'Backed DRN is reserved by an active game and cannot be sold yet');
    }

    const [duplicateRows] = await connection.execute(
      `SELECT id
       FROM player_drn_inventory_transactions
       WHERE reference_id = ?
       LIMIT 1`,
      [referenceId]
    );

    if (duplicateRows.length) {
      fail(409, 'This backed DRN sale has already been processed');
    }

    const kesBefore = parseUnits(poolRows[0].kes_reserve, 2);
    const drnBefore = parseUnits(poolRows[0].drn_reserve, 8);
    const walletBefore = parseUnits(walletRows[0].balance, 2);
    const inventoryBefore = parseUnits(inventory.drn_balance, 8);
    const costBasisBefore = parseUnits(inventory.cost_basis_remaining, 2);

    if ([kesBefore, drnBefore, walletBefore, inventoryBefore, costBasisBefore]
        .some(value => value === null)) {
      throw new Error('Invalid pool, wallet, or inventory precision');
    }

    if (kesBefore <= 0n || drnBefore <= 0n) {
      fail(409, 'The selected DRN/KES pool has no usable liquidity');
    }

    if (drnInput > inventoryBefore) {
      fail(400, 'Insufficient backed DRN inventory');
    }

    const feeBps = 30n;
    const feeDenominator = 10000n;
    const netDrn = drnInput * (feeDenominator - feeBps) / feeDenominator;
    const feeDrn = drnInput - netDrn;
    const kesOutput = kesBefore * netDrn / (drnBefore + netDrn);

    if (netDrn <= 0n || kesOutput <= 0n || kesOutput >= kesBefore) {
      fail(400, 'Sale amount is too small or exceeds available KES liquidity');
    }

    const kesAfter = kesBefore - kesOutput;
    const drnAfter = drnBefore + drnInput;
    const walletAfter = walletBefore + kesOutput;
    const inventoryAfter = inventoryBefore - drnInput;

    // Release cost basis proportionally, rounded down to the nearest cent.
    const costBasisSold = inventoryBefore > 0n
      ? costBasisBefore * drnInput / inventoryBefore
      : 0n;
    const costBasisAfter = costBasisBefore - costBasisSold;

    const kesText = formatUnits(kesOutput, 2);
    const drnText = formatUnits(drnInput, 8);
    const feeText = formatUnits(feeDrn, 8);

    await connection.execute(
      `UPDATE network_liquidity_pools
       SET kes_reserve = ?, drn_reserve = ?
       WHERE wallet_type = ? AND quote_currency = 'KES'`,
      [
        formatUnits(kesAfter, 2),
        formatUnits(drnAfter, 8),
        walletType
      ]
    );

    await recordNativeTokenMarketPrice(connection, walletType, 'pool_sell');

    await connection.execute(
      `UPDATE player_wallets
       SET balance = ?
       WHERE id = ? AND player_id = ?`,
      [formatUnits(walletAfter, 2), walletId, req.playerId]
    );

    await connection.execute(
      `UPDATE player_drn_inventory
       SET drn_balance = ?, cost_basis_remaining = ?
       WHERE id = ? AND player_id = ? AND wallet_type = ?`,
      [
        formatUnits(inventoryAfter, 8),
        formatUnits(costBasisAfter, 2),
        inventory.id,
        req.playerId,
        walletType
      ]
    );

    await connection.execute(
      `INSERT INTO wallet_transactions
        (id, wallet_id, transaction_type, amount,
         balance_before, balance_after, reference_id,
         description, status)
       VALUES (?, ?, 'pool_sell', ?, ?, ?, ?, ?, 'completed')`,
      [
        uuidv4(),
        walletId,
        kesText,
        formatUnits(walletBefore, 2),
        formatUnits(walletAfter, 2),
        referenceId,
        `Backed DRN sale; 0.30% fee deducted in DRN`
      ]
    );

    await connection.execute(
      `INSERT INTO player_drn_inventory_transactions
        (player_id, wallet_type, currency, entry_type, amount,
         balance_before, balance_after, cost_basis_before,
         cost_basis_after, cost_basis_change, reference_id, description)
       VALUES (?, ?, 'KES', 'sale', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.playerId,
        walletType,
        drnText,
        formatUnits(inventoryBefore, 8),
        formatUnits(inventoryAfter, 8),
        formatUnits(costBasisBefore, 2),
        formatUnits(costBasisAfter, 2),
        `-${formatUnits(costBasisSold, 2)}`,
        referenceId,
        `Sold backed DRN to KES pool; fee ${feeText} DRN`
      ]
    );

    await connection.execute(
      `INSERT INTO network_liquidity_transactions
        (id, wallet_type, quote_currency, entry_type,
         kes_amount, drn_amount, kes_before, kes_after,
         drn_before, drn_after, reference_id, description)
       VALUES (?, ?, 'KES', 'pool_sell', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        walletType,
        kesText,
        drnText,
        formatUnits(kesBefore, 2),
        formatUnits(kesAfter, 2),
        formatUnits(drnBefore, 8),
        formatUnits(drnAfter, 8),
        referenceId,
        `Backed DRN inventory sale; 0.30% fee deducted in DRN`
      ]
    );

    await connection.commit();
    transactionStarted = false;

    return res.json({
      success: true,
      message: 'Backed DRN sale completed',
      trade: {
        reference_id: referenceId,
        wallet_type: walletType,
        drn_sold: drnText,
        fee_drn: feeText,
        fee_percent: '0.30',
        kes_received: kesText,
        kes_wallet_balance: formatUnits(walletAfter, 2),
        inventory_balance: formatUnits(inventoryAfter, 8),
        cost_basis_remaining: formatUnits(costBasisAfter, 2),
        pool_kes_reserve: formatUnits(kesAfter, 2),
        pool_drn_reserve: formatUnits(drnAfter, 8)
      }
    });
  } catch (err) {
    if (transactionStarted) await connection.rollback();

    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        success: false,
        message: 'This backed DRN sale has already been processed'
      });
    }

    if (err.status) {
      return res.status(err.status).json({
        success: false, message: err.message
      });
    }

    console.error('Backed DRN sale error:', err);
    return res.status(500).json({
      success: false, message: 'Could not complete backed DRN sale'
    });
  } finally {
    connection.release();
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


router.get('/native/market-rate', async (req, res) => {
  try {
    const walletType = String(req.query.wallet_type || 'demo').toLowerCase();

    if (!['demo', 'real'].includes(walletType)) {
      return res.status(400).json({
        success: false,
        message: 'wallet_type must be demo or real'
      });
    }

    const market = await getNativeTokenMarketRate(pool, walletType);
    return res.json({ success: true, market });
  } catch (err) {
    console.error('DRN market rate error:', err);
    return res.status(500).json({
      success: false,
      message: 'Could not retrieve market rate'
    });
  }
});

router.get('/native/market-history', async (req, res) => {
  try {
    const walletType = String(req.query.wallet_type || 'demo').toLowerCase();
    const minutes = String(req.query.minutes || '60');
    const range = String(req.query.range || '').toLowerCase();

    if (!['demo', 'real'].includes(walletType)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid wallet type'
      });
    }

    const rangeFilters = {
      '1h': 'created_at >= NOW() - INTERVAL 1 HOUR',
      '24h': 'created_at >= NOW() - INTERVAL 24 HOUR',
      '7d': 'created_at >= NOW() - INTERVAL 7 DAY',
      '30d': 'created_at >= NOW() - INTERVAL 30 DAY',
      'all': '1 = 1'
    };

    const legacyMinutes = ['1', '3', '5', '15', '30', '60'];
    const timeFilter = range
      ? rangeFilters[range]
      : legacyMinutes.includes(minutes)
        ? `created_at >= NOW() - INTERVAL ${Number(minutes)} MINUTE`
        : null;

    if (!timeFilter) {
      return res.status(400).json({
        success: false,
        message: 'range must be 1h, 24h, 7d, 30d, or all'
      });
    }

    const [prices] = await pool.execute(
      `SELECT id, price_kes_per_drn AS price,
              kes_reserve, drn_reserve, event_type, created_at
       FROM native_token_market_prices
       WHERE wallet_type = ?
         AND ${timeFilter}
       ORDER BY created_at ASC, id ASC`,
      [walletType]
    );

    return res.json({
      success: true,
      symbol: 'DRN/KES',
      wallet_type: walletType,
      range: range || `${minutes}m`,
      minutes: range ? null : Number(minutes),
      prices
    });
  } catch (err) {
    console.error('DRN market history error:', err);
    return res.status(500).json({
      success: false,
      message: 'Could not retrieve market history'
    });
  }
});

module.exports = router;
