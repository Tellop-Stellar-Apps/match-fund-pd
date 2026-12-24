/**
 * The app's calls to its matching contract (`lib/stellar/matching.ts`),
 * against the kit's stand-in networks. Nothing reaches the network.
 *
 * Held here: each reading is one read-only call whose answer is checked part
 * by part; each change names exactly what the person chose; a call that needs
 * another wallet's signature never reaches the wallet; refusals keep their
 * numbers; a slow network never moves money twice.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { Address, StrKey, scValToNative, xdr } from '@stellar/stellar-sdk';

import { XLM, record, list, text, times, u32 } from './fixtures/press/answers.mjs';
import { browser, standInNetwork } from './fixtures/press/page.mjs';
import {
  CONTRACT_ID,
  ENDPOINTS,
  FRIEND,
  WALLET,
  installFakeNetwork,
  invocationOf,
  ledgerEntriesForAccount,
  readBack,
  scAddress,
  scBool,
  scI128,
  scU64,
  simulationError,
  simulationSuccess,
  sourceAccountSignatureEntry,
  testAccount,
} from './fixtures/stellar/fake-network.mjs';

const matching = await import('../lib/stellar/matching.ts');
const { MATCHING_REFUSALS, MONEY_REFUSALS, POOL_MOST, PROJECTS_MOST, SUPPORT_MOST, SUPPORTERS_MOST } = matching;
const { addProject, addToPool, isOver, nameBytes, payProject, projectState, readRound, readSupport, supportProject, takeBack, toTakeBack } = matching;

const big = BigInt;
const ME = WALLET.publicKey();
const ADA = FRIEND.publicKey();
const OWNER = testAccount(4).publicKey();
const RECEIVERS = [5, 6, 7].map((fill) => testAccount(fill).publicKey());
const MONEY = StrKey.encodeContract(Buffer.alloc(32, 5));
const NOW = 1_798_100_000;
const ENDS = NOW + 86_400;

/** The example worked out by hand in the contract's own tests, as the network answers it. */
const projectAnswer = (number, name, direct, supporters, roots, pairs, changed = {}) =>
  record({
    number: u32(number),
    name: text(name),
    receiver: scAddress(RECEIVERS[number - 1] ?? ADA),
    direct: scI128(direct),
    supporters: u32(supporters),
    roots: scI128(roots),
    pairs: scI128(pairs),
    paid: scBool(false),
    ...changed,
  });
const garden = (changed) => projectAnswer(1, 'Garden', 70_000_000, 3, 13_395, 54_715_248, changed);
const library = (changed) => projectAnswer(2, 'Library', 100_000_000, 2, 14_142, 49_999_041, changed);
const bench = (changed) => projectAnswer(3, 'Bench', 900_000_000, 1, 30_000, 0, changed);
const MATCHES = [522_519_405, 477_480_594, 0];

const roundAnswer = (changed = {}) =>
  record({
    owner: scAddress(OWNER),
    money_contract: scAddress(MONEY),
    ends_at: scU64(ENDS),
    now: scU64(NOW),
    pool: scI128(big(100) * XLM),
    taken_back: scBool(false),
    projects: list([garden(), library(), bench()]),
    matches: list(MATCHES.map(scI128)),
    ...changed,
  });

/** Runs `check` on a network that answers every trial run by `answer(call)`, and gives the calls it was asked. */
async function onNetwork(answer, check) {
  const network = installFakeNetwork();
  const asked = [];
  network.rpc('getLedgerEntries', () => ledgerEntriesForAccount(WALLET));
  network.rpc('simulateTransaction', ({ transaction }) => {
    const call = invocationOf(readBack(transaction));
    asked.push({ name: call.name, args: call.args.map(scValToNative) });
    const value = answer(call);
    return value instanceof xdr.ScVal ? simulationSuccess(value) : value;
  });
  try {
    await check(network);
  } finally {
    network.restore();
  }
  assert.deepEqual(network.unexpected, []);
  return asked;
}

const UNEXPECTED = { ok: false, reason: 'unexpected-answer' };

/** `read` answers `unexpected-answer` for each of these answers. */
async function refusesEach(read, answers) {
  for (const [what, answer] of answers) {
    await onNetwork(() => answer, async () => assert.deepEqual(await read(), UNEXPECTED, what));
  }
}

/** The example as the page reads it. */
async function exampleRound(changed) {
  let round;
  await onNetwork(() => roundAnswer(changed), async () => {
    const reading = await readRound(CONTRACT_ID, ENDPOINTS);
    assert.equal(reading.ok, true);
    round = reading.round;
  });
  return round;
}

test('the contract and this file agree on every limit and every refusal number', () => {
  const source = readFileSync(new URL('../contracts/matching/src/lib.rs', import.meta.url), 'utf8');
  const limit = (name) => new RegExp(`pub const ${name}: \\w+ = ([^;]+);`, 'u').exec(source)[1].replaceAll('_', '');
  assert.equal(limit('LEAST_AMOUNT'), 'ONETESTXLM');
  assert.match(source, /const ONE_TEST_XLM: i128 = 10_000_000;/u);
  assert.equal(matching.AMOUNT_LEAST, XLM);
  for (const [name, most] of [['MOST_SUPPORT', SUPPORT_MOST], ['MOST_POOL', POOL_MOST]]) {
    assert.equal(limit(name), `${most / XLM} * ONETESTXLM`);
  }
  const wholes = ['MOST_SUPPORTERS', 'MOST_PROJECTS', 'MOST_NAME_BYTES', 'MOST_DAYS_OPEN'].map((name) => Number(limit(name)));
  assert.deepEqual(wholes, [SUPPORTERS_MOST, PROJECTS_MOST, matching.NAME_BYTES_MOST, matching.DAYS_OPEN_MOST]);
  const refusals = [...source.matchAll(/^ {4}([A-Z]\w+) = (9\d\d),$/gmu)].map(([, name, number]) => [name[0].toLowerCase() + name.slice(1), Number(number)]);
  assert.equal(refusals.length, 17);
  assert.deepEqual(Object.fromEntries(refusals.filter(([, number]) => number >= 901)), { ...MATCHING_REFUSALS });
});

test('the round is one reading, in the page’s own names', async () => {
  const project = (number, name, direct, supporters, roots, pairs) => ({
    number,
    name,
    receiver: RECEIVERS[number - 1],
    direct: big(direct),
    supporters,
    roots: big(roots),
    pairs: big(pairs),
    match: big(MATCHES[number - 1]),
    paid: false,
  });
  const asked = await onNetwork(() => roundAnswer(), async () => {
    assert.deepEqual(await readRound(CONTRACT_ID, ENDPOINTS), {
      ok: true,
      round: {
        owner: OWNER,
        moneyContract: MONEY,
        endsAt: ENDS,
        now: NOW,
        pool: big(100) * XLM,
        takenBack: false,
        projects: [project(1, 'Garden', 70_000_000, 3, 13_395, 54_715_248), project(2, 'Library', 100_000_000, 2, 14_142, 49_999_041), project(3, 'Bench', 900_000_000, 1, 30_000, 0)],
      },
    });
  });
  assert.deepEqual(asked, [{ name: 'overview', args: [] }]);
  const empty = await exampleRound({ projects: list([]), matches: list([]), pool: scI128(0) });
  assert.deepEqual([empty.projects, empty.pool], [[], big(0)]);
});

test('a round with any wrong part is an unexpected answer', async () => {
  const nine = Array.from({ length: 9 }, (_, at) => projectAnswer(at + 1, 'Bench', 0, 0, 0, 0));
  const none = (count) => list(Array(count).fill(scI128(0)));
  const wrong = {
    owner: [text('a wallet')],
    money_contract: [scAddress(OWNER)],
    ends_at: [u32(NOW), scU64('18446744073709551615')],
    now: [u32(NOW)],
    pool: [scI128(-1), u32(5), scI128(POOL_MOST + big(1)), scI128(big(99) * XLM)],
    taken_back: [u32(1)],
    projects: [garden(), list([garden(), library()]), list([library(), garden(), bench()]), list([garden(), library(), u32(3)])],
    matches: [scI128(0), none(2), list([scI128(-1), scI128(0), scI128(0)]), list([scI128(0), scI128(0), scI128(1)]), list([u32(0), u32(0), u32(0)])],
  };
  const answers = Object.entries(wrong).flatMap(([name, values]) => values.map((value, at) => [`${name} ${at}`, roundAnswer({ [name]: value })]));
  const tooMany = roundAnswer({ projects: list(nine), matches: none(9) });
  await refusesEach(() => readRound(CONTRACT_ID, ENDPOINTS), [['nothing', xdr.ScVal.scvVoid()], ['nine projects', tooMany], ...answers]);
  const most = await exampleRound({ projects: list(nine.slice(0, 8)), matches: none(8) });
  assert.equal(most.projects.length, PROJECTS_MOST);
});

test('a project with any wrong part is an unexpected answer', async () => {
  const wrong = {
    number: [u32(0), u32(2)],
    name: [text(''), text('x'.repeat(61)), text('ş'.repeat(31)), u32(1)],
    receiver: [text('a wallet')],
    direct: [scI128(-1), scI128(0), u32(1)],
    supporters: [u32(0), u32(1), u32(SUPPORTERS_MOST + 1), scI128(3)],
    roots: [scI128(-1), u32(1)],
    pairs: [scI128(-1), scI128(0), u32(1)],
    paid: [u32(0)],
  };
  const answers = Object.entries(wrong).flatMap(([name, values]) =>
    values.map((value, at) => [`${name} ${at}`, roundAnswer({ projects: list([garden({ [name]: value }), library(), bench()]) })]),
  );
  await refusesEach(() => readRound(CONTRACT_ID, ENDPOINTS), answers);
  const longest = 'ş'.repeat(30);
  assert.equal(nameBytes(longest), 60);
  const round = await exampleRound({ projects: list([garden({ name: text(longest) }), library(), bench()]) });
  assert.equal(round.projects[0].name, longest);
});

test('a name that is no text does not hide the round: every project can still be paid', async () => {
  const strange = xdr.ScVal.scvString(Buffer.alloc(60, 0xff));
  const round = await exampleRound({ projects: list([garden({ name: strange }), library(), bench()]) });
  assert.equal(round.projects.length, 3);
});

test('a wallet’s support is one amount for each project', async () => {
  const asked = await onNetwork(() => list([scI128(XLM), scI128(0), scI128(SUPPORT_MOST)]), async () => {
    assert.deepEqual(await readSupport(CONTRACT_ID, ADA, ENDPOINTS), { ok: true, given: [XLM, big(0), SUPPORT_MOST] });
  });
  assert.deepEqual(asked, [{ name: 'support_of', args: [ADA] }]);
  await onNetwork(() => list([]), async () => assert.deepEqual(await readSupport(CONTRACT_ID, ADA, ENDPOINTS), { ok: true, given: [] }));
  await refusesEach(() => readSupport(CONTRACT_ID, ADA, ENDPOINTS), [
    ['not a list', scI128(1)],
    ['nine', list(Array(9).fill(scI128(0)))],
    ['below 0', list([scI128(-1)])],
    ['more than the limit', list([scI128(SUPPORT_MOST + big(1))])],
    ['another kind of number', list([u32(1)])],
  ]);
  assert.deepEqual(await readSupport(CONTRACT_ID, 'nobody', ENDPOINTS), { ok: false, reason: 'invalid-address' });
});

test('a project is open, to pay, paid or without support, and the round ends at its second', async () => {
  const round = await exampleRound();
  const [project] = round.projects;
  const at = (now) => ({ ...round, now });
  assert.equal(isOver(at(ENDS - 1)), false);
  assert.equal(isOver(at(ENDS)), true);
  assert.equal(projectState(project, at(ENDS - 1)), 'open');
  assert.equal(projectState(project, at(ENDS)), 'to-pay');
  assert.equal(projectState({ ...project, paid: true }, at(ENDS)), 'paid');
  assert.equal(projectState({ ...project, supporters: 0 }, at(ENDS)), 'no-support');
  assert.equal(projectState({ ...project, supporters: 0 }, at(NOW)), 'open');
});

test('the sponsor takes back what no project earned, after the end and once', async () => {
  const round = await exampleRound();
  const ended = { ...round, now: ENDS };
  assert.equal(toTakeBack(round), big(0));
  assert.equal(toTakeBack(ended), big(1));
  assert.equal(toTakeBack({ ...ended, takenBack: true }), big(0));
  assert.equal(toTakeBack({ ...ended, projects: [] }), round.pool);
});

/* ---- Changes ---- */

const CHANGES = [
  ['add_project', () => addProject(CONTRACT_ID, ME, 'Garden', ADA), ['Garden', ADA]],
  ['add_to_pool', () => addToPool(CONTRACT_ID, ME, big(5) * XLM), [big(5) * XLM]],
  ['support', () => supportProject(CONTRACT_ID, ME, 2, big(5) * XLM), [ME, 2, big(5) * XLM]],
  ['pay', () => payProject(CONTRACT_ID, ME, 2), [2]],
  ['take_back', () => takeBack(CONTRACT_ID, ME), []],
];

/** The connected wallet on the stand-in network of the press tests; `calls` are the trial runs' calls in order. */
async function inBrowser(check) {
  const calls = [];
  const network = standInNetwork(({ name, args }) => {
    calls.push({ name, args: args.map(scValToNative) });
    return xdr.ScVal.scvVoid();
  });
  try {
    browser().openTab();
    await check(network, calls);
  } finally {
    network.restore();
  }
}

for (const [name, change, args] of CHANGES) {
  test(`${name}: one approval, and exactly what was chosen`, async () => {
    await inBrowser(async ({ state }, calls) => {
      assert.equal((await change()).ok, true);
      assert.deepEqual(calls, [{ name, args }]);
      assert.deepEqual([state.landed, state.approvals], [[name], 1]);
    });
  });

  test(`${name}: on a slow network a second press moves nothing twice`, async () => {
    await inBrowser(async (network) => {
      network.state.slow = true;
      const [first, second] = [await change(), await change()];
      assert.deepEqual([first.reason, second.reason], ['still-pending', 'another-change']);
      assert.equal(second.hash, first.hash);
      network.land();
      assert.equal(times(network.state, name), 1);
      assert.equal(network.state.approvals, 1);
    });
  });
}

test('a support tells its steps in order', async () => {
  await inBrowser(async () => {
    const stages = [];
    await supportProject(CONTRACT_ID, ME, 1, XLM, (stage) => stages.push(stage));
    assert.deepEqual([...new Set(stages)], ['preparing', 'approving', 'sending']);
  });
});

test('what the contract would refuse is refused before the network is asked', async () => {
  const refused = (reason) => ({ ok: false, reason, hash: null });
  await inBrowser(async ({ state }, calls) => {
    for (const name of ['', '   ', 'x'.repeat(61), 'ş'.repeat(31)]) assert.deepEqual(await addProject(CONTRACT_ID, ME, name, ADA), refused('invalid-value'));
    assert.deepEqual(await addProject(CONTRACT_ID, ME, 'Garden', 'nobody'), refused('invalid-address'));
    for (const project of [0, 9, 1.5]) {
      assert.deepEqual(await supportProject(CONTRACT_ID, ME, project, XLM), refused('invalid-value'));
      assert.deepEqual(await payProject(CONTRACT_ID, ME, project), refused('invalid-value'));
    }
    for (const amount of [big(-1), big(0), XLM - big(1), SUPPORT_MOST + big(1), 5]) {
      assert.deepEqual(await supportProject(CONTRACT_ID, ME, 1, amount), refused('invalid-amount'));
      assert.deepEqual(await addToPool(CONTRACT_ID, ME, amount), refused('invalid-amount'));
    }
    assert.deepEqual(calls, []);
    assert.equal(state.approvals, 0);
  });
  await inBrowser(async (_, calls) => {
    for (const amount of [XLM, SUPPORT_MOST]) assert.equal((await supportProject(CONTRACT_ID, ME, 1, amount)).ok, true);
    assert.equal((await addProject(CONTRACT_ID, ME, `  ${'ş'.repeat(30)} `, ADA)).ok, true);
    assert.equal(calls.at(-1).args[0], 'ş'.repeat(30));
  });
});

test('a refusal keeps its number, the contract’s own or the money’s', async () => {
  const changes = [
    () => addProject(CONTRACT_ID, ME, 'Garden', ADA, undefined, ENDPOINTS),
    () => addToPool(CONTRACT_ID, ME, XLM, undefined, ENDPOINTS),
    () => supportProject(CONTRACT_ID, ME, 1, XLM, undefined, ENDPOINTS),
    () => payProject(CONTRACT_ID, ME, 1, undefined, ENDPOINTS),
    () => takeBack(CONTRACT_ID, ME, undefined, ENDPOINTS),
  ];
  for (const change of changes) {
    for (const code of [...Object.values(MATCHING_REFUSALS), ...Object.values(MONEY_REFUSALS)]) {
      const answer = () => simulationError(`Error(Contract, #${code})`);
      await onNetwork(answer, async () => assert.deepEqual(await change(), { ok: false, reason: 'call-refused', code, hash: null }));
    }
  }
});

test('the one approval covers the money too: a support whose sender agrees to both goes to the wallet, and another’s does not', async () => {
  /** What the network says a `support` needs agreed to: the call, and inside it the money's own `transfer`. */
  const agreement = (args) => {
    const entry = sourceAccountSignatureEntry(CONTRACT_ID, 'support', args);
    const moved = [scAddress(ME), scAddress(CONTRACT_ID), scI128(XLM)];
    entry.rootInvocation().subInvocations([sourceAccountSignatureEntry(MONEY, 'transfer', moved).rootInvocation()]);
    return entry;
  };
  const byAnother = (args) => {
    const entry = agreement(args);
    const who = new xdr.SorobanAddressCredentials({
      address: new Address(ADA).toScAddress(),
      nonce: new xdr.Int64(7),
      signatureExpirationLedger: 0,
      signature: xdr.ScVal.scvVoid(),
    });
    entry.credentials(xdr.SorobanCredentials.sorobanCredentialsAddress(who));
    return entry;
  };
  const endOf = async (agreed) => {
    const stages = [];
    let end;
    await onNetwork(
      ({ args }) => simulationSuccess(xdr.ScVal.scvVoid(), { authEntries: [agreed(args)] }),
      async () => {
        end = await supportProject(CONTRACT_ID, ME, 1, XLM, (stage) => stages.push(stage), ENDPOINTS);
      },
    );
    return [end.reason, stages.at(-1)];
  };
  const before = globalThis.window;
  delete globalThis.window;
  // With no wallet in this browser, the approval is the step that ends it: everything before it was in order.
  assert.deepEqual(await endOf(agreement), ['wallet-missing', 'approving']);
  assert.deepEqual(await endOf(byAnother), ['needs-another-signature', 'preparing']);
  globalThis.window = before;
});
