'use strict';

async function recordNativeTokenMarketPrice(
  conn,
  walletType,
  eventType = 'market_tick',
  referenceId = null
) {
  if (!['demo', 'real'].includes(walletType)) {
    throw new Error('Invalid DRN market environment');
  }

  const [result] = await conn.execute(
    `INSERT INTO native_token_market_prices
       (wallet_type, price_kes_per_drn, kes_reserve,
        drn_reserve, event_type, reference_id)
     SELECT wallet_type,
            CAST(kes_reserve / NULLIF(drn_reserve, 0) AS DECIMAL(24,12)),
            kes_reserve,
            drn_reserve,
            ?,
            ?
     FROM network_liquidity_pools
     WHERE wallet_type = ?
       AND drn_reserve > 0
       AND kes_reserve > 0`,
    [eventType, referenceId, walletType]
  );

  return {
    recorded: result.affectedRows === 1,
    snapshotId: result.insertId || null
  };
}

async function getNativeTokenMarketRate(conn, walletType) {
  if (!['demo', 'real'].includes(walletType)) {
    throw new Error('Invalid DRN market environment');
  }

  const [rows] = await conn.execute(
    `SELECT wallet_type,
            kes_reserve,
            drn_reserve,
            CAST(kes_reserve / NULLIF(drn_reserve, 0)
              AS DECIMAL(24,12)) AS price
     FROM network_liquidity_pools
     WHERE wallet_type = ?
     LIMIT 1`,
    [walletType]
  );

  if (!rows.length || Number(rows[0].drn_reserve) <= 0) {
    return {
      walletType,
      available: false,
      reason: 'Market liquidity is unavailable'
    };
  }

  const [history] = await conn.execute(
    `SELECT price_kes_per_drn, created_at
     FROM native_token_market_prices
     WHERE wallet_type = ?
       AND created_at <= NOW() - INTERVAL 24 HOUR
     ORDER BY created_at DESC
     LIMIT 1`,
    [walletType]
  );

  const currentPrice = Number(rows[0].price);
  const previousPrice = history.length
    ? Number(history[0].price_kes_per_drn)
    : null;

  return {
    walletType,
    available: true,
    symbol: 'DRN/KES',
    priceKesPerDrn: rows[0].price,
    kesReserve: rows[0].kes_reserve,
    drnReserve: rows[0].drn_reserve,
    previous24hPrice: history.length
      ? history[0].price_kes_per_drn
      : null,
    change24hPercent: previousPrice && previousPrice > 0
      ? Number(((currentPrice - previousPrice) / previousPrice * 100).toFixed(4))
      : null
  };
}

module.exports = {
  recordNativeTokenMarketPrice,
  getNativeTokenMarketRate
};
