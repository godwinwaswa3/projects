const crypto = require('crypto');
const { recordNativeTokenMarketPrice } = require('./native-token-market');

const VALID_WALLETS = new Set(['demo', 'real']);

const DRN_SCALE = 100000000n;

function drnAtoms(value) {
  const text = String(value ?? '').trim();

  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,8})?$/.test(text)) {
    throw new Error('Invalid DRN decimal amount.');
  }

  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * DRN_SCALE +
    BigInt((fraction + '00000000').slice(0, 8));
}


function assertWallet(walletType) {
  if (!VALID_WALLETS.has(walletType)) {
    throw new Error('Invalid DRN treasury wallet type');
  }
}

async function calculateRequiredDrn(conn, kesLiability, effectivePrice) {
  const [rows] = await conn.execute(
    `SELECT CAST(
       CEIL(
         (
           CAST(? AS DECIMAL(18,2)) /
           CAST(? AS DECIMAL(24,12))
         ) * 100000000
       ) / 100000000
       AS DECIMAL(24,8)
     ) AS required_drn`,
    [String(kesLiability), String(effectivePrice)]
  );

  return String(rows[0].required_drn);
}



async function buyDrnForHouseCollateral(conn, {
  walletType,
  gameSessionId,
  kesLiability,
  haircutPercent,
  availableDrn
}) {
  assertWallet(walletType);

  const [poolRows] = await conn.execute(
    `SELECT kes_reserve, drn_reserve
       FROM network_liquidity_pools
      WHERE wallet_type = ? AND quote_currency = 'KES'
      FOR UPDATE`,
    [walletType]
  );

  if (!poolRows.length) {
    throw new Error('AMM pool not found for DRN collateral purchase.');
  }

  const kesBefore = Number(poolRows[0].kes_reserve);
  const drnBefore = Number(poolRows[0].drn_reserve);

  const [kesRows] = await conn.execute(
    `SELECT balance, reserved_balance
       FROM house_treasury_wallets
      WHERE currency = 'KES' AND wallet_type = ?
      FOR UPDATE`,
    [walletType]
  );

  if (!kesRows.length) {
    throw new Error('House KES treasury wallet not found.');
  }

  const kesAvailable =
    Number(kesRows[0].balance) - Number(kesRows[0].reserved_balance);

  const maxCents = Math.floor((kesAvailable + 0.0000001) * 100);
  if (maxCents < 1 || kesBefore <= 0 || drnBefore <= 0) {
    throw new Error('No unreserved KES or AMM liquidity is available for DRN collateral.');
  }

  const existingDrn = Number(availableDrn);
  const liability = Number(kesLiability);
  const haircut = Number(haircutPercent);

  // The existing AMM buy charges 0.30% on gross KES.
  // The AMM receives gross KES in its reserve, but calculates DRN output
  // using net KES after the fee.
  function quote(cents) {
    const grossKes = cents / 100;
    const netKes = grossKes * 0.997;
    const drnOut = Math.floor(
      (drnBefore * netKes / (kesBefore + netKes)) * 100000000 + 0.000001
    ) / 100000000;

    const postKes = kesBefore + grossKes;
    const postDrn = drnBefore - drnOut;
    if (postDrn <= 0 || drnOut <= 0) return null;

    const effectivePrice =
      (postKes / postDrn) * ((100 - haircut) / 100);

    if (!Number.isFinite(effectivePrice) || effectivePrice <= 0) {
      return null;
    }

    const requiredDrn =
      Math.ceil((liability / effectivePrice) * 100000000 - 0.000001) /
      100000000;

    return {
      grossKes,
      drnOut,
      requiredDrn,
      covered: existingDrn + drnOut + 0.000000001 >= requiredDrn
    };
  }

  // Find the smallest purchase, in cents, that fully covers the
  // collateral requirement after the pool price moves.
  let low = 1;
  let high = maxCents;
  let best = null;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const result = quote(mid);

    if (result && result.covered) {
      best = { cents: mid, ...result };
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  if (!best) {
    throw new Error(
      `Insufficient unreserved house KES to purchase the required DRN collateral. Available KES: ${kesAvailable.toFixed(2)}.`
    );
  }

  const grossKesText = best.grossKes.toFixed(2);
  const drnBoughtText = best.drnOut.toFixed(8);
  const kesAfterPool = (kesBefore + best.grossKes).toFixed(2);
  const drnAfterPool = (drnBefore - best.drnOut).toFixed(8);

  const [kesDebit] = await conn.execute(
    `UPDATE house_treasury_wallets
        SET balance = balance - CAST(? AS DECIMAL(18,2))
      WHERE currency = 'KES'
        AND wallet_type = ?
        AND balance - reserved_balance >= CAST(? AS DECIMAL(18,2))`,
    [grossKesText, walletType, grossKesText]
  );

  if (kesDebit.affectedRows !== 1) {
    throw new Error('House KES collateral purchase debit failed.');
  }

  const [kesAfterRows] = await conn.execute(
    `SELECT balance
       FROM house_treasury_wallets
      WHERE currency = 'KES' AND wallet_type = ?`,
    [walletType]
  );

  const [poolUpdate] = await conn.execute(
    `UPDATE network_liquidity_pools
        SET kes_reserve = ?, drn_reserve = ?, updated_at = NOW(6)
      WHERE wallet_type = ? AND quote_currency = 'KES'`,
    [kesAfterPool, drnAfterPool, walletType]
  );

  if (poolUpdate.affectedRows !== 1) {
    throw new Error('Could not update the AMM pool for the DRN purchase.');
  }

  const [drnWalletRows] = await conn.execute(
    `SELECT balance, reserved_balance
       FROM house_drn_treasury_wallets
      WHERE wallet_type = ?
      FOR UPDATE`,
    [walletType]
  );

  if (!drnWalletRows.length) {
    throw new Error('House DRN reserve wallet not found.');
  }

  const drnBalanceBefore = String(drnWalletRows[0].balance);
  const drnReservedBefore = String(drnWalletRows[0].reserved_balance);

  const [drnCredit] = await conn.execute(
    `UPDATE house_drn_treasury_wallets
        SET balance = balance + CAST(? AS DECIMAL(24,8))
      WHERE wallet_type = ?`,
    [drnBoughtText, walletType]
  );

  if (drnCredit.affectedRows !== 1) {
    throw new Error('Could not credit purchased DRN to the house reserve.');
  }

  const [drnAfterRows] = await conn.execute(
    `SELECT balance, reserved_balance
       FROM house_drn_treasury_wallets
      WHERE wallet_type = ?`,
    [walletType]
  );

  const referenceId = `game:${gameSessionId}:collateral-buy`;

  await conn.execute(
    `INSERT INTO house_treasury_transactions (
       id, currency, wallet_type, entry_type, amount,
       balance_before, balance_after, reference_id, description
     ) VALUES (?, 'KES', ?, 'adjustment_out', ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      walletType,
      grossKesText,
      String(kesRows[0].balance),
      String(kesAfterRows[0].balance),
      referenceId,
      'KES used to purchase backed DRN collateral through the AMM; 0.30% fee included'
    ]
  );

  await conn.execute(
    `INSERT INTO house_drn_treasury_transactions (
       id, wallet_type, entry_type, amount,
       balance_before, balance_after,
       reserved_before, reserved_after,
       kes_per_drn, kes_value, reference_id, description
     ) VALUES (?, ?, 'pool_transfer_in', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      walletType,
      drnBoughtText,
      drnBalanceBefore,
      String(drnAfterRows[0].balance),
      drnReservedBefore,
      String(drnAfterRows[0].reserved_balance),
      (best.grossKes / best.drnOut).toFixed(12),
      grossKesText,
      referenceId,
      'Backed DRN purchased from AMM and credited to house collateral reserve'
    ]
  );

  await conn.execute(
    `INSERT INTO network_liquidity_transactions (
       id, wallet_type, quote_currency, entry_type,
       kes_amount, drn_amount, kes_before, kes_after,
       drn_before, drn_after, reference_id, description
     ) VALUES (?, ?, 'KES', 'pool_buy', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      walletType,
      grossKesText,
      drnBoughtText,
      kesBefore.toFixed(2),
      kesAfterPool,
      drnBefore.toFixed(8),
      drnAfterPool,
      referenceId,
      'House DRN collateral purchase through AMM; 0.30% buy fee included'
    ]
  );

  return {
    kesSpent: grossKesText,
    drnBought: drnBoughtText
  };
}


async function applyDrnGamePricePressure(conn, {
  gameSessionId,
  walletType,
  outcome,
  realizedLossKes = '0.00',
  rewardDrn = '0.00000000'
}) {
  assertWallet(walletType);

  if (!gameSessionId || !['loss', 'win'].includes(outcome)) {
    throw new Error('Invalid DRN game price-pressure request');
  }

  const [configRows] = await conn.execute(
    `SELECT enabled, loss_buy_pressure_percent, win_sell_pressure_percent
       FROM drn_house_backing_config
      WHERE wallet_type = ?
      FOR UPDATE`,
    [walletType]
  );

  if (!configRows.length) {
    throw new Error('DRN price-pressure configuration is missing');
  }

  if (Number(configRows[0].enabled) !== 1) {
    return { applied: false, reason: 'drn_backing_disabled' };
  }

  const config = configRows[0];
  const pressurePercent = Number(
    outcome === 'loss'
      ? config.loss_buy_pressure_percent
      : config.win_sell_pressure_percent
  );

  if (!Number.isFinite(pressurePercent) ||
      pressurePercent < 0 || pressurePercent > 100) {
    throw new Error('Invalid DRN game price-pressure percentage');
  }

  if (pressurePercent === 0) {
    return { applied: false, reason: 'pressure_disabled' };
  }

  const referenceId = `game:${gameSessionId}:${outcome}-pressure`;

  const [poolRows] = await conn.execute(
    `SELECT kes_reserve, drn_reserve
       FROM network_liquidity_pools
      WHERE wallet_type = ? AND quote_currency = 'KES'
      FOR UPDATE`,
    [walletType]
  );

  if (!poolRows.length) {
    throw new Error('DRN AMM pool is missing for game price pressure');
  }

  const kesBefore = Number(poolRows[0].kes_reserve);
  const drnBefore = Number(poolRows[0].drn_reserve);

  if (!Number.isFinite(kesBefore) || !Number.isFinite(drnBefore) ||
      kesBefore <= 0 || drnBefore <= 0) {
    throw new Error('DRN AMM pool has invalid reserves');
  }

  if (outcome === 'loss') {
    const loss = Number(realizedLossKes);

    if (!Number.isFinite(loss) || loss < 0) {
      throw new Error('Invalid realized KES loss for DRN price pressure');
    }

    const targetKes = Math.floor(
      (loss * pressurePercent / 100 + 0.000000001) * 100
    ) / 100;

    if (targetKes < 0.01) {
      return { applied: false, reason: 'loss_below_trade_minimum' };
    }

    const [kesRows] = await conn.execute(
      `SELECT balance, reserved_balance
         FROM house_treasury_wallets
        WHERE currency = 'KES' AND wallet_type = ?
        FOR UPDATE`,
      [walletType]
    );

    if (!kesRows.length) {
      throw new Error('House KES treasury wallet is missing');
    }

    const kesBalanceBefore = Number(kesRows[0].balance);
    const kesReserved = Number(kesRows[0].reserved_balance);
    const kesAvailable = kesBalanceBefore - kesReserved;

    // Require the full configured loss-buy amount; never make a partial buy.
    if (kesAvailable + 0.000001 < targetKes) {
      throw new Error(
        `Insufficient unreserved house KES for full loss pressure: ` +
        `required ${targetKes.toFixed(2)}, available ${kesAvailable.toFixed(2)}`
      );
    }

    const grossKes = targetKes;

    if (grossKes < 0.01) {
      return { applied: false, reason: 'loss_below_trade_minimum' };
    }

    // The AMM receives gross KES; DRN output is calculated after the 0.30% fee.
    const netKes = grossKes * 0.997;
    const drnOut = Math.floor(
      (drnBefore * netKes / (kesBefore + netKes)) * 100000000 + 0.000001
    ) / 100000000;

    if (drnOut <= 0 || drnOut >= drnBefore) {
      return { applied: false, reason: 'buy_quote_too_small' };
    }

    const grossKesText = grossKes.toFixed(2);
    const drnOutText = drnOut.toFixed(8);
    const kesAfterPool = (kesBefore + grossKes).toFixed(2);
    const drnAfterPool = (drnBefore - drnOut).toFixed(8);

    const [kesDebit] = await conn.execute(
      `UPDATE house_treasury_wallets
          SET balance = balance - CAST(? AS DECIMAL(18,2))
        WHERE currency = 'KES'
          AND wallet_type = ?
          AND balance - reserved_balance >= CAST(? AS DECIMAL(18,2))`,
      [grossKesText, walletType, grossKesText]
    );

    if (kesDebit.affectedRows !== 1) {
      throw new Error('Could not debit KES for loss-driven DRN purchase');
    }

    const [poolUpdate] = await conn.execute(
      `UPDATE network_liquidity_pools
          SET kes_reserve = ?, drn_reserve = ?, updated_at = NOW(6)
        WHERE wallet_type = ? AND quote_currency = 'KES'`,
      [kesAfterPool, drnAfterPool, walletType]
    );

    if (poolUpdate.affectedRows !== 1) {
      throw new Error('Could not update DRN pool after loss-driven purchase');
    }

    const [drnWalletRows] = await conn.execute(
      `SELECT balance, reserved_balance
         FROM house_drn_treasury_wallets
        WHERE wallet_type = ?
        FOR UPDATE`,
      [walletType]
    );

    if (!drnWalletRows.length) {
      throw new Error('House DRN reserve wallet is missing');
    }

    const drnBalanceBefore = String(drnWalletRows[0].balance);
    const drnReservedBefore = String(drnWalletRows[0].reserved_balance);

    const [drnCredit] = await conn.execute(
      `UPDATE house_drn_treasury_wallets
          SET balance = balance + CAST(? AS DECIMAL(24,8))
        WHERE wallet_type = ?`,
      [drnOutText, walletType]
    );

    if (drnCredit.affectedRows !== 1) {
      throw new Error('Could not credit purchased DRN to house reserve');
    }

    const [drnAfterRows] = await conn.execute(
      `SELECT balance, reserved_balance
         FROM house_drn_treasury_wallets
        WHERE wallet_type = ?`,
      [walletType]
    );

    const [kesAfterRows] = await conn.execute(
      `SELECT balance
         FROM house_treasury_wallets
        WHERE currency = 'KES' AND wallet_type = ?`,
      [walletType]
    );

    await conn.execute(
      `INSERT INTO house_treasury_transactions
         (id, currency, wallet_type, entry_type, amount,
          balance_before, balance_after, reference_id, description)
       VALUES (?, 'KES', ?, 'adjustment_out', ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        walletType,
        grossKesText,
        String(kesRows[0].balance),
        String(kesAfterRows[0].balance),
        referenceId,
        '100% loss-driven DRN buy pressure; 0.30% AMM fee included'
      ]
    );

    await conn.execute(
      `INSERT INTO house_drn_treasury_transactions
         (id, wallet_type, entry_type, amount,
          balance_before, balance_after, reserved_before, reserved_after,
          kes_per_drn, kes_value, reference_id, description)
       VALUES (?, ?, 'pool_transfer_in', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        walletType,
        drnOutText,
        drnBalanceBefore,
        String(drnAfterRows[0].balance),
        drnReservedBefore,
        String(drnAfterRows[0].reserved_balance),
        (grossKes / drnOut).toFixed(12),
        grossKesText,
        referenceId,
        'DRN purchased from AMM using realized player loss and credited to house reserve'
      ]
    );

    await conn.execute(
      `INSERT INTO network_liquidity_transactions
         (id, wallet_type, quote_currency, entry_type,
          kes_amount, drn_amount, kes_before, kes_after,
          drn_before, drn_after, reference_id, description)
       VALUES (?, ?, 'KES', 'pool_buy', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        walletType,
        grossKesText,
        drnOutText,
        kesBefore.toFixed(2),
        kesAfterPool,
        drnBefore.toFixed(8),
        drnAfterPool,
        referenceId,
        'Loss-driven house DRN buy pressure through AMM; 0.30% fee included'
      ]
    );

    await recordNativeTokenMarketPrice(
      conn, walletType, 'loss_buy', referenceId
    );

    return {
      applied: true,
      outcome,
      kesSpent: grossKesText,
      drnBought: drnOutText,
      pressurePercent
    };
  }

  const reward = Number(rewardDrn);

  if (!Number.isFinite(reward) || reward < 0) {
    throw new Error('Invalid DRN reward for win-side price pressure');
  }

  const targetDrn = Math.floor(
    (reward * pressurePercent / 100 + 0.000000000001) * 100000000
  ) / 100000000;

  if (targetDrn < 0.00000001) {
    return { applied: false, reason: 'reward_below_trade_minimum' };
  }

  const [drnWalletRows] = await conn.execute(
    `SELECT balance, reserved_balance
       FROM house_drn_treasury_wallets
      WHERE wallet_type = ?
      FOR UPDATE`,
    [walletType]
  );

  if (!drnWalletRows.length) {
    throw new Error('House DRN reserve wallet is missing');
  }

  const drnBalanceBefore = Number(drnWalletRows[0].balance);
  const drnReserved = Number(drnWalletRows[0].reserved_balance);
  const drnAvailable = drnBalanceBefore - drnReserved;
  const grossDrn = Math.floor(
    (Math.min(targetDrn, drnAvailable) + 0.000000000001) * 100000000
  ) / 100000000;

  if (grossDrn < 0.00000001) {
    return { applied: false, reason: 'no_unreserved_house_drn' };
  }

  // The pool receives gross DRN; KES output uses DRN after the 0.30% fee.
  const netDrn = grossDrn * 0.997;
  const kesOut = Math.floor(
    (kesBefore * netDrn / (drnBefore + netDrn) + 0.000000001) * 100
  ) / 100;

  if (kesOut < 0.01 || kesOut >= kesBefore) {
    return { applied: false, reason: 'sell_quote_too_small' };
  }

  const grossDrnText = grossDrn.toFixed(8);
  const kesOutText = kesOut.toFixed(2);
  const kesAfterPool = (kesBefore - kesOut).toFixed(2);
  const drnAfterPool = (drnBefore + grossDrn).toFixed(8);

  const [kesRows] = await conn.execute(
    `SELECT balance, reserved_balance
       FROM house_treasury_wallets
      WHERE currency = 'KES' AND wallet_type = ?
      FOR UPDATE`,
    [walletType]
  );

  if (!kesRows.length) {
    throw new Error('House KES treasury wallet is missing');
  }

  const [drnDebit] = await conn.execute(
    `UPDATE house_drn_treasury_wallets
        SET balance = balance - CAST(? AS DECIMAL(24,8))
      WHERE wallet_type = ?
        AND balance - reserved_balance >= CAST(? AS DECIMAL(24,8))`,
    [grossDrnText, walletType, grossDrnText]
  );

  if (drnDebit.affectedRows !== 1) {
    throw new Error('Could not debit unreserved DRN for win-side sell pressure');
  }

  const [poolUpdate] = await conn.execute(
    `UPDATE network_liquidity_pools
        SET kes_reserve = ?, drn_reserve = ?, updated_at = NOW(6)
      WHERE wallet_type = ? AND quote_currency = 'KES'`,
    [kesAfterPool, drnAfterPool, walletType]
  );

  if (poolUpdate.affectedRows !== 1) {
    throw new Error('Could not update DRN pool after win-side sale');
  }

  const [kesCredit] = await conn.execute(
    `UPDATE house_treasury_wallets
        SET balance = balance + CAST(? AS DECIMAL(18,2))
      WHERE currency = 'KES' AND wallet_type = ?`,
    [kesOutText, walletType]
  );

  if (kesCredit.affectedRows !== 1) {
    throw new Error('Could not credit KES proceeds from win-side DRN sale');
  }

  const [drnAfterRows] = await conn.execute(
    `SELECT balance, reserved_balance
       FROM house_drn_treasury_wallets
      WHERE wallet_type = ?`,
    [walletType]
  );

  const [kesAfterRows] = await conn.execute(
    `SELECT balance
       FROM house_treasury_wallets
      WHERE currency = 'KES' AND wallet_type = ?`,
    [walletType]
  );

  await conn.execute(
    `INSERT INTO house_treasury_transactions
       (id, currency, wallet_type, entry_type, amount,
        balance_before, balance_after, reference_id, description)
     VALUES (?, 'KES', ?, 'adjustment_in', ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      walletType,
      kesOutText,
      String(kesRows[0].balance),
      String(kesAfterRows[0].balance),
      referenceId,
      'KES proceeds from 100% win-driven DRN sell pressure; 0.30% AMM fee included'
    ]
  );

  await conn.execute(
    `INSERT INTO house_drn_treasury_transactions
       (id, wallet_type, entry_type, amount,
        balance_before, balance_after, reserved_before, reserved_after,
        kes_per_drn, kes_value, reference_id, description)
     VALUES (?, ?, 'pool_transfer_out', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      walletType,
      grossDrnText,
      String(drnWalletRows[0].balance),
      String(drnAfterRows[0].balance),
      String(drnWalletRows[0].reserved_balance),
      String(drnAfterRows[0].reserved_balance),
      (kesOut / grossDrn).toFixed(12),
      kesOutText,
      referenceId,
      'Unreserved house DRN sold through AMM after player win'
    ]
  );

  await conn.execute(
    `INSERT INTO network_liquidity_transactions
       (id, wallet_type, quote_currency, entry_type,
        kes_amount, drn_amount, kes_before, kes_after,
        drn_before, drn_after, reference_id, description)
     VALUES (?, ?, 'KES', 'pool_sell', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      walletType,
      kesOutText,
      grossDrnText,
      kesBefore.toFixed(2),
      kesAfterPool,
      drnBefore.toFixed(8),
      drnAfterPool,
      referenceId,
      'Win-driven house DRN sell pressure through AMM; 0.30% fee included'
    ]
  );

  await recordNativeTokenMarketPrice(
    conn, walletType, 'win_sell', referenceId
  );

  return {
    applied: true,
    outcome,
    drnSold: grossDrnText,
    kesReceived: kesOutText,
    pressurePercent
  };
}

async function lockDrnCollateralForGame(conn, {
  gameSessionId,
  kesLiability
}) {
  const [rows] = await conn.execute(
    `SELECT wallet_type
     FROM house_treasury_reservations
     WHERE game_session_id = ?
       AND status = 'reserved'
     FOR UPDATE`,
    [gameSessionId]
  );

  if (!rows.length) {
    throw new Error('Existing KES game reservation required before DRN collateral');
  }

  return lockDrnCollateral(conn, {
    walletType: rows[0].wallet_type,
    gameSessionId,
    kesLiability
  });
}

async function lockDrnCollateral(conn, {
  walletType,
  gameSessionId,
  kesLiability
}) {
  assertWallet(walletType);

  const [configs] = await conn.execute(
    `SELECT *
     FROM drn_house_backing_config
     WHERE wallet_type = ?
     FOR UPDATE`,
    [walletType]
  );

  if (!configs.length || Number(configs[0].enabled) !== 1) {
    return { enabled: false, reserved: false };
  }

  const config = configs[0];

  const [pools] = await conn.execute(
    `SELECT kes_reserve, drn_reserve
     FROM network_liquidity_pools
     WHERE wallet_type = ?
       AND quote_currency = 'KES'
     FOR UPDATE`,
    [walletType]
  );

  if (!pools.length ||
      Number(pools[0].kes_reserve) < Number(config.minimum_pool_kes) ||
      Number(pools[0].kes_reserve) <= 0 ||
      Number(pools[0].drn_reserve) <= 0) {
    throw new Error('DRN collateral requires a sufficiently funded KES/DRN pool');
  }

  // Snapshot the live market spot price while the pool row is locked.
  // This avoids depending on a separately refreshed history record.
  const [prices] = await conn.execute(
    `SELECT CAST(
       CAST(kes_reserve AS DECIMAL(18,2)) /
       NULLIF(CAST(drn_reserve AS DECIMAL(24,8)), 0)
       AS DECIMAL(24,12)
     ) AS drn_price_kes
     FROM network_liquidity_pools
     WHERE wallet_type = ?
       AND quote_currency = 'KES'
     FOR UPDATE`,
    [walletType]
  );

  if (!prices.length ||
      !(Number(prices[0].drn_price_kes) > 0)) {
    throw new Error('Live DRN/KES market price is invalid; collateral reservation refused');
  }

  const [effectiveRows] = await conn.execute(
    `SELECT CAST(
       CAST(? AS DECIMAL(24,12)) *
       (100 - CAST(? AS DECIMAL(5,2))) / 100
       AS DECIMAL(24,12)
     ) AS effective_price`,
    [
      String(prices[0].drn_price_kes),
      String(config.haircut_percent)
    ]
  );

  let effectivePrice = String(effectiveRows[0].effective_price);

  if (!(Number(effectivePrice) > 0)) {
    throw new Error('Invalid conservative DRN/KES collateral price');
  }

  let requiredDrn = await calculateRequiredDrn(
    conn,
    kesLiability,
    effectivePrice
  );

  const [wallets] = await conn.execute(
    `SELECT balance, reserved_balance
     FROM house_drn_treasury_wallets
     WHERE wallet_type = ?
     FOR UPDATE`,
    [walletType]
  );

  if (!wallets.length) {
    throw new Error('DRN house reserve wallet not found');
  }

  const wallet = wallets[0];

  const [availability] = await conn.execute(
    `SELECT
       CAST(
         CAST(? AS DECIMAL(24,8)) -
         CAST(? AS DECIMAL(24,8))
         AS DECIMAL(24,8)
       ) AS available_drn,
       CAST(? AS DECIMAL(24,8)) AS required_drn`,
    [
      String(wallet.balance),
      String(wallet.reserved_balance),
      requiredDrn
    ]
  );

  if (drnAtoms(availability[0].available_drn) <
      drnAtoms(availability[0].required_drn)) {

    // Automatically buy the collateral shortfall through the AMM.
    await buyDrnForHouseCollateral(conn, {
      walletType,
      gameSessionId,
      kesLiability,
      haircutPercent: config.haircut_percent,
      availableDrn: availability[0].available_drn
    });

    // Recalculate the AMM spot price after the purchase.
    const [postPurchasePrices] = await conn.execute(
      `SELECT CAST(
         CAST(kes_reserve AS DECIMAL(18,2)) /
         NULLIF(CAST(drn_reserve AS DECIMAL(24,8)), 0)
         AS DECIMAL(24,12)
       ) AS drn_price_kes
       FROM network_liquidity_pools
       WHERE wallet_type = ? AND quote_currency = 'KES'
       FOR UPDATE`,
      [walletType]
    );

    if (!postPurchasePrices.length ||
        !(Number(postPurchasePrices[0].drn_price_kes) > 0)) {
      throw new Error('Post-purchase DRN/KES market price is invalid.');
    }

    const [postEffectiveRows] = await conn.execute(
      `SELECT CAST(
         CAST(? AS DECIMAL(24,12)) *
         (100 - CAST(? AS DECIMAL(5,2))) / 100
         AS DECIMAL(24,12)
       ) AS effective_price`,
      [
        String(postPurchasePrices[0].drn_price_kes),
        String(config.haircut_percent)
      ]
    );

    effectivePrice = String(postEffectiveRows[0].effective_price);

    requiredDrn = await calculateRequiredDrn(
      conn,
      kesLiability,
      effectivePrice
    );

    const [postWalletRows] = await conn.execute(
      `SELECT balance, reserved_balance
       FROM house_drn_treasury_wallets
       WHERE wallet_type = ?
       FOR UPDATE`,
      [walletType]
    );

    if (!postWalletRows.length) {
      throw new Error('House DRN reserve wallet not found after purchase.');
    }

    // Refresh the wallet values used by the reservation ledger below.
    // The AMM purchase has increased the house DRN balance.
    wallet.balance = postWalletRows[0].balance;
    wallet.reserved_balance = postWalletRows[0].reserved_balance;

    const [postAvailability] = await conn.execute(
      `SELECT
         CAST(
           CAST(? AS DECIMAL(24,8)) -
           CAST(? AS DECIMAL(24,8))
           AS DECIMAL(24,8)
         ) AS available_drn,
         CAST(? AS DECIMAL(24,8)) AS required_drn`,
      [
        String(postWalletRows[0].balance),
        String(postWalletRows[0].reserved_balance),
        requiredDrn
      ]
    );

    if (drnAtoms(postAvailability[0].available_drn) <
        drnAtoms(postAvailability[0].required_drn)) {
      throw new Error('Automatic AMM purchase did not fully secure DRN collateral.');
    }
  }
  if (drnAtoms(requiredDrn) <= 0n) {
    throw new Error('DRN collateral requirement must be positive');
  }

  const balance = String(wallet.balance);
  const reservedBefore = String(wallet.reserved_balance);

  const [reserveUpdate] = await conn.execute(
    `UPDATE house_drn_treasury_wallets
     SET reserved_balance = reserved_balance + ?
     WHERE wallet_type = ?
       AND balance - reserved_balance >= ?`,
    [requiredDrn, walletType, requiredDrn]
  );
  if (reserveUpdate.affectedRows !== 1) {
    throw new Error('Insufficient unreserved DRN house collateral');
  }

  const [updated] = await conn.execute(
    `SELECT balance, reserved_balance
     FROM house_drn_treasury_wallets
     WHERE wallet_type = ?`,
    [walletType]
  );

  if (String(updated[0].reserved_balance) === reservedBefore) {
    throw new Error('DRN collateral reservation update failed');
  }

  await conn.execute(
    `INSERT INTO house_drn_treasury_reservations
     (id, game_session_id, wallet_type, reserved_amount,
      actual_payout, kes_per_drn, kes_liability, status)
     VALUES (?, ?, ?, ?, 0, ?, ?, 'reserved')`,
    [
      crypto.randomUUID(),
      gameSessionId,
      walletType,
      requiredDrn,
      effectivePrice,
      String(kesLiability)
    ]
  );

  await conn.execute(
    `INSERT INTO house_drn_treasury_transactions
     (id, wallet_type, entry_type, amount,
      balance_before, balance_after,
      reserved_before, reserved_after,
      kes_per_drn, kes_value, reference_id, description)
     VALUES (?, ?, 'reservation_lock', ?,
             ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      walletType,
      requiredDrn,
      String(updated[0].balance),
      String(updated[0].balance),
      reservedBefore,
      String(updated[0].reserved_balance),
      effectivePrice,
      String(kesLiability),
      `game:${gameSessionId}:initial`,
      'Initial DRN collateral reservation for game payout liability'
    ]
  );

  return {
    enabled: true,
    reserved: true,
    reservedDrn: requiredDrn,
    effectiveKesPerDrn: effectivePrice
  };
}


async function syncDrnCollateralForGame(conn, gameSessionId) {
  const [kesRows] = await conn.execute(
    `SELECT wallet_type, payout_cap, status
     FROM house_treasury_reservations
     WHERE game_session_id = ?
     FOR UPDATE`,
    [gameSessionId]
  );

  if (!kesRows.length || kesRows[0].status !== 'reserved') {
    throw new Error('An active KES reservation is required for DRN collateral sync');
  }

  const [drnRows] = await conn.execute(
    `SELECT id
     FROM house_drn_treasury_reservations
     WHERE game_session_id = ?
       AND status = 'reserved'
     FOR UPDATE`,
    [gameSessionId]
  );

  if (drnRows.length) {
    return resizeDrnCollateral(conn, {
      gameSessionId,
      kesLiability: String(kesRows[0].payout_cap)
    });
  }

  return lockDrnCollateral(conn, {
    walletType: kesRows[0].wallet_type,
    gameSessionId,
    kesLiability: String(kesRows[0].payout_cap)
  });
}

async function resizeDrnCollateral(conn, {
  gameSessionId,
  kesLiability
}) {
  const [reservations] = await conn.execute(
    `SELECT *
     FROM house_drn_treasury_reservations
     WHERE game_session_id = ?
       AND status = 'reserved'
     FOR UPDATE`,
    [gameSessionId]
  );

  if (!reservations.length) return { reserved: false };

  const reservation = reservations[0];
  const walletType = reservation.wallet_type;

  const requiredDrn = await calculateRequiredDrn(
    conn,
    kesLiability,
    reservation.kes_per_drn
  );

  const oldAmount = String(reservation.reserved_amount);

  const [deltaRows] = await conn.execute(
    `SELECT
       CAST(
         CAST(? AS DECIMAL(24,8)) -
         CAST(? AS DECIMAL(24,8))
         AS DECIMAL(24,8)
       ) AS delta`,
    [requiredDrn, oldAmount]
  );

  const delta = Number(deltaRows[0].delta);

  if (delta === 0) {
    await conn.execute(
      `UPDATE house_drn_treasury_reservations
       SET kes_liability = ?
       WHERE id = ?`,
      [String(kesLiability), reservation.id]
    );
    return { reserved: true, changed: false };
  }

  const [wallets] = await conn.execute(
    `SELECT balance, reserved_balance
     FROM house_drn_treasury_wallets
     WHERE wallet_type = ?
     FOR UPDATE`,
    [walletType]
  );

  if (!wallets.length) throw new Error('DRN house reserve wallet not found');

  const wallet = wallets[0];
  const balanceBefore = String(wallet.balance);
  const reservedBefore = String(wallet.reserved_balance);

  if (delta > 0) {
    const [result] = await conn.execute(
      `UPDATE house_drn_treasury_wallets
       SET reserved_balance = reserved_balance + ?
       WHERE wallet_type = ?
         AND balance - reserved_balance >= ?`,
      [String(deltaRows[0].delta), walletType, String(deltaRows[0].delta)]
    );

    if (result.affectedRows !== 1) {
      throw new Error('Insufficient unreserved DRN for increased game liability');
    }
  } else {
    await conn.execute(
      `UPDATE house_drn_treasury_wallets
       SET reserved_balance = reserved_balance - ?
       WHERE wallet_type = ?
         AND reserved_balance >= ?`,
      [String(-delta), walletType, String(-delta)]
    );
  }

  const [updated] = await conn.execute(
    `SELECT balance, reserved_balance
     FROM house_drn_treasury_wallets
     WHERE wallet_type = ?`,
    [walletType]
  );

  const increase = delta > 0;
  const amount = String(Math.abs(delta));

  await conn.execute(
    `UPDATE house_drn_treasury_reservations
     SET reserved_amount = ?, kes_liability = ?
     WHERE id = ?`,
    [requiredDrn, String(kesLiability), reservation.id]
  );

  await conn.execute(
    `INSERT INTO house_drn_treasury_transactions
     (id, wallet_type, entry_type, amount,
      balance_before, balance_after,
      reserved_before, reserved_after,
      kes_per_drn, kes_value, reference_id, description)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      walletType,
      increase ? 'reservation_lock' : 'reservation_release',
      amount,
      balanceBefore,
      String(updated[0].balance),
      reservedBefore,
      String(updated[0].reserved_balance),
      String(reservation.kes_per_drn),
      String(kesLiability),
      `game:${gameSessionId}:resize:${crypto.randomUUID()}`,
      increase
        ? 'Additional DRN collateral for increased game liability'
        : 'Release of excess DRN collateral after liability reduction'
    ]
  );

  return { reserved: true, changed: true, reservedDrn: requiredDrn };
}



async function payDrnCollateralForGame(conn, {
  gameSessionId,
  playerId,
  walletType,
  kesValue
}) {
  if (!gameSessionId || !playerId || !kesValue) {
    throw new Error('DRN reward requires a session, player and KES value');
  }

  assertWallet(walletType);

  const [reservations] = await conn.execute(
    `SELECT *
       FROM house_drn_treasury_reservations
      WHERE game_session_id = ?
        AND wallet_type = ?
        AND status = 'reserved'
      FOR UPDATE`,
    [gameSessionId, walletType]
  );

  if (!reservations.length) {
    throw new Error('Profitable game has no reserved DRN collateral');
  }

  const reservation = reservations[0];

  const [configs] = await conn.execute(
    `SELECT enabled, minimum_pool_kes, reward_spread_percent
       FROM drn_house_backing_config
      WHERE wallet_type = ?
      FOR UPDATE`,
    [walletType]
  );

  if (!configs.length || Number(configs[0].enabled) !== 1) {
    throw new Error('DRN reward backing is disabled for this wallet');
  }

  const config = configs[0];

  const [pools] = await conn.execute(
    `SELECT kes_reserve, drn_reserve,
            CAST(
              CAST(kes_reserve AS DECIMAL(18,2)) /
              NULLIF(CAST(drn_reserve AS DECIMAL(24,8)), 0)
              AS DECIMAL(24,12)
            ) AS live_price
       FROM network_liquidity_pools
      WHERE wallet_type = ?
        AND quote_currency = 'KES'
      FOR UPDATE`,
    [walletType]
  );

  if (!pools.length ||
      Number(pools[0].kes_reserve) < Number(config.minimum_pool_kes) ||
      Number(pools[0].kes_reserve) <= 0 ||
      Number(pools[0].drn_reserve) <= 0) {
    throw new Error('Insufficient live DRN market liquidity for reward pricing');
  }

  const livePrice = String(pools[0].live_price);

  if (!livePrice || Number(livePrice) <= 0) {
    throw new Error('Invalid live DRN/KES exchange rate');
  }

  const rewardSpreadPercent = String(config.reward_spread_percent);
  const spreadNumber = Number(rewardSpreadPercent);

  if (!Number.isFinite(spreadNumber) ||
      spreadNumber < 0 || spreadNumber >= 100) {
    throw new Error('Invalid DRN reward conversion spread');
  }

  // Apply the disclosed reward spread before converting KES to DRN.
  const [rewardValueRows] = await conn.execute(
    `SELECT CAST(
       ROUND(
         CAST(? AS DECIMAL(18,2)) *
         (100.00 - CAST(? AS DECIMAL(5,2))) / 100.00,
         2
       ) AS DECIMAL(18,2)
     ) AS reward_kes_value`,
    [String(kesValue), rewardSpreadPercent]
  );

  const rewardKesValue = String(rewardValueRows[0].reward_kes_value);

  if (Number(rewardKesValue) <= 0) {
    throw new Error('Net DRN reward conversion value must be positive');
  }

  // Round upward to 8 DRN decimal places.
  const rewardDrn = await calculateRequiredDrn(
    conn,
    rewardKesValue,
    livePrice
  );

  if (drnAtoms(rewardDrn) <= 0n) {
    throw new Error('Calculated DRN reward must be positive');
  }

  const [walletRows] = await conn.execute(
    `SELECT balance, reserved_balance
       FROM house_drn_treasury_wallets
      WHERE wallet_type = ?
      FOR UPDATE`,
    [walletType]
  );

  if (!walletRows.length) {
    throw new Error('DRN house reserve wallet not found');
  }

  const houseWallet = walletRows[0];
  const balanceBefore = String(houseWallet.balance);
  const reservedBefore = String(houseWallet.reserved_balance);
  const reservedAmount = String(reservation.reserved_amount);

  const balanceAtoms = drnAtoms(balanceBefore);
  const reservedAtoms = drnAtoms(reservedBefore);
  const currentReservationAtoms = drnAtoms(reservedAmount);

  if (reservedAtoms < currentReservationAtoms) {
    throw new Error('DRN house reserve does not cover this game reservation');
  }

  // Protect every other active game's reservation.
  // The current game's reservation is released as part of this payout.
  const otherReservationsAtoms = reservedAtoms - currentReservationAtoms;
  const spendableAtoms = balanceAtoms - otherReservationsAtoms;

  if (spendableAtoms < drnAtoms(rewardDrn)) {
    throw new Error(
      'Total house DRN cannot cover this payout while protecting other active games'
    );
  }

  await conn.execute(
    `INSERT IGNORE INTO player_drn_inventory
       (player_id, wallet_type, currency)
     VALUES (?, ?, 'KES')`,
    [playerId, walletType]
  );

  const [inventoryRows] = await conn.execute(
    `SELECT id, active_game_session_id,
            drn_balance, cost_basis_remaining
       FROM player_drn_inventory
      WHERE player_id = ?
        AND wallet_type = ?
        AND currency = 'KES'
      FOR UPDATE`,
    [playerId, walletType]
  );

  if (!inventoryRows.length || inventoryRows[0].active_game_session_id) {
    throw new Error('Player DRN inventory is unavailable for reward credit');
  }

  const [houseDebit] = await conn.execute(
    `UPDATE house_drn_treasury_wallets
        SET balance = balance - ?,
            reserved_balance = reserved_balance - ?
      WHERE wallet_type = ?
        AND balance >= ?
        AND reserved_balance >= ?
        AND balance - (reserved_balance - ?) >= ?`,
    [
      rewardDrn,
      reservedAmount,
      walletType,
      rewardDrn,
      reservedAmount,
      reservedAmount,
      rewardDrn
    ]
  );

  if (houseDebit.affectedRows !== 1) {
    throw new Error('DRN house treasury reward debit failed');
  }

  const [houseAfterRows] = await conn.execute(
    `SELECT balance, reserved_balance
       FROM house_drn_treasury_wallets
      WHERE wallet_type = ?`,
    [walletType]
  );

  const [inventoryCredit] = await conn.execute(
    `UPDATE player_drn_inventory
        SET drn_balance = drn_balance + ?,
            cost_basis_remaining = cost_basis_remaining + ?
      WHERE id = ?
        AND active_game_session_id IS NULL`,
    [
      rewardDrn,
      rewardKesValue,
      inventoryRows[0].id
    ]
  );

  if (inventoryCredit.affectedRows !== 1) {
    throw new Error('Could not credit the player DRN reward');
  }

  // Record the exact inventory movement inside the same settlement transaction.
  const [inventoryAfterRows] = await conn.execute(
    `SELECT drn_balance, cost_basis_remaining
       FROM player_drn_inventory
      WHERE id = ?
      FOR UPDATE`,
    [inventoryRows[0].id]
  );

  if (!inventoryAfterRows.length) {
    throw new Error('Could not verify the credited player DRN inventory');
  }

  const inventoryBefore = inventoryRows[0];
  const inventoryAfter = inventoryAfterRows[0];

  await conn.execute(
    `INSERT INTO player_drn_inventory_transactions
       (player_id, wallet_type, currency, game_session_id,
        entry_type, amount, balance_before, balance_after,
        cost_basis_before, cost_basis_after, cost_basis_change,
        reference_id, description)
     VALUES (?, ?, 'KES', ?, 'game_reward', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      playerId,
      walletType,
      gameSessionId,
      rewardDrn,
      String(inventoryBefore.drn_balance),
      String(inventoryAfter.drn_balance),
      String(inventoryBefore.cost_basis_remaining),
      String(inventoryAfter.cost_basis_remaining),
      rewardKesValue,
      `game:${gameSessionId}:reward`,
      `DRN game reward: gross KES ${kesValue}, ${rewardSpreadPercent}% spread, net KES ${rewardKesValue}`
    ]
  );

  const [reservationUpdate] = await conn.execute(
    `UPDATE house_drn_treasury_reservations
        SET status = 'settled',
            actual_payout = ?
      WHERE id = ?
        AND status = 'reserved'`,
    [rewardDrn, reservation.id]
  );

  if (reservationUpdate.affectedRows !== 1) {
    throw new Error('Could not settle the DRN collateral reservation');
  }

  await conn.execute(
    `INSERT INTO house_drn_treasury_transactions
       (id, wallet_type, entry_type, amount,
        balance_before, balance_after,
        reserved_before, reserved_after,
        kes_per_drn, kes_value, reward_kes_value,
       reward_spread_percent, reference_id, description)
     VALUES (?, ?, 'settlement_out', ?,
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      walletType,
      rewardDrn,
      balanceBefore,
      String(houseAfterRows[0].balance),
      reservedBefore,
      String(houseAfterRows[0].reserved_balance),
      livePrice,
      String(kesValue),
      rewardKesValue,
      rewardSpreadPercent,
      `game:${gameSessionId}:reward`,
      `Backed DRN reward; gross KES ${kesValue}, ${rewardSpreadPercent}% spread, net KES ${rewardKesValue}`
    ]
  );

  return {
    paid: true,
    drnAmount: rewardDrn,
    kesValue: String(kesValue),
    grossKesValue: String(kesValue),
    rewardKesValue,
    rewardSpreadPercent,
    kesPerDrn: livePrice
  };
}

async function releaseDrnCollateralForGame(conn, {
  gameSessionId,
  actualKesPayout = '0.00',
  finalStatus = 'settled'
}) {
  if (!gameSessionId) {
    throw new Error('Game session ID is required for DRN collateral release');
  }

  return releaseDrnCollateral(conn, {
    gameSessionId,
    actualKesPayout,
    finalStatus
  });
}

async function releaseDrnCollateral(conn, {
  gameSessionId,
  actualKesPayout = '0.00',
  finalStatus = 'settled'
}) {
  if (!['settled', 'released'].includes(finalStatus)) {
    throw new Error('Invalid DRN collateral release status');
  }

  const [reservations] = await conn.execute(
    `SELECT *
     FROM house_drn_treasury_reservations
     WHERE game_session_id = ?
       AND status = 'reserved'
     FOR UPDATE`,
    [gameSessionId]
  );

  if (!reservations.length) return { released: false };

  const reservation = reservations[0];
  const walletType = reservation.wallet_type;
  const amount = String(reservation.reserved_amount);

  const [wallets] = await conn.execute(
    `SELECT balance, reserved_balance
     FROM house_drn_treasury_wallets
     WHERE wallet_type = ?
     FOR UPDATE`,
    [walletType]
  );

  if (!wallets.length ||
      Number(wallets[0].reserved_balance) < Number(amount)) {
    throw new Error('DRN reserve ledger does not cover the game reservation');
  }

  const balanceBefore = String(wallets[0].balance);
  const reservedBefore = String(wallets[0].reserved_balance);

  await conn.execute(
    `UPDATE house_drn_treasury_wallets
     SET reserved_balance = reserved_balance - ?
     WHERE wallet_type = ?
       AND reserved_balance >= ?`,
    [amount, walletType, amount]
  );

  const [updated] = await conn.execute(
    `SELECT balance, reserved_balance
     FROM house_drn_treasury_wallets
     WHERE wallet_type = ?`,
    [walletType]
  );

  await conn.execute(
    `UPDATE house_drn_treasury_reservations
     SET status = ?, actual_payout = 0
     WHERE id = ?
       AND status = 'reserved'`,
    [finalStatus, reservation.id]
  );

  await conn.execute(
    `INSERT INTO house_drn_treasury_transactions
     (id, wallet_type, entry_type, amount,
      balance_before, balance_after,
      reserved_before, reserved_after,
      kes_per_drn, kes_value, reference_id, description)
     VALUES (?, ?, 'reservation_release', ?,
             ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      walletType,
      amount,
      balanceBefore,
      String(updated[0].balance),
      reservedBefore,
      String(updated[0].reserved_balance),
      String(reservation.kes_per_drn),
      String(actualKesPayout),
      `game:${gameSessionId}:final-release`,
      'Release DRN collateral after KES game settlement'
    ]
  );

  return { released: true, releasedDrn: amount };
}


// Read-only solvency and reservation reconciliation.
function formatDrnAtoms(value) {
  const atoms = BigInt(value);
  const whole = atoms / DRN_SCALE;
  const fraction = (atoms % DRN_SCALE).toString().padStart(8, '0');
  return `${whole}.${fraction}`;
}


function formatSupplyAtoms(value) {
  const atoms = BigInt(value);
  const whole = atoms / DRN_SCALE;
  const fraction = (atoms % DRN_SCALE).toString().padStart(8, '0');
  return `${whole}.${fraction}`;
}

// Read-only audit of issued DRN against all currently recorded holdings.
async function auditNativeTokenSupply(conn) {
  const [configRows] = await conn.execute(
    `SELECT symbol, max_supply, total_minted, total_burned
     FROM native_token_config
     ORDER BY id
     LIMIT 1`
  );

  if (!configRows.length) {
    throw new Error('Native token configuration is missing');
  }

  const config = configRows[0];

  const [playerRows] = await conn.execute(
    `SELECT wallet_type, COALESCE(SUM(balance), 0) AS total
     FROM native_token_wallets
     GROUP BY wallet_type`
  );

  const [poolRows] = await conn.execute(
    `SELECT wallet_type, COALESCE(SUM(drn_reserve), 0) AS total
     FROM network_liquidity_pools
     GROUP BY wallet_type`
  );

  const [houseRows] = await conn.execute(
    `SELECT wallet_type, balance, reserved_balance
     FROM house_drn_treasury_wallets`
  );

  const [ledgerRows] = await conn.execute(
    `SELECT wallet_type,
       COALESCE(SUM(CASE WHEN entry_type = 'session_issuance'
         THEN amount ELSE 0 END), 0) AS session_issuance,
       COALESCE(SUM(CASE WHEN entry_type = 'session_burn'
         THEN amount ELSE 0 END), 0) AS session_burn,
       COALESCE(SUM(CASE WHEN entry_type = 'gas_burn'
         THEN amount ELSE 0 END), 0) AS gas_burn,
       COALESCE(SUM(CASE WHEN entry_type = 'admin_credit'
         THEN amount ELSE 0 END), 0) AS admin_credit,
       COALESCE(SUM(CASE WHEN entry_type = 'admin_debit'
         THEN amount ELSE 0 END), 0) AS admin_debit
     FROM native_token_transactions
     GROUP BY wallet_type`
  );

  const minted = drnAtoms(String(config.total_minted));
  const burned = drnAtoms(String(config.total_burned));
  const maxSupply = drnAtoms(String(config.max_supply));
  const outstanding = minted - burned;

  const sumByType = rows => {
    const result = { demo: 0n, real: 0n };
    for (const row of rows) {
      result[row.wallet_type] = drnAtoms(String(row.total));
    }
    return result;
  };

  const player = sumByType(playerRows);
  const market = sumByType(poolRows);
  const house = { demo: 0n, real: 0n };

  for (const row of houseRows) {
    house[row.wallet_type] = drnAtoms(String(row.balance));
  }

  const walletTypes = ['demo', 'real'];
  const breakdown = {};
  let totalPlayer = 0n;
  let totalMarket = 0n;
  let totalHouse = 0n;

  for (const type of walletTypes) {
    breakdown[type] = {
      playerWallets: formatSupplyAtoms(player[type]),
      marketPool: formatSupplyAtoms(market[type]),
      houseReserve: formatSupplyAtoms(house[type]),
      houseReserved: formatSupplyAtoms(
        drnAtoms(String(
          houseRows.find(row => row.wallet_type === type)?.reserved_balance || '0'
        ))
      ),
      accountedHoldings: formatSupplyAtoms(
        player[type] + market[type] + house[type]
      )
    };

    totalPlayer += player[type];
    totalMarket += market[type];
    totalHouse += house[type];
  }

  const accounted = totalPlayer + totalMarket + totalHouse;
  const issues = [];

  if (minted < burned) {
    issues.push({
      type: 'burned_exceeds_minted',
      minted: formatSupplyAtoms(minted),
      burned: formatSupplyAtoms(burned)
    });
  }

  if (minted > maxSupply) {
    issues.push({
      type: 'maximum_supply_exceeded',
      minted: formatSupplyAtoms(minted),
      maxSupply: formatSupplyAtoms(maxSupply)
    });
  }

  if (accounted > outstanding) {
    issues.push({
      type: 'recorded_holdings_exceed_outstanding_supply',
      accountedHoldings: formatSupplyAtoms(accounted),
      outstandingSupply: formatSupplyAtoms(outstanding),
      excess: formatSupplyAtoms(accounted - outstanding)
    });
  }

  return {
    healthy: issues.length === 0,
    checkedAt: new Date().toISOString(),
    symbol: config.symbol,
    maxSupply: formatSupplyAtoms(maxSupply),
    totalMinted: formatSupplyAtoms(minted),
    totalBurned: formatSupplyAtoms(burned),
    outstandingSupply: formatSupplyAtoms(outstanding),
    accountedHoldings: formatSupplyAtoms(accounted),
    unaccountedSupply: formatSupplyAtoms(
      outstanding > accounted ? outstanding - accounted : 0n
    ),
    breakdown,
    ledgerActivity: ledgerRows.map(row => ({
      walletType: row.wallet_type,
      sessionIssuance: String(row.session_issuance),
      sessionBurn: String(row.session_burn),
      gasBurn: String(row.gas_burn),
      adminCredit: String(row.admin_credit),
      adminDebit: String(row.admin_debit)
    })),
    issues
  };
}

async function reconcileDrnHouseReserve(conn) {
  const issues = [];

  const [walletRows] = await conn.execute(
    `SELECT wallet_type, balance, reserved_balance
     FROM house_drn_treasury_wallets
     ORDER BY wallet_type`
  );

  const [activeRows] = await conn.execute(
    `SELECT wallet_type,
            COUNT(*) AS reservation_count,
            COALESCE(SUM(reserved_amount), 0) AS active_reserved
     FROM house_drn_treasury_reservations
     WHERE status = 'reserved'
     GROUP BY wallet_type`
  );

  const [statusMismatches] = await conn.execute(
    `SELECT r.game_session_id, r.wallet_type,
            r.status AS drn_status,
            k.status AS kes_status
     FROM house_drn_treasury_reservations r
     LEFT JOIN house_treasury_reservations k
       ON k.game_session_id = r.game_session_id
     WHERE k.game_session_id IS NULL
        OR BINARY r.status <> BINARY k.status`
  );

  const activeByWallet = new Map(
    activeRows.map(row => [
      row.wallet_type,
      row.active_reserved
    ])
  );

  for (const wallet of walletRows) {
    const balance = drnAtoms(String(wallet.balance));
    const reserved = drnAtoms(String(wallet.reserved_balance));
    const activeReserved = drnAtoms(
      String(activeByWallet.get(wallet.wallet_type) || '0')
    );

    if (reserved > balance) {
      issues.push({
        type: 'reserved_exceeds_balance',
        walletType: wallet.wallet_type,
        balance: String(wallet.balance),
        reservedBalance: String(wallet.reserved_balance)
      });
    }

    if (reserved !== activeReserved) {
      issues.push({
        type: 'reservation_total_mismatch',
        walletType: wallet.wallet_type,
        walletReserved: String(wallet.reserved_balance),
        activeReservationTotal: String(
          activeByWallet.get(wallet.wallet_type) || '0'
        )
      });
    }
  }

  for (const mismatch of statusMismatches) {
    issues.push({
      type: 'kes_drn_reservation_mismatch',
      gameSessionId: mismatch.game_session_id,
      walletType: mismatch.wallet_type,
      drnStatus: mismatch.drn_status,
      kesStatus: mismatch.kes_status || null
    });
  }

  return {
    healthy: issues.length === 0,
    checkedAt: new Date().toISOString(),
    wallets: walletRows.map(wallet => ({
      walletType: wallet.wallet_type,
      balance: String(wallet.balance),
      reservedBalance: String(wallet.reserved_balance),
      availableBalance: (
        (drnAtoms(String(wallet.balance)) -
         drnAtoms(String(wallet.reserved_balance))) / DRN_SCALE
      ).toString() + '.' + (
        (drnAtoms(String(wallet.balance)) -
         drnAtoms(String(wallet.reserved_balance))) % DRN_SCALE
      ).toString().padStart(8, '0')
    })),
    activeReservationCount: activeRows.reduce(
      (total, row) => total + Number(row.reservation_count),
      0
    ),
    mismatchCount: issues.length,
    issues
  };
}

module.exports = {
  auditNativeTokenSupply,
  reconcileDrnHouseReserve,
  lockDrnCollateral,
  lockDrnCollateralForGame,
  resizeDrnCollateral,
  syncDrnCollateralForGame,
  releaseDrnCollateral,
  releaseDrnCollateralForGame,
  payDrnCollateralForGame,
  applyDrnGamePricePressure
};
