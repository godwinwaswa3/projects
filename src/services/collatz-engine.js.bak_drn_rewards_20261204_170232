'use strict';

const crypto = require('crypto');

const {
  calculatePeriodProof
} = require('./provably-fair');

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

    if (big > BIG_BASE * 1000n) {
      big %= BIG_BASE;
    }
  }

  const t = Number(big % 10000n) / 10000;
  return minRate + t * (maxRate - minRate);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Processes missing completed five-second periods.
 * Caller owns transaction and session locking.
 */
async function processCollatzPeriods(conn, session, elapsedSeconds) {
  if (session.interest_mode !== 'collatz') {
    throw new Error('Session is not using Collatz interest.');
  }

  const sessionId = session.id;
  const minRate = Number(session.collatz_min_rate ?? 0.5);
  const maxRate = Number(session.collatz_max_rate ?? 12);
  const smooth = Number(session.collatz_smooth_factor ?? 0.3);

  const elapsed = Math.max(0, Number(elapsedSeconds) || 0);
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

  let index = existing.length
    ? Number(existing[0].period_index)
    : 0;

  let balance = existing.length
    ? Number(existing[0].balance_after)
    : Number(session.base_balance);

  let previousRate = existing.length
    ? Number(existing[0].rate_percent)
    : Number(session.collatz_current_rate ?? 6.25);

  const isGameLinked = Boolean(session.game_session_id);

  while (index < periodsDue) {
    const nextPeriod = index + 1;

    let seed = 0;
    let steps = 0;
    let oddTransitions = 0;
    let evenTransitions = 0;
    let rate;
    let after;
    let periodSmoothing = smooth;
    let periodMoveCount = 0;
    let periodMergeEfficiency = 0;

    if (isGameLinked) {
      const [mergeRows] = await conn.execute(
        `SELECT
           COALESCE(SUM(odd_transitions), 0) AS odd_total,
           COALESCE(SUM(even_transitions), 0) AS even_total,
           COUNT(*) AS event_count
         FROM game_merge_events
         WHERE game_session_id = ?
           AND period_index = ?`,
        [session.game_session_id, nextPeriod]
      );

      oddTransitions = Number(mergeRows[0]?.odd_total || 0);
      evenTransitions = Number(mergeRows[0]?.even_total || 0);
      steps = Number(mergeRows[0]?.event_count || 0);

      const proof = await calculatePeriodProof(conn, {
        gameSessionId: session.game_session_id,
        economySessionId: sessionId,
        periodIndex: nextPeriod,
        balanceBefore: balance,
        maxRate,
        previousRate,
        smoothFactor: smooth
      });

      rate = proof.rate;
      after = proof.balanceAfter;
      steps = proof.collatzSteps;
      periodSmoothing = Number(proof.smoothingFactor || smooth);
      periodMoveCount = Number(proof.moveCount || 0);
      periodMergeEfficiency = Number(proof.mergeEfficiency || 0);
    } else {
      // Preserve legacy behaviour for standalone economy sessions.
      seed = crypto.randomInt(2, 100002);
      steps = collatzSteps(seed);

      const target = targetFromSeed(seed, minRate, maxRate);

      rate = clamp(
        previousRate * (1 - smooth) + target * smooth,
        minRate,
        maxRate
      );

      after = Math.max(0, balance * (1 + rate / 100));
    }

    await conn.execute(
      `INSERT INTO economy_rate_periods
        (session_id, period_index, seed, collatz_steps,
         rate_percent, balance_before, balance_after,
         odd_transitions, even_transitions, smoothing_factor,
         move_count, merge_efficiency, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(6))`,
      [
        sessionId,
        nextPeriod,
        seed,
        steps,
        rate,
        balance,
        after,
        oddTransitions,
        evenTransitions,
        periodSmoothing,
        periodMoveCount,
        periodMergeEfficiency
      ]
    );

    index++;
    balance = after;
    previousRate = rate;
  }

  await conn.execute(
    `UPDATE economy_sessions
        SET current_balance = ?,
            collatz_current_rate = ?
      WHERE id = ?`,
    [balance, previousRate, sessionId]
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
