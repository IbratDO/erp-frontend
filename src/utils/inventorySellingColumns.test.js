/**
 * The Ombor table's selling price, split into one column per currency with a total on each.
 *
 * The owner's ask, 2026-11-27: *"the table has one 'Sotuv narxi/dona' column. that column stores
 * both currencies. Separate that column into 2 currency types: uzs and usd, then add total row
 * values to those columns."*
 *
 * **The totals are price x quantity**, not a sum of unit prices -- the convention the two
 * landed-cost totals beside them already follow, and the only reading that produces a number
 * anybody can use: a column of per-unit figures added together is not money.
 *
 * ⚠️ And splitting the column fixed a fault nobody had reported. The single column's sort
 * accessor, `invSellingPriceNum`, disagreed with the column it sorted **twice**: it skipped the
 * layer's own re-priced figure, and it ignored the currency outright, so 120 000 so'm ranked above
 * $500. Two columns cannot mix two currencies, so the sort is right by construction rather than by
 * care -- the same argument the Xodimlar page settled one slice back.
 */
import fs from 'fs';
import path from 'path';

import {
  inventorySellingCellFor,
  inventorySellingTotals,
  layerSellingLegs,
} from './inventorySelling';

const somLayer = (over) => ({
  batch_id: 1,
  quantity: 3,
  selling_price: '120000',
  selling_price_currency: 'UZS',
  ...over,
});

const usdLayer = (over) => ({
  batch_id: 2,
  quantity: 2,
  selling_price: '50',
  selling_price_currency: 'USD',
  ...over,
});

describe('one price, one currency', () => {
  test('a som layer fills the som leg and leaves the dollar leg empty', () => {
    expect(layerSellingLegs(somLayer())).toEqual({ uzs: 120000, usd: 0 });
  });

  test('a dollar layer fills the dollar leg and leaves the som leg empty', () => {
    expect(layerSellingLegs(usdLayer())).toEqual({ uzs: 0, usd: 50 });
  });

  test('a layer with no price at all fills neither', () => {
    // Both legs zero rather than null, so a caller adding a column up never has to check.
    expect(layerSellingLegs({ quantity: 5 })).toEqual({ uzs: 0, usd: 0 });
  });

  test('a layer is never priced in both at once', () => {
    // The property behind the split: exactly one leg may be non-zero, so no total can ever
    // contain both currencies.
    for (const layer of [somLayer(), usdLayer(), { quantity: 1 }]) {
      const legs = layerSellingLegs(layer);
      expect(legs.uzs > 0 && legs.usd > 0).toBe(false);
    }
  });

  test('the figure is the one the column prints, re-priced layer included', () => {
    /**
     * ⚠️ The half the old sort accessor got wrong. `layerSellingQuote` asks the **layer's own**
     * price first, so re-pricing a shelf line changes what is displayed -- and the figure the
     * column sorts and totals by has to be that same number, or the table ranks rows by a price
     * it is not showing.
     */
     const repriced = somLayer({
      selling_price: '99000',
      stocking_order: { selling_price: '70' },
      product_detail: { selling_price: '80', selling_price_currency: 'USD' },
    });
    expect(layerSellingLegs(repriced)).toEqual({ uzs: 99000, usd: 0 });
  });

  test('an unpriced layer falls through to the product default', () => {
    const fromProduct = {
      quantity: 1,
      product_detail: { selling_price: '80', selling_price_currency: 'USD' },
    };
    expect(layerSellingLegs(fromProduct)).toEqual({ uzs: 0, usd: 80 });
  });
});

describe('what each cell prints', () => {
  test('the som column shows som and the dollar column a dash', () => {
    // Asserted on the unit and the digits rather than the exact string: the thousands separator
    // comes from `toLocaleString` and differs between this runner and a browser, which is not
    // what this test is about. `formatSellingPrice` owns the formatting and has its own tests.
    const cell = inventorySellingCellFor(somLayer(), 'UZS');
    expect(cell).toMatch(/120[\s,]?000/);
    expect(cell).toContain("so'm/u");
    expect(cell).not.toContain('$');
    expect(inventorySellingCellFor(somLayer(), 'USD')).toBe('—');
  });

  test('the dollar column shows dollars and the som column a dash', () => {
    expect(inventorySellingCellFor(usdLayer(), 'USD')).toBe('$50.00/u');
    expect(inventorySellingCellFor(usdLayer(), 'UZS')).toBe('—');
  });

  test('an unpriced layer dashes in both', () => {
    expect(inventorySellingCellFor({ quantity: 1 }, 'UZS')).toBe('—');
    expect(inventorySellingCellFor({ quantity: 1 }, 'USD')).toBe('—');
  });
});

describe('the total row', () => {
  test('each currency totals price times quantity', () => {
    // 3 x 120 000 and 2 x $50. The quantity is what makes it a figure about the shelf rather
    // than about the price list.
    expect(inventorySellingTotals([somLayer(), usdLayer()])).toEqual({
      uzs: 360000,
      usd: 100,
    });
  });

  test('the two currencies never meet in one sum', () => {
    const totals = inventorySellingTotals([somLayer(), usdLayer()]);
    expect(totals.uzs).toBe(360000);
    expect(totals.usd).toBe(100);
    // Asserted as the absence of a combined figure: a single number here would have to have
    // frozen a rate onto the report, which is the refusal the rest of this project makes.
    expect(Object.keys(totals).sort()).toEqual(['usd', 'uzs']);
  });

  test('a layer with no stock adds nothing', () => {
    // Zero on the shelf is worth nothing at any price, and the row is still listed.
    expect(inventorySellingTotals([somLayer({ quantity: 0 })])).toEqual({ uzs: 0, usd: 0 });
  });

  test('an unpriced layer adds nothing', () => {
    expect(inventorySellingTotals([{ quantity: 9 }])).toEqual({ uzs: 0, usd: 0 });
  });

  test('an empty table totals zero rather than failing', () => {
    expect(inventorySellingTotals([])).toEqual({ uzs: 0, usd: 0 });
    expect(inventorySellingTotals(null)).toEqual({ uzs: 0, usd: 0 });
  });

  test('many layers of the same currency add up', () => {
    const rows = [
      somLayer({ batch_id: 1, quantity: 1, selling_price: '100000' }),
      somLayer({ batch_id: 2, quantity: 2, selling_price: '150000' }),
      usdLayer({ batch_id: 3, quantity: 4, selling_price: '25' }),
    ];
    expect(inventorySellingTotals(rows)).toEqual({ uzs: 400000, usd: 100 });
  });
});

describe('the page is wired to both columns', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

  test('the table has a som header and a dollar header, and no combined one', () => {
    // Read from the source rather than rendered, because this page needs a great deal of context
    // to mount and the question here is only whether the columns exist.
    const src = read('pages/Inventory.js');
    expect(src).toContain('columnId="selling_uzs"');
    expect(src).toContain('columnId="selling_usd"');
    expect(src).toContain("t('table.sellingPerUnitUzs')");
    expect(src).toContain("t('table.sellingPerUnitUsd')");
    expect(src).not.toContain('columnId="selling"');
  });

  test('both columns sort on their own currency', () => {
    const src = read('pages/Inventory.js');
    expect(src).toContain('selling_uzs: (it) => layerSellingLegs(it).uzs');
    expect(src).toContain('selling_usd: (it) => layerSellingLegs(it).usd');
  });

  test('the footer carries a total for each', () => {
    const src = read('pages/Inventory.js');
    expect(src).toContain('sellingUzsTotal');
    expect(src).toContain('sellingUsdTotal');
  });

  test('the old combined label is gone from all three languages', () => {
    // An orphaned string is read eventually -- and this one would be read as a column that
    // exists.
    for (const lang of ['uz', 'ru', 'en']) {
      const table = JSON.parse(read(`locales/${lang}/inventory.json`)).table;
      expect(table.sellingPerUnit).toBeUndefined();
      expect(typeof table.sellingPerUnitUzs).toBe('string');
      expect(typeof table.sellingPerUnitUsd).toBe('string');
      expect(table.sellingPerUnitUzs).not.toBe(table.sellingPerUnitUsd);
    }
  });
});
