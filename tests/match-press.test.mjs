/**
 * The published round, pressed as a person presses it, on the stand-in
 * network: every change goes through once however slow the network is, the
 * page shows what it did, and each state of the round and of the wallet has
 * its own words and only the buttons that work.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Address } from '@stellar/stellar-sdk';

import { MONEY, XLM, givenAnswer, roundAnswer, times, u32 } from './fixtures/press/answers.mjs';
import { browser, leaveAll, openPage, standInNetwork } from './fixtures/press/page.mjs';
import { connected, goesThroughOnce, words } from './fixtures/press/twice.mjs';
import { CONTRACT_ID, WALLET, invocationOf, readBack, simulationError, testAccount } from './fixtures/stellar/fake-network.mjs';

const { createElement } = await import('react');
const { t } = await import('../lib/i18n/index.js');
const { MATCHING_REFUSALS } = await import('../lib/stellar/matching.ts');
const { RoundArea } = await import('../app/round-area.tsx');
const { receiverProblem } = await import('../app/sponsor-desk.tsx');
const { typedSupport } = await import('../app/project-bed.tsx');
const { shortAddress } = await import('../app/short-address.ts');

const ME = WALLET.publicKey();
const at = (number) => testAccount(number).publicKey();
const SPONSOR = at(4);
const area = () => createElement(RoundArea, { contractId: CONTRACT_ID, locale: 'en' });
const said = (page, key, params) => page.text().includes(t(key, 'en', params));
const lines = (page, line) => page.text().split('\n').filter((one) => one === line).length;
const amountOf = (value) => (value.i128().hi().toBigInt() << 64n) + value.i128().lo().toBigInt();

/** Three projects: two people, one person, nobody. */
const projects = () => [
  { name: 'School garden', receiver: at(11), gave: new Map([[at(21), XLM], [at(22), XLM]]) },
  { name: 'Street library', receiver: at(12), gave: new Map([[at(23), 9n * XLM]]) },
  { name: 'Night bus', receiver: at(13), gave: new Map() },
];

/** A contract that keeps its round: each change that went through is made to it, in order. `calls` holds what was asked for. */
function contract(start = {}) {
  const round = { owner: SPONSOR, pool: 100n * XLM, left: 86_400, takenBack: false, projects: projects(), calls: [], ...start };
  let next = null;
  let done = 0;
  const answer = ({ name, args }, state) => {
    if (state.landed.length > done) {
      next();
      done = state.landed.length;
    }
    if (name === 'overview') return roundAnswer({ ...round, projects: round.projects.map((one) => ({ ...one, gave: [...one.gave.values()] })) });
    if (name === 'support_of') return givenAnswer(round.projects.map(({ gave }) => gave.get(Address.fromScVal(args[0]).toString()) ?? 0n));
    if (round.refuse !== undefined) return { refused: round.refuse };
    const change = {
      support() {
        const [who, project, amount] = [Address.fromScVal(args[0]).toString(), args[1].u32() - 1, amountOf(args[2])];
        round.calls.push([name, who, project + 1, amount]);
        return () => round.projects[project].gave.set(who, (round.projects[project].gave.get(who) ?? 0n) + amount);
      },
      pay() {
        round.calls.push([name, args[0].u32()]);
        return () => Object.assign(round.projects[args[0].u32() - 1], { paid: true });
      },
      add_to_pool() {
        round.calls.push([name, amountOf(args[0])]);
        return () => Object.assign(round, { pool: round.pool + amountOf(args[0]) });
      },
      add_project() {
        const made = { name: args[0].str().toString(), receiver: Address.fromScVal(args[1]).toString(), gave: new Map() };
        round.calls.push([name, made.name, made.receiver]);
        return () => round.projects.push(made);
      },
      take_back() {
        round.calls.push([name]);
        return () => Object.assign(round, { takenBack: round.takenBack !== null });
      },
    }[name];
    next = change();
    return u32(1);
  };
  return Object.assign(answer, { round });
}

/** One contract for each stand-in network, as `goesThroughOnce` makes three of them. */
const fresh = (start) => {
  let of = null;
  let made = null;
  return (call, state) => {
    if (of !== state) [of, made] = [state, contract(start())];
    return made(call, state);
  };
};

async function withPage(answer, ready, check, holds) {
  const network = standInNetwork(answer, holds);
  try {
    const tabs = browser();
    const page = ready === null ? (tabs.openTab(), openPage(area())) : await connected(tabs, area, ready);
    await page.settle();
    await check(page, network);
    page.leave();
  } finally {
    leaveAll();
    network.restore();
  }
}

/* ------------------------------------------------------------------------ */
/* Once, however slow the network is                                        */
/* ------------------------------------------------------------------------ */

const give = (page, amount = '1') => {
  if (page.button(words('match.give')) === undefined) page.press(words('match.support'));
  page.type(words('match.give'), amount);
  return page.press(words('match.give'));
};

goesThroughOnce({
  what: 'supporting a project',
  call: 'support',
  answer: fresh(() => ({})),
  holds: (state) => 10_000 - times(state, 'support'),
  left: '9,999 test XLM',
  element: area,
  ready: 'match.support',
  start: async (page) => give(page),
});

goesThroughOnce({
  what: 'filling the pool',
  call: 'add_to_pool',
  answer: fresh(() => ({ owner: ME })),
  holds: (state) => 10_000 - 5 * times(state, 'add_to_pool'),
  left: '9,995 test XLM',
  element: area,
  ready: 'match.poolAction',
  async start(page) {
    page.type(words('match.poolAction'), '5');
    return page.press(words('match.poolAction'));
  },
});

let added = 0;
goesThroughOnce({
  what: 'adding a project',
  call: 'add_project',
  answer: fresh(() => ({ owner: ME })),
  left: '10,000 test XLM',
  element: area,
  ready: 'match.projectAction',
  async start(page) {
    added += 1;
    page.type(words('match.projectAction'), `Project ${added}`, at(100 + added));
    return page.press(words('match.projectAction'));
  },
});

goesThroughOnce({
  what: 'paying a project',
  call: 'pay',
  answer: fresh(() => ({ left: -60 })),
  left: '10,000 test XLM',
  element: area,
  ready: 'match.pay',
  start: async (page) => page.press(words('match.pay')),
});

goesThroughOnce({
  what: 'taking back what no project earned',
  call: 'take_back',
  // Taken back once, the button goes. `null` keeps it there, so that a second press has something to press.
  answer: fresh(() => ({ owner: ME, left: -60, takenBack: null, projects: [] })),
  holds: (state) => 10_000 + 100 * times(state, 'take_back'),
  left: '10,100 test XLM',
  element: area,
  ready: 'match.takeBack',
  start: async (page) => page.press(words('match.takeBack')),
  stays: true,
});

test('while a change may still go through, every button for a change rests', async () => {
  const resting = (page, key) => page.buttons().filter((one) => one.startsWith(words(key)));
  for (const [start, ready, press] of [
    [{}, 'match.support', give],
    [{ left: -60 }, 'match.pay', (page) => page.press(words('match.pay'))],
  ]) {
    await withPage(contract(start), ready, async (page, network) => {
      network.state.slow = true;
      assert.equal(press(page), true);
      await page.until(() => said(page, 'error.stellarStillPending'), 'the page says it may still go through');
      const buttons = resting(page, ready === 'match.pay' ? 'match.pay' : 'match.give');
      assert.ok(buttons.length > 0 && buttons.every((one) => one.endsWith('(rests)')), buttons.join());
    });
  }
});

/* ------------------------------------------------------------------------ */
/* While the round is open                                                  */
/* ------------------------------------------------------------------------ */

test('support: the page says what it would add, the wallet gives exactly that, and every number is read again', async () => {
  const kept = contract({ projects: [projects()[0], { ...projects()[0], name: 'Choir', receiver: at(14) }] });
  await withPage(kept, 'match.support', async (page, network) => {
    assert.equal(lines(page, '50'), 2);
    page.press(words('match.support'));
    // One pair against one pair; a third person with 1 makes it three against one.
    assert.ok(said(page, 'match.wouldAdd', { amount: '1', added: '25' }));
    assert.equal(page.press(words('match.give')), true);
    await page.until(() => said(page, 'match.supported', { amount: '1', name: 'School garden' }), 'the page says that it was given');
    assert.deepEqual([kept.round.calls, network.state.landed], [[['support', ME, 1, XLM]], ['support']]);
    assert.ok(lines(page, '75') === 1 && lines(page, '25') === 1);
    assert.ok(said(page, 'match.people', { count: '3', amount: '3' }) && said(page, 'match.youGave', { amount: '1' }));
    assert.equal(page.button(words('match.give')), undefined, 'the form is closed');
  });
});

test('one form at a time, and a closed one forgets what was typed', async () => {
  await withPage(contract(), 'match.support', async (page) => {
    page.press(words('match.support'));
    page.type(words('match.give'), '7');
    // The first bed's button is gone, so this one opens the second bed.
    page.press(words('match.support'));
    assert.equal(page.buttons().filter((one) => one.startsWith(words('match.give'))).length, 1);
    assert.ok(said(page, 'match.wouldAdd', { amount: '1', added: '75' }));
    page.press(words('match.support'));
    assert.equal(page.fields(words('match.give'))[0].value, '1');
    page.press(words('match.close'));
    assert.equal(page.button(words('match.give')), undefined);
  });
});

test('every bed is drawn to one measure, also while a support is tried that would be the largest match', async () => {
  const two = projects().slice(0, 2);
  two[1].gave = new Map([[at(23), XLM], [at(24), XLM]]);
  await withPage(contract({ projects: two }), 'match.support', async (page) => {
    const heights = () => page.pieces('path').filter((part) => part.className === 'mf-stem').map((part) => part.d);
    const [first, second] = heights();
    assert.equal(first, second, 'the same match, the same height');
    page.press(words('match.support'));
    // 50 and 50, and the first would have 75: both stand at two thirds of the one that is tried.
    const [wouldBe, one, other] = heights();
    assert.equal(one, other);
    assert.notEqual(one, first);
    assert.equal(wouldBe, first);
  });
});

test('without a wallet a person sees what support would add, and no button that would refuse', async () => {
  await withPage(contract(), null, async (page, network) => {
    assert.ok(page.button(words('wallet.connect')) !== undefined);
    page.press(words('match.support'));
    assert.ok(said(page, 'match.wouldWhole') && said(page, 'match.connectToSupport'));
    assert.equal(page.button(words('match.give')), undefined);
    assert.equal(network.state.approvals, 0);
  });
});

test('before a person gives, the form names the wallet that the support goes to', async () => {
  await withPage(contract(), 'match.support', async (page) => {
    page.press(words('match.support'));
    await page.settle();
    const receiver = shortAddress(at(11));
    assert.ok(said(page, 'match.goesTo', { receiver }), page.text());
    assert.equal(page.text().includes(shortAddress(at(12))), false, 'only the project of this form');
  });
});

test('an amount that cannot be given rests the button and says why', () => {
  const wallet = { kind: 'connected', address: ME, testMoney: 100n * XLM };
  const typed = (text, before = 0n, from = wallet) => typedSupport(text, before, from, 'en');
  assert.deepEqual(typed(''), { wrong: null });
  assert.deepEqual(typed('1'), { amount: XLM });
  assert.deepEqual(typed('99'), { amount: 99n * XLM });
  assert.deepEqual(typed('0.9999999'), { wrong: words('match.refused.tooSmall') });
  assert.deepEqual(typed('99.0000001'), { wrong: words('match.refused.notEnough') });
  assert.deepEqual(typed('five'), { wrong: words('wallet.amountFormat') });
  const rich = { ...wallet, testMoney: 10n ** 15n };
  assert.deepEqual(typed('1', 999_999n * XLM, rich), { amount: XLM });
  assert.deepEqual(typed('1.0000001', 999_999n * XLM, rich), { wrong: words('match.refused.tooMuchSupport') });
});

test('the button rests on a wrong amount', async () => {
  await withPage(contract(), 'match.support', async (page, network) => {
    assert.equal(give(page, '0.5'), false);
    assert.ok(said(page, 'match.refused.tooSmall'));
    assert.equal(network.state.approvals, 0);
  });
});

test('a project’s own receiver and a wallet with nothing in it get words in place of a button that would refuse', async () => {
  const mine = projects();
  mine[1].receiver = ME;
  await withPage(contract({ projects: mine }), 'match.support', async (page) => {
    assert.ok(said(page, 'match.yourProject'));
    assert.equal(page.buttons().filter((one) => one === words('match.support')).length, 2);
  });
  await withPage(contract(), 'match.support', async (page) => {
    page.press(words('match.support'));
    assert.ok(said(page, 'match.needsTestMoney') && page.button(words('match.give')) === undefined);
  }, () => 0);
});

test('a form left open by a person who then connects a wallet that cannot support leaves nothing behind in the picture', async () => {
  const mine = projects();
  mine[0].receiver = ME;
  for (const start of [{ owner: ME }, { projects: mine }]) {
    await withPage(contract(start), null, async (page) => {
      const wouldBe = () => page.pieces('circle').filter((part) => part['data-who'] === 'would-be').length;
      page.press(words('match.support'));
      assert.equal(wouldBe(), 1);
      page.press(words('wallet.connect'));
      await page.until(() => said(page, start.owner === ME ? 'match.sponsorTitle' : 'match.yourProject'), 'the wallet is known');
      await page.settle();
      assert.equal(wouldBe(), 0, 'nobody is about to support this project');
    });
  }
});

test('a round that ended while the page was open: the refusal has its words, nothing moves, and the page shows the end', async () => {
  const kept = contract({ refuse: MATCHING_REFUSALS.roundOver });
  await withPage(kept, 'match.support', async (page, network) => {
    page.press(words('match.support'));
    kept.round.left = -1;
    page.press(words('match.give'));
    await page.until(() => said(page, 'match.refused.roundOver'), 'the refusal is told');
    assert.ok(said(page, 'match.ended') && page.button(words('match.support')) === undefined);
    assert.deepEqual([network.state.sent, network.state.approvals], [0, 0]);
  });
});

test('a round with no project, with one supporter and with an empty pool each says so', async () => {
  await withPage(contract({ projects: [] }), 'match.lookAgain', async (page) => assert.ok(said(page, 'match.noProjects')));
  await withPage(contract({ pool: 0n }), 'match.support', async (page) => {
    assert.ok(said(page, 'match.nobodyYet') && said(page, 'match.oneMore') && said(page, 'match.onePerson', { amount: '9' }));
    page.press(words('match.support'));
    assert.ok(said(page, 'match.wouldPoolEmpty'));
  });
});

/* ------------------------------------------------------------------------ */
/* The sponsor                                                              */
/* ------------------------------------------------------------------------ */

test('the sponsor fills the pool and adds a project, and gets no Support button', async () => {
  const kept = contract({ owner: ME, projects: [] });
  await withPage(kept, 'match.poolAction', async (page) => {
    page.type(words('match.poolAction'), '25');
    page.press(words('match.poolAction'));
    await page.until(() => said(page, 'match.poolAdded', { amount: '25' }), 'the pool is filled');
    assert.equal(page.fields(words('match.poolAction'))[0].value, '');
    page.type(words('match.projectAction'), '  Kütüphane ', ` ${at(31)} `);
    page.press(words('match.projectAction'));
    await page.until(() => said(page, 'match.projectAdded', { name: 'Kütüphane' }), 'the project is added');
    assert.deepEqual(kept.round.calls, [['add_to_pool', 25n * XLM], ['add_project', 'Kütüphane', at(31)]]);
    assert.ok(lines(page, '125') === 1 && lines(page, 'Kütüphane') === 1);
    assert.equal(page.button(words('match.support')), undefined);
  });
});

test('the sponsor’s buttons rest on what the contract would refuse, with its words', async () => {
  const kept = contract({ owner: ME, pool: 999_990n * XLM });
  await withPage(kept, 'match.poolAction', async (page) => {
    const rests = (button, ...typed) => {
      page.type(words(button), ...typed);
      return page.button(words(button)).disabled;
    };
    assert.equal(rests('match.poolAction', '10'), false);
    assert.equal(rests('match.poolAction', '10.0000001'), true);
    assert.ok(said(page, 'match.refused.tooMuchInPool'));
    assert.equal(rests('match.projectAction', 'ş'.repeat(30), at(31)), false);
    assert.equal(rests('match.projectAction', 'ş'.repeat(31), at(31)), true);
    assert.ok(said(page, 'match.refused.name'));
    assert.equal(rests('match.projectAction', 'A name', at(11)), true);
    assert.ok(said(page, 'match.refused.receiverTwice'));
  });
  const round = { owner: SPONSOR, moneyContract: MONEY, projects: [] };
  for (const address of [SPONSOR, MONEY, CONTRACT_ID]) assert.equal(receiverProblem(address, round, CONTRACT_ID, 'en'), words('match.refused.receiver'));
  assert.equal(receiverProblem('GABC', round, CONTRACT_ID, 'en'), words('error.stellarInvalidAddress'));
  assert.equal(receiverProblem(at(31), round, CONTRACT_ID, 'en'), null);
  const full = Array.from({ length: 8 }, (_, one) => ({ name: `Project ${one}`, receiver: at(40 + one), gave: new Map() }));
  await withPage(contract({ owner: ME, projects: full }), 'match.poolAction', async (page) => {
    assert.ok(said(page, 'match.refused.tooManyProjects') && page.button(words('match.projectAction')) === undefined);
  });
});

/* ------------------------------------------------------------------------ */
/* After the end                                                            */
/* ------------------------------------------------------------------------ */

test('after the end: every project that somebody supported is paid once, by anyone, and then the page says so', async () => {
  const kept = contract({ left: -60 });
  await withPage(kept, 'match.pay', async (page) => {
    assert.ok(said(page, 'match.waitingMany', { count: '2' }) && said(page, 'match.nobody'));
    assert.equal(page.button(words('match.support')), undefined);
    assert.equal(page.buttons().filter((one) => one === words('match.pay')).length, 2);
    page.press(words('match.pay'));
    await page.until(() => said(page, 'match.paidNow', { name: 'School garden', amount: '102' }), 'the first is paid');
    assert.ok(said(page, 'match.waitingOne'));
    // One person's 9 and no match: the words do not promise anything from the pool.
    assert.ok(page.text().includes('9 test XLM waits, all of it from people.'));
    page.press(words('match.pay'));
    await page.until(() => said(page, 'match.allPaid'), 'all are paid');
    assert.deepEqual(kept.round.calls, [['pay', 1], ['pay', 2]]);
    assert.equal(page.button(words('match.pay')), undefined);
  });
});

test('after the end without a wallet: the words say what to do first, and no Pay button would refuse', async () => {
  await withPage(contract({ left: -60 }), null, async (page) => {
    assert.ok(said(page, 'match.connectToPay') && page.button(words('match.pay')) === undefined);
  });
});

test('the sponsor takes back what no project earned, once, and everybody can read it', async () => {
  const thirds = [1, 2, 3].map((one) => ({ name: `Project ${one}`, receiver: at(50 + one), gave: new Map([[at(21), XLM], [at(22), XLM]]) }));
  const kept = contract({ owner: ME, left: -60, projects: thirds });
  await withPage(kept, 'match.takeBack', async (page) => {
    assert.ok(said(page, 'match.leftRounding', { amount: '0.0000001' }));
    page.press(words('match.takeBack'));
    await page.until(() => said(page, 'match.tookBack', { amount: '0.0000001' }), 'it is taken back');
    assert.ok(said(page, 'match.wentBack', { amount: '0.0000001' }) && page.button(words('match.takeBack')) === undefined);
    assert.deepEqual(kept.round.calls, [['take_back']]);
  });
  await withPage(contract({ owner: ME, left: -60, projects: [projects()[1]] }), 'match.takeBack', async (page) => {
    assert.ok(said(page, 'match.leftWhole', { amount: '100' }));
  });
  await withPage(contract({ owner: ME, left: -60, projects: [projects()[0]] }), 'match.pay', async (page) => {
    assert.ok(said(page, 'match.nothingLeft') && page.button(words('match.takeBack')) === undefined);
    assert.ok(!said(page, 'match.sponsorOver'), 'nothing is promised that no button does');
  });
  await withPage(contract({ owner: ME, left: -60, takenBack: true, projects: thirds }), 'match.pay', async (page) => {
    assert.ok(said(page, 'match.tookBack', { amount: '0.0000001' }) && !said(page, 'match.sponsorOver'), 'a page opened later says that it was taken');
  });
});

/* ------------------------------------------------------------------------ */
/* When the network does not answer                                         */
/* ------------------------------------------------------------------------ */

/** The network refuses the readings named here with this error, and answers the others. */
async function withoutReadings(names, error, ready, check) {
  await withPage(contract(), null, async (page, network) => {
    const fetched = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const body = init?.body ?? (await input.text?.());
      const asked = typeof body === 'string' && body.startsWith('{') ? JSON.parse(body) : null;
      if (asked?.method !== 'simulateTransaction' || !names.includes(invocationOf(readBack(asked.params.transaction)).name)) return fetched(input, { ...init, body });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: asked.id, result: simulationError(error) }), { headers: { 'content-type': 'application/json' } });
    };
    page.press(words(ready));
    await page.settle();
    await check(page, network);
  });
}

test('a cleared test network keeps the last numbers and says what happened', async () => {
  await withoutReadings(['overview'], 'Error(Storage, MissingValue)', 'match.lookAgain', async (page) => {
    assert.ok(said(page, 'match.gone') && lines(page, 'School garden') === 1);
  });
});

test('while what the wallet gave cannot be read, nobody can give by mistake', async () => {
  await withoutReadings(['support_of'], 'Error(Budget, ExceededLimit)', 'wallet.connect', async (page) => {
    assert.ok(said(page, 'match.supportUnread'));
    page.press(words('match.support'));
    assert.equal(page.button(words('match.give')).disabled, true);
    assert.ok(!said(page, 'match.readingYours'));
  });
});
