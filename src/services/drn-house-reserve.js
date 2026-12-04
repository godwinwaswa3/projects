const crypto = require('crypto');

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

  const effectivePrice = String(effectiveRows[0].effective_price);

  if (!(Number(effectivePrice) > 0)) {
    throw new Error('Invalid conservative DRN/KES collateral price');
  }

  const requiredDrn = await calculateRequiredDrn(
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
    throw new Error('Insufficient unreserved DRN house collateral');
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
      balance,
      balance,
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
    `SELECT wallet_type, reserved_amount, status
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
      kesLiability: String(kesRows[0].reserved_amount)
    });
  }

  return lockDrnCollateral(conn, {
    walletType: kesRows[0].wallet_type,
    gameSessionId,
    kesLiability: String(kesRows[0].reserved_amount)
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

module.exports = {
  lockDrnCollateral,
  lockDrnCollateralForGame,
  resizeDrnCollateral,
  syncDrnCollateralForGame,
  releaseDrnCollateral,
  releaseDrnCollateralForGame
};
