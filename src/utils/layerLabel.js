import { layerSellingQuote } from './inventorySelling';
import { allowsDecimal, unitShort } from './quantity';
import { categoryTypeLabel } from './productCategoryTypes';

/**
 * Money as the printed sticker writes it, which is not how the screen writes it.
 *
 * The shop asked for `120.00 y.e` and `120 000 uzs` rather than the `$` and `so'm` the tables
 * use. A label is read by a customer standing in front of the shelf, not by a member of staff
 * who already knows which currency the shop quotes in.
 *
 * The soum grouping is done by hand rather than through `toLocaleString`, which groups according
 * to whatever locale the browser happens to be in — commas on one machine, spaces on another,
 * and the label is a physical object that must not change depending on which computer printed
 * it. Spaces, always.
 */
export function formatLabelPrice(quote) {
  if (!quote || !Number.isFinite(quote.amount) || quote.amount <= 0) return '';
  if ((quote.currency || 'USD').toUpperCase() === 'UZS') {
    const grouped = String(Math.round(quote.amount)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return `${grouped} uzs`;
  }
  return `${quote.amount.toFixed(2)} y.e`;
}

/**
 * Turn an inventory row into the eight things printed on its sticker.
 *
 * `code` is the layer's stored `barcode`, taken from the API verbatim and never rebuilt here.
 * Regenerating it on this side would let the sticker and the database drift apart, which is the
 * one failure this whole design exists to avoid: a printed label that scans to nothing, or worse,
 * to something else.
 *
 * `t` is optional, and the label is printed either way. Most category types are invented by the
 * shop and are never in a locale file, so `categoryTypeLabel` falls back to the typed value —
 * which means a caller with no translator still gets the shop's own word rather than a lookup key
 * or a blank. See `productCategoryTypes`.
 */
export function layerToLabelData(layer, t) {
  if (!layer || !layer.barcode) return null;
  const product = layer.product_detail || {};
  return {
    code: layer.barcode,
    layerNo: layer.batch_id,
    brand: product.brand || '',
    model: product.model || '',
    size: product.size || '',
    color: product.color || '',
    categoryType: categoryTypeLabel(product.category_type, t) || '',
    // The shop's own word, printed as typed. Unlike the type it has no lookup table —
    // `category` is free text on the product and never a translation key.
    category: product.category || '',
    // The same figure the Inventory table shows on this very row — `layerSellingQuote` decides
    // which price that is — written the label's way.
    // "14 000 so'm / kg" for anything not sold by the piece (spec §5.3). A piece's label reads
    // exactly as it always did.
    price: allowsDecimal(product.unit)
      ? `${formatLabelPrice(layerSellingQuote(layer))} / ${unitShort(product.unit)}`
      : formatLabelPrice(layerSellingQuote(layer)),
    // One label per piece, as before. A kg, g or m layer is a sack or a roll, not 125.5 things to
    // stick a label on, so it defaults to one; the copies box still lets somebody print more.
    maxCopies: allowsDecimal(product.unit) ? 1 : (Number(layer.quantity) || 0),
  };
}
