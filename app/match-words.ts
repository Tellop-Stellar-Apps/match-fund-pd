/** The numbers and sentences that several parts of the page say in the same way. */

import { formatDate, formatDecimal, formatTime } from '../lib/format.js';
import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { addedMatch } from '../lib/match-fund/sums.ts';
import type { ChangeRefused } from '../lib/stellar/change.ts';
import { MATCHING_REFUSALS, MONEY_REFUSALS } from '../lib/stellar/matching.ts';
import type { Round } from '../lib/stellar/matching.ts';
import { formatTestMoney } from '../lib/stellar/network.ts';

const ZERO = BigInt(0);
/** Two digits after the point, in the money's smallest units. */
const HUNDREDTH = BigInt(100_000);

/** An amount with all its digits. */
export function exactly(amount: bigint, locale: Locale): string {
  return formatDecimal(formatTestMoney(amount), locale);
}

/** An amount to two digits, for a number that still moves. One too small for that keeps all its digits. */
export function roughly(amount: bigint, locale: Locale): string {
  const rounded = ((amount + HUNDREDTH / BigInt(2)) / HUNDREDTH) * HUNDREDTH;
  return exactly(rounded === ZERO ? amount : rounded, locale);
}

export function countWords(count: number, locale: Locale): string {
  return formatDecimal(String(count), locale);
}

/** `part` of `whole` as a number from 0 to 1, for a picture only. */
export function shareOf(part: bigint, whole: bigint): number {
  return whole === ZERO ? 0 : Number((part * BigInt(10_000)) / whole) / 10_000;
}

/** How many pairs so many people make. */
export function pairWords(people: number, locale: Locale): string {
  const pairs = (people * (people - 1)) / 2;
  if (pairs === 0) return t('match.pairsNone', locale);
  return pairs === 1 ? t('match.pairsOne', locale) : t('match.pairsMany', locale, { count: countWords(pairs, locale) });
}

export function endWords(round: Round, locale: Locale): string {
  const end = new Date(round.endsAt * 1000);
  return `${formatDate(end, locale)}, ${formatTime(end, locale)}`;
}

/** How long the round still runs, by the network's clock when it was read. */
export function leftWords(round: Round, locale: Locale): string {
  const hours = Math.floor((round.endsAt - round.now) / 3600);
  if (hours < 1) return t('match.leftMinutes', locale);
  if (hours === 1) return t('match.leftHour', locale);
  return hours < 48 ? t('match.leftHours', locale, { count: countWords(hours, locale) }) : t('match.leftDays', locale, { count: countWords(Math.floor(hours / 24), locale) });
}

/**
 * What `amount` more would do for the project at `at`, said before the press.
 * `before` is what this wallet gave it until now.
 */
export function wouldAddWords(round: Round, at: number, before: bigint, amount: bigint, locale: Locale): string {
  const project = round.projects[at];
  const others = project.supporters - (before > ZERO ? 1 : 0);
  if (others === 0) return before > ZERO ? t('match.wouldOnlyYou', locale) : t('match.wouldBeFirst', locale);
  if (round.pool === ZERO) return t('match.wouldPoolEmpty', locale);
  if (project.match === round.pool) return t('match.wouldWhole', locale);
  const added = addedMatch(round.pool, round.projects, at, before, amount);
  return t('match.wouldAdd', locale, { amount: exactly(amount, locale), added: roughly(added, locale) });
}

/** The app's words for a number the contract, or the test money's own contract, said no with. */
export function refusalWords(end: Pick<ChangeRefused, 'reason' | 'code'>, locale: Locale): string | undefined {
  if (end.reason !== 'call-refused') return undefined;
  switch (end.code) {
    case MATCHING_REFUSALS.roundOver:
      return t('match.refused.roundOver', locale);
    case MATCHING_REFUSALS.roundNotOver:
      return t('match.refused.roundNotOver', locale);
    case MATCHING_REFUSALS.nameOutOfRange:
      return t('match.refused.name', locale);
    case MATCHING_REFUSALS.tooManyProjects:
      return t('match.refused.tooManyProjects', locale);
    case MATCHING_REFUSALS.receiverNotAllowed:
      return t('match.refused.receiver', locale);
    case MATCHING_REFUSALS.receiverTwice:
      return t('match.refused.receiverTwice', locale);
    case MATCHING_REFUSALS.noSuchProject:
      return t('match.refused.noSuchProject', locale);
    case MATCHING_REFUSALS.sponsorCannotSupport:
      return t('match.refused.sponsor', locale);
    case MATCHING_REFUSALS.receiverCannotSupport:
      return t('match.refused.ownProject', locale);
    case MATCHING_REFUSALS.amountTooSmall:
      return t('match.refused.tooSmall', locale);
    case MATCHING_REFUSALS.tooMuchSupport:
      return t('match.refused.tooMuchSupport', locale);
    case MATCHING_REFUSALS.tooMuchInPool:
      return t('match.refused.tooMuchInPool', locale);
    case MATCHING_REFUSALS.tooManySupporters:
      return t('match.refused.tooManySupporters', locale);
    case MATCHING_REFUSALS.nothingToPay:
      return t('match.refused.nothingToPay', locale);
    case MATCHING_REFUSALS.alreadyPaid:
      return t('match.refused.alreadyPaid', locale);
    case MATCHING_REFUSALS.nothingToTakeBack:
      return t('match.refused.nothingToTakeBack', locale);
    case MONEY_REFUSALS.notEnough:
      return t('match.refused.notEnough', locale);
    default:
      return undefined;
  }
}
