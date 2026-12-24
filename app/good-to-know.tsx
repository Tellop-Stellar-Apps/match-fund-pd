/** What the round can and cannot do, said plainly, on the page before and after publishing. */

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';

export function GoodToKnow({ locale }: { readonly locale: Locale }) {
  return (
    <section className="mf-know">
      <h2>{t('match.knowTitle', locale)}</h2>
      <ul>
        <li>
          <h3>{t('match.knowWalletsTitle', locale)}</h3>
          <p>{t('match.knowWallets', locale)}</p>
        </li>
        <li>
          <h3>{t('match.knowMovesTitle', locale)}</h3>
          <p>{t('match.knowMoves', locale)}</p>
        </li>
        <li>
          <h3>{t('match.knowPayTitle', locale)}</h3>
          <p>{t('match.knowPay', locale)}</p>
        </li>
        <li>
          <h3>{t('match.knowTurnsTitle', locale)}</h3>
          <p>{t('match.knowTurns', locale)}</p>
        </li>
      </ul>
      <p className="mf-small">{t('match.knowTest', locale)}</p>
    </section>
  );
}
