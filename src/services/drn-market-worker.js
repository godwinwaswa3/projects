'use strict';

const crypto = require('crypto');
const pool = require('../db');
const { tickMarket } = require('./drn-market-controller');

let timer = null;
let running = false;
let configuredIntervalMs = 1000;

async function runTick() {
  if (running) return;
  running = true;

  const lockToken = crypto.randomUUID();
  let leaseAcquired = false;

  try {
    const [rows] = await pool.execute(
      `SELECT enabled,interval_ms
         FROM drn_market_engine_config
        WHERE wallet_type='demo' LIMIT 1`
    );

    if (!rows.length || Number(rows[0].enabled) !== 1) return;

    configuredIntervalMs = Math.max(
      250,
      Math.min(60000, Number(rows[0].interval_ms) || 1000)
    );

    const [lease] = await pool.execute(
      `UPDATE drn_market_engine_config
          SET lock_token=?, lock_until=DATE_ADD(NOW(), INTERVAL 10 SECOND)
        WHERE wallet_type='demo' AND enabled=1
          AND (lock_until IS NULL OR lock_until<NOW() OR lock_token=?)`,
      [lockToken, lockToken]
    );

    if (lease.affectedRows !== 1) return;
    leaseAcquired = true;

    await tickMarket();
  } catch (err) {
    console.error('[DRN market worker]', err.message);
  } finally {
    if (leaseAcquired) {
      try {
        await pool.execute(
          `UPDATE drn_market_engine_config
              SET lock_token=NULL, lock_until=NULL
            WHERE wallet_type='demo' AND lock_token=?`,
          [lockToken]
        );
      } catch (err) {
        console.error('[DRN market worker] lease release:', err.message);
      }
    }
    running = false;
  }
}

function scheduleNext() {
  if (timer) clearTimeout(timer);

  timer = setTimeout(async () => {
    await runTick();
    scheduleNext();
  }, configuredIntervalMs);

  if (timer.unref) timer.unref();
}

function startDrnMarketWorker() {
  if (timer) return;

  console.log('[DRN market worker] started; interval follows demo engine configuration.');
  runTick().finally(scheduleNext);
}

module.exports = { startDrnMarketWorker };
