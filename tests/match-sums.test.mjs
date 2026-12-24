/**
 * The page's own sums (`lib/match-fund/sums.ts`) against the contract's. The
 * example worked out by hand and the largest round are typed here with the
 * same numbers as in `contracts/matching/src/test.rs`; change both or neither.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { NO_SUPPORT, addedMatch, leftOver, matchesOf, rootOf, sumsOf, withSupport } from '../lib/match-fund/sums.ts';

const big = BigInt;
const XLM = big(10_000_000);
const xlm = (...amounts) => amounts.map((amount) => big(amount) * XLM);

/**
 *   pool 100 test XLM
 *   Garden:  1, 1 and 5      roots 3162, 3162, 7071
 *            pairs 3162 x 3162 + 3162 x 7071 + 3162 x 7071 = 54,715,248
 *   Library: 5, and 2 + 3    roots 7071, 7071 (a wallet that gives twice is one supporter)
 *            pairs 7071 x 7071 = 49,999,041
 *   Bench:   90              root 30000, no pair
 *   all pairs 104,714,289
 *   Garden  1,000,000,000 x 54,715,248 / 104,714,289 = 522,519,405, rounded down
 *   Library 1,000,000,000 x 49,999,041 / 104,714,289 = 477,480,594, rounded down
 *   left    1
 */
test('the example worked out by hand gives the contract’s numbers', () => {
  const pool = big(100) * XLM;
  const bo = withSupport(sumsOf(xlm(5)), big(0), big(2) * XLM);
  const library = withSupport(bo, big(2) * XLM, big(3) * XLM);
  const projects = [sumsOf(xlm(1, 1, 5)), library, sumsOf(xlm(90))];
  assert.deepEqual(projects, [
    { direct: big(70_000_000), supporters: 3, roots: big(13_395), pairs: big(54_715_248) },
    { direct: big(100_000_000), supporters: 2, roots: big(14_142), pairs: big(49_999_041) },
    { direct: big(900_000_000), supporters: 1, roots: big(30_000), pairs: big(0) },
  ]);
  assert.deepEqual(matchesOf(pool, projects), [big(522_519_405), big(477_480_594), big(0)]);
  assert.equal(leftOver(pool, projects), big(1));
  // One more person with 5 for the garden: 749,290,692 in place of 522,519,405.
  assert.equal(addedMatch(pool, projects, 0, big(0), big(5) * XLM), big(226_771_287));
});

test('the largest round gives the contract’s numbers', () => {
  const people = big(1_000_000);
  const root = rootOf(big(1_000_000) * XLM);
  assert.equal(root, big(3_162_277));
  const pairs = ((people * (people - big(1))) / big(2)) * root * root;
  assert.equal(pairs, big('4999992912366587635500000'));
  const pool = big(1_000_000) * XLM;
  assert.deepEqual(matchesOf(pool, Array(8).fill({ pairs })), Array(8).fill(pool / big(8)));
  const smallest = { pairs: big(3_162 * 3_162) };
  assert.deepEqual(matchesOf(pool, [{ pairs }, smallest]), [pool - big(1), big(0)]);
});

test('the page and the contract share every step of the sums', () => {
  const source = readFileSync(new URL('../contracts/matching/src/lib.rs', import.meta.url), 'utf8');
  const itsTests = readFileSync(new URL('../contracts/matching/src/test.rs', import.meta.url), 'utf8');
  for (const line of ['project.pairs += (new_root - old_root) * others;', 'pool * pairs / all_pairs']) assert.ok(source.includes(line), line);
  for (const number of ['54_715_248', '49_999_041', '522_519_405', '477_480_594', '4_999_992_912_366_587_635_500_000']) assert.ok(itsTests.includes(number), number);
});

test('a root is the largest whole number whose square fits', () => {
  for (const root of [...Array(300).keys(), 3_162, 7_071, 3_162_277, 3_162_278].map(big)) {
    const square = root * root;
    assert.equal(rootOf(square), root);
    assert.equal(rootOf(square + big(2) * root), root);
    assert.equal(rootOf(square + big(2) * root + big(1)), root + big(1));
    if (root > big(0)) assert.equal(rootOf(square - big(1)), root - big(1));
  }
});

test('ten people with 1 beat one person with 10, and one supporter alone earns nothing', () => {
  const pool = big(1_000) * XLM;
  const many = sumsOf(xlm(...Array(10).fill(1)));
  assert.deepEqual(matchesOf(pool, [many, sumsOf(xlm(10))]), [pool, big(0)]);
  assert.deepEqual(matchesOf(pool, [many, sumsOf(xlm(10, 1))]), [big('9343358066'), big('656641933')]);
  assert.deepEqual(matchesOf(pool, [sumsOf(xlm(90)), NO_SUPPORT]), [big(0), big(0)]);
  assert.equal(leftOver(pool, [sumsOf(xlm(90)), NO_SUPPORT]), pool);
  assert.deepEqual(matchesOf(pool, []), []);
  assert.equal(leftOver(pool, []), pool);
});

test('what a support adds is the match after it minus the match before it, and never below 0', () => {
  const pool = big(100) * XLM;
  const projects = [sumsOf(xlm(5, 5)), sumsOf(xlm(1)), sumsOf(xlm(1, 3_000))];
  // The first supporter has nobody to make a pair with; the second one brings the match.
  assert.equal(addedMatch(pool, [NO_SUPPORT, projects[0]], 0, big(0), big(5) * XLM), big(0));
  assert.ok(addedMatch(pool, projects, 1, big(0), XLM) > big(0));
  // The one who gave 1 alone and gives more is still alone.
  assert.equal(addedMatch(pool, projects, 1, XLM, big(50) * XLM), big(0));
  // The root of 3,001 is rounded down, and still the match does not fall.
  assert.ok(addedMatch(pool, projects, 2, big(3_000) * XLM, XLM) >= big(0));
  const [after] = matchesOf(pool, [withSupport(projects[0], big(5) * XLM, XLM), projects[1], projects[2]]);
  assert.equal(addedMatch(pool, projects, 0, big(5) * XLM, XLM), after - matchesOf(pool, projects)[0]);
});

test('matches never add up to more than the pool, and any order of the same gifts gives the same sums', () => {
  let state = 7;
  const next = (below) => {
    // A small fixed-seed generator, so a failure can be run again.
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return state % below;
  };
  for (let round = 0; round < 200; round += 1) {
    const pool = big(next(1_000_000_000));
    const gifts = Array.from({ length: 1 + next(8) }, () => Array.from({ length: next(6) }, () => XLM + big(next(2_000_000_000))));
    const projects = gifts.map(sumsOf);
    const matches = matchesOf(pool, projects);
    const left = leftOver(pool, projects);
    assert.ok(left >= big(0) && matches.every((match) => match >= big(0)));
    if (projects.some(({ pairs }) => pairs > big(0))) assert.ok(left < big(projects.length));
    assert.deepEqual(gifts.map((amounts) => sumsOf([...amounts].reverse())), projects);
  }
});
