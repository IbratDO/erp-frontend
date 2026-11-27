/**
 * The Finance tab's sales-income chart — the chart that replaced the three-series cash-flow one
 * on 2026-11-26, on the owner's instruction: show only the income from sales, with a daily /
 * weekly / monthly picker.
 *
 * **Source-reading tests, and that is deliberate.** The backend half is covered by
 * `test_dashboard_new_charts.TheSalesIncomeChart`, which measures the figures. What can go wrong
 * on this side is wiring: a toggle that moves and refetches nothing, a chart still reading a key
 * the server no longer sends, a locale string left behind for a chart that is gone. None of those
 * throw, and a render test would pass through all three.
 *
 * The one that has actually happened in this file before is the dependency list: the hook's own
 * comment records that `inventoryValueGranularity` was missing from it, which made that toggle
 * change local state, re-render, and show the same data back.
 */
import fs from 'fs';
import path from 'path';

const SRC = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

const SECTION = read('components/ManagementKpisSection.js');
const HOOK = read('hooks/useManagementKpisData.js');
const PAGE = read('pages/DashboardModern.js');
const LANGS = ['uz', 'ru', 'en'];
const locale = (lang) => JSON.parse(read(`locales/${lang}/dashboard.json`));

describe('the chart draws what the server sends', () => {
  test('it reads the new series, by its points', () => {
    expect(SECTION).toContain("data?.sales_income_series?.points");
  });

  test('it draws one bar and no second series', () => {
    // The owner chose one bar. A stray Bar or Line in this block is the old chart coming back.
    const block = SECTION.slice(
      SECTION.indexOf("title={t('mgmt.salesIncome')}"),
      SECTION.indexOf("title={t('mgmt.otherExpenses')}"),
    );
    expect(block).toContain('dataKey="income_usd"');
    expect(block.match(/<Bar\b/g)).toHaveLength(1);
    expect(block).not.toMatch(/<Line\b/);
    expect(block).not.toMatch(/<Legend\b/);
  });

  test('nothing anywhere still reads the old cash-flow keys', () => {
    for (const key of ['cash_flow_monthly', 'cash_in_usd', 'cash_out_usd']) {
      expect(SECTION).not.toContain(key);
    }
    // `ComposedChart` was imported for that chart alone; an unused import is a build warning.
    expect(SECTION).not.toContain('ComposedChart');
  });
});

describe('the picker', () => {
  const block = SECTION.slice(
    SECTION.indexOf("title={t('mgmt.salesIncome')}"),
    SECTION.indexOf("<p className=\"dash-section-hint\">{t('mgmt.salesIncomeHint')}"),
  );

  test('it offers exactly daily, weekly and monthly', () => {
    expect(block).toContain("value: 'daily'");
    expect(block).toContain("value: 'weekly'");
    expect(block).toContain("value: 'monthly'");
    expect(block.match(/value: '/g)).toHaveLength(3);
  });

  test('it shows the granularity the answer carries, not the one just clicked', () => {
    /**
     * The same arrangement the inventory-value chart uses. Reading the local state would label a
     * daily series "Oylik" for as long as the request is in flight, which is a chart that lies
     * about its own axis.
     */
    expect(block).toContain("value={data?.sales_income_series?.granularity || 'monthly'}");
    expect(block).not.toContain('value={salesIncomeGranularity}');
  });
});

describe('the toggle actually refetches', () => {
  test('the hook sends it as a request parameter', () => {
    expect(HOOK).toContain('sales_income_granularity: salesIncomeGranularity');
  });

  test('and names it in the dependency list', () => {
    /**
     * ⚠️ The trap the hook's own comment records, one toggle along: left out of this list, the
     * toggle changes local state, re-renders, and draws the same data back. It moves and does
     * nothing, which reads as the data being wrong rather than the wiring.
     */
    // The first `}, [` in the file closes the `useCallback` that builds the request. The last
    // one closes the `useEffect` that calls it, whose deps are `[load, enabled]` — asserting
    // against that would have passed with the parameter missing from the list that matters.
    const start = HOOK.indexOf('}, [');
    const deps = HOOK.slice(start, HOOK.indexOf(']);', start));
    expect(deps).toContain('year,');
    expect(deps).toContain('salesIncomeGranularity');
  });

  test('the page owns the state and hands the setter down', () => {
    expect(PAGE).toContain("useState('monthly')");
    expect(PAGE).toContain('const [salesIncomeGranularity, setSalesIncomeGranularity]');
    expect(PAGE).toContain('salesIncomeGranularity,');
    expect(PAGE).toContain('onSalesIncomeGranularityChange={setSalesIncomeGranularity}');
  });

  test('the component accepts that prop under the name the page passes', () => {
    expect(SECTION).toContain('onSalesIncomeGranularityChange');
    expect(SECTION).toContain('onChange={onSalesIncomeGranularityChange}');
  });
});

describe('the words', () => {
  test.each(LANGS)('%s has the chart title and its hint', (lang) => {
    const mgmt = locale(lang).mgmt;
    expect(typeof mgmt.salesIncome).toBe('string');
    expect(mgmt.salesIncome.length).toBeGreaterThan(0);
    expect(typeof mgmt.salesIncomeHint).toBe('string');
    expect(mgmt.salesIncomeHint.length).toBeGreaterThan(20);
  });

  test.each(LANGS)('%s has the three period words the picker needs', (lang) => {
    const mgmt = locale(lang).mgmt;
    for (const key of ['daily', 'weekly', 'monthly']) {
      expect(typeof mgmt[key]).toBe('string');
      expect(mgmt[key].length).toBeGreaterThan(0);
    }
  });

  test.each(LANGS)('%s has no strings left for the chart that is gone', (lang) => {
    /**
     * An orphaned string is read eventually — somebody wires a chart to `mgmt.cashIn` and gets a
     * word about a series that no longer exists. These five described money out and the net, both
     * of which the owner removed.
     */
    const mgmt = locale(lang).mgmt;
    for (const key of ['cashFlowMonthly', 'cashFlowHint', 'cashIn', 'cashOut', 'cashNet']) {
      expect(mgmt[key]).toBeUndefined();
    }
  });

  test.each(LANGS)('%s hint says where the figure comes from', (lang) => {
    /**
     * Not a style check. The chart's number is **cash arriving**, not what was sold, so a nasiya
     * or bank-transfer sale appears when the money comes rather than on the day it was rung up.
     * Somebody comparing it against a sales report will otherwise read the gap as a bug.
     */
    const hint = locale(lang).mgmt.salesIncomeHint.toLowerCase();
    const mentionsAdvance = ['oldindan', 'аванс', 'advance'].some((w) => hint.includes(w));
    expect(mentionsAdvance).toBe(true);
  });
});
