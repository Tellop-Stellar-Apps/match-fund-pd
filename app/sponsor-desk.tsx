'use client';

/** The sponsor's own steps, shown only to the wallet that sponsors the round: fill the pool, add projects, and take back what no project earned. */

import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { Input } from '@/components/ui/input';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { AMOUNT_LEAST, NAME_BYTES_MOST, POOL_MOST, PROJECTS_MOST, addProject, addToPool, isOver, leftWhenOver, nameBytes, takeBack, toTakeBack } from '../lib/stellar/matching.ts';
import type { Round } from '../lib/stellar/matching.ts';
import { isAccountAddress, isContractAddress } from '../lib/stellar/network.ts';

import { amountProblemWords, readAmount } from './amount-text.ts';
import { countWords, exactly, refusalWords } from './match-words.ts';
import type { RoundDesk } from './round-area.tsx';
import { problemWords } from './stellar-problems.ts';
import { useChange } from './use-change.ts';
import { OutcomeLine, WaitButton } from './wallet-card.tsx';

type Part = { readonly desk: RoundDesk; readonly wallet: string; readonly locale: Locale };

export function SponsorDesk({ desk, wallet, locale }: Part) {
  const over = isOver(desk.round);
  return (
    <section className="mf-sponsor">
      <h2>{t('match.sponsorTitle', locale)}</h2>
      {over ? null : <p>{t('match.sponsorIntro', locale)}</p>}
      {over ? (
        <TakeBack desk={desk} locale={locale} wallet={wallet} />
      ) : (
        <>
          <PoolForm desk={desk} locale={locale} wallet={wallet} />
          <ProjectForm desk={desk} locale={locale} wallet={wallet} />
        </>
      )}
    </section>
  );
}

function PoolForm({ desk, wallet, locale }: Part) {
  const change = useChange(desk, (end) => refusalWords(end, locale));
  const [typed, setTyped] = useState('');
  const field = useId();
  const answer = readAmount(typed, locale);
  const amount = answer.ok ? answer.stroops : null;
  const held = desk.wallet.kind === 'connected' && typeof desk.wallet.testMoney === 'bigint' ? desk.wallet.testMoney : null;
  let wrong: string | null = null;
  if (!answer.ok) wrong = answer.problem === 'empty' ? null : amountProblemWords(answer.problem, locale);
  else if (answer.stroops < AMOUNT_LEAST) wrong = t('match.refused.tooSmall', locale);
  else if (desk.round.pool + answer.stroops > POOL_MOST) wrong = t('match.refused.tooMuchInPool', locale);
  else if (held !== null && answer.stroops + AMOUNT_LEAST > held) wrong = t('match.refused.notEnough', locale);

  const write = (next: string) => {
    change.clear();
    setTyped(next);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (amount === null) return;
    const done = t('match.poolAdded', locale, { amount: exactly(amount, locale) });
    void change.start((onStage) => addToPool(desk.contractId, wallet, amount, onStage), done, () => setTyped(''));
  };
  return (
    <form className="mf-form" onSubmit={submit}>
      <label htmlFor={field}>{t('match.poolAmount', locale)}</label>
      <div className="mf-amount">
        <Input aria-describedby={`${field}-hint`} aria-invalid={wrong !== null} autoComplete="off" id={field} inputMode="decimal" onChange={(event) => write(event.target.value)} value={typed} />
        <span>{t('match.unit', locale)}</span>
      </div>
      <p className="mf-small" id={`${field}-hint`}>
        {wrong ?? t('match.poolHint', locale)}
      </p>
      <WaitButton busy={desk.busy || amount === null || wrong !== null} locale={locale} type="submit" wait={change.wait}>
        {t('match.poolAction', locale)}
      </WaitButton>
      <OutcomeLine locale={locale} outcome={change.outcome} />
    </form>
  );
}

/** Why a written address cannot be a project's receiver, or `null` when it can. */
export function receiverProblem(receiver: string, round: Round, contractId: string, locale: Locale): string | null {
  if (!isAccountAddress(receiver) && !isContractAddress(receiver)) return problemWords('invalid-address', locale);
  if ([round.owner, round.moneyContract, contractId].includes(receiver)) return t('match.refused.receiver', locale);
  return round.projects.some((project) => project.receiver === receiver) ? t('match.refused.receiverTwice', locale) : null;
}

function ProjectForm({ desk, wallet, locale }: Part) {
  const change = useChange(desk, (end) => refusalWords(end, locale));
  const [name, setName] = useState('');
  const [receiver, setReceiver] = useState('');
  const field = useId();
  if (desk.round.projects.length >= PROJECTS_MOST) {
    return (
      <div className="mf-form">
        <p>{t('match.refused.tooManyProjects', locale)}</p>
        <OutcomeLine locale={locale} outcome={change.outcome} />
      </div>
    );
  }

  const [written, address] = [name.trim(), receiver.trim()];
  const tooLong = nameBytes(written) > NAME_BYTES_MOST;
  const wrong = address === '' ? null : receiverProblem(address, desk.round, desk.contractId, locale);
  const write = (next: { readonly name?: string; readonly receiver?: string }) => {
    change.clear();
    setName(next.name ?? name);
    setReceiver(next.receiver ?? receiver);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void change.start((onStage) => addProject(desk.contractId, wallet, written, address, onStage), t('match.projectAdded', locale, { name: written }), () => {
      setName('');
      setReceiver('');
    });
  };
  return (
    <form className="mf-form" onSubmit={submit}>
      <label htmlFor={`${field}-name`}>{t('match.projectName', locale)}</label>
      <Input aria-describedby={`${field}-name-hint`} aria-invalid={tooLong} autoComplete="off" id={`${field}-name`} onChange={(event) => write({ name: event.target.value })} value={name} />
      <p className="mf-small" id={`${field}-name-hint`}>
        {tooLong ? t('match.refused.name', locale) : t('match.projectNameHint', locale, { count: countWords(PROJECTS_MOST - desk.round.projects.length, locale) })}
      </p>
      <label htmlFor={`${field}-to`}>{t('match.projectReceiver', locale)}</label>
      <Input aria-describedby={`${field}-to-hint`} aria-invalid={wrong !== null} autoComplete="off" id={`${field}-to`} onChange={(event) => write({ receiver: event.target.value })} spellCheck={false} value={receiver} />
      <p className="mf-small" id={`${field}-to-hint`}>
        {wrong ?? t('match.projectReceiverHint', locale)}
      </p>
      <WaitButton busy={desk.busy || written === '' || tooLong || address === '' || wrong !== null} locale={locale} type="submit" wait={change.wait}>
        {t('match.projectAction', locale)}
      </WaitButton>
      <OutcomeLine locale={locale} outcome={change.outcome} />
    </form>
  );
}

function TakeBack({ desk, wallet, locale }: Part) {
  const change = useChange(desk, (end) => refusalWords(end, locale));
  const { round } = desk;
  const left = toTakeBack(round);
  const earned = round.projects.some((project) => project.match > BigInt(0));
  const amount = exactly(left, locale);
  return (
    <div className="mf-form">
      {left > BigInt(0) ? (
        <>
          <p>{t('match.sponsorOver', locale)}</p>
          <p>{earned ? t('match.leftRounding', locale, { amount }) : t('match.leftWhole', locale, { amount })}</p>
          <WaitButton
            busy={desk.busy}
            locale={locale}
            onClick={() => void change.start((onStage) => takeBack(desk.contractId, wallet, onStage), t('match.tookBack', locale, { amount }))}
            wait={change.wait}
          >
            {t('match.takeBack', locale)}
          </WaitButton>
        </>
      ) : round.takenBack ? (
        // Right after the press the line below says the same.
        change.outcome === null ? <p>{t('match.tookBack', locale, { amount: exactly(leftWhenOver(round), locale) })}</p> : null
      ) : (
        <p>{t('match.nothingLeft', locale)}</p>
      )}
      <OutcomeLine locale={locale} outcome={change.outcome} />
    </div>
  );
}
