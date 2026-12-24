/**
 * The match fund's sums, the same as in `contracts/matching/src/lib.rs`, so a
 * page can say what a person's support would add before they give it.
 *
 *  1. A supporter's root is the square root of all that this wallet gave to
 *     one project, rounded down.
 *  2. Every two supporters of a project make a pair, worth the one root times
 *     the other. A project's `pairs` is the worth of all its pairs.
 *  3. A project's match is the pool x its pairs / the pairs of all projects,
 *     rounded down.
 *
 * Every amount is a `bigint` of the test money's smallest units. A `number`
 * would lose units here: the pairs of a large round have 25 digits. The one
 * example in `tests/match-sums.test.mjs` is also in the contract's own tests.
 */

/** What a project's supporters gave it, and the two sums its match needs. */
export type ProjectSums = {
  /** All the money its supporters gave. */
  readonly direct: bigint;
  /** How many wallets gave it. */
  readonly supporters: number;
  /** The roots of all its supporters, added. */
  readonly roots: bigint;
  /** The worth of all its pairs: for every two supporters, root times root. */
  readonly pairs: bigint;
};

// `BigInt(...)`, not `0n`: the app is built for browsers in which that short form does not exist.
const ZERO = BigInt(0);
const TWO = BigInt(2);
const LARGEST_STEP = BigInt(1) << BigInt(62);

/** A project that nobody supports yet. */
export const NO_SUPPORT: ProjectSums = Object.freeze({ direct: ZERO, supporters: 0, roots: ZERO, pairs: ZERO });

/** The largest whole number whose square is not above `amount`: tries large steps first and keeps each one that still fits. */
export function rootOf(amount: bigint): bigint {
  let root = ZERO;
  for (let step = LARGEST_STEP; step > ZERO; step /= TWO) {
    const next = root + step;
    if (next * next <= amount) root = next;
  }
  return root;
}

/** The project after a wallet that gave it `before` until now gives `added` more. */
export function withSupport(project: ProjectSums, before: bigint, added: bigint): ProjectSums {
  const oldRoot = rootOf(before);
  const newRoot = rootOf(before + added);
  // This wallet makes a pair with every other supporter, so its pairs grow by its new part of the root.
  const others = project.roots - oldRoot;
  return {
    direct: project.direct + added,
    supporters: before === ZERO ? project.supporters + 1 : project.supporters,
    roots: others + newRoot,
    pairs: project.pairs + (newRoot - oldRoot) * others,
  };
}

/** The sums of a project whose supporters each gave one of these amounts. */
export function sumsOf(amounts: readonly bigint[]): ProjectSums {
  return amounts.reduce((project, amount) => withSupport(project, ZERO, amount), NO_SUPPORT);
}

/** Each project's match, in the same order. */
export function matchesOf(pool: bigint, projects: readonly Pick<ProjectSums, 'pairs'>[]): bigint[] {
  const allPairs = projects.reduce((sum, { pairs }) => sum + pairs, ZERO);
  return projects.map(({ pairs }) => (allPairs === ZERO ? ZERO : (pool * pairs) / allPairs));
}

/** What no project earned: the rounding, or the whole pool while no project has two supporters. */
export function leftOver(pool: bigint, projects: readonly Pick<ProjectSums, 'pairs'>[]): bigint {
  return matchesOf(pool, projects).reduce((left, match) => left - match, pool);
}

/**
 * How much more the project at `at` in the list would earn from the pool if a
 * wallet that gave it `before` until now gave `added` more. Never below 0; 0
 * for the first supporter, who has nobody to make a pair with.
 */
export function addedMatch(pool: bigint, projects: readonly ProjectSums[], at: number, before: bigint, added: bigint): bigint {
  const after = projects.map((project, place) => (place === at ? withSupport(project, before, added) : project));
  return matchesOf(pool, after)[at] - matchesOf(pool, projects)[at];
}
