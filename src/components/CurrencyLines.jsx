import React from 'react';
import { formatDisplayAmount } from '../utils/currencyFormat';

/**
 * A money figure that may be in more than one currency: one labelled line per currency.
 *
 * ⚠️ **This exists because the alternative was a number that was not a quantity of anything.**
 * The Xodimlar page used to print a salesman's sales total as a single figure, because the server
 * had added so'm to dollars before sending it. Measured on the dev copy on 2026-11-26, one
 * salesman's "Jami summa" read **60,205,508** -- 60,199,060 so'm plus $6,448 -- and three of the
 * five salesmen had both currencies.
 *
 * The page printed it through `formatPlainAmount`, which drops the currency symbol on purpose
 * "for mixed-currency rollups where a single symbol would be wrong", under a tooltip saying the
 * currencies might be mixed. Both were accurate. **That is what made it survive: the workaround
 * had been written down as a feature**, so the one thing on screen that could have raised the
 * alarm read as an explanation instead.
 *
 * ⚠️ **Nothing here converts.** One figure at today's rate would read more cleanly and would
 * freeze a rate onto a report -- last month's total would move every time somebody opened it,
 * with no row recording which rate had been used. Two figures is the owner's decision and the
 * same refusal the rest of this project makes.
 *
 * A currency absent from `amounts` draws **no line**, rather than a line reading "0 UZS": a shop
 * that has never taken a som should not be told how many som it has not taken. An empty object
 * draws a single dash, because a blank cell reads as a page that failed to load.
 */
export default function CurrencyLines({ amounts, color, emptyLabel = '—' }) {
  const entries = Object.entries(amounts || {});

  if (entries.length === 0) {
    return <div className="metric-value" style={{ color: '#94a3b8' }}>{emptyLabel}</div>;
  }

  return (
    <div
      className="metric-value"
      style={{ color, display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'flex-start' }}
    >
      {entries.map(([currency, amount]) => (
        <span key={currency} style={{ whiteSpace: 'nowrap' }}>
          {formatDisplayAmount(amount, currency)}
        </span>
      ))}
    </div>
  );
}
