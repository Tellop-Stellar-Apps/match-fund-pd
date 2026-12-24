/**
 * The first page of Match Fund. The round lives in the `matching` contract; its
 * address comes from the record that Tellop writes when the person publishes
 * it, read here on every request. This server code asks no network: every
 * question to Stellar goes out from the browser.
 *
 * Before publishing, the example is the page. Afterwards the round comes first
 * and the example stays below it.
 */

import { Badge } from '@/components/ui/badge';

import { getLocale, t } from '../lib/i18n/index.js';
import { loadContractRecord } from '../lib/stellar/server.ts';

import { BeforePublishing } from './before-publishing.tsx';
import { GoodToKnow } from './good-to-know.tsx';
import { MatchLab } from './match-lab.tsx';
import { RoundArea } from './round-area.tsx';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const locale = getLocale();
  const record = await loadContractRecord('matching');
  const title = (
    <header className="mf-title">
      <h1>{t('app.title', locale)}</h1>
      <p>{t('app.tagline', locale)}</p>
      <Badge variant="outline">{t('stellar.testNetwork', locale)}</Badge>
    </header>
  );
  const example = (
    <div className="mf-lab-head">
      <Badge className="mf-example">{t('match.example', locale)}</Badge>
      <h2>{t('match.labTitle', locale)}</h2>
      <p>{t('match.labIntro', locale)}</p>
    </div>
  );

  return (
    <main className="mf-page" data-tellop-app-marker="ok">
      {record.published ? (
        <>
          {title}
          {/* A contract published again has a new address: the working part starts afresh for it. */}
          <RoundArea contractId={record.contractId} key={record.contractId} locale={locale} />
          <MatchLab locale={locale}>{example}</MatchLab>
        </>
      ) : (
        <>
          <MatchLab locale={locale}>
            {title}
            {example}
          </MatchLab>
          <BeforePublishing locale={locale} />
        </>
      )}
      <GoodToKnow locale={locale} />
    </main>
  );
}
