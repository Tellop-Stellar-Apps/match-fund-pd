/**
 * The page's words and pictures: the example before publishing, the sums said
 * in sentences, and the first page with and without a published round. Drawn
 * in English and in Turkish with nothing asked of the network.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { XLM } from './fixtures/press/answers.mjs';
import { leaveAll, openPage } from './fixtures/press/page.mjs';
import { captureConsole, installFakeNetwork, CONTRACT_ID } from './fixtures/stellar/fake-network.mjs';

const { createElement } = await import('react');
const { renderToString } = await import('react-dom/server');
const { t } = await import('../lib/i18n/index.js');
const { matchesOf, sumsOf } = await import('../lib/match-fund/sums.ts');
const { MATCHING_REFUSALS, MONEY_REFUSALS } = await import('../lib/stellar/matching.ts');
const { Flower, PEOPLE_DRAWN, Roots } = await import('../app/bed-picture.tsx');
const { MatchLab, PEOPLE_MOST, labWords, sharedBy } = await import('../app/match-lab.tsx');
const { leftWords, pairWords, refusalWords, roughly, shareOf, wouldAddWords } = await import('../app/match-words.ts');
const { default: Page } = await import('../app/page.tsx');

const root = fileURLToPath(new URL('../', import.meta.url));
const wordsOf = (locale) => JSON.parse(readFileSync(`${root}lib/i18n/locales/${locale}.json`, 'utf8'));
const plain = (html) => html.replaceAll(/<!--.*?-->/gu, '').replaceAll('&#x27;', "'");
const count = (html, part) => html.split(part).length - 1;
const LOCALES = ['en', 'tr'];

/** Draws as the server does, and holds that nothing was asked or written to the console meanwhile. */
function drawn(element) {
  const network = installFakeNetwork();
  const quiet = captureConsole();
  try {
    return plain(renderToString(element));
  } finally {
    quiet.restore();
    network.restore();
    assert.deepEqual([network.requests, quiet.seen], [[], []]);
  }
}

test('the first page is the example until the round is published, and the round comes first after that', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'match-fund-'));
  const here = process.cwd();
  try {
    process.chdir(folder);
    const before = drawn(await Page());
    for (const key of ['app.title', 'app.tagline', 'stellar.testNetwork', 'match.example', 'match.rule', 'match.guideDays', 'match.knowWallets']) assert.ok(before.includes(t(key, 'en')), key);
    assert.ok(before.includes('data-tellop-app-marker="ok"') && !before.includes(t('match.reading', 'en')));
    mkdirSync('stellar/contracts', { recursive: true });
    writeFileSync('stellar/contracts/matching.json', JSON.stringify({ contractId: CONTRACT_ID, publishedAt: '2026-12-24T09:00:00Z', wasmSha256: 'ab'.repeat(32), checked: false }));
    const after = drawn(await Page());
    assert.ok(after.indexOf(t('match.reading', 'en')) > 0 && after.indexOf(t('match.reading', 'en')) < after.indexOf(t('match.example', 'en')));
    assert.ok(!after.includes(t('match.guideDays', 'en')) && after.includes(t('match.knowWallets', 'en')));
  } finally {
    process.chdir(here);
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the example starts with the surprise: the same money, and the pool goes to the twelve', () => {
  for (const locale of LOCALES) {
    const html = drawn(createElement(MatchLab, { locale, children: null }));
    const [most, least] = locale === 'en' ? ['91.67', '8.33'] : ['91,67', '8,33'];
    assert.ok(html.includes(most) && html.includes(least));
    assert.ok(html.includes(pairWords(12, locale)) && html.includes(t('match.pairsOne', locale)));
    assert.equal(count(html, 'class="mf-person"'), 14);
    assert.equal(count(html, 'class="mf-root"'), 66 + 1);
  }
});

test('a moved slider moves both flowers', () => {
  const page = openPage(createElement(MatchLab, { locale: 'en', children: null }));
  try {
    page.pieces('Slider')[1].onValueChange(12);
    assert.equal(page.text().split('\n').filter((line) => line === '50').length, 2);
    assert.ok(page.text().includes(t('match.labSame', 'en')));
    page.pieces('Slider')[0].onValueChange([1]);
    assert.ok(page.text().includes('100') && page.text().includes(labWords(1, 12, 'en')));
  } finally {
    leaveAll();
  }
});

test('however many people share the money, not one unit of it is lost, and the sentence tells the truth about the pool', () => {
  const pool = 100n * XLM;
  for (let one = 1; one <= PEOPLE_MOST; one += 1) {
    assert.equal(sharedBy(one).reduce((sum, part) => sum + part, 0n), 12n * XLM, `${one} people`);
    for (let two = 1; two <= PEOPLE_MOST; two += 1) {
      const [first, second] = matchesOf(pool, [sumsOf(sharedBy(one)), sumsOf(sharedBy(two))]);
      const said = labWords(one, two, 'en');
      if (one === 1 && two === 1) assert.deepEqual([first, second, said], [0n, 0n, t('match.labNobody', 'en')]);
      else if (one === two) assert.ok(first === second && said === t('match.labSame', 'en'));
      else if (one === 1) assert.ok(first === 0n && said.startsWith(t('match.labGarden', 'en')) && said.includes('no pair'));
      else if (two === 1) assert.ok(second === 0n && said.startsWith(t('match.labLibrary', 'en')) && said.includes('no pair'));
      else {
        const times = Number((first > second ? first : second) * 10_000n / (first > second ? second : first)) / 10_000;
        const told = Number(/gets ([0-9.]+) times/u.exec(said)[1]);
        assert.ok(Math.abs(times - told) < 0.006, `${one} and ${two}: ${times} against “${said}”`);
        assert.ok(said.includes(t(one > two ? 'match.labGarden' : 'match.labLibrary', 'en')));
      }
    }
  }
});

test('what each person gave is told as “about” wherever the money does not come out even', () => {
  const page = openPage(createElement(MatchLab, { locale: 'en', children: null }));
  try {
    for (let people = 2; people <= PEOPLE_MOST; people += 1) {
      page.pieces('Slider')[0].onValueChange(people);
      const [, about, each] = new RegExp(`^${people} people gave (about )?([0-9.]+) each$`, 'mu').exec(page.text());
      assert.equal(about === undefined, Math.abs(people * Number(each) - 12) < 1e-9, `${people} people: ${each}`);
    }
  } finally {
    leaveAll();
  }
});

test('the three pairs the page names count what it says', () => {
  const pairs = (...amounts) => sumsOf(amounts.map((amount) => BigInt(amount) * XLM)).pairs;
  // A root is rounded down to a whole unit, so a pair counts up to a thousandth less than the round number the page says.
  for (const [told, counted] of [[1n, pairs(1, 1)], [6n, pairs(6, 6)], [10n, pairs(1, 100)]]) {
    assert.ok(counted <= told * XLM && counted > (told * XLM * 999n) / 1000n, `${told}: ${counted}`);
  }
});

test('the picture: a flower only for a match, a sprout for one supporter, a root for every pair, and never too many dots', () => {
  const flower = (props) => drawn(createElement(Flower, props));
  assert.equal(count(flower({ share: 0, sprout: false }), 'data-bloom'), 0);
  assert.ok(flower({ share: 0, sprout: true }).includes('data-bloom="sprout"'));
  const trying = flower({ share: 0.2, sprout: true, wouldBe: 0.6 });
  assert.ok(trying.includes('data-bloom="now"') && trying.includes('data-bloom="would-be"'));
  assert.ok(!flower({ share: 0.6, sprout: true, wouldBe: 0.6 }).includes('would-be'));
  const roots = (people) => count(drawn(createElement(Roots, { people: Array.from({ length: people }, () => ({})) })), 'class="mf-root"');
  assert.deepEqual([0, 1, 2, 5, PEOPLE_DRAWN, 1000].map(roots), [0, 0, 1, 10, 120, 120]);
  assert.deepEqual([shareOf(0n, 0n), shareOf(1n, 4n), shareOf(7n, 7n)], [0, 0.25, 1]);
});

const project = (gave, match = 0n) => ({ number: 1, name: 'x', receiver: 'x', paid: false, match, ...sumsOf(gave.map((one) => BigInt(one) * XLM)) });
const roundOf = (pool, ...gave) => {
  const projects = gave.map((one) => project(one));
  const matches = matchesOf(BigInt(pool) * XLM, projects);
  return { pool: BigInt(pool) * XLM, endsAt: 1000, now: 0, projects: projects.map((one, at) => ({ ...one, match: matches[at] })) };
};

test('what support would add is said before it is given, and why when it adds nothing', () => {
  const say = (round, before, amount) => wouldAddWords(round, 0, BigInt(before) * XLM, BigInt(amount) * XLM, 'en');
  assert.equal(say(roundOf(100, [], [1, 1]), 0, 5), t('match.wouldBeFirst', 'en'));
  assert.equal(say(roundOf(100, [5], [1, 1]), 5, 5), t('match.wouldOnlyYou', 'en'));
  assert.equal(say(roundOf(0, [1, 1], [1, 1]), 0, 5), t('match.wouldPoolEmpty', 'en'));
  assert.equal(say(roundOf(100, [1, 1], [9]), 0, 5), t('match.wouldWhole', 'en'));
  // 1 pair against 1 pair; a third person with 1 makes it 3 against 1: from 50 to 75.
  assert.equal(say(roundOf(100, [1, 1], [1, 1]), 0, 1), t('match.wouldAdd', 'en', { amount: '1', added: '25' }));
  // The same 1 from somebody who gave already: the root of 2, not two people. 1.41 against 1: from 50 to 58.58.
  assert.equal(say(roundOf(100, [1, 1], [1, 1]), 1, 1), t('match.wouldAdd', 'en', { amount: '1', added: '8.58' }));
});

test('amounts are rounded to two digits only while that still says something', () => {
  assert.deepEqual([0n, 1n, 49_999n, 50_000n, 916_666_666n, 10n ** 13n].map((amount) => roughly(amount, 'en')), ['0', '0.0000001', '0.0049999', '0.01', '91.67', '1,000,000']);
  assert.equal(roughly(916_666_666n, 'tr'), '91,67');
});

test('the time left has words up to the last minute', () => {
  const left = (seconds) => leftWords({ endsAt: 1_000_000 + seconds, now: 1_000_000 }, 'en');
  assert.deepEqual([1, 3599, 3600, 7199, 7200, 47 * 3600, 48 * 3600, 60 * 86_400].map(left), [
    'less than an hour', 'less than an hour', '1 hour', '1 hour', '2 hours', '47 hours', '2 days', '60 days',
  ]);
});

test('every number the contract or the money can refuse with has its own words, in both languages', () => {
  const codes = [...Object.values(MATCHING_REFUSALS), ...Object.values(MONEY_REFUSALS)];
  for (const locale of LOCALES) {
    const said = codes.map((code) => refusalWords({ reason: 'call-refused', code }, locale));
    assert.equal(new Set(said).size, codes.length);
    assert.ok(said.every((words) => typeof words === 'string' && !words.startsWith('match.')));
  }
  assert.equal(refusalWords({ reason: 'call-refused', code: 7 }, 'en'), undefined);
  assert.equal(refusalWords({ reason: 'declined', code: MATCHING_REFUSALS.roundOver }, 'en'), undefined);
});

test('English and Turkish have the same words with the same gaps, and none of a machine’s words', () => {
  const [en, tr] = LOCALES.map(wordsOf);
  assert.deepEqual(Object.keys(en).sort(), Object.keys(tr).sort());
  const own = Object.keys(en).filter((key) => key.startsWith('match.') || key.startsWith('stellarValue.') || key === 'app.tagline');
  const gaps = (words) => [...words.matchAll(/\{\w+\}/gu)].map(([gap]) => gap).sort();
  for (const key of own) {
    assert.deepEqual(gaps(en[key]), gaps(tr[key]), key);
    // Tellop shows a value's words only when they fit in 160 characters.
    if (key.startsWith('stellarValue.')) assert.ok(en[key].length <= 160 && tr[key].length <= 160, key);
    assert.doesNotMatch(`${en[key]} ${tr[key]}`, /transaction|\btable\b|column|\bindex\b|commit|\bbranch|schema|soroban|horizon|friendbot|\bxdr\b|wasm|\bhash|lumen|stroop|audited|\bsafe\b|raffle|lottery/iu, key);
  }
});
