'use strict';

const crypto = require('crypto');

const MAX_RATE = 100;
const ALGORITHM = 'aes-256-gcm';

function encryptionKey() {
  const key = process.env.PROVABLY_FAIR_ENCRYPTION_KEY;

  if (!key || !/^[a-f0-9]{64}$/i.test(key)) {
    throw new Error('Invalid PROVABLY_FAIR_ENCRYPTION_KEY in .env');
  }

  return Buffer.from(key, 'hex');
}

function hashSeed(seed) {
  return crypto.createHash('sha256')
    .update(seed, 'utf8')
    .digest('hex');
}

function encryptSeed(seed) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, encryptionKey(), iv);

  const ciphertext = Buffer.concat([
    cipher.update(seed, 'utf8'),
    cipher.final()
  ]);

  return {
    ciphertext: ciphertext.toString('hex'),
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex')
  };
}

function decryptSeed(row) {
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    encryptionKey(),
    Buffer.from(row.server_seed_iv, 'hex')
  );

  decipher.setAuthTag(Buffer.from(row.server_seed_tag, 'hex'));

  return Buffer.concat([
    decipher.update(Buffer.from(row.server_seed_ciphertext, 'hex')),
    decipher.final()
  ]).toString('utf8');
}

async function createCommitment(conn, playerId) {
  const seed = crypto.randomBytes(32).toString('hex');
  const encrypted = encryptSeed(seed);
  const id = crypto.randomUUID();
  const commitment = hashSeed(seed);

  await conn.execute(
    `INSERT INTO provably_fair_sessions
      (id, player_id, server_seed_hash,
       server_seed_ciphertext, server_seed_iv, server_seed_tag, status)
     VALUES (?, ?, ?, ?, ?, ?, 'committed')`,
    [
      id, playerId, commitment,
      encrypted.ciphertext, encrypted.iv, encrypted.tag
    ]
  );

  return {
    commitmentId: id,
    serverSeedHash: commitment,
    algorithm: 'SHA-256'
  };
}

async function lockCommitment(conn, data) {
  const {
    commitmentId, playerId, gameSessionId,
    clientSeed, tradingPosition
  } = data;

  if (
    !commitmentId ||
    typeof clientSeed !== 'string' ||
    clientSeed.length < 1 ||
    clientSeed.length > 128 ||
    !['odd', 'even'].includes(tradingPosition)
  ) {
    throw new Error('Invalid fairness commitment details.');
  }

  const [rows] = await conn.execute(
    `SELECT *
       FROM provably_fair_sessions
      WHERE id = ?
        AND player_id = ?
        AND status = 'committed'
        AND game_session_id IS NULL
      FOR UPDATE`,
    [commitmentId, playerId]
  );

  if (!rows.length) {
    throw new Error('Fairness commitment is invalid or already used.');
  }

  await conn.execute(
    `UPDATE provably_fair_sessions
        SET game_session_id = ?,
            client_seed = ?,
            trading_position = ?,
            status = 'locked',
            locked_at = NOW(6)
      WHERE id = ?`,
    [gameSessionId, clientSeed, tradingPosition, commitmentId]
  );

  return {
    commitmentId,
    serverSeedHash: rows[0].server_seed_hash,
    clientSeed
  };
}


async function calculatePeriodProof(conn, data) {
  const {
    gameSessionId, economySessionId, periodIndex,
    balanceBefore, maxRate = MAX_RATE,
    previousRate = 0, smoothFactor = 0.3
  } = data;

  const [rows] = await conn.execute(
    `SELECT * FROM provably_fair_sessions
      WHERE game_session_id = ? AND status = 'locked' LIMIT 1`,
    [gameSessionId]
  );
  if (!rows.length) throw new Error('Locked fairness commitment not found.');

  const fairness = rows[0];
  const serverSeed = decryptSeed(fairness);
  if (hashSeed(serverSeed) !== fairness.server_seed_hash) {
    throw new Error('Server seed commitment verification failed.');
  }

  const [moves] = await conn.execute(
    `SELECT move_sequence, merge_count FROM game_move_events
      WHERE game_session_id = ? AND period_index = ?
      ORDER BY move_sequence`,
    [gameSessionId, periodIndex]
  );

  const [merges] = await conn.execute(
    `SELECT merge_sequence, merged_tile, collatz_seed,
            odd_transitions, even_transitions, collatz_steps
       FROM game_merge_events
      WHERE game_session_id = ? AND period_index = ?
      ORDER BY merge_sequence`,
    [gameSessionId, periodIndex]
  );

  const moveCount = moves.length;
  const mergeCount = merges.length;
  const mergeEfficiency = moveCount
    ? Math.min(1, mergeCount / moveCount) : 0;

  const tiles = merges.map(e => Math.max(2, Number(e.merged_tile) || 2));
  const quality = tiles.length
    ? Math.min(1, tiles.reduce((sum, tile) =>
        sum + Math.min(1, Math.log2(tile) / 11), 0) / tiles.length)
    : 0;

  const collatzSteps = merges.reduce(
    (sum, e) => sum + Math.max(0, Number(e.collatz_steps) || 0), 0
  );
  const collatzIntensity = mergeCount
    ? Math.min(1, collatzSteps / (mergeCount * 100)) : 0;

  const canonical = {
    moves: moves.map(e => ({
      sequence: Number(e.move_sequence),
      merges: Number(e.merge_count)
    })),
    merges: merges.map(e => ({
      sequence: Number(e.merge_sequence),
      tile: String(e.merged_tile),
      seed: String(e.collatz_seed),
      odd: Number(e.odd_transitions),
      even: Number(e.even_transitions),
      steps: Number(e.collatz_steps)
    }))
  };

  const eventDigest = crypto.createHash('sha256')
    .update(JSON.stringify(canonical)).digest('hex');

  const riskPercent = Math.min(100, Math.max(1, Number(maxRate) || 12));
  const nonce = Number(periodIndex);

  const [previousRows] = await conn.execute(
    `SELECT smoothing_factor FROM provably_fair_periods
      WHERE game_session_id = ? AND period_index < ?
      ORDER BY period_index DESC LIMIT 1`,
    [gameSessionId, periodIndex]
  );

  const baseVolatility = Math.min(0.8, Math.max(0.05,
    Number(smoothFactor) || 0.3
  ));

  const previousSmoothingFactor = previousRows.length
    ? Math.min(0.8, Math.max(0.05,
        Number(previousRows[0].smoothing_factor) || baseVolatility
      ))
    : baseVolatility;

  const playerPosition = String(fairness.trading_position || '').toLowerCase();
  if (!['odd', 'even'].includes(playerPosition)) {
    throw new Error('Invalid trading position in fairness commitment.');
  }

  const message = [
    fairness.client_seed,
    gameSessionId,
    String(nonce),
    eventDigest,
    String(riskPercent),
    baseVolatility.toFixed(6),
    previousSmoothingFactor.toFixed(6),
    playerPosition,
    'drissnow-market-position-aligned-v3'
  ].join(':');

  const hmac = crypto.createHmac('sha256', Buffer.from(serverSeed, 'hex'))
    .update(message).digest();

  const randomByte = hmac[0];
  const outcome = randomByte < 128 ? 'odd' : 'even';

  // Deterministic Box-Muller transform: symmetric standard-normal shock.
  const u1 = (hmac.readUInt32BE(0) + 1) / 4294967297;
  const u2 = (hmac.readUInt32BE(4) + 1) / 4294967297;
  const normalShock = Math.sqrt(-2 * Math.log(u1))
    * Math.cos(2 * Math.PI * u2);

  const activity = Math.min(1, moveCount / 8);

  const activityVolatility = Math.min(1, Math.max(0.05,
    0.35 + activity * 0.65
    + mergeEfficiency * 0.25
    + quality * 0.15
    + collatzIntensity * 0.15
  ));

  const performanceScore = Math.min(1, Math.max(0,
    mergeEfficiency * 0.45
    + quality * 0.30
    + collatzIntensity * 0.25
  ));

  const targetSmoothingFactor = Math.min(0.8, Math.max(0.05,
    baseVolatility * (0.5 + performanceScore * 1.5)
  ));

  // Adaptive response: 35% toward the gameplay target per active period.
  // Inactive periods preserve the previous value.
  const smoothingFactor = moveCount === 0
    ? previousSmoothingFactor
    : Math.min(0.8, Math.max(0.05,
        previousSmoothingFactor
        + 0.35 * (targetSmoothingFactor - previousSmoothingFactor)
      ));

  // Volatility clustering: larger previous movements modestly
  // increase the next active period's volatility.
  const previousVolatility = Math.min(1,
    Math.abs(Number(previousRate) || 0) / riskPercent
  );

  const clusteringFactor = 0.75 + previousVolatility * 0.25;

  const volatilityFactor = Math.min(1, Math.max(0,
    smoothingFactor * activityVolatility * clusteringFactor
  ));

  // Position-aligned trading:
  // matching outcome earns a positive rate; opposing outcome is negative.
  // The existing volatility shock determines magnitude, not direction.
  const rateMagnitude = Math.min(
    riskPercent,
    Math.abs(riskPercent * volatilityFactor * normalShock / 2.5)
  );

  const positionDirection = outcome === playerPosition ? 1 : -1;

  const rate = moveCount === 0
    ? 0
    : positionDirection * rateMagnitude;


  const before = Number(balanceBefore);
  const after = Math.max(0, before * (1 + rate / 100));

  await conn.execute(
    `INSERT INTO provably_fair_periods (
       game_session_id, economy_session_id, period_index, nonce,
       commitment_hash, client_seed, event_count, event_digest,
       hmac_digest, random_byte, outcome, player_position,
       risk_percent, rate_percent, balance_before, balance_after,
       smoothing_factor, move_count, merge_efficiency
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      gameSessionId, economySessionId, periodIndex, nonce,
      fairness.server_seed_hash, fairness.client_seed,
      mergeCount, eventDigest, hmac.toString('hex'),
      randomByte, outcome, fairness.trading_position,
      riskPercent, rate, before, after,
      smoothingFactor, moveCount, mergeEfficiency
    ]
  );

  return {
    rate, balanceAfter: after, outcome, randomByte,
    hmacDigest: hmac.toString('hex'),
    smoothingFactor, moveCount, mergeEfficiency, collatzSteps
  };
}


async function verifyPeriodProof(conn, gameSessionId, periodIndex) {
  const [proofRows] = await conn.execute(
    `SELECT * FROM provably_fair_periods
      WHERE game_session_id = ? AND period_index = ? LIMIT 1`,
    [gameSessionId, periodIndex]
  );

  if (!proofRows.length)
    return { verified: false, status: 'proof_not_found' };

  const proof = proofRows[0];

  const [fairnessRows] = await conn.execute(
    `SELECT * FROM provably_fair_sessions
      WHERE game_session_id = ? LIMIT 1`,
    [gameSessionId]
  );

  if (!fairnessRows.length)
    return { verified: false, status: 'fairness_session_not_found' };

  const fairness = fairnessRows[0];

  if (!fairness.server_seed_revealed)
    return { verified: false, status: 'seed_not_revealed' };

  const serverSeed = String(fairness.server_seed_revealed);

  if (
    hashSeed(serverSeed) !== fairness.server_seed_hash ||
    proof.commitment_hash !== fairness.server_seed_hash ||
    proof.client_seed !== fairness.client_seed
  ) {
    return { verified: false, status: 'seed_or_commitment_mismatch' };
  }

  const [moves] = await conn.execute(
    `SELECT move_sequence, merge_count
       FROM game_move_events
      WHERE game_session_id = ? AND period_index = ?
      ORDER BY move_sequence`,
    [gameSessionId, periodIndex]
  );

  const [merges] = await conn.execute(
    `SELECT merge_sequence, merged_tile, collatz_seed,
            odd_transitions, even_transitions, collatz_steps
       FROM game_merge_events
      WHERE game_session_id = ? AND period_index = ?
      ORDER BY merge_sequence`,
    [gameSessionId, periodIndex]
  );

  const canonical = {
    moves: moves.map(e => ({
      sequence: Number(e.move_sequence),
      merges: Number(e.merge_count)
    })),
    merges: merges.map(e => ({
      sequence: Number(e.merge_sequence),
      tile: String(e.merged_tile),
      seed: String(e.collatz_seed),
      odd: Number(e.odd_transitions),
      even: Number(e.even_transitions),
      steps: Number(e.collatz_steps)
    }))
  };

  const eventDigest = crypto.createHash('sha256')
    .update(JSON.stringify(canonical)).digest('hex');

  const riskPercent = Number(proof.risk_percent);
  const moveCount = moves.length;
  const mergeCount = merges.length;
  const mergeEfficiency = moveCount
    ? Math.min(1, mergeCount / moveCount) : 0;

  const tiles = merges.map(e =>
    Math.max(2, Number(e.merged_tile) || 2)
  );

  const quality = tiles.length
    ? Math.min(1, tiles.reduce((sum, tile) =>
        sum + Math.min(1, Math.log2(tile) / 11), 0) / tiles.length)
    : 0;

  const collatzSteps = merges.reduce(
    (sum, e) => sum + Math.max(0, Number(e.collatz_steps) || 0), 0
  );

  const collatzIntensity = mergeCount
    ? Math.min(1, collatzSteps / (mergeCount * 100)) : 0;

  const [economyRows] = await conn.execute(
    `SELECT collatz_smooth_factor FROM economy_sessions
      WHERE id = ? LIMIT 1`,
    [proof.economy_session_id]
  );

  const baseVolatility = Math.min(0.8, Math.max(0.05,
    Number(economyRows[0]?.collatz_smooth_factor) || 0.3
  ));

  const [priorStateRows] = await conn.execute(
    `SELECT rate_percent, smoothing_factor
       FROM provably_fair_periods
      WHERE game_session_id = ? AND period_index < ?
      ORDER BY period_index DESC LIMIT 1`,
    [gameSessionId, periodIndex]
  );

  const previousSmoothingFactor = priorStateRows.length
    ? Math.min(0.8, Math.max(0.05,
        Number(priorStateRows[0].smoothing_factor) || baseVolatility
      ))
    : baseVolatility;

  const storedHmac = String(proof.hmac_digest || '');
  const playerPosition = String(
    fairness.trading_position || proof.player_position || ''
  ).toLowerCase();

  const positionAlignedMessage = [
    fairness.client_seed,
    gameSessionId,
    String(Number(periodIndex)),
    eventDigest,
    String(riskPercent),
    baseVolatility.toFixed(6),
    previousSmoothingFactor.toFixed(6),
    playerPosition,
    'drissnow-market-position-aligned-v3'
  ].join(':');

  const positionAlignedHmac = crypto.createHmac(
    'sha256', Buffer.from(serverSeed, 'hex')
  ).update(positionAlignedMessage).digest();

  const adaptiveMessage = [
    fairness.client_seed,
    gameSessionId,
    String(Number(periodIndex)),
    eventDigest,
    String(riskPercent),
    baseVolatility.toFixed(6),
    previousSmoothingFactor.toFixed(6),
    'drissnow-market-volatility-v2'
  ].join(':');

  const adaptiveHmac = crypto.createHmac(
    'sha256', Buffer.from(serverSeed, 'hex')
  ).update(adaptiveMessage).digest();

  const legacyMessage = [
    fairness.client_seed,
    gameSessionId,
    String(Number(periodIndex)),
    eventDigest,
    String(riskPercent),
    'drissnow-market-volatility-v1'
  ].join(':');

  const legacyHmac = crypto.createHmac(
    'sha256', Buffer.from(serverSeed, 'hex')
  ).update(legacyMessage).digest();

  const validDigest = /^[a-f0-9]{64}$/i.test(storedHmac);
  const storedHmacBuffer = validDigest
    ? Buffer.from(storedHmac, 'hex')
    : null;

  const positionAlignedProof = Boolean(validDigest) &&
    crypto.timingSafeEqual(positionAlignedHmac, storedHmacBuffer);

  const adaptiveProof = !positionAlignedProof && Boolean(validDigest) &&
    crypto.timingSafeEqual(adaptiveHmac, storedHmacBuffer);

  const legacyProof = !positionAlignedProof && !adaptiveProof &&
    Boolean(validDigest) &&
    crypto.timingSafeEqual(legacyHmac, storedHmacBuffer);

  if (!positionAlignedProof && !adaptiveProof && !legacyProof) {
    return {
      verified: false,
      status: 'legacy_or_hmac_mismatch',
      gameSessionId,
      periodIndex: Number(periodIndex)
    };
  }

  const hmac = positionAlignedProof
    ? positionAlignedHmac
    : adaptiveProof
      ? adaptiveHmac
      : legacyHmac;

  const adaptiveSmoothingProof = positionAlignedProof || adaptiveProof;

  const randomByte = hmac[0];
  const outcome = randomByte < 128 ? 'odd' : 'even';
  const u1 = (hmac.readUInt32BE(0) + 1) / 4294967297;
  const u2 = (hmac.readUInt32BE(4) + 1) / 4294967297;

  const normalShock = Math.sqrt(-2 * Math.log(u1))
    * Math.cos(2 * Math.PI * u2);

  const legacyBaseVolatility = Math.min(0.8, Math.max(0.05,
    Number(proof.smoothing_factor) || 0.3
  ));

  const activity = Math.min(1, moveCount / 8);
  const activityVolatility = Math.min(1, Math.max(0.05,
    0.35 + activity * 0.65
    + mergeEfficiency * 0.25
    + quality * 0.15
    + collatzIntensity * 0.15
  ));

  const performanceScore = Math.min(1, Math.max(0,
    mergeEfficiency * 0.45
    + quality * 0.30
    + collatzIntensity * 0.25
  ));

  const targetSmoothingFactor = Math.min(0.8, Math.max(0.05,
    baseVolatility * (0.5 + performanceScore * 1.5)
  ));

  const expectedSmoothingFactor = adaptiveSmoothingProof
    ? (moveCount === 0
        ? previousSmoothingFactor
        : Math.min(0.8, Math.max(0.05,
            previousSmoothingFactor
            + 0.35 * (targetSmoothingFactor - previousSmoothingFactor)
          )))
    : legacyBaseVolatility;

  const effectiveSmoothingFactor = adaptiveSmoothingProof
    ? expectedSmoothingFactor
    : legacyBaseVolatility;

  const previousRate = priorStateRows.length
    ? Number(priorStateRows[0].rate_percent) || 0 : 0;

  const previousVolatility = Math.min(1,
    Math.abs(previousRate) / riskPercent
  );

  const clusteringFactor = 0.75 + previousVolatility * 0.25;
  const volatilityFactor = Math.min(1, Math.max(0,
    effectiveSmoothingFactor * activityVolatility * clusteringFactor
  ));

  const expectedRateMagnitude = Math.min(
    riskPercent,
    Math.abs(riskPercent * volatilityFactor * normalShock / 2.5)
  );

  const expectedRate = moveCount === 0
    ? 0
    : positionAlignedProof
      ? (outcome === playerPosition ? 1 : -1) * expectedRateMagnitude
      : Math.max(-riskPercent, Math.min(riskPercent,
          riskPercent * volatilityFactor * normalShock / 2.5
        ));

  const expectedAfter = Math.max(
    0,
    Number(proof.balance_before) * (1 + expectedRate / 100)
  );

  const close = (a, b) =>
    Number.isFinite(a) && Number.isFinite(b) &&
    Math.abs(a - b) <= 0.000000055;

  const checks = {
    eventDigest: eventDigest === proof.event_digest,
    hmac: hmac.toString('hex') === storedHmac,
    randomByte: randomByte === Number(proof.random_byte),
    outcome: outcome === proof.outcome,
    position: !positionAlignedProof || (
      ['odd', 'even'].includes(playerPosition) &&
      String(proof.player_position || '').toLowerCase() === playerPosition
    ),
    eventCount: mergeCount === Number(proof.event_count),
    moveCount: moveCount === Number(proof.move_count),
    mergeEfficiency: close(
      mergeEfficiency, Number(proof.merge_efficiency)
    ),
    smoothingFactor: close(
      expectedSmoothingFactor, Number(proof.smoothing_factor)
    ),
    rate: close(expectedRate, Number(proof.rate_percent)),
    balance: close(expectedAfter, Number(proof.balance_after))
  };

  const verified = Object.values(checks).every(Boolean);

  return {
    verified,
    status: verified ? 'verified' : 'verification_failed',
    algorithm: positionAlignedProof
      ? 'drissnow-market-position-aligned-v3'
      : adaptiveProof
        ? 'drissnow-market-volatility-v2'
        : 'drissnow-market-volatility-v1',
    gameSessionId,
    periodIndex: Number(periodIndex),
    moveCount,
    mergeCount,
    expectedRate,
    storedRate: Number(proof.rate_percent),
    expectedBalanceAfter: expectedAfter,
    storedBalanceAfter: Number(proof.balance_after),
    checks
  };
}

async function revealServerSeed(conn, gameSessionId) {
  const [rows] = await conn.execute(
    `SELECT *
       FROM provably_fair_sessions
      WHERE game_session_id = ?
        AND status = 'locked'
      FOR UPDATE`,
    [gameSessionId]
  );

  if (!rows.length) {
    throw new Error('Fairness session not found for reveal.');
  }

  const row = rows[0];
  const seed = decryptSeed(row);

  if (hashSeed(seed) !== row.server_seed_hash) {
    throw new Error('Seed verification failed during reveal.');
  }

  await conn.execute(
    `UPDATE provably_fair_sessions
        SET server_seed_revealed = ?,
            status = 'revealed',
            revealed_at = NOW(6)
      WHERE id = ?`,
    [seed, row.id]
  );

  return {
    commitmentId: row.id,
    serverSeed: seed,
    serverSeedHash: row.server_seed_hash,
    clientSeed: row.client_seed
  };
}

module.exports = {
  createCommitment,
  lockCommitment,
  calculatePeriodProof,
  verifyPeriodProof,
  revealServerSeed,
  hashSeed
};
