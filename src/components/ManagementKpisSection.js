import React, { useMemo } from 'react';
import {
  Area,
  AreaChart,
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
import { CHART_PALETTE, round1 } from '../utils/dashboardAnalytics';
import useAppTranslation from '../hooks/useAppTranslation';
import {
  axisTick,
  axisWidth,
  chartHeight,
  useNarrowCharts,
} from './dashboardCharts';

/**
 * `{ unit }` for a title that names what is being counted (UAT 2026-12-02, P2 #5). The server
 * echoes the unit the page asked for as `quantity_unit`; an older payload means pieces.
 */
export const unitOpts = (t, data) => ({
  unit: t(`unitsShort.${data?.quantity_unit || 'piece'}`, { ns: 'common' }),
});

export function fmtUsd(n) {
  return `$${(n ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

export function fmtPct(n) {
  if (n == null || Number.isNaN(n)) return 'N/A';
  return `${n.toFixed(1)}%`;
}

export function ToggleGroup({ options, value, onChange }) {
  return (
    <div className="mgmt-toggle-group">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={value === o.value ? 'mgmt-toggle active' : 'mgmt-toggle'}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function MgmtCard({ label, value, sub }) {
  return (
    <div className="mgmt-kpi-card">
      <div className="mgmt-kpi-label">{label}</div>
      <div className="mgmt-kpi-value">{value}</div>
      {sub ? <div className="mgmt-kpi-sub">{sub}</div> : null}
    </div>
  );
}

export function MgmtChart({ title, children, controls }) {
  return (
    <div className="mgmt-chart-card">
      <div className="mgmt-chart-head">
        <h4>{title}</h4>
        {controls || null}
      </div>
      {children}
    </div>
  );
}

export const tooltipStyle = {
  background: '#fff',
  border: '1px solid #e2e8f0',
  borderRadius: 8,
  fontSize: 13,
};

export function productLabel(p) {
  return [p.category_type, p.brand, p.model, p.color].filter(Boolean).join(' · ');
}

export function useManagerChartData(data, granularity = 'monthly') {
  // Both series arrive in one payload, so switching is a re-render rather than a refetch.
  const managerSeries =
    granularity === 'weekly'
      ? data?.manager_margin_weekly || data?.manager_margin_monthly
      : data?.manager_margin_monthly;
  const managerChartData = useMemo(() => {
    const managerKeys = managerSeries?.periods || managerSeries?.months || [];
    if (!managerSeries?.series?.length || !managerKeys.length) return [];
    return managerKeys.map((ml, idx) => {
      const row = { monthLabel: ml };
      managerSeries.series.forEach((s) => {
        row[s.manager] = s[ml] ?? 0;
      });
      return row;
    });
  }, [managerSeries]);
  const managerNames = managerSeries?.series?.map((s) => s.manager) || [];
  return { managerChartData, managerNames };
}

export function MgmtFilterBar({ year, setYear, month, setMonth, availableYears, monthOptions, t }) {
  return (
    <div className="mgmt-section-header">
      <div className="mgmt-filters">
        <label>
          {t('filters.year', { ns: 'common' })}
          <select value={year} onChange={(e) => setYear(parseInt(e.target.value, 10))}>
            {(availableYears || [year]).map((y) => (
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
      </div>
    </div>
  );
}

export function MoneyBalanceCards({ data }) {
  const { t } = useAppTranslation(['dashboard', 'common']);
  return (
    <div className="mgmt-cards-row">
      <MgmtCard
        label={t('mgmt.totalUsdBalance')}
        value={fmtUsd(data?.money_balance?.total_usd)}
        sub={t('mgmt.sameAsMoneyBalance')}
      />
      <MgmtCard
        label={t('mgmt.totalUzsBalance')}
        value={(data?.money_balance?.total_uzs ?? 0).toLocaleString()}
        sub={t('mgmt.nativeUzsTotal')}
      />
    </div>
  );
}

export function FinanceCards({ data, turnoverLoading }) {
  const { t } = useAppTranslation(['dashboard', 'common']);
  const snapshot = data?.snapshot;
  return (
    <div className="mgmt-cards-row">
      <MgmtCard
        label={t('mgmt.capitalTurnover')}
        value={
          turnoverLoading || data?.turnover_pending
            ? '…'
            : snapshot?.capital_turnover?.value_na
              ? 'N/A'
              : (snapshot?.capital_turnover?.value ?? 0).toFixed(2)
        }
        sub={
          turnoverLoading || data?.turnover_pending
            ? t('mgmt.loadingAssets')
            : snapshot?.capital_turnover?.month_label || t('mgmt.latestMonth')
        }
      />
      <MgmtCard
        label={t('mgmt.roi')}
        value={
          turnoverLoading || data?.turnover_pending
            ? '…'
            : snapshot?.roi?.value_na
              ? 'N/A'
              : fmtPct(snapshot?.roi?.value)
        }
        sub={
          turnoverLoading || data?.turnover_pending
            ? t('mgmt.loadingAssets')
            : snapshot?.roi?.month_label || t('mgmt.latestMonth')
        }
      />
    </div>
  );
}

export function NetProfitChart({ data }) {
  const { t } = useAppTranslation(['dashboard', 'common']);
  // Phone sizing. Above 600px `narrow` is false and every figure below is the desktop
  // one, so this tab renders exactly as it did.
  const narrow = useNarrowCharts();
  return (
    <MgmtChart title={t('mgmt.netProfitMonthly')}>
      <ResponsiveContainer width="100%" height={chartHeight(narrow, 240)}>
        <LineChart data={data?.net_profit_monthly || []}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis dataKey="month_label" tick={axisTick(narrow, 12)} />
          <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} />
          <Tooltip contentStyle={tooltipStyle} formatter={(v) => fmtUsd(v)} />
          <Line
            type="monotone"
            dataKey="net_profit_usd"
            name={t('mgmt.netProfit')}
            stroke="#2563eb"
            strokeWidth={2}
            dot={{ r: 3 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </MgmtChart>
  );
}

export function FinanceCharts({
  data,
  expensesGranularity,
  setExpensesGranularity,
  onSalesIncomeGranularityChange,
}) {
  const { t } = useAppTranslation(['dashboard', 'common']);
  // Phone sizing. Above 600px `narrow` is false and every figure below is the desktop
  // one, so this tab renders exactly as it did.
  const narrow = useNarrowCharts();
  return (
    <div className="mgmt-grid">
      <MgmtChart title={t('mgmt.netProfitMonthly')}>
        <ResponsiveContainer width="100%" height={chartHeight(narrow, 240)}>
          <LineChart data={data?.net_profit_monthly || []}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="month_label" tick={axisTick(narrow, 12)} />
            <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v) => fmtUsd(v)} />
            <Line
              type="monotone"
              dataKey="net_profit_usd"
              name={t('mgmt.netProfit')}
              stroke="#2563eb"
              strokeWidth={2}
              dot={{ r: 3 }}
            />
          </LineChart>
        </ResponsiveContainer>
      </MgmtChart>

      <MgmtChart
        title={t('mgmt.salesIncome')}
        controls={
          <ToggleGroup
            value={data?.sales_income_series?.granularity || 'monthly'}
            onChange={onSalesIncomeGranularityChange}
            options={[
              { value: 'daily', label: t('mgmt.daily') },
              { value: 'weekly', label: t('mgmt.weekly') },
              { value: 'monthly', label: t('mgmt.monthly') },
            ]}
          />
        }
      >
        {/* **What sales brought in, and nothing else.** This replaced a three-series cash-flow
            chart on 2026-11-26: that one drew every movement of cash, so most of its Kirim bar
            was currency conversions, owner contributions and supplier refunds rather than sales.
            Money out and the net line went with it, on the owner's instruction.

            The toggle reads its state from the **answer**, not from the local state, so the
            chart cannot label a daily series as monthly while a request is in flight — the same
            arrangement the inventory-value chart below uses, and the reason the picker lives in
            `controls` rather than beside the hint. */}
        <p className="dash-section-hint">{t('mgmt.salesIncomeHint')}</p>
        <ResponsiveContainer width="100%" height={chartHeight(narrow, 260)}>
          <BarChart data={data?.sales_income_series?.points || []}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="period" tick={axisTick(narrow, 11)} />
            <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} />
            <Tooltip
              contentStyle={tooltipStyle}
              formatter={(value) => [fmtUsd(value), t('mgmt.salesIncome')]}
            />
            <Bar dataKey="income_usd" name={t('mgmt.salesIncome')} fill="#10b981" />
          </BarChart>
        </ResponsiveContainer>
      </MgmtChart>

      <MgmtChart
        title={t('mgmt.otherExpenses')}
        controls={
          <ToggleGroup
            value={expensesGranularity}
            onChange={setExpensesGranularity}
            options={[
              { value: 'daily', label: t('mgmt.daily') },
              { value: 'weekly', label: t('mgmt.weekly') },
              { value: 'monthly', label: t('mgmt.monthly') },
            ]}
          />
        }
      >
        <ResponsiveContainer width="100%" height={chartHeight(narrow, 240)}>
          <LineChart data={data?.other_expenses_trend?.points || []}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="period" tick={axisTick(narrow, 11)} />
            <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} />
            <Tooltip
              contentStyle={tooltipStyle}
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null;
                const p = payload[0]?.payload;
                return (
                  <div style={tooltipStyle}>
                    <div>
                      <strong>{label}</strong>
                    </div>
                    <div>
                      {t('mgmt.tooltipTotalUsd')} {fmtUsd(p?.total_usd)}
                    </div>
                    {(p?.usd_native ?? 0) > 0 && (
                      <div>
                        {t('mgmt.tooltipUsdExpenses')} {fmtUsd(p.usd_native)}
                      </div>
                    )}
                    {(p?.uzs_native ?? 0) > 0 && (
                      <div>
                        {t('mgmt.tooltipUzsExpenses')} {round1(p.uzs_native).toLocaleString()} UZS
                      </div>
                    )}
                  </div>
                );
              }}
            />
            <Line
              type="monotone"
              dataKey="total_usd"
              name={t('mgmt.totalUsd')}
              stroke="#dc2626"
              strokeWidth={2}
              dot={{ r: 2 }}
            />
          </LineChart>
        </ResponsiveContainer>
      </MgmtChart>

      <MgmtChart title={t('mgmt.capitalTurnoverMonthly')}>
        <ResponsiveContainer width="100%" height={chartHeight(narrow, 220)}>
          <LineChart data={data?.capital_turnover_monthly || []}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="month_label" tick={axisTick(narrow, 12)} />
            <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} />
            <Tooltip contentStyle={tooltipStyle} formatter={round1} />
            <Line
              type="monotone"
              dataKey="value"
              name={t('mgmt.turnover')}
              stroke="#0891b2"
              strokeWidth={2}
            />
          </LineChart>
        </ResponsiveContainer>
      </MgmtChart>

      <MgmtChart title={t('mgmt.roiMonthly')}>
        <ResponsiveContainer width="100%" height={chartHeight(narrow, 220)}>
          <LineChart data={data?.roi_monthly || []}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="month_label" tick={axisTick(narrow, 12)} />
            <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} unit="%" />
            <Tooltip
              contentStyle={tooltipStyle}
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null;
                const p = payload[0]?.payload;
                return (
                  <div style={tooltipStyle}>
                    <div>
                      <strong>{label}</strong>
                    </div>
                    <div>
                      {t('mgmt.netProfitTooltip')} {fmtUsd(p?.net_profit_usd)}
                    </div>
                    <div>
                      {t('mgmt.beginningAssets')} {fmtUsd(p?.beginning_assets_usd)}
                    </div>
                    <div>
                      {t('mgmt.roiLabel')} {p?.value_na ? 'N/A' : fmtPct(p?.value)}
                    </div>
                  </div>
                );
              }}
            />
            <Line type="monotone" dataKey="value" name={t('mgmt.roiMonthly')} stroke="#7c3aed" strokeWidth={2} />
          </LineChart>
        </ResponsiveContainer>
      </MgmtChart>
    </div>
  );
}

export function MarketingPerItemChart({ data, marketingGranularity, setMarketingGranularity }) {
  const { t } = useAppTranslation(['dashboard', 'common']);
  // Phone sizing. Above 600px `narrow` is false and every figure below is the desktop
  // one, so this tab renders exactly as it did.
  const narrow = useNarrowCharts();
  // The server switches this chart's basis once anything is sold by kg, g or m (spec §15.8):
  // marketing per completed sale and its share of revenue, never money divided by a sum of
  // unlike quantities. A pieces-only shop keeps "per sold item" exactly as before.
  const points = data?.marketing_per_sold_item?.points || [];
  const perSale = points.some((pt) => pt.basis === 'per_sale');
  return (
    <MgmtChart
      title={perSale ? t('mgmt.marketingPerSale') : t('mgmt.marketingPerItem')}
      controls={
        <ToggleGroup
          value={marketingGranularity}
          onChange={setMarketingGranularity}
          options={[
            { value: 'weekly', label: t('mgmt.weekly') },
            { value: 'monthly', label: t('mgmt.monthly') },
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height={chartHeight(narrow, 240)}>
        <BarChart data={points}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis dataKey="period" tick={axisTick(narrow, 11)} />
          <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} />
          <Tooltip
            contentStyle={tooltipStyle}
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0]?.payload;
              return (
                <div style={tooltipStyle} className="mgmt-tooltip">
                  <div>
                    <strong>{label}</strong>
                  </div>
                  <div>
                    {t('mgmt.marketing')} {fmtUsd(p?.marketing_expenses_usd)}
                  </div>
                  {perSale ? (
                    <>
                      <div>
                        {t('mgmt.salesCount')} {p?.sales_count ?? 0}
                      </div>
                      <div>
                        {t('mgmt.perSale')}{' '}
                        {p?.value_na ? 'N/A' : fmtUsd(p?.value)}
                      </div>
                      <div>
                        {t('mgmt.marketingRatio')}{' '}
                        {p?.marketing_ratio_pct == null ? 'N/A' : `${round1(p.marketing_ratio_pct)}%`}
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        {t('mgmt.soldUnits', unitOpts(t, data))} {round1(p?.sold_units)}
                      </div>
                      <div>
                        {t('mgmt.perItem')}{' '}
                        {p?.value_na ? 'N/A' : fmtUsd(p?.value)}
                      </div>
                    </>
                  )}
                </div>
              );
            }}
          />
          <Bar
            dataKey="value"
            name={perSale ? t('mgmt.usdPerSale') : t('mgmt.usdPerUnit', unitOpts(t, data))}
            fill="#10b981"
          />
        </BarChart>
      </ResponsiveContainer>
    </MgmtChart>
  );
}

function MarketingPerCustomerChart({ data, granularity = 'weekly', onGranularityChange }) {
  const { t } = useAppTranslation(['dashboard', 'common']);
  // Phone sizing. Above 600px `narrow` is false and every figure below is the desktop
  // one, so this tab renders exactly as it did.
  const narrow = useNarrowCharts();
  return (
    <MgmtChart
      title={t('mgmt.marketingPerCustomer')}
      controls={
        onGranularityChange ? (
          <ToggleGroup
            value={granularity}
            onChange={onGranularityChange}
            options={[
              { value: 'weekly', label: t('mgmt.weekly') },
              { value: 'monthly', label: t('mgmt.monthly') },
            ]}
          />
        ) : null
      }
    >
      <ResponsiveContainer width="100%" height={chartHeight(narrow, 240)}>
        <BarChart data={data?.marketing_per_new_customer_weekly || []}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis dataKey="period" tick={axisTick(narrow, 11)} />
          <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} />
          <Tooltip
            contentStyle={tooltipStyle}
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0]?.payload;
              return (
                <div style={tooltipStyle}>
                  <div>
                    <strong>{label}</strong>
                  </div>
                  <div>
                    {t('mgmt.marketing')} {fmtUsd(p?.marketing_expenses_usd)}
                  </div>
                  <div>
                    {t('mgmt.newCustomers')} {round1(p?.new_customers)}
                  </div>
                  <div>
                    {t('mgmt.perCustomer')} {p?.value_na ? 'N/A' : fmtUsd(p?.value)}
                  </div>
                </div>
              );
            }}
          />
          <Bar dataKey="value" name={t('mgmt.usdPerCustomer')} fill="#6366f1" />
        </BarChart>
      </ResponsiveContainer>
    </MgmtChart>
  );
}

/**
 * The two marketing efficiency charts, side by side.
 *
 * Per-sold-item also appears on the Umumiy tab beside net profit, where it was deliberately put
 * so the two headline efficiency numbers sit together. It is the same component reading the same
 * payload in both places — rendered twice, not duplicated, so the two cannot drift.
 *
 * `mgmt-grid`, not `mgmt-charts-grid`: the latter has no CSS rule anywhere in the project, so a
 * second child under it would simply stack beneath the first instead of sitting beside it.
 */
export function MarketingCharts({
  data,
  marketingGranularity,
  setMarketingGranularity,
  customerGranularity,
  setCustomerGranularity,
}) {
  return (
    <div className="mgmt-grid">
      <MarketingPerItemChart
        data={data}
        marketingGranularity={marketingGranularity}
        setMarketingGranularity={setMarketingGranularity}
      />
      <MarketingPerCustomerChart
        data={data}
        granularity={customerGranularity}
        onGranularityChange={setCustomerGranularity}
      />
    </div>
  );
}

/**
 * Gross margin per salesman, weekly or monthly.
 *
 * Exported on its own rather than wrapped in a section, because it sits on the Xodim tab beside
 * the weekday averages: the two together are the whole picture of a salesman — which days they
 * shift stock on, and what that stock actually earned. It used to sit in a section of its own
 * below them, with half the row beside the weekday chart left empty.
 */
export function ManagerMarginChart({
  data,
  granularity = 'monthly',
  onGranularityChange,
  // Matches `ChartPanel`, which it now sits beside. Left at the management default of 240 the
  // plot would stop short of its neighbour's, and the grid stretches both cards to one height —
  // so the difference shows up as dead space under this one rather than as a smaller chart.
  height = 280,
}) {
  const { t } = useAppTranslation(['dashboard', 'common']);
  // Phone sizing. Above 600px `narrow` is false and every figure below is the desktop
  // one, so this tab renders exactly as it did.
  const narrow = useNarrowCharts();
  const { managerChartData, managerNames } = useManagerChartData(data, granularity);
  return (
    <MgmtChart
      title={t('mgmt.managerMargin')}
      controls={
        onGranularityChange ? (
          <ToggleGroup
            value={granularity}
            onChange={onGranularityChange}
            options={[
              { value: 'weekly', label: t('mgmt.weekly') },
              { value: 'monthly', label: t('mgmt.monthly') },
            ]}
          />
        ) : null
      }
    >
      <ResponsiveContainer width="100%" height={chartHeight(narrow, height)}>
        <LineChart data={managerChartData}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis dataKey="monthLabel" tick={axisTick(narrow, 12)} />
          <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} />
          <Tooltip contentStyle={tooltipStyle} formatter={round1} />
          <Legend wrapperStyle={{ fontSize: narrow ? 10 : 11 }} />
          {managerNames.map((name, i) => (
            <Line
              key={name}
              type="monotone"
              dataKey={name}
              stroke={CHART_PALETTE[i % CHART_PALETTE.length]}
              strokeWidth={2}
              dot={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </MgmtChart>
  );
}

export function InventoryCharts({ data, onInventoryValueGranularityChange }) {
  const { t } = useAppTranslation(['dashboard', 'common']);
  // Phone sizing. Above 600px `narrow` is false and every figure below is the desktop
  // one, so this tab renders exactly as it did.
  const narrow = useNarrowCharts();
  return (
    <>
      <div className="mgmt-cards-row">
        <MgmtCard
          label={t('mgmt.paidNotReceived')}
          value={(data?.paid_not_received_units ?? 0).toLocaleString()}
          sub={t('mgmt.paidNotReceivedSub', unitOpts(t, data))}
        />
      </div>
      <div className="mgmt-charts-grid">
        <MgmtChart
          title={t('mgmt.inventoryValue')}
          controls={
            <ToggleGroup
              value={data?.inventory_value_series?.granularity || 'monthly'}
              onChange={onInventoryValueGranularityChange}
              options={[
                { value: 'weekly', label: t('mgmt.weekly') },
                { value: 'monthly', label: t('mgmt.monthly') },
              ]}
            />
          }
        >
          {/* The value of the shelf at each period **end**, from the same FIFO valuation the
              balance sheet's inventory line uses. The current period is deliberately absent: it
              has not finished, and a closing figure for a period that has not closed is not one.
              The toggle reads its own state from the answer rather than from the local toggle, so
              the chart cannot label a weekly series as monthly while a request is in flight. */}
          <p className="dash-section-hint">{t('mgmt.inventoryValueHint')}</p>
          <ResponsiveContainer width="100%" height={chartHeight(narrow, 260)}>
            <AreaChart data={data?.inventory_value_series?.points || []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="period" tick={axisTick(narrow, 11)} />
              <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} />
              <Tooltip
                contentStyle={tooltipStyle}
                formatter={(value) => [fmtUsd(value), t('mgmt.inventoryValue')]}
              />
              <Area
                type="monotone"
                dataKey="value_usd"
                stroke="#0ea5e9"
                fill="#e0f2fe"
                strokeWidth={2}
              />
            </AreaChart>
          </ResponsiveContainer>
        </MgmtChart>

        <MgmtChart title={t('mgmt.slowInventory', unitOpts(t, data))}>
          <ResponsiveContainer width="100%" height={chartHeight(narrow, 240)}>
            <BarChart data={data?.inventory_aging_monthly || []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="month_label" tick={axisTick(narrow, 12)} />
              <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} allowDecimals={false} />
              <Tooltip contentStyle={tooltipStyle} formatter={round1} />
              <Legend wrapperStyle={{ fontSize: narrow ? 10 : 11 }} />
              <Bar dataKey="age_3_5" name={t('mgmt.age3_5')} stackId="age" fill="#f59e0b" />
              <Bar dataKey="age_5_8" name={t('mgmt.age5_8')} stackId="age" fill="#ea580c" />
              <Bar dataKey="age_8_plus" name={t('mgmt.age8plus')} stackId="age" fill="#b91c1c" />
            </BarChart>
          </ResponsiveContainer>
        </MgmtChart>
      </div>
    </>
  );
}

export function SalesMgmtCharts({ data }) {
  const { t } = useAppTranslation(['dashboard', 'common']);
  // Phone sizing. Above 600px `narrow` is false and every figure below is the desktop
  // one, so this tab renders exactly as it did.
  const narrow = useNarrowCharts();
  return (
    <div className="mgmt-charts-grid">
      <MgmtChart title={t('mgmt.shopVsDelivery', unitOpts(t, data))}>
        <ResponsiveContainer width="100%" height={chartHeight(narrow, 240)}>
          <BarChart data={data?.shop_vs_delivery_monthly || []}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="month_label" tick={axisTick(narrow, 12)} />
            <YAxis width={axisWidth(narrow)} tick={axisTick(narrow, 12)} allowDecimals={false} />
            <Tooltip contentStyle={tooltipStyle} formatter={round1} />
            <Legend wrapperStyle={{ fontSize: narrow ? 10 : 11 }} />
            <Bar dataKey="shop" name={t('mgmt.shop')} stackId="a" fill="#0ea5e9" />
            <Bar dataKey="delivery" name={t('mgmt.delivery')} stackId="a" fill="#8b5cf6" />
          </BarChart>
        </ResponsiveContainer>
      </MgmtChart>

      <MgmtChart title={t('mgmt.returnsMonthly')}>
        <ResponsiveContainer width="100%" height={chartHeight(narrow, 240)}>
          <BarChart data={data?.returns_monthly || []}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="month_label" tick={axisTick(narrow, 12)} />
            <YAxis
              width={axisWidth(narrow)}
              yAxisId="units"
              tick={axisTick(narrow, 12)}
              allowDecimals={false}
            />
            <YAxis
              width={axisWidth(narrow)}
              yAxisId="usd"
              orientation="right"
              tick={axisTick(narrow, 12)}
              tickFormatter={(v) => `$${round1(v)}`}
            />
            <Tooltip
              contentStyle={tooltipStyle}
              formatter={(value, name) =>
                name === t('mgmt.refundsUsd') ? fmtUsd(value) : round1(value)
              }
            />
            <Legend wrapperStyle={{ fontSize: narrow ? 10 : 11 }} />
            <Bar
              yAxisId="units"
              dataKey="returned_units"
              name={t('mgmt.returnedUnits', unitOpts(t, data))}
              fill="#f59e0b"
            />
            <Bar
              yAxisId="usd"
              dataKey="refunds_usd"
              name={t('mgmt.refundsUsd')}
              fill="#dc2626"
            />
          </BarChart>
        </ResponsiveContainer>
      </MgmtChart>
    </div>
  );
}

export function TopProductsBlock({ data, granularity, onGranularityChange }) {
  const { t } = useAppTranslation(['dashboard', 'common']);
  return (
    <div className="mgmt-chart-card mgmt-top-products mgmt-top-products-wide">
      {/*
        The toggle only appears when a caller supplies a handler, so the Legacy dashboard's own
        copy of this card is untouched and keeps the monthly window it has always shown.
      */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <h4 style={{ margin: 0 }}>{t('mgmt.top5Products')}</h4>
        {onGranularityChange ? (
          <ToggleGroup
            value={granularity || 'monthly'}
            onChange={onGranularityChange}
            options={[
              { value: 'weekly', label: t('mgmt.weekly') },
              { value: 'monthly', label: t('mgmt.monthly') },
            ]}
          />
        ) : null}
      </div>
      {!(data?.top_products_by_month?.length) ? (
        <p className="mgmt-empty">{t('mgmt.noSalesInPeriod')}</p>
      ) : (
        <div className="mgmt-top-products-grid">
          {data.top_products_by_month.map((block) => (
            <div key={`${block.year}-${block.month}`} className="mgmt-top-products-month">
              <h5>{block.month_label}</h5>
              {!block.products?.length ? (
                <p className="mgmt-empty mgmt-empty-compact">{t('mgmt.noSales')}</p>
              ) : (
                <ol className="mgmt-product-list mgmt-product-list-compact">
                  {block.products.map((p, i) => (
                    <li key={`${block.month}-${p.brand}-${p.model}-${i}`}>
                      <span className="mgmt-rank mgmt-rank-compact">{i + 1}</span>
                      <span className="mgmt-product-detail">{productLabel(p)}</span>
                      <span className="mgmt-product-units">{p.units}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
