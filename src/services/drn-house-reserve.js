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
    `SELECT enabled, max_price_age_seconds, minimum_pool_kes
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
            ) AS live_price,
            TIMESTAMPDIFF(SECOND, updated_at, NOW(6)) AS price_age_seconds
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

  if (pools[0].price_age_seconds === null ||
      Number(pools[0].price_age_seconds) > Number(config.max_price_age_seconds)) {
    throw new Error('DRN market price is too old to settle this reward safely');
  }

  const livePrice = String(pools[0].live_price);

  if (!livePrice || Number(livePrice) <= 0) {
    throw new Error('Invalid live DRN/KES exchange rate');
  }

  // Round upward to 8 decimal places: never underpay the KES value.
  const rewardDrn = await calculateRequiredDrn(
    conn,
    String(kesValue),
    livePrice
  );

  if (drnAtoms(rewardDrn) <= 0n ||
      drnAtoms(rewardDrn) > drnAtoms(String(reservation.reserved_amount))) {
    throw new Error('Reserved DRN collateral cannot cover this profitable payout');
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

  if (drnAtoms(balanceBefore) < drnAtoms(rewardDrn) ||
      drnAtoms(reservedBefore) < drnAtoms(reservedAmount)) {
    throw new Error('DRN house reserve cannot cover the reward and reservation');
  }

  await conn.execute(
    `INSERT IGNORE INTO player_drn_inventory
       (player_id, wallet_type, currency)
     VALUES (?, ?, 'KES')`,
    [playerId, walletType]
  );

  const [inventoryRows] = await conn.execute(
    `SELECT id, active_game_session_id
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
        AND reserved_balance >= ?`,
    [
      rewardDrn,
      reservedAmount,
      walletType,
      rewardDrn,
      reservedAmount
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
      String(kesValue),
      inventoryRows[0].id
    ]
  );

  if (inventoryCredit.affectedRows !== 1) {
    throw new Error('Could not credit the player DRN reward');
  }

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
        kes_per_drn, kes_value, reference_id, description)
     VALUES (?, ?, 'settlement_out', ?,
             ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      `game:${gameSessionId}:reward`,
      'Backed DRN reward transferred to player for profitable game settlement'
    ]
  );

  return {
    paid: true,
    drnAmount: rewardDrn,
    kesValue: String(kesValue),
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
  payDrnCollateralForGame
};
