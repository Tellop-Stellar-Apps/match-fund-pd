'use client';

/** Under the example until the contract is published: what to do next, and the wallet whose address the sponsor's value needs. */

import { useState } from 'react';

import { TEST_MONEY_CONTRACT } from '../lib/stellar/deployment.ts';
import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';

import { PublishGuide } from './publish-guide.tsx';
import { WalletCard } from './wallet-card.tsx';
import type { WalletSeen } from './wallet-seen.ts';

export function BeforePublishing({ locale }: { readonly locale: Locale }) {
  const [wallet, setWallet] = useState<WalletSeen>({ kind: 'checking' });
  return (
    <div className="mf-next">
      <PublishGuide
        locale={locale}
        values={[
          { input: 'owner', words: t('match.guideOwner', locale), copy: 'own-wallet' },
          { input: 'money_contract', words: t('match.guideMoney', locale), copy: { address: TEST_MONEY_CONTRACT } },
          { input: 'days_open', words: t('match.guideDays', locale) },
        ]}
        wallet={wallet}
      />
      <WalletCard locale={locale} onWallet={setWallet} />
    </div>
  );
}
