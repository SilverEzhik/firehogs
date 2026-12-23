/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Zero-dependency property-testing core following proptest-praxis:
// - deterministic seeded PRNG (replayable via PROPTEST_SEED)
// - shortlex bounded exhaustion (SmallCheck)
// - Groce swarm-subset trace generation (3-5 op subsets + full vocabulary)
// - delta debugging (ddmin) counterexample shrinking

export function createRng(seed = Number(process.env.PROPTEST_SEED ?? 0x5eed1234)) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    seed: seed >>> 0,
    next,
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    bool(p = 0.5) {
      return next() < p;
    },
    pick(list) {
      return list[Math.floor(next() * list.length)];
    },
    subset(list, minSize = 3, maxSize = 5) {
      const pool = [...list];
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const k = Math.min(pool.length, minSize + Math.floor(next() * (maxSize - minSize + 1)));
      return pool.slice(0, k);
    },
  };
}

// Shortlex bounded exhaustion over an iterable of small-scope inputs.
// Stops on the first failure (already smallest under enumeration order).
export async function smallCheck(name, cases, prop) {
  let index = 0;
  for (const input of cases) {
    try {
      await prop(input, index);
    } catch (error) {
      const detail = formatValue(input);
      throw new Error(
        `[smallCheck:${name}] failed on case #${index}: ${detail}\n${error.message}`,
        { cause: error }
      );
    }
    index++;
  }
  return index;
}

// Delta debugging (ddmin) on an operation sequence: shrinks a failing trace
// to a minimal subsequence that still fails `fails(ops)`.
export async function ddmin(ops, fails) {
  let current = [...ops];
  let n = 2;
  while (current.length >= 2) {
    const chunkSize = Math.ceil(current.length / n);
    let reduced = false;
    // Try complements first (removing chunks).
    for (let i = 0; i < current.length; i += chunkSize) {
      const candidate = [...current.slice(0, i), ...current.slice(i + chunkSize)];
      if (candidate.length && (await fails(candidate))) {
        current = candidate;
        n = Math.max(n - 1, 2);
        reduced = true;
        break;
      }
    }
    if (reduced) {
      continue;
    }
    // Try individual chunks.
    for (let i = 0; i < current.length; i += chunkSize) {
      const candidate = current.slice(i, i + chunkSize);
      if (candidate.length < current.length && (await fails(candidate))) {
        current = candidate;
        n = 2;
        reduced = true;
        break;
      }
    }
    if (reduced) {
      continue;
    }
    if (n >= current.length) {
      break;
    }
    n = Math.min(current.length, n * 2);
  }
  return current;
}

// Groce swarm-subset trace checker:
// mixes 3-5 op subset traces with full-vocabulary traces, then ddmin-shrinks
// any failure to a minimal reproducible sequence.
export async function swarmCheck({
  name,
  ops,
  genOp,
  run,
  trials = 80,
  minSteps = 5,
  maxSteps = 30,
  seed = Number(process.env.PROPTEST_SEED ?? 0x5eed1234),
}) {
  const rng = createRng(seed);
  for (let trial = 0; trial < trials; trial++) {
    // Every 4th trial uses the full op vocabulary; others use a 3-5 op swarm subset.
    const activeOps =
      trial % 4 === 0 || ops.length <= 4 ? ops : rng.subset(ops, 3, Math.min(5, ops.length));
    const steps = rng.int(minSteps, maxSteps);
    const trace = [];
    for (let step = 0; step < steps; step++) {
      const kind = rng.pick(activeOps);
      trace.push(genOp(kind, rng, step));
    }
    try {
      await run(trace, trial);
    } catch (firstError) {
      let lastError = firstError;
      const shrunk = await ddmin(trace, async candidate => {
        try {
          await run(candidate, trial);
          return false;
        } catch (err) {
          lastError = err;
          return true;
        }
      });
      throw new Error(
        `[swarmCheck:${name}] seed=${rng.seed} trial=${trial} shrunk=${shrunk.length}/${trace.length}\n` +
          `ops=${formatValue(shrunk)}\n` +
          `failure=${lastError.message}`,
        { cause: lastError }
      );
    }
  }
}

// Cartesian product generator for SmallCheck domains.
export function* product(...lists) {
  if (!lists.length) {
    yield [];
    return;
  }
  const [head, ...tail] = lists;
  for (const item of head) {
    for (const rest of product(...tail)) {
      yield [item, ...rest];
    }
  }
}

// Shortlex strings of length 0..maxLen over a small alphabet.
export function* shortlex(alphabet, maxLen) {
  yield "";
  let frontier = [""];
  for (let len = 1; len <= maxLen; len++) {
    const next = [];
    for (const prefix of frontier) {
      for (const token of alphabet) {
        const value = prefix + token;
        yield value;
        next.push(value);
      }
    }
    frontier = next;
  }
}

function formatValue(value) {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));
}
