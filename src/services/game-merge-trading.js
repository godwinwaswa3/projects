'use strict';

const MAX_MERGED_TILE = 2 ** 30;
const MAX_MERGE_SEQUENCE = 1000000;
const MAX_COLLATZ_STEPS = 100000;

function calculateMergeTrajectory(mergedTile, mergeSequence) {
  if (
    !Number.isSafeInteger(mergedTile) ||
    mergedTile < 2 ||
    mergedTile > MAX_MERGED_TILE ||
    Math.log2(mergedTile) % 1 !== 0
  ) {
    throw new Error('Invalid merged tile value');
  }

  if (
    !Number.isSafeInteger(mergeSequence) ||
    mergeSequence < 1 ||
    mergeSequence > MAX_MERGE_SEQUENCE
  ) {
    throw new Error('Invalid merge sequence');
  }

  const seed = BigInt(mergedTile) + BigInt(mergeSequence);
  let n = seed;
  let oddTransitions = 0;
  let evenTransitions = 0;
  let steps = 0;

  while (n !== 1n) {
    if (steps >= MAX_COLLATZ_STEPS) {
      throw new Error('Collatz trajectory exceeded step limit');
    }

    if (n % 2n === 0n) {
      evenTransitions++;
      n /= 2n;
    } else {
      oddTransitions++;
      n = (3n * n + 1n) / 2n;
    }

    steps++;
  }

  return {
    seed: seed.toString(),
    oddTransitions,
    evenTransitions,
    collatzSteps: steps
  };
}

function calculateDirectionalRate(position, odd, even, maxRate) {
  if (position !== 'odd' && position !== 'even') {
    throw new Error('Invalid trading position');
  }

  if (
    !Number.isSafeInteger(odd) || odd < 0 ||
    !Number.isSafeInteger(even) || even < 0 ||
    !Number.isFinite(maxRate) || maxRate < 0
  ) {
    throw new Error('Invalid parity totals or maximum rate');
  }

  const total = odd + even;
  if (total === 0) return 0;

  const difference = position === 'odd'
    ? odd - even
    : even - odd;

  return (difference / total) * maxRate;
}

module.exports = {
  calculateMergeTrajectory,
  calculateDirectionalRate
};
