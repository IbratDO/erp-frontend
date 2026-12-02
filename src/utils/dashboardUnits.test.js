/**
 * The dashboard never adds one unit to another (UAT 2026-12-02, P1 #3 and #4).
 *
 * The tester sold 2.5 kg, 2.5 m and 40.5 g and read "45 dona" on the today card: the server
 * summed all three and dropped the fraction. Today's figures now arrive per unit, and the card
 * shows the unit the selector is on.
 */
import { buildSalesSeries, factsInUnit, kpiQuantity, unitsInKpis } from './dashboardAnalytics';

const uat = {
  sold_units: 0,
  net_sold_units: 0,
  total_returns: 0,
  sold_units_by_unit: { kg: 2.5, m: 2.5, g: 40.5 },
  net_sold_units_by_unit: { kg: 2.5, m: 2.5, g: 40.5 },
  returns_by_unit: {},
};

describe("today's card", () => {
  it('shows each unit on its own, never the 45 the sum made', () => {
    expect(kpiQuantity(uat, 'net_sold_units_by_unit', 'net_sold_units', 'kg')).toBe(2.5);
    expect(kpiQuantity(uat, 'net_sold_units_by_unit', 'net_sold_units', 'm')).toBe(2.5);
    expect(kpiQuantity(uat, 'net_sold_units_by_unit', 'net_sold_units', 'g')).toBe(40.5);
    expect(kpiQuantity(uat, 'net_sold_units_by_unit', 'net_sold_units', 'piece')).toBe(0);
  });

  it('follows the selector, so choosing a unit changes the number', () => {
    const values = ['piece', 'kg', 'g'].map(
      (u) => kpiQuantity(uat, 'net_sold_units_by_unit', 'net_sold_units', u),
    );
    expect(new Set(values).size).toBe(3);
  });

  it('a server too old to send the map still shows pieces, and nothing for kg', () => {
    const old = { net_sold_units: 7 };
    expect(kpiQuantity(old, 'net_sold_units_by_unit', 'net_sold_units', 'piece')).toBe(7);
    expect(kpiQuantity(old, 'net_sold_units_by_unit', 'net_sold_units', 'kg')).toBe(0);
  });

  it("lists today's units so the selector appears on a kg-only day", () => {
    expect(unitsInKpis(uat).sort()).toEqual(['g', 'kg', 'm']);
  });
});

describe('the sales chart', () => {
  const fact = (unit, units, month = 3) => ({ unit, units, month, revenue_usd: 1, revenue_uzs: 0 });

  it('counts only the chosen unit, to the tenth', () => {
    const facts = [fact('kg', 0.1), fact('kg', 0.2), fact('g', 40.5), fact('piece', 3)];
    const march = (unit) => buildSalesSeries(factsInUnit(facts, unit), [])[2];
    expect(march('kg').sales).toBe(0.3); // not 0.30000000000000004
    expect(march('g').sales).toBe(40.5);
    expect(march('piece').sales).toBe(3);
  });
});
