/**
 * The line rules of the batch-sale basket.
 *
 * Lifted out of `Sales.js` so they can be tested without loading a 3,800-line page, and because a
 * barcode scan needs to build an already-filled line in one `setBatchLines` call — adding a line
 * and then filling it cannot work, since `addBatchLine` uses a functional update and so cannot
 * hand back the new key.
 */
import { resolveLayerListPrice } from '../utils/productCost';
import { usdToUzs, uzsToUsd } from '../utils/saleCompletePayHelpers';
import { layerSellingQuote } from '../utils/inventorySelling';
import { layerAvailableQty, layerHeldSales } from './batchSaleChecks';
import {
  addQuantities,
  lineTotal,
  parseQuantity,
  sumByUnit,
  UNIT_PIECE,
} from '../utils/quantity';

export const EMPTY_PKG_LINES = () => [{ key: `${Date.now()}`, package_type: '', quantity: 1 }];

export function findInventoryLayer(inventoryList, batchId) {
  return (inventoryList || []).find((x) => Number(x.batch_id) === Number(batchId));
}

export function productForLayer(layer, products) {
  if (!layer) return null;
  return layer.product_detail || (products || []).find((x) => Number(x.id) === Number(layer.product));
}

export function formatSalePriceForCurrency(priceNum, saleCur) {
  if (priceNum == null || !Number.isFinite(priceNum) || priceNum <= 0) return '';
  return saleCur === 'UZS' ? String(Math.round(priceNum)) : String(Number(priceNum.toFixed(2)));
}

/**
 * Strip the layer and everything priced off it, keeping what the operator chose by hand.
 *
 * `category` and `quantity` survive: they are filter and intent, not consequences of the layer.
 * Four places used to carry their own copy of this field list — opening the modal, adding a line,
 * clearing the picker, and clearing a line whose layer sold out from under it. They had already
 * drifted, and a line missing a field is one the submit handler reads as `undefined`.
 */
export function clearLayerFromLine(line) {
  return {
    ...line,
    layer: '',
    product: '',
    inventory_batch_id: '',
    list_price: '',
    selling_price: '',
    discount_price: '',
    catalog_price: '',
    unit: UNIT_PIECE,
    packageLines: EMPTY_PKG_LINES(),
  };
}

/** One blank line in the basket. */
export function emptyBatchLine(key) {
  return clearLayerFromLine({
    key: key || `${Date.now()}-${Math.random()}`,
    category: '',
    quantity: '1',
  });
}

/**
 * Resolve a layer onto a line: back-fill its product, batch id, category and prices.
 *
 * The layer's own category overwrites whatever the line's filter held. That precedence is
 * deliberate — a physical box in the operator's hand outranks a dropdown they set earlier.
 */
export function applyLayerToLine(line, layerId, ctx) {
  if (!layerId) return clearLayerFromLine(line);
  const { inventory, products, saleCurrency, cbuRate } = ctx;
  const layer = findInventoryLayer(inventory, layerId);
  const product = productForLayer(layer, products);
  const formatted = formatSalePriceForCurrency(
    resolveLayerListPrice(layer, product, saleCurrency, cbuRate), saleCurrency,
  );
  return {
    ...line,
    layer: layerId,
    product: layer ? String(layer.product) : '',
    inventory_batch_id: layer ? String(layer.batch_id) : '',
    // The product's unit travels with the line: it decides whether 2.5 is a valid quantity, how
    // the input steps, and which total the line belongs to.
    unit: product?.unit || UNIT_PIECE,
    category: product?.category || line.category,
    list_price: formatted,
    selling_price: formatted,
    discount_price: '',
    // What the item is priced at in the shop's own records, kept apart from `list_price` because
    // that one moves: raising the price above the shelf price makes the typed figure the new base
    // so a discount afterwards comes off it. This stays put, and is the only thing left to compare
    // against when deciding whether to warn that a sale is going out above its shelf price.
    catalog_price: formatted,
  };
}

/** How many units of this layer the basket already holds, across every line. */
function quantityAlreadyOnLines(lines, layerId) {
  return lines
    .filter((l) => String(l.layer) === String(layerId))
    // Exact, in tenths: 0.1 + 0.2 kg is 0.3, not 0.30000000000000004.
    .reduce((sum, l) => addQuantities(sum, Number(l.quantity) || 0), 0);
}

/**
 * Fold one scanned layer into the basket.
 *
 * Returns `{ lines, result }`, where `result.kind` is what the operator is told:
 *
 *   'incremented'   the layer was already on a line, so that line's quantity went up
 *   'added'         it filled the first empty line, or was appended as a new one
 *   'at-stock-cap'  the basket already holds every unit this layer has; nothing changed
 *   'at-hold-cap'   the shelf has more, but an unfinished sale has spoken for them; nothing changed
 *
 * **The two caps are told apart because they send the operator to different places.** Sold out
 * means go and look at the shelf. Held means go and finish sale #412 — the goods are physically
 * right there, which makes "there is no more in stock" not just unhelpful but visibly untrue.
 *
 * **A rescan increments rather than adding a line.** Scanning three identical boxes means
 * quantity 3 — three separate lines would become three one-unit `Sale` rows for one product,
 * which is the wrong shape for the sale group and for returns against it.
 *
 * **The cap is checked against the whole basket, not one line.** A layer split across two lines
 * (possible by hand, via the picker) could otherwise be scanned past its stock one line at a time,
 * and the server would reject the whole basket at submit — after the operator had scanned
 * everything.
 */
export function applyScanToBatchLines(lines, pickerItem, ctx) {
  const layerId = String(pickerItem.value);
  // What may actually be sold, not what is on the shelf: units promised to a sale somebody has
  // not finished are still physically here, and scanning past them fills the basket with goods
  // that will be refused at the till. The cap has to know the difference.
  const stock = layerAvailableQty(pickerItem.layer);
  const label = pickerItem.label || '';

  if (quantityAlreadyOnLines(lines, layerId) >= stock) {
    const heldSales = layerHeldSales(pickerItem.layer);
    const onShelf = Number(pickerItem.layer?.quantity) || 0;
    // Held is the reason only when the shelf genuinely holds more than this basket may take. A
    // layer that is both empty and held is simply empty, and saying "held" would send somebody
    // chasing a sale that cannot give them anything.
    if (heldSales.length && onShelf > stock) {
      return {
        lines,
        result: {
          kind: 'at-hold-cap',
          key: null,
          label,
          stock,
          sales: heldSales.map((id) => `#${id}`).join(', '),
        },
      };
    }
    const unit = productForLayer(pickerItem.layer, ctx?.products || [])?.unit || UNIT_PIECE;
    return { lines, result: { kind: 'at-stock-cap', key: null, label, stock, unit } };
  }

  const existingIndex = lines.findIndex((l) => String(l.layer) === layerId);
  if (existingIndex !== -1) {
    const target = lines[existingIndex];
    const next = lines.slice();
    next[existingIndex] = {
      ...target,
      // One more, as a scan always did. For a kg/g/m line the cashier then types the weighed
      // amount; nothing here guesses a weight.
      quantity: String(addQuantities(Number(target.quantity) || 0, 1)),
    };
    return { lines: next, result: { kind: 'incremented', key: target.key, label } };
  }

  // The modal opens with one blank line, so the first scan of a sale should fill it rather than
  // leave an empty row above the one it just created.
  const emptyIndex = lines.findIndex((l) => !l.layer);
  if (emptyIndex !== -1) {
    const next = lines.slice();
    next[emptyIndex] = applyLayerToLine(lines[emptyIndex], layerId, ctx);
    return { lines: next, result: { kind: 'added', key: lines[emptyIndex].key, label } };
  }

  const appended = applyLayerToLine(emptyBatchLine(), layerId, ctx);
  return { lines: [...lines, appended], result: { kind: 'added', key: appended.key, label } };
}

function parsePriceNum(str) {
  if (str === '' || str == null) return null;
  const n = parseFloat(String(str).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function formatDiscountForCurrency(discNum, saleCur) {
  if (discNum == null || !Number.isFinite(discNum) || discNum <= 0) return '';
  return formatSalePriceForCurrency(discNum, saleCur);
}

/**
 * Keep the three prices on a line consistent: list, discount off it, and what is actually charged.
 *
 * The final price used to be clamped to the list price, so typing more than the shelf price
 * silently snapped back down — a shop that sells a scarce size for more than it lists simply
 * could not record what it charged. It is allowed now, and when it happens the **list rises to
 * meet it**: the figure the seller typed becomes this line's price, so a discount entered
 * afterwards comes off what they charged rather than off the old shelf price. Without that, 300
 * then a 10 discount would land on 269 and the 300 would vanish with no explanation.
 *
 * The invariant the rest of the form relies on survives either way: `discount = list - final`,
 * never negative. Selling above list is a higher price, not a negative discount.
 *
 * Shared with the till, which needs it for a harder reason than tidiness: `batchItemFromLine`
 * sends the **list** price whenever a discount is present, so a screen that lets the two fields
 * drift apart shows one total and charges another.
 */
export function applyListDiscountFinal(listNum, discNum, finalNum, saleCur) {
  const asked = listNum != null && listNum >= 0 ? listNum : 0;
  let final = finalNum != null ? finalNum : asked - Math.max(0, discNum ?? 0);
  final = Math.max(0, final);
  const list = Math.max(asked, final);
  const discount = Math.max(0, list - final);
  return {
    list_price: formatSalePriceForCurrency(list, saleCur),
    selling_price: formatSalePriceForCurrency(final, saleCur),
    discount_price: formatDiscountForCurrency(discount, saleCur),
  };
}

/**
 * One line's price fields after the operator edits either the price box or the discount box.
 *
 * The wrapper the till uses, so it does not have to know which of the three numbers to pass where:
 * give it the line, which field moved, and the new text.
 */
export function repriceBatchLine(line, field, value, saleCur) {
  const listNum = parsePriceNum(line.list_price);
  if (field === 'selling_price') {
    const finalNum = parsePriceNum(value);
    if (listNum == null || finalNum == null) return { ...line, selling_price: value };
    return { ...line, ...applyListDiscountFinal(listNum, null, finalNum, saleCur) };
  }
  if (listNum == null) return { ...line, discount_price: value };
  return { ...line, ...applyListDiscountFinal(listNum, parsePriceNum(value) ?? 0, null, saleCur) };
}

/**
 * Re-price every filled line into a new sale currency.
 *
 * Lifted out of the currency dropdown's own handler so the automatic flip — the one the first
 * item triggers — runs *this* code rather than a second copy of it. Two copies of a conversion
 * is how the manual path and the automatic path end up disagreeing about the same basket.
 *
 * Untouched lines stay untouched: a row with no item and no prices has nothing to convert, and
 * rewriting it would put figures in front of the seller they never entered.
 *
 * With no rate loaded the numbers are left exactly as they are. That is deliberate and
 * pre-existing — better a price in the wrong currency, which the seller sees and corrects, than
 * a silent conversion at a rate we do not have.
 */
export function convertLinesToCurrency(lines, nextCurrency, cbuRate) {
  return (lines || []).map((l) => {
    if (!l.layer && !l.list_price && !l.selling_price && !l.discount_price) return l;
    const convert = (val) => {
      const num = parsePriceNum(val);
      if (num == null) return val;
      if (!cbuRate) return val;
      const converted =
        nextCurrency === 'UZS' ? usdToUzs(num, cbuRate) : uzsToUsd(num, cbuRate);
      return formatSalePriceForCurrency(converted, nextCurrency);
    };
    return {
      ...l,
      list_price: convert(l.list_price),
      selling_price: convert(l.selling_price),
      discount_price: convert(l.discount_price),
      catalog_price: convert(l.catalog_price),
    };
  });
}

/**
 * The currency the first row's item is priced in, or null if it does not name one.
 *
 * Only the first row is asked. A basket is struck in one currency, and letting every row vote
 * would mean the last item chosen silently re-prices everything already in the basket.
 *
 * Null — rather than a guess of USD — when there is no item yet or the layer names no currency,
 * so the caller can tell "this item wants so'm" apart from "this item has nothing to say", and
 * leave the seller's own choice alone in the second case.
 */
export function currencyForLayer(layerId, inventory, products) {
  if (!layerId) return null;
  const layer = findInventoryLayer(inventory, layerId);
  if (!layer) return null;
  const product = productForLayer(layer, products);
  const quote = layerSellingQuote({ ...layer, product_detail: layer.product_detail || product });
  const currency = quote?.currency ? String(quote.currency).toUpperCase() : null;
  return currency === 'USD' || currency === 'UZS' ? currency : null;
}

/** The same question asked of a basket: what currency does its first row want? */
export function currencyForFirstLine(lines, inventory, products) {
  return currencyForLayer((lines || [])[0]?.layer, inventory, products);
}

/**
 * What the basket comes to.
 *
 * The two price columns are **per unit** — `selling_price` is what one unit costs after its
 * discount, `discount_price` is what came off one unit — so both have to be multiplied by the
 * quantity before they mean anything as a total. Summing the columns as they appear on screen
 * would understate a basket of five pairs by a factor of five, and would look plausible while
 * doing it.
 *
 * Only rows with an item count. A half-filled row is the seller mid-thought, not a line of the
 * sale, and folding it in would make the total jump about as they work.
 *
 * `amount` is what the customer pays. `discount` is what they were let off, which is worth
 * showing beside it — a basket can be discounted heavily one line at a time without anybody
 * noticing the size of it until the day is totalled up.
 */
export function batchLineTotals(lines, saleCurrency) {
  let amount = 0;
  let discount = 0;
  let filledLines = 0;
  const counted = [];

  for (const l of lines || []) {
    if (!l?.layer) continue;
    filledLines += 1;
    // A line counts once its quantity is valid for its own unit. A half-typed "2." or a
    // refused "2.55" kg is the seller mid-thought, and folding it in would make the total jump.
    const { value } = parseQuantity(l.quantity, l.unit || UNIT_PIECE);
    if (value == null) continue;
    const qty = Number(value);
    counted.push({ unit: l.unit || UNIT_PIECE, quantity: qty });
    // `lineTotal` -- the server's own rule, so the basket shows what will be charged: price x
    // count for whole quantities, half-up to whole soum (or the cent) for 2.5 kg.
    const unit = parsePriceNum(l.selling_price);
    if (unit != null && unit > 0) amount += lineTotal(qty, unit, saleCurrency);
    const off = parsePriceNum(l.discount_price);
    if (off != null && off > 0) discount += lineTotal(qty, off, saleCurrency);
  }

  // `quantity` is pieces only -- every figure it ever held in a pieces-only shop. The rest are in
  // `quantitiesByUnit`, one total per unit, never added together.
  const quantitiesByUnit = sumByUnit(counted);
  const quantity = quantitiesByUnit[UNIT_PIECE] || 0;
  return { quantity, quantitiesByUnit, amount, discount, filledLines };
}

/**
 * One basket line as `batch_create` wants it.
 *
 * Shared by the Sotuvlar modal and the Kassa screen, because the price rule here is not obvious
 * and getting it wrong costs the shop money in silence.
 *
 * **`selling_price` is the LIST price whenever a discount is present.** The server stores the two
 * separately and computes `effective = selling_price - discount_price`, so sending the already
 * reduced figure *and* the discount takes it off twice — a 240 item with 20 off would be created
 * as 200, the customer would be charged 220, and the difference would surface later as a payment
 * that does not reconcile. With no discount there is no list price to send and the line's own
 * price is the right one.
 *
 * Rounded to what the currency can express: whole som, cents for dollars.
 */
/**
 * A line's quantity as the API receives it: a number, exactly as before for pieces (blank still
 * means one), and the exact value for kg, g and m -- never truncated. A value not valid for the
 * line's unit goes as typed, so the server refuses it with its own message instead of the basket
 * quietly selling 2 of a 2.5.
 */
function basketQuantity(line) {
  const raw = line.quantity;
  if (raw == null || String(raw).trim() === '') return 1;
  const { value } = parseQuantity(raw, line.unit || UNIT_PIECE);
  return value == null ? String(raw) : Number(value);
}

export function batchItemFromLine(line, saleCurrency) {
  const discount = parsePriceNum(line.discount_price) || 0;
  const priceForApi = parsePriceNum(discount > 0 ? line.list_price : line.selling_price);
  const row = {
    product: parseInt(line.product, 10),
    // The text that was typed, made canonical -- "2.5", "3" -- never truncated. Anything not valid
    // for the line's unit goes as typed, so the server refuses it with its own message instead of
    // the basket quietly selling 2 of a 2.5.
    quantity: basketQuantity(line),
    selling_price:
      priceForApi != null
        ? (String(saleCurrency).toUpperCase() === 'UZS'
          ? String(Math.round(priceForApi))
          : priceForApi.toFixed(2))
        : String(line.selling_price || '').trim(),
    package_type: null,
    package_quantity: null,
  };
  // The layer the operator actually picked, so the sale comes off that FIFO batch rather than
  // whichever one the server would have chosen.
  if (line.inventory_batch_id) {
    row.inventory_batch_id = parseInt(line.inventory_batch_id, 10);
  }
  if (discount > 0) {
    row.discount_price = line.discount_price;
  }
  // Packaging travels with the line it belongs to. Kept here rather than bolted on by each caller,
  // because a caller that forgets it sends a sale whose boxes never leave the store room — and the
  // basket passed its own packaging stock check on the way.
  const boxes = (line.packageLines || [])
    .filter((pl) => pl?.package_type && pl.quantity > 0)
    .map(({ package_type, quantity }) => ({ package_type, quantity }));
  if (boxes.length) {
    row.package_lines = boxes;
  }
  return row;
}

/**
 * Lines being sold for more than the shop's own price for them.
 *
 * Selling above the shelf price is legitimate — a scarce size, a rush, a customer who wants it
 * today — and it is now allowed. But the commonest way to type a price above list is an extra
 * zero, and 2 790 instead of 279 reads as a perfectly ordinary sale afterwards: nothing is short,
 * nothing fails to balance, and revenue is ten times what it should be. So the seller is asked
 * once, before it is saved.
 *
 * Compared against `catalog_price`, which is fixed when the item is chosen and never moves,
 * rather than `list_price`, which rises to whatever was typed so a later discount comes off the
 * right figure.
 *
 * Returns one entry per line so the message can name them; an empty array means nothing to ask.
 */
export function linesPricedAboveCatalogue(lines) {
  const above = [];
  for (const l of lines || []) {
    if (!l?.layer) continue;
    const asked = parsePriceNum(l.selling_price);
    const shelf = parsePriceNum(l.catalog_price);
    if (asked == null || shelf == null || shelf <= 0) continue;
    // A hair over is rounding from a currency flip, not a decision. Only a real difference asks.
    if (asked - shelf > 0.005) {
      above.push({ key: l.key, asked, shelf, over: asked - shelf });
    }
  }
  return above;
}
