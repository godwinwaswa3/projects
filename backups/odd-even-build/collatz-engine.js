const crypto = require('crypto');

const PERIOD_SECONDS = 5;
const BIG_BASE = 10n ** 30n;

function collatzStep(n) {
  return n % 2n === 0n ? n / 2n : 3n * n + 1n;
}

function collatzSteps(seed) {
  let n = BigInt(seed);
  let steps = 0;

  while (n !== 1n) {
    n = collatzStep(n);
    steps++;
  }

  return steps;
}

function targetFromSeed(seed, minRate, maxRate) {
  const steps = collatzSteps(seed);
  let big = BIG_BASE + BigInt(seed);

  for (let i = 0; i < steps; i++) {
    big = collatzStep(big);
    if (big > BIG_BASE * 1000n) big %= BIG_BASE;
  }

  const t = Number(big % 10000n) / 10000;
  return minRate + t * (maxRate - minRate);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Processes missing completed 5-second periods.
 * Caller supplies a DB connection.
 * Session locking/transaction ownership belongs to the calling route.
 */
async function processCollatzPeriods(conn, session, elapsedSeconds) {
  if (session.interest_mode !== 'collatz') {
    throw new Error('Session is not using Collatz interest.');
  }

  const sessionId = session.id;
  const minRate = Number(session.collatz_min_rate ?? 0.5);
  const maxRate = Number(session.collatz_max_rate ?? 12);
  const smooth = Number(session.collatz_smooth_factor ?? 0.3);

  const duration = Number(
    session.duration_seconds ??
    session.duration ??
    session.durationSeconds ??
    elapsedSeconds
  );

  const elapsed = Math.max(
    0,
    Math.min(Number(elapsedSeconds), duration)
  );

  const periodsDue = Math.floor(elapsed / PERIOD_SECONDS);
  const [existing] = await conn.execute(
    `SELECT period_index, seed, collatz_steps, rate_percent,
            balance_before, balance_after
       FROM economy_rate_periods
      WHERE session_id = ?
      ORDER BY period_index DESC
      LIMIT 1`,
    [sessionId]
  );

  let index = existing.length ? Number(existing[0].period_index) : 0;
  let balance = existing.length
    ? Number(existing[0].balance_after)
    : Number(session.base_balance);

  let previousRate = existing.length
    ? Number(existing[0].rate_percent)
    : Number(session.collatz_current_rate ?? 6.25);

  while (index < periodsDue) {
    const seed = crypto.randomInt(2, 100002);
    const steps = collatzSteps(seed);
    const target = targetFromSeed(seed, minRate, maxRate);

    const rate = clamp(
      previousRate * (1 - smooth) + target * smooth,
      minRate,
      maxRate
    );

    const before = balance;
    const after = before * (1 + rate / 100);

    await conn.execute(
      `INSERT INTO economy_rate_periods
        (session_id, period_index, seed, collatz_steps,
         rate_percent, balance_before, balance_after, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW(6))`,
      [sessionId, index + 1, seed, steps, rate, before, after]
    );

    index++;
    balance = after;
    previousRate = rate;
  }

  await conn.execute(
    `UPDATE economy_sessions
        SET collatz_current_rate = ?
      WHERE id = ?`,
    [previousRate, sessionId]
  );

  return {
    balance,
    rate: previousRate,
    periodIndex: index,
    periodsDue,
    elapsedSeconds: elapsed
  };
}

module.exports = {
  PERIOD_SECONDS,
  collatzSteps,
  targetFromSeed,
  processCollatzPeriods
};
