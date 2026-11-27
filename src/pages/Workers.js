import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import api from '../utils/api';
import apiGetAll from '../utils/fetchAllPages';
import { formatDisplayAmount } from '../utils/currencyFormat';
import useAppTranslation from '../hooks/useAppTranslation';
import SortableTh from '../components/SortableTh';
import { useClientTableSort } from '../utils/tableSort';
import PageTitle from '../components/PageTitle';
import FilterPanel from '../components/FilterPanel';
import TableDownloadButton from '../components/TableDownloadButton';
import CurrencyLines from '../components/CurrencyLines';
import { formatAppDate, formatAppDateTime, dateOnlyToLocalDate } from '../utils/localeFormat';
import './TablePage.css';

const WORKERS_SORT = {
  id: (w) => Number(w.id) || 0,
  name: (w) => String(w.name ?? '').toLowerCase(),
  login: (w) => String(w.login_username ?? '').toLowerCase(),
  telephone: (w) => String(w.telephone ?? '').toLowerCase(),
  notes: (w) => String(w.notes ?? '').toLowerCase(),
};

const WORKER_PERF_SALES_SORT = {
  date: (s) => new Date(s.sale_date).getTime() || 0,
  product: (s) =>
    s.product_detail
      ? `${s.product_detail.brand} ${s.product_detail.model}`.toLowerCase()
      : String(s.product ?? ''),
  quantity: (s) => Number(s.quantity) || 0,
  price: (s) => Number(s.selling_price) || 0,
  total: (s) => Number(s.total_amount) || 0,
  type: (s) => String(s.sale_type ?? '').toLowerCase(),
  status: (s) => String(s.status ?? '').toLowerCase(),
  customer: (s) => String(s.customer_detail?.name ?? '').toLowerCase(),
};

const WORKER_TX_SORT = {
  date: (r) => new Date(r.transaction_date).getTime() || 0,
  type: (r) => String(r.expense_type ?? '').toLowerCase(),
  amount: (r) => Number(r.amount) || 0,
  currency: (r) => String(r.currency ?? '').toLowerCase(),
  notes: (r) => String(r.notes ?? '').toLowerCase(),
};

/*
 * One `colSpan` per table instead of the figure written out at each empty-state and footer cell.
 * The old page had it typed at four sites and they had already drifted from each other; a column
 * added to a table silently leaves its "no rows" cell one short, which draws a stray gap nobody
 * connects to the column they just added.
 */
const WORKERS_COLUMNS = 6;
/* How many of the worker table's trailing cells the footer's count sits in. The two spans in
 * that row are written against this and against WORKERS_COLUMNS, so they add up to the table's
 * width by construction -- a column added to the table cannot leave the footer one cell short. */
const WORKERS_FOOTER_SPAN = 2;
const PERF_COLUMNS = 8;
const TX_COLUMNS = 5;

/* Status colours, with a fallback. A status the model gains but this map has not heard of gets a
 * neutral card rather than no card: see `counts_by_status` on the server for why the cards are
 * driven off the data rather than off a written-out list of four. */
const STATUS_COLORS = {
  completed: '#27ae60',
  reserved: '#9b59b6',
  pending: '#f39c12',
  confirmed: '#3498db',
  dispatched: '#2980b9',
  returned: '#e67e22',
  cancelled: '#e74c3c',
};

const EMPTY_FILTERS = { start: '', end: '' };

const Workers = () => {
  const { t, tStatus } = useAppTranslation(['workers', 'common', 'status']);
  const [workers, setWorkers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedWorker, setSelectedWorker] = useState(null);
  const [panel, setPanel] = useState(null); // 'performance' | 'transactions' | null
  const [workerPerformance, setWorkerPerformance] = useState(null);
  const [workerTransactions, setWorkerTransactions] = useState(null);
  const [panelBusy, setPanelBusy] = useState(false);
  const [filters, setFilters] = useState(EMPTY_FILTERS);

  const workersTableRef = useRef(null);
  const perfTableRef = useRef(null);
  const txTableRef = useRef(null);

  useEffect(() => {
    const load = async () => {
      try {
        const response = await apiGetAll('/workers/');
        setWorkers(response.data.results || response.data);
      } catch (error) {
        console.error('Error fetching workers:', error);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  /*
   * ⚠️ The period reaches the server through this effect and never from inside an `onChange`.
   *
   * The previous version did `setSelectedYear(...)` and then called the fetcher in the same
   * handler -- so the fetcher read `selectedYear` out of its own closure, which still held the
   * **previous** value. Picking November fetched October, and picking a second month fetched the
   * first. The filter was permanently one change behind, and nothing on screen said so because
   * the answer it drew was a real month's data.
   *
   * Keyed on the serialised range rather than on the `filters` object, so re-rendering the page
   * does not refetch.
   */
  const periodKey = `${filters.start}|${filters.end}`;

  const loadPanel = useCallback(async (worker, which, range) => {
    const params = {};
    if (range.start) params.start = range.start;
    if (range.end) params.end = range.end;
    setPanelBusy(true);
    try {
      const response = await api.get(`/workers/${worker.id}/${which}/`, { params });
      if (which === 'performance') {
        setWorkerPerformance(response.data);
        setWorkerTransactions(null);
      } else {
        setWorkerTransactions(response.data);
        setWorkerPerformance(null);
      }
      setSelectedWorker(worker);
      setPanel(which);
    } catch (error) {
      console.error(`Error fetching worker ${which}:`, error);
      const detail = error?.response?.data?.error;
      alert(detail || t(`notifications.${which === 'performance' ? 'performanceFailed' : 'transactionsFailed'}`));
    } finally {
      setPanelBusy(false);
    }
  }, [t]);

  useEffect(() => {
    if (!selectedWorker || !panel) return;
    const [start, end] = periodKey.split('|');
    loadPanel(selectedWorker, panel, { start, end });
    // `periodKey` is the dependency that matters: the open panel refetches when the range moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodKey]);

  const workerSort = useClientTableSort(WORKERS_SORT);
  const perfSaleSort = useClientTableSort(WORKER_PERF_SALES_SORT);
  const workerTxSort = useClientTableSort(WORKER_TX_SORT);

  const displayWorkers = useMemo(
    () => workerSort.sortRows(workers),
    [workers, workerSort]
  );
  const displayPerfSales = useMemo(
    () => perfSaleSort.sortRows(workerPerformance?.sales || []),
    [workerPerformance?.sales, perfSaleSort]
  );
  const displayWorkerTx = useMemo(
    () => workerTxSort.sortRows(workerTransactions?.finance_records || []),
    [workerTransactions?.finance_records, workerTxSort]
  );

  /*
   * The period, written in the reader's language.
   *
   * ⚠️ The server used to send this ready-made as `strftime('%B %Y')`, so an Uzbek till read
   * "November 2026" above the figures and no translation could reach it -- the same defect the
   * CBU rate line had, and fixed the same way: the payload carries the two dates and the reader
   * formats them.
   */
  const periodLabel = useCallback((period) => {
    const from = period?.start ? formatAppDate(dateOnlyToLocalDate(period.start)) : '';
    const to = period?.end ? formatAppDate(dateOnlyToLocalDate(period.end)) : '';
    if (from && to) return from === to ? from : t('period.range', { from, to });
    if (from) return t('period.since', { from });
    if (to) return t('period.until', { to });
    return t('period.all');
  }, [t]);

  const statusCards = useMemo(() => {
    const counts = workerPerformance?.statistics?.counts_by_status || {};
    return Object.entries(counts);
  }, [workerPerformance]);

  if (loading) {
    return <div className="page-container">{t('actions.loading', { ns: 'common' })}</div>;
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <PageTitle ns="workers" />
      </div>

      <p style={{ color: '#666', marginBottom: 16, fontSize: '0.95em' }}>
        {t('intro')}
      </p>

      {/*
        One range, and it governs both panels.
        The owner asked to see a xodim's sales "daily, monthly and yearly" and then said he meant a
        calendar filter rather than three preset buttons. So there is no scope selector: the same
        day in both boxes is a day, the ends of a month are a month, and a whole year is a year.
        Left empty it means everything, which is what the panels show on arrival.
      */}
      <FilterPanel title={t('filters.title')} filters={filters} style={{ marginBottom: 16 }}>
        <div className="filter-toolbar">
          <div className="filter-field">
            <label htmlFor="worker-period-start">{t('filters.from')}</label>
            <input
              id="worker-period-start"
              type="date"
              value={filters.start}
              max={filters.end || undefined}
              onChange={(e) => setFilters((f) => ({ ...f, start: e.target.value }))}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="worker-period-end">{t('filters.to')}</label>
            <input
              id="worker-period-end"
              type="date"
              value={filters.end}
              min={filters.start || undefined}
              onChange={(e) => setFilters((f) => ({ ...f, end: e.target.value }))}
            />
          </div>
          <div className="filter-field">
            <label>&nbsp;</label>
            <button
              type="button"
              className="btn-edit"
              onClick={() => setFilters(EMPTY_FILTERS)}
            >
              {t('filters.reset')}
            </button>
          </div>
        </div>
        <p style={{ color: '#666', fontSize: '0.85em', margin: '8px 0 0' }}>
          {t('filters.hint')}
        </p>
      </FilterPanel>

      <div className="table-card">
        <div className="table-card__toolbar table-card__toolbar--with-title">
          <h2 style={{ marginTop: 0 }}>{t('salesTeam')}</h2>
          <TableDownloadButton
            tableRef={workersTableRef}
            filename="xodimlar"
            rowCount={displayWorkers.length}
          />
        </div>
        {/*
          ⚠️ `.data-table-scroll`, which this page did not have on any of its three tables.
          `.table-card` is `overflow: visible` and `.main-content` is `overflow-x: hidden`, so a
          table wider than the viewport was **clipped rather than scrollable** -- on a phone the
          right-hand columns, the Actions buttons among them, could not be reached at all. Twenty
          other pages wrap their tables in this; these three were the exception.
        */}
        <div className="data-table-scroll">
          <table className="data-table" ref={workersTableRef}>
            <thead>
              <tr>
                <SortableTh columnId="id" sortCol={workerSort.sortCol} sortDir={workerSort.sortDir} onSort={workerSort.onHeaderClick}>
                  {t('table.id')}
                </SortableTh>
                <SortableTh columnId="name" sortCol={workerSort.sortCol} sortDir={workerSort.sortDir} onSort={workerSort.onHeaderClick}>
                  {t('table.name')}
                </SortableTh>
                <SortableTh columnId="login" sortCol={workerSort.sortCol} sortDir={workerSort.sortDir} onSort={workerSort.onHeaderClick}>
                  {t('table.login')}
                </SortableTh>
                <SortableTh columnId="telephone" sortCol={workerSort.sortCol} sortDir={workerSort.sortDir} onSort={workerSort.onHeaderClick}>
                  {t('table.telephone')}
                </SortableTh>
                <SortableTh columnId="notes" sortCol={workerSort.sortCol} sortDir={workerSort.sortDir} onSort={workerSort.onHeaderClick}>
                  {t('table.notes')}
                </SortableTh>
                <th>{t('table.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {workers.length === 0 ? (
                <tr>
                  <td colSpan={WORKERS_COLUMNS} style={{ textAlign: 'center' }}>
                    {t('table.noRows')}
                  </td>
                </tr>
              ) : (
                displayWorkers.map((worker) => (
                  <tr
                    key={worker.id}
                    className={selectedWorker?.id === worker.id ? 'row-selected' : ''}
                  >
                    <td>#{worker.id}</td>
                    <td>{worker.name}</td>
                    <td>{worker.login_username || '—'}</td>
                    {/* `—` throughout. The old page used an em dash in this column and a hyphen in
                        the two beside it, for the same "nothing here". */}
                    <td>{worker.telephone || '—'}</td>
                    <td>
                      {worker.notes
                        ? (worker.notes.length > 50 ? `${worker.notes.substring(0, 50)}…` : worker.notes)
                        : '—'}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button
                        className="btn-edit"
                        disabled={panelBusy}
                        onClick={() => loadPanel(worker, 'performance', filters)}
                        style={{ marginRight: '10px' }}
                      >
                        {t('actions.viewPerformance')}
                      </button>
                      <button
                        className="btn-primary"
                        disabled={panelBusy}
                        onClick={() => loadPanel(worker, 'transactions', filters)}
                      >
                        {t('actions.viewTransactions')}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={WORKERS_COLUMNS - WORKERS_FOOTER_SPAN} style={{ textAlign: 'right' }}>
                  {t('table.total')}
                </td>
                <td colSpan={WORKERS_FOOTER_SPAN} style={{ textAlign: 'right' }}>
                  {t('table.workerCount', { count: workers.length })}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* Performance View */}
      {workerPerformance && selectedWorker && (
        <div className="table-card" style={{ marginTop: '20px' }}>
          <h2 style={{ marginTop: 0 }}>
            {t('performance.title', { name: selectedWorker.name })}
          </h2>

          {workerPerformance.salesman ? (
            <>
              <div className="metrics-grid" style={{ marginBottom: '20px' }}>
                <div className="metric-card">
                  <div className="metric-label">{t('performance.period')}</div>
                  <div className="metric-value">{periodLabel(workerPerformance.period)}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-label">{t('performance.totalSales')}</div>
                  <div className="metric-value" style={{ color: '#3498db' }}>
                    {workerPerformance.statistics.total_sales}
                  </div>
                </div>
                {/*
                  One card per status that actually occurs, so the cards always add up to
                  "Jami sotuvlak". The old page carried four hand-written cards against seven
                  statuses: measured on the dev copy, **36 returned sales** were inside the total
                  and shown nowhere, so the cards simply did not reconcile and nothing said why.
                */}
                {statusCards.map(([state, count]) => (
                  <div className="metric-card" key={state}>
                    <div className="metric-label">{tStatus(state, 'sale')}</div>
                    <div className="metric-value" style={{ color: STATUS_COLORS[state] || '#475569' }}>
                      {count}
                    </div>
                  </div>
                ))}
                <div className="metric-card">
                  <div className="metric-label">{t('performance.totalAmountCompleted')}</div>
                  <CurrencyLines
                    amounts={workerPerformance.statistics.total_amount_by_currency}
                    color="#27ae60"
                  />
                </div>
                <div className="metric-card">
                  <div className="metric-label">{t('performance.reservedAmount')}</div>
                  <CurrencyLines
                    amounts={workerPerformance.statistics.reserved_amount_by_currency}
                    color="#9b59b6"
                  />
                </div>
                <div className="metric-card">
                  <div className="metric-label">{t('performance.depositsReceived')}</div>
                  <CurrencyLines
                    amounts={workerPerformance.statistics.reserved_deposits_by_currency}
                    color="#9b59b6"
                  />
                </div>
              </div>

              {/* Sales List */}
              <div className="table-card__toolbar table-card__toolbar--with-title">
                <h3 style={{ margin: 0 }}>{t('performance.salesDetails')}</h3>
                <TableDownloadButton
                  tableRef={perfTableRef}
                  filename={`xodim-${selectedWorker.id}-sotuvlar`}
                  rowCount={displayPerfSales.length}
                />
              </div>
              <div className="data-table-scroll">
                <table className="data-table data-table--wide" ref={perfTableRef}>
                  <thead>
                    <tr>
                      <SortableTh columnId="date" sortCol={perfSaleSort.sortCol} sortDir={perfSaleSort.sortDir} onSort={perfSaleSort.onHeaderClick}>
                        {t('tableCols.date')}
                      </SortableTh>
                      <SortableTh columnId="product" sortCol={perfSaleSort.sortCol} sortDir={perfSaleSort.sortDir} onSort={perfSaleSort.onHeaderClick}>
                        {t('tableCols.product')}
                      </SortableTh>
                      <SortableTh columnId="quantity" sortCol={perfSaleSort.sortCol} sortDir={perfSaleSort.sortDir} onSort={perfSaleSort.onHeaderClick}>
                        {t('tableCols.quantity')}
                      </SortableTh>
                      <SortableTh columnId="price" sortCol={perfSaleSort.sortCol} sortDir={perfSaleSort.sortDir} onSort={perfSaleSort.onHeaderClick}>
                        {t('tableCols.price')}
                      </SortableTh>
                      <SortableTh columnId="total" sortCol={perfSaleSort.sortCol} sortDir={perfSaleSort.sortDir} onSort={perfSaleSort.onHeaderClick}>
                        {t('tableCols.total')}
                      </SortableTh>
                      <SortableTh columnId="type" sortCol={perfSaleSort.sortCol} sortDir={perfSaleSort.sortDir} onSort={perfSaleSort.onHeaderClick}>
                        {t('tableCols.type')}
                      </SortableTh>
                      <SortableTh columnId="status" sortCol={perfSaleSort.sortCol} sortDir={perfSaleSort.sortDir} onSort={perfSaleSort.onHeaderClick}>
                        {t('tableCols.status')}
                      </SortableTh>
                      <SortableTh columnId="customer" sortCol={perfSaleSort.sortCol} sortDir={perfSaleSort.sortDir} onSort={perfSaleSort.onHeaderClick}>
                        {t('tableCols.customer')}
                      </SortableTh>
                    </tr>
                  </thead>
                  <tbody>
                    {displayPerfSales.length === 0 ? (
                      <tr>
                        <td colSpan={PERF_COLUMNS} style={{ textAlign: 'center' }}>
                          {t('performance.noSales')}
                        </td>
                      </tr>
                    ) : (
                      displayPerfSales.map((sale) => (
                        <tr key={sale.id}>
                          <td>{formatAppDateTime(sale.sale_date)}</td>
                          <td>
                            {sale.product_detail
                              ? t('performance.productSize', {
                                  brand: sale.product_detail.brand,
                                  model: sale.product_detail.model,
                                  size: sale.product_detail.size,
                                  color: sale.product_detail.color,
                                })
                              : t('performance.productFallback', { id: sale.product })}
                          </td>
                          <td>{sale.quantity}</td>
                          <td>{formatDisplayAmount(sale.selling_price, sale.sale_currency || 'USD')}</td>
                          <td>{formatDisplayAmount(sale.total_amount, sale.sale_currency || 'USD')}</td>
                          <td>{t(`saleTypes.${sale.sale_type}`, { defaultValue: sale.sale_type })}</td>
                          <td>
                            <span className={`status-badge ${sale.status}`}>
                              {tStatus(sale.status, 'sale')}
                            </span>
                          </td>
                          <td>
                            {sale.customer_detail ? sale.customer_detail.name : '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div style={{ textAlign: 'center', padding: '20px', color: '#666' }}>
              <p>{t('performance.noSalesman')}</p>
            </div>
          )}
        </div>
      )}

      {/* Transactions View */}
      {workerTransactions && selectedWorker && (
        <div className="table-card" style={{ marginTop: '20px' }}>
          <h2 style={{ marginTop: 0 }}>
            {t('transactions.title', { name: selectedWorker.name })}
          </h2>

          {/* Transaction Summary */}
          <div className="metrics-grid" style={{ marginBottom: '20px' }}>
            <div className="metric-card">
              <div className="metric-label">{t('performance.period')}</div>
              <div className="metric-value">{periodLabel(workerTransactions.period)}</div>
            </div>
            {/*
              ⚠️ Through `CurrencyLines`, not a hard-coded `$`.
              These three read `$${parseFloat(total).toLocaleString(...)}`, so a som salary would
              have printed as dollars -- while the rows in the table below, on this same screen,
              were already labelled by `record.currency` and would have disagreed with the card
              above them.
            */}
            <div className="metric-card">
              <div className="metric-label">{t('transactions.totalSalary')}</div>
              <CurrencyLines
                amounts={workerTransactions.summary.total_salary_by_currency}
                color="#e74c3c"
              />
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('transactions.totalLunch')}</div>
              <CurrencyLines
                amounts={workerTransactions.summary.total_lunch_by_currency}
                color="#e74c3c"
              />
            </div>
            <div className="metric-card" title={t('transactions.prepaymentsHint')}>
              <div className="metric-label">{t('transactions.totalPrepayments')}</div>
              <CurrencyLines
                amounts={workerTransactions.summary.total_prepayments_by_currency}
                color="#f39c12"
              />
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('transactions.totalTransactions')}</div>
              <div className="metric-value">
                {workerTransactions.summary.total_transactions}
              </div>
            </div>
          </div>

          {/* Transaction History */}
          <div className="table-card__toolbar table-card__toolbar--with-title">
            <h3 style={{ margin: 0 }}>{t('transactions.history')}</h3>
            <TableDownloadButton
              tableRef={txTableRef}
              filename={`xodim-${selectedWorker.id}-tranzaksiyalar`}
              rowCount={displayWorkerTx.length}
            />
          </div>
          <div className="data-table-scroll">
            <table className="data-table" ref={txTableRef}>
              <thead>
                <tr>
                  <SortableTh columnId="date" sortCol={workerTxSort.sortCol} sortDir={workerTxSort.sortDir} onSort={workerTxSort.onHeaderClick}>
                    {t('tableCols.date')}
                  </SortableTh>
                  <SortableTh columnId="type" sortCol={workerTxSort.sortCol} sortDir={workerTxSort.sortDir} onSort={workerTxSort.onHeaderClick}>
                    {t('tableCols.type')}
                  </SortableTh>
                  <SortableTh columnId="amount" sortCol={workerTxSort.sortCol} sortDir={workerTxSort.sortDir} onSort={workerTxSort.onHeaderClick}>
                    {t('tableCols.amount')}
                  </SortableTh>
                  <SortableTh columnId="currency" sortCol={workerTxSort.sortCol} sortDir={workerTxSort.sortDir} onSort={workerTxSort.onHeaderClick}>
                    {t('tableCols.currency')}
                  </SortableTh>
                  <SortableTh columnId="notes" sortCol={workerTxSort.sortCol} sortDir={workerTxSort.sortDir} onSort={workerTxSort.onHeaderClick}>
                    {t('tableCols.notes')}
                  </SortableTh>
                </tr>
              </thead>
              <tbody>
                {displayWorkerTx.length === 0 ? (
                  <tr>
                    <td colSpan={TX_COLUMNS} style={{ textAlign: 'center' }}>
                      {t('transactions.noRows')}
                    </td>
                  </tr>
                ) : (
                  displayWorkerTx.map((record) => (
                    <tr key={record.id}>
                      <td>{formatAppDateTime(record.transaction_date)}</td>
                      <td>
                        <span className={`status-badge ${record.expense_type === 'salary' ? 'confirmed' : 'pending'}`}>
                          {record.expense_type === 'salary' ? t('transactions.salary') : t('transactions.lunch')}
                        </span>
                      </td>
                      <td style={{ fontWeight: '600', color: '#e74c3c', whiteSpace: 'nowrap' }}>
                        -{formatDisplayAmount(record.amount, record.currency || 'USD')}
                      </td>
                      <td>{record.currency || 'USD'}</td>
                      <td>{record.notes || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default Workers;
