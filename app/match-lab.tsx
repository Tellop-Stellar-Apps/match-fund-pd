'use client';

/**
 * The idea in one move: two projects were given the same money, and a slider
 * says how many people gave it. The pool goes where the pairs are. The numbers
 * are made up, the sums are the contract's own (`lib/match-fund/sums.ts`), and
 * nothing here asks the network or needs a wallet.
 */

import { useId, useState } from 'react';
import type { ReactNode } from 'react';

import { Slider } from '@/components/ui/slider';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { matchesOf, sumsOf } from '../lib/match-fund/sums.ts';
import { STROOPS_PER_UNIT } from '../lib/stellar/network.ts';

import { Flower, Roots } from './bed-picture.tsx';
import { countWords, exactly, pairWords, roughly, shareOf } from './match-words.ts';

const ONE = BigInt(1);
const POOL = BigInt(100) * STROOPS_PER_UNIT;
/** What each of the two projects was given, whoever gave it. */
const GIVEN = BigInt(12) * STROOPS_PER_UNIT;
export const PEOPLE_MOST = 12;

/** `GIVEN` shared by so many people as evenly as whole units allow: the first ones give the one unit that is over. */
export function sharedBy(people: number): bigint[] {
  const all = BigInt(people);
  const over = Number(GIVEN % all);
  return Array.from({ length: people }, (_, at) => GIVEN / all + (at < over ? ONE : BigInt(0)));
}

export function MatchLab({ locale, children }: { readonly locale: Locale; readonly children: ReactNode }) {
  const [garden, setGarden] = useState(PEOPLE_MOST);
  const [library, setLibrary] = useState(2);
  const [gardenMatch, libraryMatch] = matchesOf(POOL, [sumsOf(sharedBy(garden)), sumsOf(sharedBy(library))]);
  return (
    <div className="mf-lab">
      <div className="mf-lab-intro">{children}</div>
      <LabBed area="one" locale={locale} match={gardenMatch} name={t('match.labGarden', locale)} onPeople={setGarden} people={garden} />
      <LabBed area="two" locale={locale} match={libraryMatch} name={t('match.labLibrary', locale)} onPeople={setLibrary} people={library} />
      <div className="mf-lab-why">
        <p className="mf-rule">{t('match.rule', locale)}</p>
        <p aria-live="polite" className="mf-say">
          {labWords(garden, library, locale)}
        </p>
        <p className="mf-worth">{t('match.pairWorth', locale)}</p>
      </div>
    </div>
  );
}

/** What the two beds show now, in one sentence. */
export function labWords(garden: number, library: number, locale: Locale): string {
  if (garden === 1 && library === 1) return t('match.labNobody', locale);
  if (garden === library) return t('match.labSame', locale);
  const name = garden > library ? t('match.labGarden', locale) : t('match.labLibrary', locale);
  const fewer = garden > library ? t('match.labLibrary', locale) : t('match.labGarden', locale);
  const [most, least] = [Math.max(garden, library), Math.min(garden, library)];
  if (least === 1) return t('match.labAlone', locale, { name: fewer });
  // With the same money shared evenly, the matches stand as the people less one.
  const times = (BigInt(most - 1) * STROOPS_PER_UNIT) / BigInt(least - 1);
  return t('match.labMore', locale, { name, times: roughly(times, locale) });
}

function LabBed(props: {
  readonly area: 'one' | 'two';
  readonly name: string;
  readonly people: number;
  readonly match: bigint;
  readonly locale: Locale;
  readonly onPeople: (people: number) => void;
}) {
  const { area, people, match, locale } = props;
  const id = useId();
  const each = GIVEN / BigInt(people);
  const even = GIVEN % BigInt(people) === BigInt(0);
  const root = Math.sqrt(12 / people);
  const gave = even
    ? t('match.labManyGave', locale, { people: countWords(people, locale), amount: exactly(each, locale) })
    : t('match.labManyGaveAbout', locale, { people: countWords(people, locale), amount: roughly(each, locale) });
  return (
    <section className="mf-lab-bed" data-area={area}>
      <div className="mf-sky">
        <h3 id={`${id}-name`}>{props.name}</h3>
        <p className="mf-match">
          <strong>{roughly(match, locale)}</strong> {t('match.fromPool', locale)}
        </p>
        <div className="mf-stand">
          <p className="mf-top-words">{t('match.labTop', locale)}</p>
          <Flower share={shareOf(match, POOL)} sprout top />
        </div>
      </div>
      <div className="mf-soil">
        <Roots people={Array.from({ length: people }, () => ({ root }))} />
        <p className="mf-gave">
          <strong>{people === 1 ? t('match.labOneGave', locale, { amount: exactly(GIVEN, locale) }) : gave}</strong>
          <span>{pairWords(people, locale)}</span>
        </p>
        <div className="mf-slide">
          <span id={`${id}-people`}>{t('match.labSlider', locale)}</span>
          <Slider
            aria-labelledby={`${id}-name ${id}-people`}
            className="mf-slider"
            defaultValue={undefined}
            max={PEOPLE_MOST}
            min={1}
            onValueChange={(value: number | readonly number[]) => props.onPeople(typeof value === 'number' ? value : value[0])}
            step={1}
            value={[people]}
          />
        </div>
      </div>
    </section>
  );
}
