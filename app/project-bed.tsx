'use client';

/**
 * One project of the round as a bed: its flower stands as high as its match,
 * its roots are the pairs of people. While the round is open the bed takes
 * support, and shows what an amount would add before it is given. After the
 * end the bed is where anyone sends the project its money.
 */

import { useId } from 'react';
import type { FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { matchesOf, withSupport } from '../lib/match-fund/sums.ts';
import { AMOUNT_LEAST, SUPPORT_MOST, payProject, projectState, supportProject } from '../lib/stellar/matching.ts';
import type { Project, ProjectState } from '../lib/stellar/matching.ts';

import { amountProblemWords, readAmount } from './amount-text.ts';
import { Flower, PEOPLE_DRAWN, Roots } from './bed-picture.tsx';
import type { Person } from './bed-picture.tsx';
import { countWords, exactly, refusalWords, roughly, shareOf, wouldAddWords } from './match-words.ts';
import type { RoundDesk } from './round-area.tsx';
import { shortAddress } from './short-address.ts';
import { useChange } from './use-change.ts';
import { OutcomeLine, WaitButton } from './wallet-card.tsx';
import { walletFirst } from './wallet-first.ts';

const ZERO = BigInt(0);

/** What a typed amount comes to for one project: the amount, or the words that say what is wrong with it (`null` for an empty field). */
export type TypedSupport = { readonly amount: bigint } | { readonly wrong: string | null };

export function typedSupport(typed: string, before: bigint, wallet: RoundDesk['wallet'], locale: Locale): TypedSupport {
  const answer = readAmount(typed, locale);
  if (!answer.ok) return { wrong: answer.problem === 'empty' ? null : amountProblemWords(answer.problem, locale) };
  const amount = answer.stroops;
  if (amount < AMOUNT_LEAST) return { wrong: t('match.refused.tooSmall', locale) };
  if (before + amount > SUPPORT_MOST) return { wrong: t('match.refused.tooMuchSupport', locale) };
  // The network keeps about 1 test XLM in every wallet, so that much cannot be given.
  if (wallet.kind === 'connected' && typeof wallet.testMoney === 'bigint' && wallet.testMoney > ZERO && amount + AMOUNT_LEAST > wallet.testMoney) {
    return { wrong: t('match.refused.notEnough', locale) };
  }
  return { amount };
}

/** Whether this project takes support from the page as it stands: the round is open, and the wallet is neither the sponsor's nor the project's own. */
function takesSupport({ round, wallet }: RoundDesk, project: Project): boolean {
  const address = wallet.kind === 'connected' ? wallet.address : null;
  return projectState(project, round) === 'open' && address !== round.owner && address !== project.receiver;
}

/** The one open form: which project it is for and what is typed in it. */
export type OpenForm = { readonly at: number; readonly typed: string };

/** The support an open form holds, and the match its project would then have. */
export type Trying = { readonly before: bigint; readonly amount: bigint; readonly match: bigint };

export function tryingOf(desk: RoundDesk, { at, typed }: OpenForm, locale: Locale): Trying | null {
  const { round, wallet, given } = desk;
  if (typeof given === 'string' || !takesSupport(desk, round.projects[at])) return null;
  const before = given[at] ?? ZERO;
  const support = typedSupport(typed, before, wallet, locale);
  if (!('amount' in support)) return null;
  const { amount } = support;
  const after = round.projects.map((project, place) => (place === at ? withSupport(project, before, amount) : project));
  return { before, amount, match: matchesOf(round.pool, after)[at] };
}

/** The project's people as dots: the connected wallet's own first, and the one who would be new last. */
function peopleOf(project: Project, mine: boolean, joining: boolean): Person[] {
  const count = Math.min(project.supporters, joining ? PEOPLE_DRAWN - 1 : PEOPLE_DRAWN);
  const people: Person[] = Array.from({ length: count }, (_, at) => (mine && at === 0 ? { who: 'you' } : {}));
  return joining ? [...people, { who: 'would-be' }] : people;
}

export function ProjectBed(props: {
  readonly desk: RoundDesk;
  readonly at: number;
  /** What is typed in this bed's form; `null` while it is closed. */
  readonly typed: string | null;
  readonly trying: Trying | null;
  /** The largest match on the page, the one being tried included: every bed is drawn to this one measure. */
  readonly tallest: bigint;
  readonly locale: Locale;
  /** Opens this bed's form with this text in it, or closes it. */
  readonly onType: (typed: string | null) => void;
}) {
  const { desk, at, typed, trying, tallest, locale } = props;
  const { round, wallet, contractId } = desk;
  const project = round.projects[at];
  const state = projectState(project, round);
  const change = useChange(desk, (end) => refusalWords(end, locale));

  const address = wallet.kind === 'connected' ? wallet.address : null;
  const before = typeof desk.given === 'string' ? null : (desk.given[at] ?? ZERO);
  const support = before === null || typed === null ? null : typedSupport(typed, before, wallet, locale);

  const give = (amount: bigint) => {
    if (address === null) return;
    const done = t('match.supported', locale, { amount: exactly(amount, locale), name: project.name });
    void change.start((onStage) => supportProject(contractId, address, project.number, amount, onStage), done, () => props.onType(null));
  };
  const pay = () => {
    if (address === null) return;
    const done = t('match.paidNow', locale, { amount: exactly(project.direct + project.match, locale), name: project.name });
    void change.start((onStage) => payProject(contractId, address, project.number, onStage), done);
  };

  return (
    <section className="mf-bed" data-state={state}>
      <div className="mf-bed-head">
        <h3 dir="auto">{project.name}</h3>
        <p className="mf-match">
          <strong title={exactly(project.match, locale)}>{state === 'open' ? roughly(project.match, locale) : exactly(project.match, locale)}</strong> {t('match.fromPool', locale)}
        </p>
      </div>
      <div className="mf-sky">
        <Flower share={shareOf(project.match, tallest)} sprout={project.supporters > 0} wouldBe={trying === null ? undefined : shareOf(trying.match, tallest)} />
        {state === 'paid' ? <p className="mf-paid">{t('match.paid', locale)}</p> : null}
      </div>
      <div className="mf-soil">
        <Roots people={peopleOf(project, before !== null && before > ZERO, trying !== null && trying.before === ZERO)} />
        <p className="mf-gave">
          <strong>{gaveWords(project, state, locale)}</strong>
          {project.supporters > PEOPLE_DRAWN ? <span>{t('match.somePeopleDrawn', locale, { count: countWords(PEOPLE_DRAWN, locale) })}</span> : null}
          {state === 'open' && project.supporters === 1 ? <span>{t('match.oneMore', locale)}</span> : null}
          {before !== null && before > ZERO ? <span className="mf-you">{t('match.youGave', locale, { amount: exactly(before, locale) })}</span> : null}
        </p>

        {state === 'open' && address === project.receiver ? <p>{t('match.yourProject', locale)}</p> : null}
        {takesSupport(desk, project) ? (
          typed !== null ? (
            <SupportForm
              busy={desk.busy}
              locale={locale}
              name={project.name}
              onCancel={() => props.onType(null)}
              onGive={give}
              onType={(next) => {
                change.clear();
                props.onType(next);
              }}
              receiver={project.receiver}
              support={support}
              typed={typed}
              unread={desk.given === 'unread'}
              wait={change.wait}
              wallet={wallet}
              would={trying === null ? null : wouldAddWords(round, at, trying.before, trying.amount, locale)}
            />
          ) : (
            <Button
              aria-label={t('match.supportNamed', locale, { name: project.name })}
              className="mf-sun"
              onClick={() => {
                change.clear();
                props.onType('1');
              }}
              size="lg"
            >
              {t('match.support', locale)}
            </Button>
          )
        ) : null}

        {state === 'to-pay' ? (
          <>
            <p>{waitsWords(project, locale)}</p>
            {wallet.kind === 'connected' && wallet.testMoney !== ZERO ? (
              <WaitButton busy={desk.busy} className="mf-sun" locale={locale} onClick={pay} size="lg" wait={change.wait}>
                {t('match.pay', locale)}
              </WaitButton>
            ) : null}
          </>
        ) : null}
        {state === 'paid' ? <p>{t('match.paidTo', locale, { total: exactly(project.direct + project.match, locale), receiver: shortAddress(project.receiver) })}</p> : null}
        <OutcomeLine locale={locale} outcome={change.outcome} />
      </div>
    </section>
  );
}

/** What waits for the project after the end, where it comes from and where it goes. */
function waitsWords(project: Project, locale: Locale): string {
  const total = exactly(project.direct + project.match, locale);
  const receiver = shortAddress(project.receiver);
  if (project.match === ZERO) return t('match.toPayNoMatch', locale, { total, receiver });
  return t('match.toPay', locale, { total, direct: exactly(project.direct, locale), receiver });
}

function gaveWords(project: Project, state: ProjectState, locale: Locale): string {
  const amount = exactly(project.direct, locale);
  if (project.supporters === 0) return state === 'open' ? t('match.nobodyYet', locale) : t('match.nobody', locale);
  return project.supporters === 1 ? t('match.onePerson', locale, { amount }) : t('match.people', locale, { count: countWords(project.supporters, locale), amount });
}

/** An amount, what it would add from the pool, and the button that gives it once a wallet is there that can. */
function SupportForm(props: {
  readonly name: string;
  /** The project's own wallet, which gets the support after the round. */
  readonly receiver: string;
  readonly wallet: RoundDesk['wallet'];
  readonly typed: string;
  readonly support: TypedSupport | null;
  readonly would: string | null;
  /** What the wallet gave could not be read, so its support has to wait. */
  readonly unread: boolean;
  readonly busy: boolean;
  readonly wait: ReturnType<typeof useChange>['wait'];
  readonly locale: Locale;
  readonly onType: (typed: string) => void;
  readonly onGive: (amount: bigint) => void;
  readonly onCancel: () => void;
}) {
  const { support, wallet, locale } = props;
  const field = useId();
  const wrong = support !== null && 'wrong' in support ? support.wrong : null;
  const ready = wallet.kind === 'connected' && wallet.testMoney !== ZERO;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready && support !== null && 'amount' in support) props.onGive(support.amount);
  };
  return (
    <form aria-label={t('match.supportNamed', locale, { name: props.name })} className="mf-form" onSubmit={submit}>
      <label htmlFor={field}>{t('match.howMuch', locale)}</label>
      <div className="mf-amount">
        <Input aria-describedby={`${field}-would`} aria-invalid={wrong !== null} autoComplete="off" id={field} inputMode="decimal" onChange={(event) => props.onType(event.target.value)} value={props.typed} />
        <span>{t('match.unit', locale)}</span>
      </div>
      <p aria-live="polite" className="mf-would" id={`${field}-would`}>
        {props.unread ? t('match.supportUnread', locale) : support === null ? t('match.readingYours', locale) : (wrong ?? props.would)}
      </p>
      {ready ? null : wallet.kind === 'connected' || wallet.kind === 'not-connected' ? (
        <a className="st-link" href="#wallet">
          {wallet.kind === 'connected' ? t('match.needsTestMoney', locale) : t('match.connectToSupport', locale)}
        </a>
      ) : (
        <p>{walletFirst(wallet, t('match.connectToSupport', locale), locale)}</p>
      )}
      <div className="mf-buttons">
        {ready ? (
          <WaitButton busy={props.busy || support === null || !('amount' in support)} className="mf-sun" locale={locale} size="lg" type="submit" wait={props.wait}>
            {t('match.give', locale)}
          </WaitButton>
        ) : null}
        <Button className="mf-quiet" onClick={props.onCancel} size="lg" type="button" variant="outline">
          {t('match.close', locale)}
        </Button>
      </div>
      <p className="mf-small" title={props.receiver}>
        {t('match.goesTo', locale, { receiver: shortAddress(props.receiver) })}
      </p>
    </form>
  );
}
