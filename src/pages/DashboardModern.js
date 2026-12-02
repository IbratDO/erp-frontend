import React, { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../utils/api';
import i18n from '../i18n';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  buildMonthlyStacked,
  buildTopSlots,
  buildNetMonthlyStacked,
  buildNetWeekdayAverages,
  buildOnDemandMonthly,
  buildSalesSeries,
  filterReturnFacts,
  crossFilterSummary,
  EMPTY_CROSS_FILTER,
  filterFacts,
  toggleCrossFilter,
  factsInUnit,
  unitsInFacts,
  kpiQuantity,
  unitsInKpis,
} from '../utils/dashboardAnalytics';
import {
  CategoryTopSlotsChart,
  ChartPanel,
  chartSizing,
  round1,
  useNarrowCharts,
} from '../components/dashboardCharts';
import {
  MoneyBalanceCards,
  FinanceCards,
  FinanceCharts,
  NetProfitChart,
  MarketingCharts,
  MarketingPerItemChart,
  ManagerMarginChart,
  InventoryCharts,
  MgmtChart,
  SalesMgmtCharts,
  ToggleGroup,
  TopProductsBlock,
  tooltipStyle as mgmtTooltipStyle,
} from '../components/ManagementKpisSection';
import PenaltyDashboardCard from '../components/PenaltyDashboardCard';
import { usePermissions } from '../hooks/usePermissions';
import useAppTranslation from '../hooks/useAppTranslation';
import useManagementKpisData from '../hooks/useManagementKpisData';
import { formatAppDate } from '../utils/localeFormat';
import { formatQuantity } from '../utils/quantity';
import './Dashboard.css';
import { appZoneYear } from '../utils/appTimeZone';

function KpiCard({ label, value, sub }) {
  return (
    <div className="dash-kpi-card">
      <div className="dash-kpi-label">{label}</div>
      <div className="dash-kpi-value">{value}</div>
      {sub ? <div className="dash-kpi-sub">{sub}</div> : null}
    </div>
  );
}




/**
 * On-demand orders per month, stacked by outcome.
 *
 * Drawn in the same idiom as the "Do'kon va yetkazib berish" chart: an `MgmtChart` card at
 * full width, 240px tall, dashed grid, 12/11px ticks.
 *
 * The three segments are exhaustive, so the bar's height *is* the month's total — which is
 * why the total is printed in the tooltip rather than drawn as a fourth bar. Stacking a
 * total on top of its own parts would double every bar.
 */
function OnDemandMonthlyChart({ title, hint, data, keys, totalLabel }) {
  // Sold green, still working amber, cancelled red — read bottom-up as the stack is drawn.
  const fills = ['#10b981', '#f59e0b', '#ef4444'];
  // Its own desktop numbers, so the only screen this change touches is the phone.
  const size = chartSizing(useNarrowCharts(), { height: 240, margin: undefined });
  return (
    <MgmtChart title={title}>
      {hint ? <p className="dash-section-hint">{hint}</p> : null}
      <ResponsiveContainer width="100%" height={size.height}>
        <BarChart data={data} margin={size.margin}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis dataKey="monthLabel" tick={{ fontSize: size.tick }} />
          <YAxis
            tick={{ fontSize: size.tick }}
            width={size.yWidth}
            allowDecimals={false}
            tickFormatter={round1}
          />
          <Tooltip
            contentStyle={mgmtTooltipStyle}
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              return (
                <div style={mgmtTooltipStyle} className="mgmt-tooltip">
                  <div><strong>{label}</strong></div>
                  {payload.map((entry) => (
                    <div key={entry.dataKey} style={{ color: entry.color }}>
                      {entry.name}: {round1(entry.value)}
                    </div>
                  ))}
                  <div style={{ marginTop: 4, borderTop: '1px solid #e2e8f0', paddingTop: 4 }}>
                    <strong>{totalLabel}: {round1(payload[0]?.payload?.total ?? 0)}</strong>
                  </div>
                </div>
              );
            }}
          />
          <Legend wrapperStyle={{ fontSize: size.legendFont }} />
          {keys.map((key, i) => (
            <Bar
              key={key}
              dataKey={key}
              name={key}
              stackId="onDemand"
              fill={fills[i % fills.length]}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </MgmtChart>
  );
}

/**
 * How many sales were made per period — a count of sale records, not money and not units.
 *
 * Distinct from the "donalar" charts on this tab, which count items: one sale of five shirts
 * is 1 here and 5 there. A single line on a whole-number axis, since there is one measure.
 */
function SalesCountChart({ title, data, granularity, onGranularityChange, labels }) {
  const size = chartSizing(useNarrowCharts(), {
    height: 240, tick: 11, yWidth: 44, legendFont: 11, margin: undefined,
  });
  return (
    <MgmtChart
      title={title}
      controls={
        <ToggleGroup
          value={granularity}
          onChange={onGranularityChange}
          options={[
            { value: 'weekly', label: labels.weekly },
            { value: 'monthly', label: labels.monthly },
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height={size.height}>
        <LineChart data={data} margin={size.margin}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis dataKey="period" tick={{ fontSize: size.tick }} />
          <YAxis
            tick={{ fontSize: size.tick }}
            allowDecimals={false}
            width={size.yWidth}
            tickFormatter={round1}
          />
          <Tooltip
            contentStyle={mgmtTooltipStyle}
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              return (
                <div style={mgmtTooltipStyle} className="mgmt-tooltip">
                  <div><strong>{label}</strong></div>
                  <div>{labels.sales}: {round1(payload[0]?.payload?.sales ?? 0)}</div>
                </div>
              );
            }}
          />
          <Legend wrapperStyle={{ fontSize: size.legendFont }} />
          <Line
            type="monotone"
            dataKey="sales"
            name={labels.sales}
            stroke="#2563eb"
            strokeWidth={2}
            dot={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </MgmtChart>
  );
}

const TAB_OVERALL = 'overall';
const TAB_FINANCE = 'finance';
const TAB_SALES = 'sales';
const TAB_MARKETING = 'marketing';
const TAB_HR = 'hr';
const TAB_INVENTORY = 'inventory';

const DashboardModern = () => {
  const { hasPermission, roleCode, isTargetolog } = usePermissions();
  const { t, monthOptions } = useAppTranslation(['dashboard', 'common', 'status']);
  // Memoized so it is stable across renders and can be a useMemo dependency below.
  const td = useCallback((key, opts) => t(key, { ns: 'dashboard', ...opts }), [t]);
  const targetologView = isTargetolog || roleCode === 'targetolog';
  const [analytics, setAnalytics] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [year, setYear] = useState(appZoneYear());
  const [month, setMonth] = useState('');
  // The unit every quantity chart counts in. Pieces unless the data holds other units and somebody
  // picks one -- 25 phones and 125.5 kg of sugar are never one bar (spec §15.4).
  const [quantityUnit, setQuantityUnit] = useState('piece');
  const [crossFilter, setCrossFilter] = useState(EMPTY_CROSS_FILTER);
  const [activeTab, setActiveTab] = useState(TAB_OVERALL);
  const [cbuRate, setCbuRate] = useState(null);
  const [expensesGranularity, setExpensesGranularity] = useState('monthly');
  const [marketingGranularity, setMarketingGranularity] = useState('weekly');
  const [salesCountGranularity, setSalesCountGranularity] = useState('monthly');
  // Server-side, unlike the chart toggles above it: the blocks are ranked in the query, so
  // changing this refetches rather than re-slicing what is already loaded.
  const [topProductsGranularity, setTopProductsGranularity] = useState('monthly');
  // Its own window rather than sharing the per-item toggle beside it: one control silently
  // changing its neighbour's period reads as a bug, not a feature.
  const [marketingCustomerGranularity, setMarketingCustomerGranularity] = useState('weekly');
  // Ombor's inventory-value chart. Monthly by default: a year of month-end values is what
  // answers "is the shelf growing", and the weekly view is for looking closely at a few weeks.
  const [inventoryValueGranularity, setInventoryValueGranularity] = useState('monthly');
  // Finance tab's sales-income chart. Monthly by default: the chart it replaced had no picker
  // and showed the twelve months of the year, so nothing moves for somebody who never touches it.
  const [salesIncomeGranularity, setSalesIncomeGranularity] = useState('monthly');
  // Both margin series arrive in one payload, so this only picks which to draw — no refetch.
  const [managerMarginGranularity, setManagerMarginGranularity] = useState('monthly');
  // Changes what each weekday bar is an average *of* — months, or single weeks. The bars stay
  // Mon-Sun either way; see `buildWeekdayAveragesFixed`.
  const [weekdayGranularity, setWeekdayGranularity] = useState('monthly');

  const loadAnalytics = useCallback(async (y) => {
    try {
      const res = await api.get('/dashboard/analytics/', { params: { year: y } });
      setAnalytics(res.data);
      setError(null);
    } catch (err) {
      setError(i18n.t('analyticsLoadError', { ns: 'dashboard' }));
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    loadAnalytics(year);
  }, [year, loadAnalytics]);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/exchange-rate/')
      .then((res) => {
        if (!cancelled) setCbuRate(res.data || null);
      })
      .catch(() => {
        if (!cancelled) setCbuRate(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const canViewMgmt = hasPermission('dashboard.ceo');
  const canViewMarketing = canViewMgmt || hasPermission('marketing_analytics.view');
  const mgmtMarketingOnly = !canViewMgmt && canViewMarketing;

  const { data: mgmtData, loading: mgmtLoading, turnoverLoading } = useManagementKpisData({
    year,
    month,
    expensesGranularity,
    marketingGranularity,
    topProductsGranularity,
    marketingCustomerGranularity,
    inventoryValueGranularity,
    salesIncomeGranularity,
    quantityUnit,
    enabled: canViewMarketing,
    marketingOnly: mgmtMarketingOnly,
    errorMessage: t('mgmt.loadError', { ns: 'dashboard' }),
  });

  const monthNum = month ? parseInt(month, 10) : null;

  // A fact in another unit keeps its money and its place in every count; only its units drop out.
  const filteredFacts = useMemo(() => {
    if (!analytics?.facts) return [];
    return factsInUnit(filterFacts(analytics.facts, {
      year: analytics.year,
      month: monthNum,
      crossFilter,
    }), quantityUnit);
  }, [analytics, monthNum, crossFilter, quantityUnit]);

  const filteredReturnFacts = useMemo(() => {
    if (!analytics?.return_facts) return [];
    return factsInUnit(filterReturnFacts(analytics.return_facts, {
      year: analytics.year,
      month: monthNum,
      crossFilter,
    }), quantityUnit);
  }, [analytics, monthNum, crossFilter, quantityUnit]);

  // The units the page's data holds. One entry -- every pieces-only shop -- means no selector.
  const availableUnits = useMemo(() => {
    const seen = new Set([
      ...unitsInFacts(analytics?.facts, analytics?.return_facts, analytics?.on_demand_order_facts),
      ...unitsInKpis(analytics?.kpis),
      ...(mgmtData?.quantity_units || []),
    ]);
    return ['piece', 'kg', 'g', 'm'].filter((u) => seen.has(u));
  }, [analytics, mgmtData]);

  const monthlyUsers = useMemo(
    () => buildNetMonthlyStacked(filteredFacts, filteredReturnFacts, 'salesman_name'),
    [filteredFacts, filteredReturnFacts],
  );
  const monthlyOrdersByUser = useMemo(
    () => buildMonthlyStacked(filteredFacts, 'salesman_name', () => 1),
    [filteredFacts],
  );
  const monthlyCategories = useMemo(
    () => buildNetMonthlyStacked(filteredFacts, filteredReturnFacts, 'category'),
    [filteredFacts, filteredReturnFacts],
  );
  // Recast into each month's own top sellers — see `buildTopSlots`.
  const monthlyCategoryTop = useMemo(
    () => buildTopSlots(monthlyCategories, 5),
    [monthlyCategories],
  );
  const monthlyCustomers = useMemo(
    () => buildNetMonthlyStacked(filteredFacts, filteredReturnFacts, 'customer_type'),
    [filteredFacts, filteredReturnFacts],
  );
  // Built from the same cross-filtered facts as the chart beside it, so clicking a legend
  // narrows both together.
  const salesCount = useMemo(
    () => buildSalesSeries(filteredFacts, filteredReturnFacts, salesCountGranularity),
    [filteredFacts, filteredReturnFacts, salesCountGranularity],
  );

  const weekdayUsers = useMemo(
    () => buildNetWeekdayAverages(filteredFacts, filteredReturnFacts, 'salesman_name', weekdayGranularity),
    [filteredFacts, filteredReturnFacts, weekdayGranularity],
  );
  const weekdayCategories = useMemo(
    () => buildNetWeekdayAverages(filteredFacts, filteredReturnFacts, 'category'),
    [filteredFacts, filteredReturnFacts],
  );
  // Same treatment as the monthly chart: each weekday keeps its own five, the rest grouped.
  const weekdayCategoryTop = useMemo(
    () => buildTopSlots(weekdayCategories, 5),
    [weekdayCategories],
  );
  const weekdayCustomers = useMemo(
    () => buildNetWeekdayAverages(filteredFacts, filteredReturnFacts, 'customer_type'),
    [filteredFacts, filteredReturnFacts],
  );

  const handleLegendUser = (name) => {
    setCrossFilter((c) => toggleCrossFilter(c, { salesman: name }));
  };
  const handleLegendCategory = (name) => {
    setCrossFilter((c) => toggleCrossFilter(c, { category: name }));
  };
  const handleLegendCustomer = (name) => {
    setCrossFilter((c) => toggleCrossFilter(c, { customerType: name }));
  };

  const clearCrossFilter = () => setCrossFilter(EMPTY_CROSS_FILTER);

  const kpis = analytics?.kpis;
  // Every quantity title names the unit being counted: "Sotilgan kg (bugun)", never "dona" over a
  // chart of grams (UAT 2026-12-02, P2 #5).
  const tu = (key, opts) => td(key, {
    unit: t(`unitsShort.${quantityUnit}`, { ns: 'common' }), ...opts,
  });
  const filterHint = crossFilterSummary(crossFilter);
  const isExecutiveView = canViewMgmt || Boolean(analytics?.company_wide);

  /**
   * One card per on-demand order status, following the Yil/Oy filter.
   *
   * The backend pre-aggregates per (month, status) — a count cannot be re-filtered once it
   * has been summed, so the month split has to survive the trip for the Oy filter to work
   * here the way it already does for the charts.
   *
   * Every status is always rendered, in workflow order, including the ones at zero: the row
   * is a pipeline, and a stage vanishing when it empties would make the shape jump around.
   */
  /** Monthly bars, deliberately unfiltered by Oy — the chart's whole job is to show the
   *  months side by side. */
  const onDemandMonthly = useMemo(
    () => buildOnDemandMonthly(factsInUnit(analytics?.on_demand_order_facts, quantityUnit), {
      sold: td('onDemandSeriesSold'),
      inProcess: td('onDemandSeriesInProcess'),
      cancelled: td('onDemandSeriesCancelled'),
    }),
    [analytics, td, quantityUnit],
  );

  const cbuRateLine = useMemo(() => {
    if (!cbuRate?.rate) return null;
    const rateNum = Number(cbuRate.rate);
    if (!Number.isFinite(rateNum)) return null;
    const dateLabel = cbuRate.rate_date ? formatAppDate(cbuRate.rate_date) : '';
    return t('cbuRateLine', {
      ns: 'dashboard',
      rate: rateNum.toLocaleString(undefined, { maximumFractionDigits: 2 }),
      date: dateLabel,
    });
  }, [cbuRate, t]);

  const tabs = [
    { key: TAB_OVERALL, label: td('tabOverall'), visible: true },
    { key: TAB_FINANCE, label: td('tabFinance'), visible: canViewMgmt },
    { key: TAB_SALES, label: td('tabSales'), visible: true },
    { key: TAB_MARKETING, label: td('tabMarketing'), visible: canViewMarketing },
    { key: TAB_HR, label: td('tabHr'), visible: !targetologView },
    { key: TAB_INVENTORY, label: td('tabInventory'), visible: canViewMgmt },
  ].filter((tb) => tb.visible);

  useEffect(() => {
    if (!tabs.some((tb) => tb.key === activeTab)) {
      setActiveTab(TAB_OVERALL);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs.map((tb) => tb.key).join(',')]);

  if (loading) {
    return <div className="page-container">{td('loading')}</div>;
  }
  if (error) {
    return <div className="page-container error">{error}</div>;
  }

  const chartEmpty = td('noChartData');
  // Plain object, not memoized: this sits below the loading/error returns, where a hook would
  // not run on every render. It is three strings and a closure.
  const categoryChartLabels = {
    others: td('chartOthers'),
    othersCount: (count) => td('chartOthersCount', { count }),
    total: td('chartMonthTotal'),
  };

  const formatRefundSummary = (usd, uzs) => {
    const parts = [];
    if ((usd ?? 0) > 0) {
      parts.push(
        `$${usd.toLocaleString(undefined, { maximumFractionDigits: 0 })}`,
      );
    }
    if ((uzs ?? 0) > 0) {
      parts.push(`${uzs.toLocaleString(undefined, { maximumFractionDigits: 0 })} UZS`);
    }
    return parts.join(' · ');
  };

  return (
    <div className="dashboard dash-bi">
      <header className="dash-header dash-header-page">
        <div>
          <h1>{td('title')}</h1>
          <p className="dash-subtitle">
            {isExecutiveView
              ? td('subtitleExecutive')
              : analytics?.company_wide
                ? td('subtitleCompany')
                : td('subtitleOwn')}
            {filterHint ? ` · ${td('filtered')}: ${filterHint}` : ''}
          </p>
          {cbuRateLine ? <p className="dash-subtitle">{cbuRateLine}</p> : null}
        </div>
        <div className="dash-filters">
          <label>
            {t('filters.year', { ns: 'common' })}
            <select value={year} onChange={(e) => setYear(parseInt(e.target.value, 10))}>
              {(analytics?.available_years || [year]).map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('filters.month', { ns: 'common' })}
            <select value={month} onChange={(e) => setMonth(e.target.value)}>
              {monthOptions.map((o) => (
                <option key={o.value || 'all'} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          {/* Shown only when there is a choice: a pieces-only shop's dashboard is unchanged. */}
          {availableUnits.length > 1 ? (
            <label>
              {td('mgmt.quantityUnit')}
              <select value={quantityUnit} onChange={(e) => setQuantityUnit(e.target.value)}>
                {availableUnits.map((u) => (
                  <option key={u} value={u}>{t(`units.${u}`, { ns: 'common' })}</option>
                ))}
              </select>
            </label>
          ) : null}
          {filterHint ? (
            <button type="button" className="dash-clear-filter" onClick={clearCrossFilter}>
              {td('clearChartFilters')}
            </button>
          ) : null}
        </div>
      </header>

      {tabs.length > 1 ? (
        <div className="dash-tab-bar" role="tablist" aria-label={td('title')}>
          {tabs.map((tb) => (
            <button
              key={tb.key}
              type="button"
              role="tab"
              aria-selected={activeTab === tb.key}
              className={activeTab === tb.key ? 'dash-tab active' : 'dash-tab'}
              onClick={() => setActiveTab(tb.key)}
            >
              {tb.label}
            </button>
          ))}
        </div>
      ) : null}

      {activeTab === TAB_OVERALL && (
        <>
          <section className="dash-kpi-row">
            <KpiCard
              label={tu('soldUnitsToday')}
              value={formatQuantity(kpiQuantity(kpis, 'net_sold_units_by_unit', 'net_sold_units', quantityUnit))}
              sub={
                // Always the unfinished count, so the line means the same thing every day
                // rather than changing character whenever something sold today came back.
                // Nothing is lost by dropping the returns note: the value above is already the
                // net figure, and "Qaytarishlar (bugun)" carries the returns in its own card.
                //
                // Counts sales, not units — a single sale of five shirts is one unfinished sale.
                td('unfinishedSalesToday', { n: (kpis?.open_sales_today ?? 0).toLocaleString() })
              }
            />
            {!targetologView ? (
              <KpiCard
                label={td('salesRevenueTodayUsd')}
                value={`$${(kpis?.net_revenue_usd ?? kpis?.revenue_usd ?? 0).toLocaleString(undefined, {
                  minimumFractionDigits: 0,
                  maximumFractionDigits: 0,
                })}`}
                sub={
                  (kpis?.refunds_usd ?? 0) > 0
                    ? td('netRevenueSub', { refunds: formatRefundSummary(kpis?.refunds_usd, 0) })
                    : null
                }
              />
            ) : null}
            {!targetologView ? (
              <KpiCard
                label={td('salesRevenueTodayUzs')}
                value={`${(kpis?.net_revenue_uzs ?? kpis?.revenue_uzs ?? 0).toLocaleString(undefined, {
                  maximumFractionDigits: 0,
                })} UZS`}
                sub={
                  (kpis?.refunds_uzs ?? 0) > 0
                    ? td('netRevenueSub', { refunds: formatRefundSummary(0, kpis?.refunds_uzs) })
                    : null
                }
              />
            ) : null}
            <KpiCard
              label={td('ordersToday')}
              value={(kpis?.total_orders ?? 0).toLocaleString()}
            />
            <KpiCard
              label={td('returnsToday')}
              value={formatQuantity(kpiQuantity(kpis, 'returns_by_unit', 'total_returns', quantityUnit))}
              sub={
                !targetologView && ((kpis?.refunds_usd ?? 0) > 0 || (kpis?.refunds_uzs ?? 0) > 0)
                  ? td('returnsRefundSub', {
                      refunds: formatRefundSummary(kpis?.refunds_usd, kpis?.refunds_uzs),
                    })
                  : tu('returnedUnits')
              }
            />
          </section>

          {canViewMgmt ? (
            <section className="mgmt-section">
              <MoneyBalanceCards data={mgmtData} />
              <div className="mgmt-grid">
                <NetProfitChart data={mgmtData} />
                <MarketingPerItemChart
                  data={mgmtData}
                  marketingGranularity={marketingGranularity}
                  setMarketingGranularity={setMarketingGranularity}
                />
              </div>
            </section>
          ) : null}
        </>
      )}

      {activeTab === TAB_FINANCE && canViewMgmt && (
        <section className="mgmt-section">
          <MoneyBalanceCards data={mgmtData} />
          <FinanceCards data={mgmtData} turnoverLoading={turnoverLoading || mgmtLoading} />
          <FinanceCharts
            data={mgmtData}
            expensesGranularity={expensesGranularity}
            setExpensesGranularity={setExpensesGranularity}
            onSalesIncomeGranularityChange={setSalesIncomeGranularity}
          />
        </section>
      )}

      {activeTab === TAB_SALES && (
        <>
          {/* The status-card row and its heading are gone; the chart carries its own title
              and now shows the same breakdown across every month instead of one period. */}
          <section className="dash-section">
            <div className="mgmt-charts-grid">
              <OnDemandMonthlyChart
                title={td('onDemandMonthlyChart')}
                hint={tu('onDemandMonthlyHint')}
                data={onDemandMonthly.data}
                keys={onDemandMonthly.keys}
                totalLabel={td('onDemandSeriesTotal')}
              />
            </div>
          </section>

          <section className="dash-section">
            <h2 className="dash-section-title">{td('monthlyPerformance')}</h2>
            <p className="dash-section-hint">{td('monthlyHint')}</p>
            <p className="dash-section-hint">{td('returnsChartHint')}</p>
            <div className="dash-charts-row">
              {!targetologView ? (
                <CategoryTopSlotsChart
                  emptyLabel={chartEmpty}
                  title={tu('chartUnitsByCategory')}
                  series={monthlyCategoryTop}
                  labels={categoryChartLabels}
                  onLegendClick={handleLegendCategory}
                  activeCross={crossFilter.category}
                />
              ) : null}
              <SalesCountChart
                title={tu('salesCountChart')}
                data={salesCount}
                granularity={salesCountGranularity}
                onGranularityChange={setSalesCountGranularity}
                labels={{
                  weekly: td('mgmt.weekly'),
                  monthly: td('mgmt.monthly'),
                  sales: tu('salesCountSeries'),
                }}
              />
            </div>
          </section>

          <section className="dash-section">
            <h2 className="dash-section-title">{td('weekdayAverages')}</h2>
            <p className="dash-section-hint">{tu('weekdayHint')}</p>
            <div className="dash-charts-row">
              {!targetologView ? (
                <CategoryTopSlotsChart
                  emptyLabel={chartEmpty}
                  title={tu('chartAvgByCategory')}
                  series={weekdayCategoryTop}
                  labels={categoryChartLabels}
                  xKey="weekday_label"
                  allowDecimals
                  onLegendClick={handleLegendCategory}
                  activeCross={crossFilter.category}
                />
              ) : null}
              <ChartPanel
                emptyLabel={chartEmpty}
                title={tu('chartAvgByCustomer')}
                data={weekdayCustomers.data}
                seriesKeys={weekdayCustomers.keys}
                xKey="weekday_label"
                chartType="bar"
                onLegendClick={handleLegendCustomer}
                activeCross={crossFilter.customerType}
              />
            </div>
          </section>

          {canViewMgmt ? (
            <section className="mgmt-section">
              <SalesMgmtCharts data={mgmtData} />
              <TopProductsBlock
                data={mgmtData}
                granularity={topProductsGranularity}
                onGranularityChange={setTopProductsGranularity}
              />
            </section>
          ) : null}
        </>
      )}

      {activeTab === TAB_MARKETING && canViewMarketing && (
        <>
          <section className="dash-section">
            <div className="dash-charts-row">
              <ChartPanel
                emptyLabel={chartEmpty}
                title={td('chartNewVsExisting')}
                data={monthlyCustomers.data}
                seriesKeys={monthlyCustomers.keys}
                xKey="monthLabel"
                chartType="area"
                onLegendClick={handleLegendCustomer}
                activeCross={crossFilter.customerType}
                // Series are sorted alphabetically, so the stack is New below Old. The hover
                // reads the other way round — the returning customers first, then the new ones.
                reverseTooltip
              />
            </div>
          </section>
          <section className="mgmt-section">
            <MarketingCharts
              data={mgmtData}
              marketingGranularity={marketingGranularity}
              setMarketingGranularity={setMarketingGranularity}
              customerGranularity={marketingCustomerGranularity}
              setCustomerGranularity={setMarketingCustomerGranularity}
            />
          </section>
        </>
      )}

      {activeTab === TAB_HR && !targetologView && (
        <>
          <PenaltyDashboardCard />
          <section className="dash-section">
            <h2 className="dash-section-title">{td('monthlyPerformance')}</h2>
            <div className="dash-charts-row">
              <ChartPanel
                emptyLabel={chartEmpty}
                title={tu('chartUnitsByUser')}
                data={monthlyUsers.data}
                seriesKeys={monthlyUsers.keys}
                xKey="monthLabel"
                chartType="bar"
                onLegendClick={handleLegendUser}
                activeCross={crossFilter.salesman}
              />
              <ChartPanel
                emptyLabel={chartEmpty}
                title={td('chartOrdersByUser')}
                data={monthlyOrdersByUser.data}
                seriesKeys={monthlyOrdersByUser.keys}
                xKey="monthLabel"
                chartType="bar"
                onLegendClick={handleLegendUser}
                activeCross={crossFilter.salesman}
              />
            </div>
          </section>
          <section className="dash-section">
            <h2 className="dash-section-title">{td('weekdayAverages')}</h2>
            <div className="dash-charts-row">
              <ChartPanel
                emptyLabel={chartEmpty}
                title={tu('chartAvgByUser')}
                data={weekdayUsers.data}
                seriesKeys={weekdayUsers.keys}
                xKey="weekday_label"
                chartType="weekday"
                // Everyone who sold nothing on that weekday is left out of the hover, so the
                // people who did sell are not buried under a column of zeroes.
                hideZeroSeries
                onLegendClick={handleLegendUser}
                activeCross={crossFilter.salesman}
                controls={
                  <ToggleGroup
                    value={weekdayGranularity}
                    onChange={setWeekdayGranularity}
                    options={[
                      { value: 'weekly', label: td('mgmt.weekly') },
                      { value: 'monthly', label: td('mgmt.monthly') },
                    ]}
                  />
                }
              />
              {/*
                Margin sits beside the weekday averages rather than in a section of its own
                below: the pair answers one question about a salesman — when they shift stock,
                and what that stock earned — and the row was half empty without it.
              */}
              {canViewMgmt ? (
                <ManagerMarginChart
                  data={mgmtData}
                  granularity={managerMarginGranularity}
                  onGranularityChange={setManagerMarginGranularity}
                />
              ) : null}
            </div>
          </section>
        </>
      )}

      {activeTab === TAB_INVENTORY && canViewMgmt && (
        <section className="mgmt-section">
          <InventoryCharts
            data={mgmtData}
            onInventoryValueGranularityChange={setInventoryValueGranularity}
          />
        </section>
      )}
    </div>
  );
};

export default DashboardModern;
