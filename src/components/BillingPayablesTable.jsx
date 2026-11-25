import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AccountSelect from './AccountSelect';
import SortableTh from './SortableTh';
import TableDownloadButton from './TableDownloadButton';
import api from '../utils/api';
import { formatPlainAmount } from '../utils/currencyFormat';
import { formatAppDate } from '../utils/localeFormat';
import { useClientTableSort } from '../utils/tableSort';
import { usePermissions } from '../hooks/usePermissions';
import { LEDGER_BUCKETS } from '../utils/ledgerBuckets';
import { settleBody, settleDoorFor } from '../utils/payableSettleDoors';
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
 * **The debt is paid from here**, as the owner asked on 2026-11-25: a perechisleniye debt
 * showed a To'lash button on Kreditorlik that did not work, and he moved the act to this page
 * rather than have it repaired there. Kreditorlik now shows these rows with a hint pointing
 * here.
 *
 * ⚠️ **It is still not a tenth door onto the money.** The button posts to the kind's **own**
 * existing endpoint -- `settle_stock_purchase` for a stock layer, `finance/<id>/settle/` for a
 * manual Xarajat -- through `payableSettleDoors`, the one place that knows the mapping. A
 * general "pay this payable" endpoint is what the earlier note refused and this still refuses:
 * each kind unwinds something different, and a shared door is where one of them loses a guard.
 *
 * **A kind with no door gets no button**, only a hint. That is the fault being fixed: a button
 * that looks pressable and does nothing makes the reader conclude the system is broken rather
 * than that the money is paid somewhere else.
 *
 * **Nothing is counted twice.** The debt is one `Payable` row; Kreditorlik and this tab are two
 * views of it, and paying it debits an account once and flips that one row's status, so both
 * pages drop it together. The hint on Kreditorlik is there precisely so nobody goes looking
 * for a second place to pay it.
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

const COLUMNS = 7;

const BillingPayablesTable = () => {
  const { t } = useTranslation(['sales', 'receivables', 'moneyBalance', 'common']);
  const { hasPermission } = usePermissions();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const tableRef = useRef(null);

  // One row's payment form open at a time, so the button on one row can never be pressed with
  // another row's account in the picker -- the same reasoning the receipt form on the other tab
  // uses.
  const [payingFor, setPayingFor] = useState(0);
  const [accounts, setAccounts] = useState({ uzs: '', usd: '' });
  const [busyId, setBusyId] = useState(0);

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

  /**
   * Open the payment form, **pre-filled with the account the debt was recorded against.**
   *
   * The row is on this tab because somebody said they would wire it, so that is the answer in the
   * common case and the picker only needs touching when it changed. Both doors fall back to the
   * stored account when nothing is sent, so the pre-fill is a convenience rather than the
   * mechanism -- see `settleBody`.
   */
  const openPayment = (row) => {
    const legs = payableLegs(row);
    setPayingFor(row.id === payingFor ? 0 : row.id);
    setAccounts({ uzs: legs.uzs > 0 ? (row.payment_account || '') : '', usd: '' });
    setError('');
    setMessage('');
  };

  const pay = async (row) => {
    const door = settleDoorFor(row);
    if (!door) return;
    setBusyId(row.id);
    try {
      const res = await api.post(door.url, settleBody(accounts));
      setPayingFor(0);
      setError('');
      setMessage(res?.data?.message || t('transfers.payablePaid'));
      await load();
    } catch (err) {
      const data = err?.response?.data;
      setMessage('');
      // The server's own words. Every refusal on these doors is a sentence somebody can act on --
      // which account is short and by how much -- so a generic message here would throw away the
      // only useful part of it.
      setError(
        data?.error
          || data?.detail
          || (data && typeof data === 'object'
            ? Object.values(data).flat().filter((v) => typeof v === 'string')[0]
            : '')
          || t('transfers.errPayFailed'),
      );
    } finally {
      setBusyId(0);
    }
  };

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
      {message ? <div className="notification-banner success">{message}</div> : null}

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
                  <th>{t('transfers.colPayableAction')}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => {
                  const legs = payableLegs(row);
                  const door = settleDoorFor(row);
                  // A button nobody may press is worse than none: the server refuses it and the
                  // reader learns nothing. The gate is still the server's.
                  const may = door ? hasPermission(door.permission) : false;
                  const open = payingFor === row.id;
                  const busy = busyId === row.id;
                  return (
                    <React.Fragment key={row.id}>
                    <tr>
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
                      <td>
                        {/* No door, no button — only a hint saying where the money is paid.
                            A pressable-looking button that does nothing is the exact fault this
                            whole change exists to remove. */}
                        {door && may ? (
                          <button
                            type="button"
                            className="btn-edit"
                            disabled={busy}
                            onClick={() => openPayment(row)}
                          >
                            {t('transfers.actPayPayable')}
                          </button>
                        ) : (
                          <span className="transfer-muted">
                            {t('transfers.payableNoDoor')}
                          </span>
                        )}
                      </td>
                    </tr>

                    {open ? (
                      <tr className="transfer-expanded">
                        <td colSpan={COLUMNS}>
                          <div className="transfer-panel">
                            <h3 className="transfer-panel__title">
                              {t('transfers.payPayableTitle')}
                            </h3>
                            <p className="transfer-panel__hint">
                              {t('transfers.payPayableHint')}
                            </p>
                            <div className="transfer-form">
                              {/* One picker per currency this debt is actually in: a purchase
                                  priced wholly in som is never asked which dollar account pays.
                                  Pre-filled with the account the debt was recorded against. */}
                              {legs.uzs > 0 ? (
                                <AccountSelect
                                  id={`billing-pay-uzs-${row.id}`}
                                  currency="UZS"
                                  value={accounts.uzs}
                                  onChange={(v) => setAccounts((p) => ({ ...p, uzs: v }))}
                                />
                              ) : null}
                              {legs.usd > 0 ? (
                                <AccountSelect
                                  id={`billing-pay-usd-${row.id}`}
                                  currency="USD"
                                  value={accounts.usd}
                                  onChange={(v) => setAccounts((p) => ({ ...p, usd: v }))}
                                />
                              ) : null}
                            </div>
                            <div className="transfer-panel__actions">
                              <button
                                type="button"
                                className="btn-primary"
                                disabled={busy}
                                onClick={() => pay(row)}
                              >
                                {t('transfers.actPayConfirm')}
                              </button>
                              <button
                                type="button"
                                className="btn-edit"
                                disabled={busy}
                                onClick={() => setPayingFor(0)}
                              >
                                {t('actions.cancel', { ns: 'common' })}
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                    </React.Fragment>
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
