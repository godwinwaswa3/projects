'use strict';

const crypto = require('crypto');
const pool = require('../db');

const UUID = () => crypto.randomUUID();

async function initializeMarket({
  walletType = 'demo',
  kesAmount,
  targetPrice,
  referenceId
}) {
  if (walletType !== 'demo') {
    throw new Error('Fresh market initialization is restricted to demo.');
  }

  const kesText = String(kesAmount ?? '').trim();
  const priceText = String(targetPrice ?? '').trim();
  const ref = String(referenceId ?? '').trim();

  if (!/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(kesText) ||
      Number(kesText) <= 0) {
    throw new Error('Provide a positive KES amount with at most 2 decimals.');
  }

  if (!/^(?:0|[1-9]\d{0,15})(?:\.\d{1,12})?$/.test(priceText) ||
      Number(priceText) <= 0) {
    throw new Error('Provide a positive target DRN price with at most 12 decimals.');
  }

  if (!/^[A-Za-z0-9:_-]{8,100}$/.test(ref)) {
    throw new Error('Provide a unique referenceId (8–100 safe characters).');
  }

  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [configRows] = await conn.execute(
      `SELECT max_supply, total_minted, total_burned
         FROM native_token_config
        WHERE id = 1
        FOR UPDATE`
    );

    const [engineRows] = await conn.execute(
      `SELECT enabled, target_price_kes_per_drn
         FROM drn_market_engine_config
        WHERE wallet_type = 'demo'
        FOR UPDATE`
    );

    const [treasuryRows] = await conn.execute(
      `SELECT balance, reserved_balance
         FROM house_treasury_wallets
        WHERE wallet_type = 'demo' AND currency = 'KES'
        FOR UPDATE`
    );

    const [backingRows] = await conn.execute(
      `SELECT balance, reserved_balance
         FROM drn_market_backing_wallets
        WHERE wallet_type = 'demo' AND currency = 'KES'
        FOR UPDATE`
    );

    const [inventoryRows] = await conn.execute(
      `SELECT balance, reserved_balance
         FROM drn_market_inventory
        WHERE wallet_type = 'demo'
        FOR UPDATE`
    );

    if (!configRows.length || !engineRows.length ||
        !treasuryRows.length || !backingRows.length ||
        !inventoryRows.length) {
      throw new Error('A required market, treasury, backing or inventory record is missing.');
    }

    const engine = engineRows[0];

    if (Number(engine.enabled) !== 0) {
      throw new Error('Pause the demo market engine before initializing supply.');
    }

    if (engine.target_price_kes_per_drn !== null &&
        Number(engine.target_price_kes_per_drn) !== Number(priceText)) {
      throw new Error('Target price is already established. Do not change it during initialization.');
    }

    const treasury = treasuryRows[0];
    const availableKes =
      Number(treasury.balance) - Number(treasury.reserved_balance);

    if (availableKes + 0.000001 < Number(kesText)) {
      throw new Error('Insufficient unreserved demo house KES.');
    }

    const [duplicateRows] = await conn.execute(
      `SELECT id
         FROM drn_market_backing_transactions
        WHERE wallet_type = 'demo'
          AND entry_type = 'funding_in'
          AND reference_id = ?
        LIMIT 1`,
      [ref]
    );

    if (duplicateRows.length) {
      throw new Error('This initialization reference has already been used.');
    }

    const [mintRows] = await conn.execute(
      `SELECT CAST(
         ROUND(CAST(? AS DECIMAL(18,2)) /
               CAST(? AS DECIMAL(24,12)), 8)
         AS DECIMAL(24,8)
       ) AS mint_amount`,
      [kesText, priceText]
    );

    const mintAmount = String(mintRows[0].mint_amount);

    if (!(Number(mintAmount) > 0)) {
      throw new Error('KES backing produces no DRN at the selected target price.');
    }

    const tokenConfig = configRows[0];

    const [capRows] = await conn.execute(
      `SELECT
         CAST(max_supply - total_minted AS DECIMAL(24,8)) AS remaining_supply
       FROM native_token_config
       WHERE id = 1`
    );

    if (Number(mintAmount) > Number(capRows[0].remaining_supply)) {
      throw new Error('Mint would exceed the global native-token supply cap.');
    }

    const [localSupplyRows] = await conn.execute(
      `SELECT CAST(
         COALESCE(SUM(
           CASE WHEN event_type = 'mint' THEN amount ELSE -amount END
         ), 0) AS DECIMAL(24,8)
       ) AS current_supply
       FROM drn_market_supply_events
       WHERE wallet_type = 'demo'`
    );

    const supplyBefore = String(localSupplyRows[0].current_supply);

    const backingBefore = String(backingRows[0].balance);
    const backingAfter = (Number(backingBefore) + Number(kesText)).toFixed(2);

    const reference = ref;

    const [treasuryUpdate] = await conn.execute(
      `UPDATE house_treasury_wallets
          SET balance = balance - ?
        WHERE wallet_type = 'demo'
          AND currency = 'KES'
          AND balance - reserved_balance >= ?`,
      [kesText, kesText]
    );

    if (treasuryUpdate.affectedRows !== 1) {
      throw new Error('Could not transfer unreserved KES from the house treasury.');
    }

    const [backingUpdate] = await conn.execute(
      `UPDATE drn_market_backing_wallets
          SET balance = balance + ?,
              reserved_balance = reserved_balance + ?
        WHERE wallet_type = 'demo'
          AND currency = 'KES'
          AND balance >= reserved_balance`,
      [kesText, kesText]
    );

    if (backingUpdate.affectedRows !== 1) {
      throw new Error('Could not secure the new KES backing allocation.');
    }

    await conn.execute(
      `UPDATE drn_market_inventory
          SET balance = balance + ?
        WHERE wallet_type = 'demo'`,
      [mintAmount]
    );

    const [supplyUpdate] = await conn.execute(
      `UPDATE native_token_config
          SET total_minted = total_minted + ?
        WHERE id = 1
          AND total_minted + ? <= max_supply`,
      [mintAmount, mintAmount]
    );

    if (supplyUpdate.affectedRows !== 1) {
      throw new Error('Global DRN supply cap prevented issuance.');
    }

    await conn.execute(
      `UPDATE drn_market_engine_config
          SET target_price_kes_per_drn =
            COALESCE(target_price_kes_per_drn, ?)
        WHERE wallet_type = 'demo' AND enabled = 0`,
      [priceText]
    );

    await conn.execute(
      `INSERT INTO drn_market_backing_transactions (
         id, wallet_type, currency, entry_type, amount,
         balance_before, balance_after, reference_id, description
       ) VALUES (?, 'demo', 'KES', 'funding_in', ?, ?, ?, ?, ?)`,
      [
        UUID(),
        kesText,
        backingBefore,
        backingAfter,
        reference,
        'Fresh demo DRN market backing allocation'
      ]
    );

    await conn.execute(
      `INSERT INTO drn_market_supply_events (
         id, wallet_type, event_type, amount,
         supply_before, supply_after, backing_kes,
         reference_id, reason
       ) VALUES (?, 'demo', 'mint', ?, ?, ?, ?, ?, ?)`,
      [
        UUID(),
        mintAmount,
        supplyBefore,
        (Number(supplyBefore) + Number(mintAmount)).toFixed(8),
        kesText,
        reference,
        'Fresh demo market issuance against segregated KES backing'
      ]
    );

    await conn.execute(
      `INSERT INTO drn_market_engine_events (
         wallet_type, event_type, status, target_price,
         amount_kes, amount_drn, reference_id, details
       ) VALUES (
         'demo', 'initialization', 'applied', ?,
         ?, ?, ?, JSON_OBJECT(
           'backing_wallet', 'drn_market_backing_wallets',
           'inventory_wallet', 'drn_market_inventory',
           'legacy_balances_modified', false
         )
       )`,
      [priceText, kesText, mintAmount, reference]
    );

    await conn.commit();

    return {
      success: true,
      walletType: 'demo',
      referenceId: reference,
      backingKes: kesText,
      targetPrice: priceText,
      mintedDrn: mintAmount,
      localSupplyBefore: supplyBefore,
      localSupplyAfter: (Number(supplyBefore) + Number(mintAmount)).toFixed(8),
      legacyBalancesModified: false
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

module.exports = { initializeMarket };
