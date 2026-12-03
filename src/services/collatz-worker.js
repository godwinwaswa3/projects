const pool = require('../db');
const { processCollatzPeriods } = require('./collatz-engine');

let timer = null;
let running = false;

async function processSession(sessionId) {
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      `SELECT *
         FROM economy_sessions
        WHERE id = ?
          AND status = 'active'
          AND interest_mode = 'collatz'
          AND game_session_id IS NOT NULL
        FOR UPDATE`,
      [sessionId]
    );

    if (!rows.length) {
      await conn.commit();
      return;
    }

    const session = rows[0];
    const gasBefore = Math.max(0, Number(session.gas_balance || 0));

    if (gasBefore <= 0) {
      await conn.commit();
      return;
    }

    const [elapsedRows] = await conn.execute(
      `SELECT GREATEST(
          0,
          TIMESTAMPDIFF(
            SECOND,
            COALESCE(last_gas_update, started_at),
            LEAST(NOW(6), expires_at)
          )
       ) AS elapsed_seconds
       FROM economy_sessions
       WHERE id = ?`,
      [sessionId]
    );

    const elapsed = Math.min(
      gasBefore,
      Math.max(0, Number(elapsedRows[0]?.elapsed_seconds || 0))
    );

    if (elapsed <= 0) {
      await conn.commit();
      return;
    }

    const totalConsumed =
      Number(session.gas_consumed || 0) + elapsed;

    // Process every newly funded Collatz period before charging gas.
    await processCollatzPeriods(
      conn,
      session,
      totalConsumed
    );

    // Advance the checkpoint by whole seconds only.
    // This preserves the remaining fractional second between worker ticks.
    await conn.execute(
      `UPDATE economy_sessions
          SET gas_consumed = gas_consumed + ?,
              gas_balance = GREATEST(0, gas_balance - ?),
              last_gas_update = TIMESTAMPADD(
                SECOND,
                ?,
                COALESCE(last_gas_update, started_at)
              )
        WHERE id = ?
          AND status = 'active'`,
      [elapsed, elapsed, elapsed, sessionId]
    );

    // Deliberately do not settle the session at zero gas.
    // It remains active so future score-earned gas can resume it.

    await conn.commit();

  } catch (error) {
    try {
      await conn.rollback();
    } catch (_) {}

    console.error(
      `[Collatz worker] Session ${sessionId} failed:`,
      error
    );

  } finally {
    conn.release();
  }
}

async function tick() {
  if (running) return;
  running = true;

  try {
    const [sessions] = await pool.execute(
      `SELECT id
         FROM economy_sessions
        WHERE status = 'active'
          AND interest_mode = 'collatz'
          AND game_session_id IS NOT NULL
          AND COALESCE(gas_balance, 0) > 0
        ORDER BY id ASC
        LIMIT 100`
    );

    for (const session of sessions) {
      await processSession(Number(session.id));
    }

  } catch (error) {
    console.error('[Collatz worker] Tick failed:', error);

  } finally {
    running = false;
  }
}

function startCollatzWorker() {
  if (timer) return;

  console.log('[Collatz worker] Starting independent engine');

  tick();
  timer = setInterval(tick, 1000);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}

module.exports = { startCollatzWorker };
