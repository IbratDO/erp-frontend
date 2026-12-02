import { plannedSellingUsdPerUnit } from './orderPlannedPricing';

/** Price with its own currency symbol — a product may be quoted in either. */
export function formatSellingPrice(amount, currency) {
  const n = parseFloat(amount);
  if (!Number.isFinite(n) || n <= 0) return null;
  return currency === 'UZS'
    ? `${n.toLocaleString(undefined, { maximumFractionDigits: 0 })} so'm`
    : `$${n.toFixed(2)}`;
}

/**
 * What one unit of an inventory layer sells for: the number and the currency, before any
 * formatting.
 *
 * The single place that decides *which* price a layer carries. It takes the whole inventory row,
 * because the answer can come from any of three places and only the row knows all three:
 *
 *   1. the layer's own price, if somebody has re-priced this shelf line
 *   2. the planned selling price on the order that brought the stock in
 *   3. the product's default
 *
 * The Inventory table and the printed sticker format the result differently — the table uses
 * `$`/`so'm`, the label uses `y.e`/`uzs` at the shop's request — but they must never disagree
 * about the figure itself. A sticker quoting a price the system does not is worse than a sticker
 * with no price at all. `resolveLayerListPrice` follows the same order for the sale form, so what
 * the shelf says is what the counter offers.
 *
 * *Known nuance, deliberately preserved:* step 2 is USD-only, so a layer from a soum-priced order
 * falls through to the product's price. That is the behaviour already on screen, and re-pricing
 * the layer is now the way to override it.
 */
export function layerSellingQuote(layer) {
  // 1. The layer's own price, if somebody has set one. It is the only source that belongs to the
  //    row you are looking at, so it is asked first — otherwise re-pricing a shelf line would
  //    save correctly and change nothing on screen.
  const own = parseFloat(layer?.selling_price);
  if (Number.isFinite(own) && own > 0) {
    return {
      amount: own,
      currency: (layer.selling_price_currency || 'USD').toUpperCase(),
      source: 'layer',
    };
  }
  // 2. What the purchase that brought this stock in planned to sell it for.
  const fromOrder = plannedSellingUsdPerUnit(layer?.stocking_order || null);
  if (fromOrder != null && fromOrder > 0) {
    return { amount: fromOrder, currency: 'USD', source: 'order' };
  }
  // 3. The product's default.
  const product = layer?.product_detail;
  const amount = parseFloat(product?.selling_price);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return {
    amount,
    currency: (product?.selling_price_currency || 'USD').toUpperCase(),
    source: 'product',
  };
}

/**
 * The price as the Inventory table prints it — `$120.00/u`, `120 000 so'm/u`, or a dash.
 *
 * Formatting only; the figure comes from `layerSellingQuote`.
 */
export function inventorySellingCell(layer) {
  const quote = layerSellingQuote(layer);
  if (!quote) return '—';
  const price = formatSellingPrice(quote.amount, quote.currency);
  return price ? `${price}/u` : '—';
}

/**
 * The same figure as a number, for sorting and totals.
 *
 * ⚠️ **Deprecated, and it never agreed with the column it sorted.** It skips step 1 of
 * `layerSellingQuote` -- the layer's own price -- so re-pricing a shelf line moved the figure on
 * screen and not the sort, and it ignores the currency outright, ranking 120 000 so'm above $500.
 * The same mixed-currency fault as the Xodimlar page. Kept only until nothing calls it; new
 * readers take `layerSellingLegs`, which cannot mix two currencies because it keeps them apart.
 */
export function invSellingPriceNum(item) {
  const so = item.stocking_order;
  if (so?.selling_price != null && String(so.selling_price).trim() !== '') {
    const n = parseFloat(so.selling_price);
    return Number.isFinite(n) ? n : 0;
  }
  const pu = parseFloat(item.product_detail?.selling_price);
  return Number.isFinite(pu) ? pu : 0;
}

/**
 * One unit's price as a pair of legs, so a som price and a dollar price never meet in one sum.
 *
 * A layer is priced in **one** currency, so exactly one leg is ever non-zero. The pair exists so
 * callers can add up a column without asking which currency each row was in -- the shape
 * `sum_by_currency` uses on the Xodimlar page, and for the reason recorded there: converting at
 * today's rate freezes a rate onto a report with no row saying which one was used.
 *
 * Read through `layerSellingQuote`, so the number here is the number the table prints.
 */
export function layerSellingLegs(layer) {
  const quote = layerSellingQuote(layer);
  if (!quote || !(quote.amount > 0)) return { uzs: 0, usd: 0 };
  return quote.currency === 'UZS'
    ? { uzs: quote.amount, usd: 0 }
    : { uzs: 0, usd: quote.amount };
}

/**
 * One currency's half of the price cell -- `120 000 so'm/u`, `$120.00/u`, or a dash.
 *
 * A dash means "not priced in this currency", which on a two-column layout is the common case and
 * is why both columns are never filled on one row.
 */
export function inventorySellingCellFor(layer, currency) {
  const legs = layerSellingLegs(layer);
  const amount = currency === 'UZS' ? legs.uzs : legs.usd;
  if (!(amount > 0)) return '\u2014';
  const price = formatSellingPrice(amount, currency);
  return price ? `${price}/u` : '\u2014';
}

/**
 * What the filtered stock would sell for, per currency.
 *
 * **Price × quantity, not a sum of unit prices**, which is the convention the two landed-cost
 * totals beside it already follow: a column of per-unit figures added together is not a number
 * anybody can use, while the extended value is what the shelf is worth at the asking price.
 */
export function inventorySellingTotals(rows) {
  let uzs = 0;
  let usd = 0;
  for (const row of rows || []) {
    // `Number`: 125.5 kg at 14 000 is worth 1 757 000, not 125 x 14 000.
    const qty = Number(row?.quantity) || 0;
    if (qty <= 0) continue;
    const legs = layerSellingLegs(row);
    uzs += legs.uzs * qty;
    usd += legs.usd * qty;
  }
  return { uzs, usd };
}
