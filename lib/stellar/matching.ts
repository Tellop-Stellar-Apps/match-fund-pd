/**
 * The app's calls to its `matching` contract (`contracts/matching/`): a
 * sponsor's pool, shared among projects by how many people support each.
 *
 *  - Readings, nothing signed: {@link readRound} and {@link readSupport}.
 *  - Changes, signed in the connected wallet: {@link addProject},
 *    {@link addToPool} and {@link takeBack} for the sponsor,
 *    {@link supportProject} and {@link payProject} for anyone. Each goes
 *    through `changeContract`, so a slow network never makes a person pay twice.
 *
 * Every answer from the network is checked for its shape; any other shape is
 * `unexpected-answer`. Money is a `bigint` of the test money's smallest units,
 * a time is the network's own clock in seconds. The contract's address comes
 * from `loadContractRecord('matching')` on the server; never written here.
 */

import { leftOver } from '../match-fund/sums.ts';
import type { ProjectSums } from '../match-fund/sums.ts';
import { changeContract } from './change.ts';
import type { ChangeEnd, OnStage } from './change.ts';
import { readContract } from './contract.ts';
import type { ContractArgument } from './contract.ts';
import { isRecord } from './http.ts';
import { isAccountAddress, isContractAddress } from './network.ts';
import type { Endpoints, StellarProblem } from './network.ts';

/* The contract's own limits (`contracts/matching/src/lib.rs`). */
const ONE_TEST_XLM = BigInt(10_000_000);
/** The least that one support or one addition to the pool brings: 1 test XLM. */
export const AMOUNT_LEAST = ONE_TEST_XLM;
/** The most one wallet gives to one project, in all: 1,000,000 test XLM. */
export const SUPPORT_MOST = BigInt(1_000_000) * ONE_TEST_XLM;
/** The most the pool holds: 1,000,000 test XLM. */
export const POOL_MOST = BigInt(1_000_000) * ONE_TEST_XLM;
export const SUPPORTERS_MOST = 1_000_000;
export const PROJECTS_MOST = 8;
/** The longest project name, in bytes: {@link nameBytes} counts them. */
export const NAME_BYTES_MOST = 60;
export const DAYS_OPEN_MOST = 60;

/** Why the contract said no: the `code` beside `call-refused`. 900 can only meet the one who publishes. */
export const MATCHING_REFUSALS = Object.freeze({
  roundOver: 901,
  roundNotOver: 902,
  nameOutOfRange: 903,
  tooManyProjects: 904,
  receiverNotAllowed: 905,
  receiverTwice: 906,
  noSuchProject: 907,
  sponsorCannotSupport: 908,
  receiverCannotSupport: 909,
  amountTooSmall: 910,
  tooMuchSupport: 911,
  tooMuchInPool: 912,
  tooManySupporters: 913,
  nothingToPay: 914,
  alreadyPaid: 915,
  nothingToTakeBack: 916,
});

/** Why the test money's own contract said no: its number reaches the same `code`. */
export const MONEY_REFUSALS = Object.freeze({
  /** The wallet has less than the amount and the 1 test XLM or so that the network keeps in it. */
  notEnough: 10,
});

/** A reading that did not go ahead, and why. `code` is the contract's own number when it refused. */
export type MatchingProblem = { readonly ok: false; readonly reason: StellarProblem; readonly code?: number };

/** One project of the round, with the sums that `lib/match-fund/sums.ts` works with. */
export type Project = ProjectSums & {
  /** From 1: the project's place in the list, and its name in every call. */
  readonly number: number;
  readonly name: string;
  readonly receiver: string;
  /** What it earns from the pool as things stand; fixed once the round has ended. */
  readonly match: bigint;
  readonly paid: boolean;
};

/** The whole round at one moment. */
export type Round = {
  /** The sponsor's wallet. */
  readonly owner: string;
  readonly moneyContract: string;
  /** The second the round ends. */
  readonly endsAt: number;
  /** The network's time at this reading. */
  readonly now: number;
  /** All the money the sponsor put in; paying out does not lower it. */
  readonly pool: bigint;
  /** Whether the sponsor took back what no project earned. */
  readonly takenBack: boolean;
  readonly projects: readonly Project[];
};

export type RoundReading = { readonly ok: true; readonly round: Round } | MatchingProblem;
/** `given[0]` is what the wallet gave to project 1, and so on. */
export type SupportReading = { readonly ok: true; readonly given: readonly bigint[] } | MatchingProblem;

const ZERO = BigInt(0);
const UNEXPECTED: MatchingProblem = Object.freeze({ ok: false, reason: 'unexpected-answer' });

function problemOf(answer: { readonly reason: StellarProblem; readonly code?: number }): MatchingProblem {
  return answer.code === undefined ? { ok: false, reason: answer.reason } : { ok: false, reason: answer.reason, code: answer.code };
}

/* ------------------------------------------------------------------------ */
/* What an answer means                                                     */
/* ------------------------------------------------------------------------ */

/** Whether the round has ended: nobody can support any more, and the projects can be paid. */
export function isOver(round: Round): boolean {
  return round.now >= round.endsAt;
}

/**
 * Where a project stands:
 *  - `open`: the round is running;
 *  - `to-pay`: the round has ended and anyone can send the project its money;
 *  - `paid`: its receiver has the money;
 *  - `no-support`: the round has ended and nobody supported it.
 */
export type ProjectState = 'open' | 'to-pay' | 'paid' | 'no-support';

export function projectState(project: Project, round: Round): ProjectState {
  if (!isOver(round)) return 'open';
  if (project.supporters === 0) return 'no-support';
  return project.paid ? 'paid' : 'to-pay';
}

/** What the sponsor can take back now: 0 before the end, after it was taken, or when the projects earned it all. */
export function toTakeBack(round: Round): bigint {
  return round.takenBack ? ZERO : leftWhenOver(round);
}

/** What no project earned, once the round has ended: the sponsor's to take back, before and after they take it. */
export function leftWhenOver(round: Round): bigint {
  return isOver(round) ? leftOver(round.pool, round.projects) : ZERO;
}

/** How many bytes the network counts in a name: a letter such as ş or ğ counts as two. */
export function nameBytes(name: string): number {
  return new TextEncoder().encode(name).length;
}

/* ------------------------------------------------------------------------ */
/* Shapes                                                                   */
/* ------------------------------------------------------------------------ */

function isWhole(value: unknown, least: number, most: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most;
}

/** An amount of money or a sum: the network gives a `bigint`. */
function isSum(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= ZERO;
}

/** A second as a number. The largest is the last one a date can show. */
function secondOf(value: unknown): number | null {
  return isSum(value) && value <= BigInt(8_640_000_000_000) ? Number(value) : null;
}

function isAddress(value: unknown): value is string {
  return isAccountAddress(value) || isContractAddress(value);
}

function isName(value: unknown): value is string {
  return typeof value === 'string' && isWhole(nameBytes(value), 1, NAME_BYTES_MOST);
}

function projectFrom(value: unknown, number: number, match: unknown): Project | null {
  if (!isRecord(value) || value.number !== number) return null;
  const { name, receiver, direct, supporters, roots, pairs, paid } = value;
  // A byte that is no text is read as \uFFFD, which is three bytes long itself. The contract takes such a name from a sponsor's own tool.
  if (typeof name !== 'string' || !isName(name.replaceAll('\uFFFD', '?')) || !isAddress(receiver) || typeof paid !== 'boolean') return null;
  if (!isWhole(supporters, 0, SUPPORTERS_MOST) || !isSum(direct) || !isSum(roots) || !isSum(pairs) || !isSum(match)) return null;
  // Money comes with a supporter, a pair needs two, and only pairs earn a match.
  if ((direct === ZERO) !== (supporters === 0) || (pairs === ZERO) !== (supporters < 2)) return null;
  if (pairs === ZERO && match !== ZERO) return null;
  return { number, name, receiver, direct, supporters, roots, pairs, match, paid };
}

function roundFrom(value: unknown): Round | null {
  if (!isRecord(value)) return null;
  const { owner, pool, projects: list, matches, money_contract: moneyContract, taken_back: takenBack } = value;
  const [endsAt, now] = [secondOf(value.ends_at), secondOf(value.now)];
  if (!isAddress(owner) || !isContractAddress(moneyContract) || typeof takenBack !== 'boolean') return null;
  if (endsAt === null || now === null || !isSum(pool) || pool > POOL_MOST) return null;
  if (!Array.isArray(list) || !Array.isArray(matches) || list.length > PROJECTS_MOST || matches.length !== list.length) return null;
  const projects: Project[] = [];
  let left = pool;
  for (const [at, item] of list.entries()) {
    const project = projectFrom(item, at + 1, matches[at]);
    if (project === null) return null;
    left -= project.match;
    projects.push(project);
  }
  return left < ZERO ? null : { owner, moneyContract, endsAt, now, pool, takenBack, projects };
}

const address = (value: string): ContractArgument => ({ type: 'address', value });
const amountOf = (value: bigint): ContractArgument => ({ type: 'i128', value });
const numberOf = (value: number): ContractArgument => ({ type: 'u32', value: BigInt(value) });

/* ------------------------------------------------------------------------ */
/* Readings                                                                 */
/* ------------------------------------------------------------------------ */

/** The round, its projects and what each would earn now, all at one moment. */
export async function readRound(contractId: string, endpoints?: Endpoints): Promise<RoundReading> {
  const reading = await readContract(contractId, 'overview', [], endpoints);
  if (!reading.ok) return problemOf(reading);
  const round = roundFrom(reading.value);
  return round === null ? UNEXPECTED : { ok: true, round };
}

/** What `wallet` gave to each project, the first project first. */
export async function readSupport(contractId: string, wallet: string, endpoints?: Endpoints): Promise<SupportReading> {
  if (!isAccountAddress(wallet)) return { ok: false, reason: 'invalid-address' };
  const reading = await readContract(contractId, 'support_of', [address(wallet)], endpoints);
  if (!reading.ok) return problemOf(reading);
  const given: unknown = reading.value;
  if (!Array.isArray(given) || given.length > PROJECTS_MOST) return UNEXPECTED;
  return given.every((amount) => isSum(amount) && amount <= SUPPORT_MOST) ? { ok: true, given } : UNEXPECTED;
}

/* ------------------------------------------------------------------------ */
/* Changes                                                                  */
/* ------------------------------------------------------------------------ */

const NO_STAGES: OnStage = () => {};

/** A value the contract would refuse: nothing is asked of the network or the wallet. */
function refusedHere(reason: StellarProblem): Promise<ChangeEnd> {
  return Promise.resolve({ ok: false, reason, hash: null });
}

const isAmount = (amount: bigint, most: bigint) => typeof amount === 'bigint' && amount >= AMOUNT_LEAST && amount <= most;

/** The sponsor adds a project whose support and match will go to `receiver`. Its spaces at both ends are dropped. */
export function addProject(
  contractId: string,
  wallet: string,
  name: string,
  receiver: string,
  onStage: OnStage = NO_STAGES,
  endpoints?: Endpoints,
): Promise<ChangeEnd> {
  const written = name.trim();
  if (!isName(written)) return refusedHere('invalid-value');
  if (!isAddress(receiver)) return refusedHere('invalid-address');
  return changeContract(contractId, 'add_project', [{ type: 'string', value: written }, address(receiver)], wallet, onStage, endpoints);
}

/** The sponsor puts `amount` into the pool. */
export function addToPool(
  contractId: string,
  wallet: string,
  amount: bigint,
  onStage: OnStage = NO_STAGES,
  endpoints?: Endpoints,
): Promise<ChangeEnd> {
  if (!isAmount(amount, POOL_MOST)) return refusedHere('invalid-amount');
  return changeContract(contractId, 'add_to_pool', [amountOf(amount)], wallet, onStage, endpoints);
}

/** The connected wallet gives `amount` to a project. */
export function supportProject(
  contractId: string,
  wallet: string,
  project: number,
  amount: bigint,
  onStage: OnStage = NO_STAGES,
  endpoints?: Endpoints,
): Promise<ChangeEnd> {
  if (!isWhole(project, 1, PROJECTS_MOST)) return refusedHere('invalid-value');
  if (!isAmount(amount, SUPPORT_MOST)) return refusedHere('invalid-amount');
  return changeContract(contractId, 'support', [address(wallet), numberOf(project), amountOf(amount)], wallet, onStage, endpoints);
}

/** After the end: the connected wallet, whoever it is, sends a project its support and its match. It pays only the network's fee. */
export function payProject(
  contractId: string,
  wallet: string,
  project: number,
  onStage: OnStage = NO_STAGES,
  endpoints?: Endpoints,
): Promise<ChangeEnd> {
  if (!isWhole(project, 1, PROJECTS_MOST)) return refusedHere('invalid-value');
  return changeContract(contractId, 'pay', [numberOf(project)], wallet, onStage, endpoints);
}

/** After the end: the sponsor takes back what no project earned. */
export function takeBack(
  contractId: string,
  wallet: string,
  onStage: OnStage = NO_STAGES,
  endpoints?: Endpoints,
): Promise<ChangeEnd> {
  return changeContract(contractId, 'take_back', [], wallet, onStage, endpoints);
}
