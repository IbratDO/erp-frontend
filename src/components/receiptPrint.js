import { renderCode128Svg } from './labelPrint';
import { zonedParts, zonedStartOfDay } from '../utils/appTimeZone';
import { formatQuantity, normalizeUnit, UNIT_PIECE } from '../utils/quantity';

/**
 * The 80×300mm chek handed to a customer.
 *
 * 80mm is the standard thermal receipt width, and the 300mm height is a *page*, not a target: a
 * chek for two items uses a fraction of it. Whether the printer then feeds the full 300mm or cuts
 * at the end of the content is the driver's decision, not this stylesheet's — set the form to a
 * continuous or receipt mode if a short sale is coming out with a foot of blank paper after it.
 *
 * Pure: takes the receipt payload the API returns and gives back a whole HTML document as a
 * string, which `printHtml` then prints from an isolated iframe. Nothing here touches React or
 * the page. Same shape as `labelPrint`, and it shares that module's Code128 renderer so the two
 * kinds of printed code can never be encoded differently.
 *
 * **The page has a fixed height, and the content does not.** A label is one sticker and must
 * never spill; a receipt for six pairs of shoes legitimately runs onto a second sheet, the way
 * every till roll in the world does. So `.receipt` sets no height and clips nothing — the browser
 * paginates. The one thing guarded against is the *blank* second sheet, which is what a fixed
 * height plus a trailing margin produces.
 *
 * **The barcode identifies the purchase, not the line.** The customer walks back in holding one
 * piece of paper for what may have been three pairs, so the code opens the whole checkout and the
 * operator picks what is coming back. That decision lives in `receipt_utils` on the server; this
 * module just prints what it is given.
 */

const RECEIPT_MM = { width: 80, height: 300 };

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Money as the shop writes it.
 *
 * Written the way the box labels write it — `formatLabelPrice` has always used y.e and uzs, and a
 * customer holding both a sticker and a receipt should not see two notations for one currency.
 *
 * Dollars to the cent, so'm grouped and whole: nobody has ever handed over a fraction of a som,
 * and printing "1 356 425.00" on a chek reads as an error.
 */
export function formatReceiptMoney(amount, currency) {
  // Absent is not zero. `Number(null)` is 0, so without this an amount the API never sent would
  // print as a confident "0.00 $" on a piece of paper the customer keeps — a missing figure
  // should show as nothing and be noticed, not as a number that happens to be wrong.
  if (amount == null || amount === '') return '';
  const n = Number(amount);
  if (!Number.isFinite(n)) return '';
  if (String(currency || 'USD').toUpperCase() === 'UZS') {
    return `${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} uzs`;
  }
  return `${n.toFixed(2)} y.e`;
}

/**
 * "05.09.2026 15:58" — fixed, not locale-dependent, so every chek reads the same.
 *
 * **And at the shop's clock, not the reader's.** This is the one date in the app that leaves the
 * building on paper: a chek printed by somebody signed in from abroad used to carry *their* local
 * time, handing a customer a receipt whose time disagrees with the shop's own records and with the
 * chek beside it in the drawer. Built from `getDate()`/`getHours()`, it was the browser's zone.
 */
export function formatReceiptDate(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  const t = zonedParts(d);
  return `${p(t.day)}.${p(t.month)}.${t.year} ${p(t.hour)}:${p(t.minute)}`;
}

/**
 * Date only, for a promised payment day — the hour would be noise on a due date.
 *
 * A bare `YYYY-MM-DD` is read as **the shop's** midnight rather than the reader's, so the day
 * printed is the day that was agreed. `new Date(`${value}T00:00:00`)` was the reader's midnight,
 * which is the previous day at the shop's clock for anybody east of it.
 */
export function formatReceiptDay(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : zonedStartOfDay(value);
  if (!d || Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  const t = zonedParts(d);
  return `${p(t.day)}.${p(t.month)}.${t.year}`;
}

const STYLES = `
  @page { size: ${RECEIPT_MM.width}mm ${RECEIPT_MM.height}mm; margin: 0; }
  html, body { margin: 0; padding: 0; width: ${RECEIPT_MM.width}mm; background: #fff; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }
  .receipt {
    width: ${RECEIPT_MM.width}mm;
    /* No height and no overflow rule on purpose — see the module docstring. A long purchase
       flows onto a second sheet; a label never may. */
    padding: 3mm 2.5mm;
    /* No webfonts: one that has not loaded when print() fires renders in fallback metrics and
       reflows the page after the sheet count has been decided. */
    font-family: Arial, Helvetica, sans-serif;
    color: #000;
    font-size: 10.5pt;
    line-height: 1.25;
  }
  .receipt__shop {
    font-size: 16.5pt; font-weight: 700; text-align: center;
    letter-spacing: 0.4px; margin-bottom: 1mm;
  }
  .receipt__meta { text-align: center; font-size: 9pt; margin-bottom: 1.5mm; }
  .receipt__rule { border-top: 1px dashed #000; margin: 1.5mm 0; }
  .receipt__item { margin-bottom: 1.5mm; }
  /* The item name may wrap rather than ellipsing. 80mm fits most model names on one line, but
     the long ones still have nowhere to go sideways, and a customer reading "Armani Exchange
     technical…" cannot tell what they bought. A receipt has the vertical room a sticker does
     not. */
  .receipt__name { font-weight: 700; }
  .receipt__attrs { font-size: 9pt; }
  .receipt__line { display: flex; justify-content: space-between; gap: 2mm; }
  .receipt__line span:last-child { white-space: nowrap; }
  .receipt__total { font-size: 13.5pt; font-weight: 700; }
  /* Quieter than the totals above it. This block answers a different question -- not what the
     purchase came to, but what changed hands -- and shouting it would compete with the total. */
  .receipt__paid-title { margin-top: 2mm; font-size: 10.5pt; font-weight: 700; }
  /* The returned mark has to survive a thermal printer with no colour, so it leans on weight
     and a bracket rather than a tint the paper cannot show. */
  .receipt__returned { font-size: 9pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.4pt; }
  /* The debt is the part a customer must not miss, so it is boxed rather than listed. */
  .receipt__credit {
    border: 1px solid #000; padding: 1.2mm; margin-top: 1.5mm; font-size: 10.5pt;
  }
  .receipt__credit-amount { font-weight: 700; font-size: 12.75pt; }
  .receipt__foot { text-align: center; margin-top: 2mm; }
  .receipt__code { display: block; width: 100%; height: 11mm; }
  .receipt__human { font-size: 9pt; letter-spacing: 0.4px; }
  .receipt__thanks { font-size: 9pt; margin-top: 1.5mm; }
`;

/** One item block: what it is, then quantity × price and the line total. */
function itemMarkup(item, currency, labels) {
  // Brand and model split by a bar, as on the label: many models are themselves two words, so a
  // space leaves no way to see where the brand ends.
  const name = [item.brand, item.model].filter(Boolean).join(' | ');
  const attrs = [item.size, item.color].filter(Boolean).join(' · ');
  const qty = Number(item.quantity) || 0;
  // A weighed or measured line says its unit -- "2.5 kg × 14 000". Pieces print the bare count
  // exactly as every chek before units did.
  const qtyText = quantityText(qty, item.unit);
  const unit = formatReceiptMoney(item.unit_price, currency);
  const total = item.is_giveaway
    ? labels.giveaway
    : formatReceiptMoney(item.total, currency);
  const note = returnedNote(item, qty, labels);
  return `
    <div class="receipt__item">
      <div class="receipt__name">${esc(name)}</div>
      ${attrs ? `<div class="receipt__attrs">${esc(attrs)}</div>` : ''}
      <div class="receipt__line">
        <span>${esc(qtyText)} × ${esc(unit)}</span>
        <span>${esc(total)}</span>
      </div>
      ${note ? `<div class="receipt__returned">${esc(note)}</div>` : ''}
    </div>`;
}

/**
 * "Qaytarilgan" under a line whose goods came back.
 *
 * Three states, because they are three different things to the person holding the paper:
 *
 *  * the whole line came back and was refunded -> just the word;
 *  * part of it came back -> the word and how many, since the line above still shows what was
 *    bought and the two would otherwise contradict each other;
 *  * it came back but the money has not been paid out yet -> the word and that it is pending, so a
 *    customer still owed a refund is not handed paper implying the matter is closed.
 *
 * The quantity is substituted here rather than by the caller, because the number differs per line
 * and `labels` is built once for the whole receipt. Same `{{n}}` placeholder idiom the searchable
 * selects use for their free-text label.
 */
function quantityText(qty, unit) {
  return !unit || normalizeUnit(unit) === UNIT_PIECE ? formatQuantity(qty) : formatQuantity(qty, unit);
}

function returnedNote(item, soldQty, labels) {
  const returned = Number(item.returned_quantity) || 0;
  if (returned <= 0) return '';
  const pending = Number(item.refund_pending_quantity) || 0;
  const partial = returned < soldQty;
  const base = partial && labels.returnedPartial
    ? String(labels.returnedPartial).replace(/\{\{n\}\}/g, formatQuantity(returned, normalizeUnit(item.unit)))
    : labels.returned;
  if (pending > 0 && labels.refundPending) {
    return `${base} (${labels.refundPending})`;
  }
  return base || '';
}

function summaryMarkup(receipt, labels) {
  const ccy = receipt.currency;
  const rows = [];
  const discount = Number(receipt.discount_total) || 0;
  // The subtotal only earns its place when something came off it; on a plain sale it would just
  // repeat the total one line above it.
  if (discount > 0) {
    rows.push(`<div class="receipt__line"><span>${esc(labels.subtotal)}</span>`
      + `<span>${esc(formatReceiptMoney(receipt.subtotal, ccy))}</span></div>`);
    rows.push(`<div class="receipt__line"><span>${esc(labels.discount)}</span>`
      + `<span>-${esc(formatReceiptMoney(discount, ccy))}</span></div>`);
  }
  rows.push(`<div class="receipt__line receipt__total"><span>${esc(labels.total)}</span>`
    + `<span>${esc(formatReceiptMoney(receipt.total, ccy))}</span></div>`);

  // What came back, and what the purchase comes to without it. Both absent on an ordinary sale, so
  // the paper is unchanged for the great majority of receipts.
  //
  // The server deducts only what it has actually paid back, so these three figures always close:
  // total minus refunded is exactly the net printed below them. A line still awaiting its refund is
  // marked against the item and deliberately left in the total.
  const refunded = Number(receipt.refunded_total) || 0;
  if (refunded > 0) {
    rows.push(`<div class="receipt__line"><span>${esc(labels.refundedTotal)}</span>`
      + `<span>-${esc(formatReceiptMoney(refunded, ccy))}</span></div>`);
    rows.push(`<div class="receipt__line receipt__total"><span>${esc(labels.netTotal)}</span>`
      + `<span>${esc(formatReceiptMoney(receipt.net_total, ccy))}</span></div>`);
  }
  return rows.join('');
}

/**
 * How the purchase was paid, one line per method and currency.
 *
 * **Each amount prints in the currency it was actually paid in.** A sale priced in dollars is
 * routinely settled in soum, and converting would print figures the customer never handed over --
 * which is the one thing a receipt must not do. So a split sale can show two currencies, and that
 * is correct rather than untidy.
 *
 * The server sends `cash` / `transfer` / `click` / `payme` / `card` -- one line per gateway,
 * because the provider's name is what the customer reads, and `card` only for money no gateway
 * accounts for. `transfer` is som the bank has actually sent; som it has *not* sent yet is not a
 * payment and prints in its own block below, never here.
 * The word itself comes from `labels`, so this module holds no language of its own and the chek
 * prints in whatever the shop's interface is set to. A method it does not recognise falls back to
 * the code itself rather than printing an empty line -- an unlabelled amount is still information,
 * a blank one is a bug nobody can read, and that fallback is what lets the server add a provider
 * without this module changing.
 */
function paymentsMarkup(receipt, labels) {
  const rows = [];
  (receipt.payments || []).forEach((p) => {
    const name = (labels.methods && labels.methods[p.method]) || p.method;
    rows.push(`<div class="receipt__line"><span>${esc(name)}</span>`
      + `<span>${esc(formatReceiptMoney(p.amount, p.currency))}</span></div>`);
  });

  // Change moves the other way from a payment: the lines above are what the shop kept, this is
  // what went back across the counter. Netting them would make the cash line disagree with the
  // notes the customer remembers handing over.
  (receipt.change_given || []).forEach((c) => {
    rows.push(`<div class="receipt__line"><span>${esc(labels.changeGiven)}</span>`
      + `<span>-${esc(formatReceiptMoney(c.amount, c.currency))}</span></div>`);
  });

  if (!rows.length) return '';
  return `<div class="receipt__rule"></div>
      <div class="receipt__paid-title">${esc(labels.paidWith)}</div>
      ${rows.join('')}`;
}

function creditMarkup(receipt, labels) {
  const owed = Number(receipt.credit_amount) || 0;
  if (owed <= 0) return '';
  const due = formatReceiptDay(receipt.credit_due_date);
  return `
    <div class="receipt__credit">
      <div>${esc(labels.creditTitle)}</div>
      <div class="receipt__credit-amount">${esc(
        formatReceiptMoney(owed, receipt.credit_currency || receipt.currency),
      )}</div>
      ${due ? `<div>${esc(labels.creditDue)}: ${esc(due)}</div>` : ''}
    </div>`;
}

/**
 * Som the bank still owes on this purchase.
 *
 * Its own block, outside "paid with", for the one reason that matters on a printed receipt: this
 * money has not arrived. A perechisleniye settled "Keyin to'lanadi" is a claim on the bank, and
 * folding it in with the notes the customer handed over would put a figure under "To'lov usuli"
 * that nobody has paid. Shaped like the nasiya block beside it because it is the same kind of
 * thing -- money owed, stated plainly, after the total.
 *
 * **Always som.** A transfer claim is denominated in som whatever the goods were priced in, so no
 * currency travels with the figure; the server's `transfer_still_expected` is where that
 * assumption is written down.
 */
function transferExpectedMarkup(receipt, labels) {
  const expected = Number(receipt.transfer_expected) || 0;
  if (expected <= 0) return '';
  return `
    <div class="receipt__credit">
      <div>${esc(labels.transferExpectedTitle)}</div>
      <div class="receipt__credit-amount">${esc(formatReceiptMoney(expected, 'UZS'))}</div>
      ${labels.transferExpectedHint
        ? `<div>${esc(labels.transferExpectedHint)}</div>` : ''}
    </div>`;
}

/**
 * The whole chek, as a printable document.
 *
 * `labels` carries every piece of wording, so this module holds no language of its own and the
 * receipt prints in whatever the shop's interface is set to.
 */
export function buildReceiptHtml(receipt, labels) {
  if (!receipt) return '';
  const items = (receipt.items || []).map((i) => itemMarkup(i, receipt.currency, labels)).join('');
  const barcode = renderCode128Svg(receipt.code);
  // Date only. The customer's name is deliberately left off: the person holding the paper already
  // knows who they are, and a receipt gets dropped, left in a bag, or handed to whoever comes back
  // with the item — so printing a name puts it somewhere it serves nobody. The endpoint still
  // reports it, because the screen has a use for it that the printed page does not.
  const meta = formatReceiptDate(receipt.sale_date);

  const body = `
    <div class="receipt">
      <div class="receipt__shop">${esc(labels.shopName)}</div>
      ${meta ? `<div class="receipt__meta">${esc(meta)}</div>` : ''}
      <div class="receipt__rule"></div>
      ${items}
      <div class="receipt__rule"></div>
      ${summaryMarkup(receipt, labels)}
      ${paymentsMarkup(receipt, labels)}
      ${creditMarkup(receipt, labels)}
      ${transferExpectedMarkup(receipt, labels)}
      <div class="receipt__foot">
        ${barcode}
        <div class="receipt__human">${esc(receipt.code || '')}</div>
        ${labels.thanks ? `<div class="receipt__thanks">${esc(labels.thanks)}</div>` : ''}
      </div>
    </div>`;

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${esc(receipt.code || labels.shopName)}</title>
<style>${STYLES}</style></head>
<body>${body}</body></html>`;
}
