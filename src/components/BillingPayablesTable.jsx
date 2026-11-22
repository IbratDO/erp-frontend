import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import SortableTh from './SortableTh';
import TableDownloadButton from './TableDownloadButton';
import api from '../utils/api';
import { formatPlainAmount } from '../utils/currencyFormat';
import { formatAppDate } from '../utils/localeFormat';
import { useClientTableSort } from '../utils/tableSort';
import { LEDGER_BUCKETS } from '../utils/ledgerBuckets';
import {
  PAYABLE_KIND_LABEL_KEYS,
  payableKindCode,
  payableLegs,
  payableReference,
} from '../utils/payableKinds';

/**
 * To'lanadigan to'lovlar — debts the shop has said it will settle by bank transfer.
 *
 * The other half of Billing. The tab beside it lists wires the shop is **waiting for**; this one
 * lists wires it has to **send**. Both are the bank's side of the books, which is why the owner
 * asked for them on one page rather than two.
 *
 * **It is a view, not a second place debts live.** Every row here is an ordinary `Payable` and is
 * also on Kreditorlik; what puts it on this tab is that somebody named a bank account when the
 * debt was opened — `payment_account`, asked for by `settled_by=transfer`. So:
 *
 * * **a debt with no account named is not here**, because nobody said it would be wired. That is
 *   most debts, and an empty tab means nobody has chosen yet rather than that nothing is owed;
 * * **the server decides what counts as a bank account.** This component never names a bucket.
 *   `uzs_transfer` is the only one today and a `usd_transfer` would join it without this file
 *   changing — the rule `MoneyBalance.js` is under, where a page holding its own bucket list
 *   loses whichever bucket it had not heard of.
 *
 * **Nothing is paid from here.** Each kind of debt unwinds something different — a stock layer, a
 * supplier order, a courier's change — so each has its own settlement door, on the page that owns
 * the thing. Putting a Pay button here would be a tenth door onto money that already has nine,
 * which is the arrangement where one of them forgets a guard. The Turi column names the kind so
 * the person reading it knows which page to go to.
 */

/** How each column sorts. Module-level, so the sort hook's memo keeps a stable reference. */
const SORT_ACCESSORS = {
  id: (row) => Number(row.id) || 0,
  kind: (row) => payableKindCode(row),
  // Sorted on the som leg, because a bank debt is a som debt: `uzs_transfer` is the only bank
  // bucket, so a row on this tab owes som even when it also owes dollars from a drawer.
  amount: (row) => payableLegs(row).uzs,
  created_at: (row) => row.created_at || '',
};

const COLUMNS = 6;

const BillingPayablesTable = () => {
  const { t } = useTranslation(['sales', 'receivables', 'moneyBalance', 'common']);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const tableRef = useRef(null);

  const sort = useClientTableSort(SORT_ACCESSORS, { col: 'created_at', dir: 'desc' });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // `status=pending` as well as the account filter: a debt that has been paid is not a
      // to'lov anybody still has to make, and the server's own default is pending anyway. Sent
      // explicitly so the list does not change meaning if that default ever does.
      const { data } = await api.get('/payables/', {
        params: { settled_by: 'transfer', status: 'pending' },
      });
      setRows(Array.isArray(data) ? data : (data?.results || []));
      setError('');
    } catch (err) {
      setError(err?.response?.data?.error || t('transfers.errLoadPayables'));
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { load(); }, [load]);

  const visible = sort.sortRows(rows);

  /**
   * The two currency totals.
   *
   * **Summed per currency and never added together.** There is no rate on this screen and
   * inventing one would print a figure nobody owes; the same reason Kreditorlik carries a USD
   * total and a UZS total side by side rather than one number.
   */
  const totals = useMemo(() => rows.reduce((acc, row) => {
    const legs = payableLegs(row);
    return { uzs: acc.uzs + legs.uzs, usd: acc.usd + legs.usd };
  }, { uzs: 0, usd: 0 }), [rows]);

  /**
   * The account's own words, from `LEDGER_BUCKETS` in the `moneyBalance` namespace.
   *
   * **The same string every Hisob picker shows**, rather than a label written for this column:
   * the field was worded three different ways across the app until slice 12, and a fourth copy
   * here is how that starts again. An unrecognised bucket falls back to its own code, which is
   * ugly on purpose -- it names what is wrong instead of printing a dash that reads as "no
   * account".
   */
  const accountLabel = (account) => {
    if (!account) return '—';
    const bucket = LEDGER_BUCKETS.find((b) => b.value === account);
    return bucket ? t(bucket.labelKey, { ns: 'moneyBalance' }) : account;
  };

  const kindOf = (row) => {
    const key = PAYABLE_KIND_LABEL_KEYS[payableKindCode(row)];
    return key ? t(key, { ns: 'receivables' }) : '—';
  };

  return (
    <>
      <p className="page-intro">{t('transfers.payablesIntro')}</p>

      {error ? <div className="notification-banner error">{error}</div> : null}

      <div className="table-card">
        <div className="table-card__toolbar table-card__toolbar--with-title">
          <h2>
            {t('transfers.payablesTableTitle')}
            {loading ? null : (
              <span className="transfer-count">
                {t('transfers.rowCount', { count: rows.length })}
              </span>
            )}
          </h2>
          <TableDownloadButton
            tableRef={tableRef}
            filename="tolanadigan-bank-otkazmalari"
            rowCount={visible.length}
          />
        </div>

        {loading ? (
          <div className="loading-screen">{t('actions.loadingPage', { ns: 'common' })}</div>
        ) : rows.length === 0 ? (
          /* Deliberately not "nothing is owed": every debt with no account named is absent from
             this tab, so an empty table means nobody has said they would wire anything. */
          <p className="form-hint">{t('transfers.payablesEmpty')}</p>
        ) : (
          <div className="data-table-scroll">
            <table className="data-table" ref={tableRef}>
              <thead>
                <tr>
                  <SortableTh columnId="id" sortCol={sort.sortCol} sortDir={sort.sortDir} onSort={sort.onHeaderClick}>{t('transfers.colPayableId')}</SortableTh>
                  <SortableTh columnId="kind" sortCol={sort.sortCol} sortDir={sort.sortDir} onSort={sort.onHeaderClick}>
                    {t('transfers.colPayableKind')}
                  </SortableTh>
                  <th>{t('transfers.colPayableFor')}</th>
                  <SortableTh columnId="amount" sortCol={sort.sortCol} sortDir={sort.sortDir} onSort={sort.onHeaderClick} className="transfer-num">
                    {t('transfers.colPayableAmount')}
                  </SortableTh>
                  <th>{t('transfers.colPayableAccount')}</th>
                  <SortableTh columnId="created_at" sortCol={sort.sortCol} sortDir={sort.sortDir} onSort={sort.onHeaderClick}>
                    {t('transfers.colPayableOpened')}
                  </SortableTh>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => {
                  const legs = payableLegs(row);
                  return (
                    <tr key={row.id}>
                      <td>#{row.id}</td>
                      <td>{kindOf(row)}</td>
                      <td>{payableReference(row, (k, v) => t(k, { ...v, ns: 'receivables' }))}</td>
                      <td className="transfer-num">
                        {/* Both legs when a debt spans both currencies, which a hand-added stock
                            line can. One of them is the wire; the other leaves a drawer. */}
                        {legs.uzs > 0 ? (
                          <div>{formatPlainAmount(legs.uzs, 0)} UZS</div>
                        ) : null}
                        {legs.usd > 0 ? (
                          <div>${formatPlainAmount(legs.usd)}</div>
                        ) : null}
                        {legs.uzs <= 0 && legs.usd <= 0 ? '—' : null}
                      </td>
                      <td>
                        {/* The bucket's own words, from the shared account labels, so this column
                            and every Hisob picker in the app read the same. */}
                        {accountLabel(row.payment_account)}
                      </td>
                      <td>{row.created_at ? formatAppDate(row.created_at) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={3}>{t('transfers.payablesTotal')}</th>
                  <th className="transfer-num">
                    {totals.uzs > 0 ? (
                      <div>{formatPlainAmount(totals.uzs, 0)} UZS</div>
                    ) : null}
                    {totals.usd > 0 ? <div>${formatPlainAmount(totals.usd)}</div> : null}
                    {totals.uzs <= 0 && totals.usd <= 0 ? '—' : null}
                  </th>
                  <th colSpan={COLUMNS - 4} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </>
  );
};

export default BillingPayablesTable;
