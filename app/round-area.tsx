'use client';

/**
 * The working part of the page once the contract is published: the pool, the
 * projects as beds in a garden, the wallet, and the sponsor's own steps.
 *
 * It keeps what they share: the round and what the wallet gave (two questions
 * to the contract, asked again after each change), one change at a time, and
 * the one bed whose support form is open.
 */

import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { isOver, leftWhenOver, readRound, readSupport } from '../lib/stellar/matching.ts';
import type { Round } from '../lib/stellar/matching.ts';

import { HeldChangeLine, useHeldChange } from './held-change.tsx';
import { countWords, endWords, exactly, leftWords } from './match-words.ts';
import { NoticeLine } from './notice-line.tsx';
import { ProjectBed, tryingOf } from './project-bed.tsx';
import type { OpenForm } from './project-bed.tsx';
import { useReading } from './reading.ts';
import { shortAddress } from './short-address.ts';
import { SponsorDesk } from './sponsor-desk.tsx';
import { problemWords } from './stellar-problems.ts';
import type { ChangeDesk } from './use-change.ts';
import { WalletCard } from './wallet-card.tsx';
import { walletFirst } from './wallet-first.ts';
import type { WalletSeen } from './wallet-seen.ts';

export type RoundDesk = ChangeDesk & {
  readonly contractId: string;
  readonly round: Round;
  readonly wallet: WalletSeen;
  /** What the connected wallet gave to each project, or why that is not known. */
  readonly given: readonly bigint[] | 'reading' | 'unread';
};

const NOTHING_GIVEN: readonly bigint[] = Object.freeze([]);

export function RoundArea({ contractId, locale }: { readonly contractId: string; readonly locale: Locale }) {
  const [wallet, setWallet] = useState<WalletSeen>({ kind: 'checking' });
  const [working, setWorking] = useState(false);
  const [looking, setLooking] = useState(false);
  const [changes, setChanges] = useState(0);
  const [form, setForm] = useState<OpenForm | null>(null);

  const address = wallet.kind === 'connected' ? wallet.address : null;
  const round = useReading(contractId, () => readRound(contractId));
  const support = useReading(address === null ? null : `${contractId} ${address}`, () => readSupport(contractId, address ?? ''));
  const { again: askRound } = round;
  const { again: askSupport } = support;
  const onChanged = useCallback(async () => {
    setChanges((count) => count + 1);
    await Promise.all([askRound(), askSupport()]);
  }, [askRound, askSupport]);
  const held = useHeldChange(address, () => void onChanged());

  const lookAgain = async () => {
    setLooking(true);
    await onChanged();
    setLooking(false);
  };
  const again = (
    <Button className="mf-plain" disabled={looking} onClick={() => void lookAgain()} variant="outline">
      {t('match.lookAgain', locale)}
    </Button>
  );

  const missed = round.state.kind === 'problem' ? round.state.reason : round.state.kind === 'read' ? round.state.missed : null;
  const given = address === null ? NOTHING_GIVEN : support.state.kind === 'read' ? support.state.value.given : support.state.kind === 'problem' ? 'unread' : 'reading';
  const read = round.state.kind === 'read' ? round.state.value.round : null;
  const desk: RoundDesk | null =
    read === null
      ? null
      : {
          contractId,
          round: read,
          wallet,
          given,
          busy: working || held.hash !== null,
          onBusy: setWorking,
          holds: held.holds,
          wentThrough: held.wentThrough,
          onChanged,
        };

  const trying = desk === null || form === null ? null : tryingOf(desk, form, locale);
  const tallest = (read?.projects ?? []).reduce((most, { match }) => (match > most ? match : most), trying?.match ?? BigInt(0));

  return (
    <div className="mf-round">
      <div className="mf-round-main">
        {missed === null ? null : (
          <div className="mf-missed">
            <NoticeLine kind="flag">{missed === 'contract-not-found' ? t('match.gone', locale) : problemWords(missed, locale)}</NoticeLine>
            {read === null ? again : null}
          </div>
        )}
        {round.state.kind === 'reading' || round.state.kind === 'off' ? <p role="status">{t('match.reading', locale)}</p> : null}
        {desk === null ? null : (
          <>
            <RoundFacts locale={locale} round={desk.round}>
              {again}
            </RoundFacts>
            <OverLine desk={desk} locale={locale} />
            {desk.round.projects.length === 0 ? (
              <p className="mf-empty">{t('match.noProjects', locale)}</p>
            ) : (
              <div className="mf-garden" data-beds={desk.round.projects.length}>
                {desk.round.projects.map((project, at) => (
                  <ProjectBed
                    at={at}
                    desk={desk}
                    key={project.number}
                    locale={locale}
                    onType={(typed) => setForm((open) => (typed !== null ? { at, typed } : open?.at === at ? null : open))}
                    tallest={tallest}
                    trying={form?.at === at ? trying : null}
                    typed={form?.at === at ? form.typed : null}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>
      <aside className="mf-side" id="wallet">
        <WalletCard locale={locale} onWallet={setWallet} readAgain={changes} />
        <HeldChangeLine busy={working} held={held} locale={locale} />
        {support.state.kind === 'problem' && missed === null ? (
          <div className="mf-missed">
            <NoticeLine kind="refused">{t('match.supportUnread', locale)}</NoticeLine>
            {again}
          </div>
        ) : null}
        {desk !== null && desk.round.owner === address ? <SponsorDesk desk={desk} locale={locale} wallet={address} /> : null}
      </aside>
    </div>
  );
}

/** The pool, the end of the round and whose pool it is. */
function RoundFacts({ round, locale, children }: { readonly round: Round; readonly locale: Locale; readonly children: ReactNode }) {
  const over = isOver(round);
  return (
    <div className="mf-facts">
      <dl>
        <div>
          <dt>{t('match.pool', locale)}</dt>
          <dd className="mf-pool">
            {exactly(round.pool, locale)} <small>{t('match.unit', locale)}</small>
          </dd>
          <dd title={round.owner}>{t('match.poolFrom', locale, { sponsor: shortAddress(round.owner) })}</dd>
        </div>
        <div>
          <dt>{over ? t('match.ended', locale) : t('match.timeLeft', locale)}</dt>
          <dd className="mf-end">{over ? endWords(round, locale) : leftWords(round, locale)}</dd>
          <dd>{over ? t('match.fixed', locale) : t('match.endsAt', locale, { when: endWords(round, locale) })}</dd>
        </div>
      </dl>
      {children}
    </div>
  );
}

/** After the end: how many projects wait for their money, what a person without a wallet does first, and what went back to the sponsor. */
function OverLine({ desk, locale }: { readonly desk: RoundDesk; readonly locale: Locale }) {
  const { round, wallet } = desk;
  if (!isOver(round)) return null;
  const waiting = round.projects.filter((project) => project.supporters > 0 && !project.paid).length;
  const back = leftWhenOver(round);
  return (
    <div className="mf-over">
      {waiting === 0 ? null : (
        <p>
          {waiting === 1 ? t('match.waitingOne', locale) : t('match.waitingMany', locale, { count: countWords(waiting, locale) })}{' '}
          {wallet.kind !== 'connected' ? walletFirst(wallet, t('match.connectToPay', locale), locale) : wallet.testMoney === BigInt(0) ? t('match.needsTestMoney', locale) : t('match.anyoneCanPay', locale)}
        </p>
      )}
      {waiting === 0 && round.projects.some((project) => project.paid) ? <p>{t('match.allPaid', locale)}</p> : null}
      {round.takenBack ? <p>{t('match.wentBack', locale, { amount: exactly(back, locale) })}</p> : null}
    </div>
  );
}
