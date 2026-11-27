import React, { useState, useEffect, useMemo } from 'react';
import api from '../utils/api';
import Modal from '../components/Modal';
import apiGetAll from '../utils/fetchAllPages';
import { useAuth } from '../contexts/AuthContext';
import SortableTh from '../components/SortableTh';
import { useClientTableSort } from '../utils/tableSort';
import CurrencyConversionForm from '../components/CurrencyConversionForm';
import AccountTransferForm from '../components/AccountTransferForm';
import useAppTranslation from '../hooks/useAppTranslation';
import PageTitle from '../components/PageTitle';
import { formatAppDateTime } from '../utils/localeFormat';
import './TablePage.css';
import AmountInput from '../components/AmountInput';
import FilterPanel from '../components/FilterPanel';
import BusyForm, { SubmitButton } from '../components/BusyForm';
import { LEDGER_BUCKETS, CURRENCY_COLS, isUzsBucket } from '../utils/ledgerBuckets';
import { appZoneMonth, appZoneYear } from '../utils/appTimeZone';

// The bucket list and the per-currency roll-up live in `utils/ledgerBuckets.js` so they can be
// tested without rendering this page -- the Jami totals are computed from them, and a bucket left
// out of a total is wrong rather than merely missing. See that module's header.
//
// Which buckets a shop actually *sees* is still decided here at render time, from the balances it
// holds: see `availableBuckets` below.

function signedForCurrencyColumn(t, col) {
  const bt = t.balance_detail?.balance_type;
  if (!bt || !col.matchBalanceType(bt)) return null;
  const raw = parseFloat(t.amount) || 0;
  if (raw === 0) return 0;
  return t.operation === 'add' ? raw : -raw;
}

function CurrencyAmountCell({ transaction, col }) {
  const v = signedForCurrencyColumn(transaction, col);
  if (v === null) {
    return <span style={{ color: '#ced4da' }}>—</span>;
  }
  if (v === 0) {
    return <span style={{ color: '#adb5bd' }}>0</span>;
  }
  const color = v > 0 ? '#28a745' : '#dc3545';
  if (col.isUzs) {
    return (
      <span style={{ color, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
        {v > 0 ? '+' : '−'}
        {Math.abs(v).toLocaleString()}
      </span>
    );
  }
  return (
    <span style={{ color, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
      {v > 0 ? '+$' : v < 0 ? '−$' : '$'}
      {Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
    </span>
  );
}

function CurrencyTotalCell({ value, col }) {
  if (value === 0) {
    return <span style={{ color: '#adb5bd' }}>0</span>;
  }
  const color = value > 0 ? '#1e5f2a' : '#a71d2a';
  if (col.isUzs) {
    return (
      <span style={{ color, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
        {value > 0 ? '+' : '−'}
        {Math.abs(value).toLocaleString()}
      </span>
    );
  }
  return (
    <span style={{ color, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
      {value > 0 ? '+$' : '−$'}
      {Math.abs(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
    </span>
  );
}

const MONEY_BALANCE_TX_SORT_ACCESSORS = (() => {
  const o = {
    timestamp: (t) => new Date(t.timestamp).getTime() || 0,
    transaction_type: (t) => String(t.transaction_type ?? '').toLowerCase(),
    bucket: (t) => String(t.balance_detail?.balance_type ?? '').toLowerCase(),
    operation: (t) => String(t.operation ?? '').toLowerCase(),
    related_sale: (t) => Number(t.related_sale) || 0,
    related_order: (t) => Number(t.related_order) || 0,
    created_by: (t) => String(t.created_by_detail?.username ?? '').toLowerCase(),
    notes: (t) => String(t.notes ?? '').toLowerCase(),
  };
  for (const col of CURRENCY_COLS) {
    o[`amt_${col.key}`] = (t) => {
      const v = signedForCurrencyColumn(t, col);
      return v === null ? -Number.MAX_VALUE : v;
    };
  }
  return o;
})();

/** Build API date_from / date_to from year / month / day filters. */
function buildTransactionDateRange({ year, month, day }) {
  if (!year && !month && !day) return null;

  const yNum = year ? parseInt(year, 10) : appZoneYear();
  const y = String(yNum);

  if (day) {
    const mNum = month ? parseInt(month, 10) : appZoneMonth();
    const mm = String(mNum).padStart(2, '0');
    const lastDay = new Date(yNum, mNum, 0).getDate();
    const d = Math.min(parseInt(day, 10) || 1, lastDay);
    const dd = String(d).padStart(2, '0');
    const date = `${y}-${mm}-${dd}`;
    return { dateFrom: date, dateTo: date };
  }

  if (year && month) {
    const mNum = parseInt(month, 10);
    const mm = String(mNum).padStart(2, '0');
    const lastDay = new Date(yNum, mNum, 0).getDate();
    return {
      dateFrom: `${y}-${mm}-01`,
      dateTo: `${y}-${mm}-${String(lastDay).padStart(2, '0')}`,
    };
  }

  if (year) {
    return { dateFrom: `${y}-01-01`, dateTo: `${y}-12-31` };
  }

  if (month) {
    const mNum = parseInt(month, 10);
    const mm = String(mNum).padStart(2, '0');
    const lastDay = new Date(yNum, mNum, 0).getDate();
    return {
      dateFrom: `${y}-${mm}-01`,
      dateTo: `${y}-${mm}-${String(lastDay).padStart(2, '0')}`,
    };
  }

  return null;
}

const MoneyBalance = () => {
  const { t, tTxType, tOp, monthOptions } = useAppTranslation(['moneyBalance', 'common', 'status']);
  const { hasPermission } = useAuth();
  const canAdjustBalance = hasPermission('cash.adjust');
  const canConvertCurrency =
    hasPermission('cash.convert') || hasPermission('cash.adjust');
  // Its own code, not folded into `cash.convert`: moving money between pockets and changing its
  // currency are different acts, and the owner can grant them separately. See `rbac.py`.
  const canTransferAccounts = hasPermission('cash.transfer');
  const [balances, setBalances] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAdjustForm, setShowAdjustForm] = useState(false);
  const [showConversionForm, setShowConversionForm] = useState(false);
  const [showTransferForm, setShowTransferForm] = useState(false);
  // Closed by default, deliberately. The two Jami cards are what most people come to this page
  // for; the per-account split matters only to whoever is reconciling the bank, so it costs a
  // click to those who want it and nothing at all to everyone else.
  const [showAccountDetail, setShowAccountDetail] = useState(false);
  const [adjustFormData, setAdjustFormData] = useState({
    balance_type: 'usd_cash',
    amount: '',
    operation: 'add',
    notes: '',
  });
  // Which currency the adjustment box holds, for its tint. Every `uzs_*` bucket holds som and
  // every `usd_*` one holds dollars -- the naming rule the whole of `payment_routing` is built
  // on -- so the prefix answers it without a lookup, and anything unrecognised leaves the field
  // untinted rather than guessing.
  const adjustBucket = String(adjustFormData.balance_type || '');
  const adjustCurrency = adjustBucket.startsWith('usd')
    ? 'USD'
    : (adjustBucket.startsWith('uzs') ? 'UZS' : '');

  const [filter, setFilter] = useState({
    balance_type: '',
    transaction_type: '',
    // Kirim / Chiqim — the Amal column. Sent to the server rather than filtered here, so the
    // page's own 500-row window is 500 rows *of what was asked for*: filtering after the fetch
    // would show a short page and read as "there are only these few".
    operation: '',
    currency: '',
    year: '',
    month: '',
    day: '',
  });

  useEffect(() => {
    fetchBalances();
    fetchTransactions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);

  const fetchBalances = async () => {
    try {
      const response = await apiGetAll('/cash-balance/');
      const balancesList = response.data.results || response.data;

      /** Option A: new money uses *_cash buckets; card rows are legacy-only — do not auto-create all four. */
      const balanceTypes = ['usd_cash', 'uzs_cash'];
      const existingTypes = balancesList.map((b) => b.balance_type);

      for (const type of balanceTypes) {
        if (!existingTypes.includes(type)) {
          try {
            await api.post('/cash-balance/', {
              balance_type: type,
              balance: 0,
            });
          } catch (error) {
            console.error(`Error creating balance ${type}:`, error);
          }
        }
      }

      const updatedResponse = await apiGetAll('/cash-balance/');
      setBalances(updatedResponse.data.results || updatedResponse.data);
    } catch (error) {
      console.error('Error fetching balances:', error);
    } finally {
      setLoading(false);
    }
  };

  /**
   * The buckets worth offering: those this shop actually holds a balance row for.
   *
   * **Read from `balances`, never from `transactions`.** `balance_type` is a *server-side* filter
   * -- `fetchTransactions` puts it in the query string -- so the rows on screen are already
   * narrowed to the chosen bucket. Building the options from them would leave the dropdown with
   * exactly one entry the moment you picked anything, and no way back. `balances` comes from
   * `/cash-balance/` unfiltered, so it says what exists rather than what is currently shown.
   *
   * A balance row is the right test because `BalanceTransaction` points at one: a bucket with
   * movements always has a row, and `fetchBalances` creates the two cash rows unconditionally, so
   * those two never disappear even on a shop with no history yet.
   *
   * The current selection is kept in the list even if its row has gone, so an active filter never
   * turns into a blank select that cannot be read or cleared.
   */
  const availableBuckets = useMemo(() => {
    const present = new Set(balances.map((b) => b.balance_type));
    if (filter.balance_type) present.add(filter.balance_type);
    return LEDGER_BUCKETS.filter((b) => present.has(b.value));
  }, [balances, filter.balance_type]);

  /**
   * One entry per account that actually holds a row, for the detail panel.
   *
   * **Not `availableBuckets`**, which is for the filter dropdown and therefore also includes
   * whatever is currently selected even when it has no rows. A breakdown that invented a zero row
   * because somebody had filtered on it would not add up to the Jami figures above it.
   *
   * Ordered by `LEDGER_BUCKETS` rather than by the API's order, so the cards do not reshuffle
   * between loads.
   */
  const accountDetail = useMemo(() => {
    const byType = new Map(balances.map((b) => [b.balance_type, b]));
    return LEDGER_BUCKETS
      .filter((b) => byType.has(b.value))
      .map((b) => ({
        value: b.value,
        labelKey: b.labelKey,
        isUzs: isUzsBucket(b.value),
        amount: parseFloat(byType.get(b.value).balance) || 0,
      }));
  }, [balances]);

  const transactionAmountTotals = useMemo(() => {
    const out = Object.fromEntries(CURRENCY_COLS.map((c) => [c.key, 0]));
    for (const t of transactions) {
      const bt = t.balance_detail?.balance_type;
      for (const col of CURRENCY_COLS) {
        if (!col.matchBalanceType(bt)) continue;
        const amt = parseFloat(t.amount) || 0;
        const signed = t.operation === 'add' ? amt : -amt;
        out[col.key] += signed;
      }
    }
    return out;
  }, [transactions]);

  const fetchTransactions = async () => {
    try {
      let url = '/balance-transactions/';
      const params = new URLSearchParams();
      if (filter.balance_type) params.append('balance_type', filter.balance_type);
      if (filter.transaction_type) params.append('transaction_type', filter.transaction_type);
      if (filter.operation) params.append('operation', filter.operation);
      const dateRange = buildTransactionDateRange(filter);
      if (dateRange?.dateFrom) params.append('date_from', dateRange.dateFrom);
      if (dateRange?.dateTo) params.append('date_to', dateRange.dateTo);
      if (params.toString()) url += `?${params.toString()}`;

      // Every page: the footer totals below are summed from these rows, so a truncated
      // fetch would show wrong totals, not just fewer rows.
      const response = await apiGetAll(url);
      let list = response.data.results || response.data;

      if (filter.currency && !filter.balance_type) {
        const curCol = CURRENCY_COLS.find((c) => c.label === filter.currency);
        list = curCol ? list.filter((tx) => curCol.matchBalanceType(tx.balance_detail?.balance_type)) : list;
      }

      setTransactions(list);
    } catch (error) {
      console.error('Error fetching transactions:', error);
    }
  };

  const handleAdjust = async (e) => {
    e.preventDefault();
    if (!String(adjustFormData.notes || '').trim()) {
      alert(t('errNoteRequired'));
      return;
    }
    try {
      const balance = balances.find((b) => b.balance_type === adjustFormData.balance_type);
      if (!balance) {
        alert(t('errBalanceNotFound'));
        return;
      }

      await api.post(`/cash-balance/${balance.id}/adjust/`, {
        amount: adjustFormData.amount,
        operation: adjustFormData.operation,
        notes: String(adjustFormData.notes).trim(),
      });

      setShowAdjustForm(false);
      setAdjustFormData({
        balance_type: 'usd_cash',
        amount: '',
        operation: 'add',
        notes: '',
      });

      await Promise.all([fetchBalances(), fetchTransactions()]);
    } catch (error) {
      console.error('Error adjusting balance:', error);
      alert(error.response?.data?.error || t('errAdjust'));
    }
  };

  const mbSort = useClientTableSort(MONEY_BALANCE_TX_SORT_ACCESSORS);
  const displayTransactions = useMemo(
    () => mbSort.sortRows(transactions),
    [transactions, mbSort]
  );

  if (loading) {
    return <div className="page-container">{t('actions.loading', { ns: 'common' })}</div>;
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <PageTitle ns="moneyBalance" />
        {(canAdjustBalance || canConvertCurrency || canTransferAccounts) && (
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            {canAdjustBalance && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  setShowConversionForm(false);
                  setShowAdjustForm(true);
                }}
              >
                {`+ ${t('adjustBalance')}`}
              </button>
            )}
            {canConvertCurrency && (
              <button
                type="button"
                className="btn-primary"
                style={{ background: '#0d6efd' }}
                onClick={() => {
                  setShowAdjustForm(false);
                  setShowConversionForm(true);
                }}
              >
                {t('currencyConversion')}
              </button>
            )}
            {canTransferAccounts && (
              <button
                type="button"
                className="btn-primary"
                style={{ background: '#6f42c1' }}
                onClick={() => {
                  setShowAdjustForm(false);
                  setShowConversionForm(false);
                  setShowTransferForm(true);
                }}
              >
                {t('transfer.button')}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="metrics-grid" style={{ marginBottom: '30px' }}>
        {CURRENCY_COLS.map((col) => (
          <div
            key={col.key}
            className="metric-card"
            style={{
              backgroundColor: '#f8f9fa',
              border: `2px solid ${col.key === 'usd' ? '#28a745' : '#20c997'}`,
            }}
          >
            <div className="metric-label">{t('totalLabel', { currency: col.label })}</div>
            <div
              className="metric-value"
              style={{ color: col.key === 'usd' ? '#28a745' : '#20c997', fontSize: '2em' }}
            >
              {col.isUzs
                ? `${col.sumBalances(balances).toLocaleString(undefined, { maximumFractionDigits: 0 })} UZS`
                : `$${col.sumBalances(balances).toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}`}
            </div>
          </div>
        ))}
      </div>

      {/* Per-account breakdown. The Jami cards above stay exactly as they were; this only says
          where that money sits. Hidden entirely when there is nothing to show, so a fresh
          database does not render an empty toggle. */}
      {accountDetail.length > 0 && (
        <div style={{ marginBottom: '30px' }}>
          <button
            type="button"
            onClick={() => setShowAccountDetail((v) => !v)}
            aria-expanded={showAccountDetail}
            style={{
              background: 'none',
              border: 'none',
              padding: '4px 0',
              cursor: 'pointer',
              color: '#495057',
              fontSize: 14,
              fontWeight: 600,
              fontFamily: 'inherit',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span style={{ fontSize: 10, color: '#868e96' }}>
              {showAccountDetail ? '▼' : '▶'}
            </span>
            {t('accountDetailTitle')}
          </button>
          {showAccountDetail && (
            <div className="metrics-grid" style={{ marginTop: 12 }}>
              {accountDetail.map((acc) => (
                <div
                  key={acc.value}
                  className="metric-card"
                  style={{ backgroundColor: '#fff', border: '1px solid #dee2e6' }}
                >
                  <div className="metric-label">{t(acc.labelKey)}</div>
                  <div
                    className="metric-value"
                    style={{ fontSize: '1.35em', color: '#343a40' }}
                  >
                    {acc.isUzs
                      ? `${acc.amount.toLocaleString(undefined, { maximumFractionDigits: 0 })} UZS`
                      : `$${acc.amount.toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}`}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* The form supplies no card or heading of its own — the dialog does, so the two are
          not drawn twice. */}
      <Modal
        open={showConversionForm && canConvertCurrency}
        onClose={() => setShowConversionForm(false)}
        title={t('conversion.title')}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
      >
        <CurrencyConversionForm
          onSuccess={async () => {
            setShowConversionForm(false);
            await Promise.all([fetchBalances(), fetchTransactions()]);
          }}
          onCancel={() => setShowConversionForm(false)}
        />
      </Modal>

      <Modal
        open={showTransferForm && canTransferAccounts}
        onClose={() => setShowTransferForm(false)}
        title={t('transfer.title')}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
      >
        <AccountTransferForm
          onSuccess={async () => {
            setShowTransferForm(false);
            await Promise.all([fetchBalances(), fetchTransactions()]);
          }}
          onCancel={() => setShowTransferForm(false)}
        />
      </Modal>

      <Modal
        open={showAdjustForm && canAdjustBalance}
        onClose={() => setShowAdjustForm(false)}
        title={t('adjustTitle')}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
      >
          <p style={{ color: '#666', fontSize: '0.9rem', marginBottom: '12px' }}>{t('adjustIntro')}</p>
          <BusyForm onSubmit={handleAdjust}>
            <div className="form-grid">
              <div className="form-group">
                <label>{t('balance')}</label>
                <select
                  value={adjustFormData.balance_type}
                  onChange={(e) => setAdjustFormData({ ...adjustFormData, balance_type: e.target.value })}
                  required
                >
                  <option value="usd_cash">USD</option>
                  <option value="uzs_cash">UZS</option>
                </select>
              </div>
              <div className="form-group">
                <label>{t('operation')}</label>
                <select
                  value={adjustFormData.operation}
                  onChange={(e) => setAdjustFormData({ ...adjustFormData, operation: e.target.value })}
                  required
                >
                  <option value="add">{t('addMoney')}</option>
                  <option value="subtract">{t('subtractMoney')}</option>
                </select>
              </div>
              <div className="form-group">
                <label>{t('amount')}</label>
                <AmountInput
                  // The bucket decides the currency: every `uzs_*` bucket holds som and every
                  // `usd_*` one holds dollars, which is the naming rule `payment_routing` is
                  // built on. Read off the prefix rather than looked up, so no selection at all
                  // leaves the field untinted instead of guessing one.
                  currency={adjustCurrency}
                  value={adjustFormData.amount}
                  onChange={(e) => setAdjustFormData({ ...adjustFormData, amount: e.target.value })}
                  required
                />
              </div>
              <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                <label>{t('notesRequired')}</label>
                <textarea
                  value={adjustFormData.notes}
                  onChange={(e) => setAdjustFormData({ ...adjustFormData, notes: e.target.value })}
                  rows="2"
                  required
                />
              </div>
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('adjustBalance')}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={() => setShowAdjustForm(false)}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      <FilterPanel title={t('filters.title', { ns: 'common' })} filters={filter} style={{ marginBottom: '16px' }}>
        <div className="filter-toolbar">
          <div className="filter-field">
            <label>{t('ledgerBucket')}</label>
            <select
              value={filter.balance_type}
              onChange={(e) => setFilter({ ...filter, balance_type: e.target.value })}
            >
              <option value="">{t('allBuckets')}</option>
              {availableBuckets.map((b) => (
                <option key={b.value} value={b.value}>{t(b.labelKey)}</option>
              ))}
            </select>
          </div>
          <div className="filter-field">
            <label>{t('currencyView')}</label>
            <select
              value={filter.currency}
              onChange={(e) => {
                const currency = e.target.value;
                setFilter({
                  ...filter,
                  currency,
                });
              }}
            >
              <option value="">{t('filters.all', { ns: 'common' })}</option>
              <option value="USD">{t('currency.usd', { ns: 'common' })}</option>
              <option value="UZS">{t('currency.uzs', { ns: 'common' })}</option>
            </select>
          </div>
          <div className="filter-field">
            <label>{t('transactionType')}</label>
            <select
              value={filter.transaction_type}
              onChange={(e) => setFilter({ ...filter, transaction_type: e.target.value })}
            >
              <option value="">{t('filters.allTypes', { ns: 'common' })}</option>
              {[
                'manual_adjustment',
                'sale_income',
                'order_expense',
                'cargo_expense',
                'delivery_expense',
                'other_expense',
                'other_income',
                'currency_conversion',
                // Customer prepayments move real cash, so they belong in this filter too.
                'advance_payment',
                'advance_payment_return',
                'package_purchase',
                'salary_payment',
                'lunch_expense',
                'owner_contribution',
                'owner_withdrawal',
              ].map((txType) => (
                <option key={txType} value={txType}>
                  {tTxType(txType)}
                </option>
              ))}
            </select>
          </div>
          <div className="filter-field">
            <label>{t('operation')}</label>
            <select
              value={filter.operation}
              onChange={(e) => setFilter({ ...filter, operation: e.target.value })}
            >
              <option value="">{t('filters.all', { ns: 'common' })}</option>
              {/*
                The two values the column itself prints, through the same `tOp` the cell uses, so
                the option and the row can never read differently. `BalanceTransaction.operation`
                has exactly these two choices; a third would need adding here as well, which is
                why they are written out rather than derived from the rows on screen — a value
                with no rows today would vanish from the filter that finds it tomorrow.
              */}
              {['add', 'subtract'].map((op) => (
                <option key={op} value={op}>
                  {tOp(op)}
                </option>
              ))}
            </select>
          </div>
          <div className="filter-field">
            <label>{t('filters.year', { ns: 'common' })}</label>
            <select
              value={filter.year}
              onChange={(e) => setFilter({ ...filter, year: e.target.value })}
            >
              <option value="">{t('filters.allYears', { ns: 'common' })}</option>
              {Array.from({ length: 10 }, (_, i) => {
                const year = appZoneYear() - i;
                return (
                  <option key={year} value={year.toString()}>
                    {year}
                  </option>
                );
              })}
            </select>
          </div>
          <div className="filter-field">
            <label>{t('filters.month', { ns: 'common' })}</label>
            <select
              value={filter.month}
              onChange={(e) => setFilter({ ...filter, month: e.target.value })}
            >
              {monthOptions.map((o) => (
                <option key={o.value || 'all'} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="filter-field">
            <label>{t('filters.day', { ns: 'common' })}</label>
            <select
              value={filter.day}
              onChange={(e) => setFilter({ ...filter, day: e.target.value })}
            >
              <option value="">{t('filters.allDays', { ns: 'common' })}</option>
              {Array.from({ length: 31 }, (_, i) => (
                <option key={i + 1} value={String(i + 1)}>
                  {i + 1}
                </option>
              ))}
            </select>
          </div>
          <div className="filter-toolbar__actions">
            <button
              type="button"
              className="btn-edit"
              onClick={() =>
                setFilter({
                  balance_type: '',
                  transaction_type: '',
                  operation: '',
                  currency: '',
                  year: '',
                  month: '',
                  day: '',
                })
              }
            >
              {t('actions.clearAll', { ns: 'common' })}
            </button>
          </div>
        </div>
      </FilterPanel>

      <div className="table-card">
        <h2>{t('transactionHistory')}</h2>
        <div className="data-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <SortableTh columnId="timestamp" sortCol={mbSort.sortCol} sortDir={mbSort.sortDir} onSort={mbSort.onHeaderClick}>
                  {t('table.date', { ns: 'common' })}
                </SortableTh>
                <SortableTh columnId="transaction_type" sortCol={mbSort.sortCol} sortDir={mbSort.sortDir} onSort={mbSort.onHeaderClick}>
                  {t('transactionType')}
                </SortableTh>
                <SortableTh columnId="bucket" sortCol={mbSort.sortCol} sortDir={mbSort.sortDir} onSort={mbSort.onHeaderClick}>
                  {t('bucket')}
                </SortableTh>
                <SortableTh columnId="operation" sortCol={mbSort.sortCol} sortDir={mbSort.sortDir} onSort={mbSort.onHeaderClick}>
                  {t('operation')}
                </SortableTh>
                {CURRENCY_COLS.map((col) => (
                  <SortableTh
                    key={col.key}
                    columnId={`amt_${col.key}`}
                    sortCol={mbSort.sortCol}
                    sortDir={mbSort.sortDir}
                    onSort={mbSort.onHeaderClick}
                    align="right"
                    style={{ minWidth: '6.5rem' }}
                  >
                    {col.label}
                  </SortableTh>
                ))}
                <SortableTh columnId="related_sale" sortCol={mbSort.sortCol} sortDir={mbSort.sortDir} onSort={mbSort.onHeaderClick}>
                  {t('relatedSale')}
                </SortableTh>
                <SortableTh columnId="related_order" sortCol={mbSort.sortCol} sortDir={mbSort.sortDir} onSort={mbSort.onHeaderClick}>
                  {t('relatedOrder')}
                </SortableTh>
                <SortableTh columnId="created_by" sortCol={mbSort.sortCol} sortDir={mbSort.sortDir} onSort={mbSort.onHeaderClick}>
                  {t('table.createdBy', { ns: 'common' })}
                </SortableTh>
                <SortableTh columnId="notes" sortCol={mbSort.sortCol} sortDir={mbSort.sortDir} onSort={mbSort.onHeaderClick}>
                  {t('table.notes', { ns: 'common' })}
                </SortableTh>
              </tr>
            </thead>
            <tbody>
              {transactions.length === 0 ? (
                <tr>
                  <td colSpan={4 + CURRENCY_COLS.length + 4} style={{ textAlign: 'center' }}>
                    {t('noTransactions')}
                  </td>
                </tr>
              ) : (
                displayTransactions.map((transaction) => (
                  <tr key={transaction.id}>
                    <td>{formatAppDateTime(transaction.timestamp)}</td>
                    <td>
                      {tTxType(transaction.transaction_type)}
                    </td>
                    <td style={{ fontSize: '0.85em', color: '#555' }}>
                      {transaction.balance_detail?.balance_type?.replace(/_/g, ' ') || '—'}
                    </td>
                    <td>
                      <span
                        style={{
                          color: transaction.operation === 'add' ? '#28a745' : '#dc3545',
                          fontWeight: 600,
                        }}
                      >
                        {tOp(transaction.operation)}
                      </span>
                    </td>
                    {CURRENCY_COLS.map((col) => (
                      <td key={col.key} style={{ textAlign: 'right' }}>
                        <CurrencyAmountCell transaction={transaction} col={col} />
                      </td>
                    ))}
                    <td>
                      {transaction.related_sale
                        ? t('saleRef', { id: transaction.related_sale })
                        : '—'}
                    </td>
                    <td>
                      {transaction.related_order
                        ? t('orderRef', { id: transaction.related_order })
                        : '—'}
                    </td>
                    <td>{transaction.created_by_detail?.username || '—'}</td>
                    <td style={{ maxWidth: 320, fontSize: '0.85em' }}>
                      {transaction.conversion_detail ? (
                        <span title={transaction.notes || ''}>
                          {transaction.conversion_detail.direction_label}
                          {transaction.conversion_detail.pl_effect_usd &&
                          Math.abs(parseFloat(transaction.conversion_detail.pl_effect_usd)) > 0.005
                            ? ` · P&L $${parseFloat(transaction.conversion_detail.pl_effect_usd).toFixed(2)}`
                            : ''}
                        </span>
                      ) : (
                        transaction.notes || '—'
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {transactions.length > 0 && (
              <tfoot>
                <tr
                  style={{
                    background: '#f0f3f6',
                    borderTop: '2px solid #ced4da',
                  }}
                >
                  <td colSpan={4} style={{ textAlign: 'right', fontWeight: 700, padding: '10px 12px' }}>
                    {t('table.netThisView', { ns: 'common' })}
                  </td>
                  {CURRENCY_COLS.map((col) => (
                    <td key={col.key} style={{ textAlign: 'right', padding: '10px 12px' }}>
                      <CurrencyTotalCell value={transactionAmountTotals[col.key]} col={col} />
                    </td>
                  ))}
                  <td colSpan={4} style={{ fontSize: '0.85em', color: '#666' }}>
                    {t('footerHint')}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
};

export default MoneyBalance;
