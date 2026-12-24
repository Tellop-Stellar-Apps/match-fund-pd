/** What the stand-in test network answers to this app's own questions; `state.landed` names the calls that went through. */

import { Address, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';

import { matchesOf, sumsOf } from '../../../lib/match-fund/sums.ts';

export const u32 = (value) => xdr.ScVal.scvU32(value);
export const text = (value) => xdr.ScVal.scvString(value);
export const list = (values) => xdr.ScVal.scvVec(values);
/** A record as a contract answers it: its names in order. */
export const record = (fields) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: fields[name] })),
  );
export const XLM = BigInt(10_000_000);
export const times = (state, name) => state.landed.filter((landed) => landed === name).length;

const amount = (value) => nativeToScVal(BigInt(value), { type: 'i128' });
const second = (value) => nativeToScVal(BigInt(value), { type: 'u64' });
const wallet = (value) => Address.fromString(value).toScVal();

/** The money's own contract and the network's clock in every stand-in round. */
export const MONEY = StrKey.encodeContract(Buffer.alloc(32, 5));
export const NOW = 1_798_100_000;

/**
 * A whole round, as the `matching` contract's `overview` answers it. Each
 * project lists what each of its supporters gave, and the app's own sums
 * (`lib/match-fund/sums.ts`, checked against the contract's) work out the rest.
 */
export function roundAnswer({ owner, pool = 0, left = 13 * 86_400, takenBack = false, projects = [] }) {
  const sums = projects.map(({ gave = [] }) => sumsOf(gave.map((one) => BigInt(one))));
  return record({
    owner: wallet(owner),
    money_contract: wallet(MONEY),
    ends_at: second(NOW + left),
    now: second(NOW),
    pool: amount(pool),
    taken_back: xdr.ScVal.scvBool(takenBack),
    matches: list(matchesOf(BigInt(pool), sums).map(amount)),
    projects: list(
      projects.map(({ name, receiver, paid = false }, at) =>
        record({
          number: u32(at + 1),
          name: text(name),
          receiver: wallet(receiver),
          direct: amount(sums[at].direct),
          supporters: u32(sums[at].supporters),
          roots: amount(sums[at].roots),
          pairs: amount(sums[at].pairs),
          paid: xdr.ScVal.scvBool(paid),
        }),
      ),
    ),
  });
}

/** What a wallet gave to each project, as `support_of` answers it. */
export const givenAnswer = (given) => list(given.map(amount));
