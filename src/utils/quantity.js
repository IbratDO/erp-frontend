/**
 * Measurement units and physical quantities, in the browser.
 *
 * The mirror of the server's `quantity_units.py`, and deliberately the same rules: a product is
 * counted in one unit — Dona (pieces), kg, g or m. Pieces are whole; the other three take one
 * decimal place. **Nothing is ever rounded into validity**: 2.55 kg and 2.5 dona are refused, never
 * stored as 2.6 and 3. The server checks again and is the authority; this is so the cashier hears
 * about it before pressing anything.
 *
 * **Arithmetic is done in tenths, as whole numbers.** `0.1 + 0.2` in JavaScript is
 * `0.30000000000000004`, and a quantity carried that way would be refused by the server — or worse,
 * shown to the cashier. Every sum here goes through `toTenths` and back.
 *
 * **Never add incompatible units.** 25 dona and 125.5 kg are not 150.5 of anything; `sumByUnit`
 * keeps one total per unit, and a pieces-only shop simply has one key.
 */

export const UNIT_PIECE = 'piece';
export const UNIT_KG = 'kg';
export const UNIT_GRAM = 'g';
export const UNIT_METER = 'm';

export const UNITS = [UNIT_PIECE, UNIT_KG, UNIT_GRAM, UNIT_METER];

/** The `ShopSettings` switch for each optional unit. Pieces have none: always available. */
export const UNIT_SETTING_FIELD = {
  [UNIT_KG]: 'kg_enabled',
  [UNIT_GRAM]: 'gram_enabled',
  [UNIT_METER]: 'meter_enabled',
};

/** Short form printed beside a number: "25 dona", "125.5 kg". Same in every language, as the spec shows it. */
const SHORT = {
  [UNIT_PIECE]: 'dona', [UNIT_KG]: 'kg', [UNIT_GRAM]: 'g', [UNIT_METER]: 'm',
};

export const normalizeUnit = (unit) => (UNITS.includes(unit) ? unit : UNIT_PIECE);

export const allowsDecimal = (unit) => normalizeUnit(unit) !== UNIT_PIECE;

export const unitShort = (unit) => SHORT[normalizeUnit(unit)];

/** The input's step: 1 for pieces, 0.1 for kg, g and m. */
export const quantityStep = (unit) => (allowsDecimal(unit) ? '0.1' : '1');

/** Which units a **new** product may take in this shop. Pieces always. */
export const enabledUnits = (settings = {}) => [
  UNIT_PIECE,
  ...[UNIT_KG, UNIT_GRAM, UNIT_METER].filter((u) => !!settings?.[UNIT_SETTING_FIELD[u]]),
];

// -- reading what a person typed ---------------------------------------------------------------

const PLAIN = /^\d+(\.\d+)?$/;
// A comma is a decimal point only where it cannot be a thousands separator: "125,5", never "1,250".
const COMMA_TENTH = /^\d+,\d$/;
const MAX_QUANTITY = 1000000000;

export const QUANTITY_ERRORS = {
  whole: 'quantity.errWhole',
  onePlace: 'quantity.errOnePlace',
  notANumber: 'quantity.errNotANumber',
  negative: 'quantity.errNegative',
  zero: 'quantity.errZero',
  tooLarge: 'quantity.errTooLarge',
  notEnough: 'quantity.errNotEnough',
};

/**
 * What a person typed, as `{ value, error }`. `value` is a canonical string ("125.5", "25") ready
 * to send; `error` is a translation key from `QUANTITY_ERRORS`, or null.
 *
 * Same rules as the server's `parse_quantity`, in the same order, so the two never disagree about
 * what is valid.
 */
export function parseQuantity(text, unit, { allowZero = false, maximum = null } = {}) {
  let s = String(text ?? '').trim().replace(/[\s  ]/g, '');
  if (!s) return { value: null, error: QUANTITY_ERRORS.notANumber };
  if (s.startsWith('-')) {
    const body = s.slice(1);
    return {
      value: null,
      error: PLAIN.test(body) || COMMA_TENTH.test(body)
        ? QUANTITY_ERRORS.negative : QUANTITY_ERRORS.notANumber,
    };
  }
  if (COMMA_TENTH.test(s)) s = s.replace(',', '.');
  if (!PLAIN.test(s)) return { value: null, error: QUANTITY_ERRORS.notANumber };

  const [whole, fraction = ''] = s.split('.');
  const meaningful = fraction.replace(/0+$/, '');
  if (Number(s) > MAX_QUANTITY) return { value: null, error: QUANTITY_ERRORS.tooLarge };
  if (allowsDecimal(unit)) {
    if (meaningful.length > 1) return { value: null, error: QUANTITY_ERRORS.onePlace };
  } else if (meaningful.length > 0) {
    return { value: null, error: QUANTITY_ERRORS.whole };
  }
  const value = meaningful ? `${Number(whole)}.${meaningful}` : String(Number(whole));
  if (Number(value) === 0 && !allowZero) return { value: null, error: QUANTITY_ERRORS.zero };
  if (maximum != null && toTenths(value) > toTenths(maximum)) {
    return { value: null, error: QUANTITY_ERRORS.notEnough };
  }
  return { value, error: null };
}

// -- exact arithmetic --------------------------------------------------------------------------

/** A quantity as a whole number of tenths. Exact for anything the server can store. */
export function toTenths(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10);
}

export const fromTenths = (tenths) => tenths / 10;

/** a + b, exactly. */
export const addQuantities = (a, b) => fromTenths(toTenths(a) + toTenths(b));

/** a − b, exactly. */
export const subtractQuantities = (a, b) => fromTenths(toTenths(a) - toTenths(b));

/**
 * `{ piece: 25, kg: 125.5 }` — one total per unit, never one across them.
 *
 * `rows` are anything; `getUnit` and `getQuantity` say how to read them. A pieces-only list yields
 * one key, which is how a pieces-only screen stays exactly as it was.
 */
export function sumByUnit(rows = [], getUnit = (r) => r.unit, getQuantity = (r) => r.quantity) {
  const tenths = {};
  rows.forEach((row) => {
    const unit = normalizeUnit(getUnit(row));
    tenths[unit] = (tenths[unit] || 0) + toTenths(getQuantity(row));
  });
  return Object.fromEntries(Object.entries(tenths).map(([u, t]) => [u, fromTenths(t)]));
}

// -- display -----------------------------------------------------------------------------------

/** "25", never "25.0"; "125.5" stays. With a unit: "125.5 kg", "25 dona". */
export function formatQuantity(value, unit) {
  const n = fromTenths(toTenths(value));
  const text = Number.isInteger(n) ? String(n) : n.toFixed(1);
  return unit ? `${text} ${unitShort(unit)}` : text;
}

/** "25 dona · 125.5 kg" — a per-unit total, in the fixed unit order. */
export function formatByUnit(totals = {}) {
  return UNITS
    .filter((u) => totals[u] != null && toTenths(totals[u]) !== 0)
    .map((u) => formatQuantity(totals[u], u))
    .join(' · ');
}

/**
 * A per-unit total for a single figure on screen. Pieces alone print as the bare count every
 * screen always showed ("25"); anything else lists each unit ("25 dona · 125.5 kg").
 */
export function formatQuantityTotals(byUnit = {}) {
  const units = Object.keys(byUnit || {}).filter((u) => toTenths(byUnit[u]) !== 0);
  if (!units.length) return '0';
  if (units.length === 1 && units[0] === UNIT_PIECE) return formatQuantity(byUnit[UNIT_PIECE]);
  return formatByUnit(byUnit);
}

// -- money -------------------------------------------------------------------------------------

/**
 * Quantity × unit price, as money — the server's `whole_soum.line_total`, to the same digit.
 *
 * A whole quantity is exactly price × count, nothing rounded (every existing sale reads the same).
 * A fractional one rounds **half-up**: to whole soum for UZS, to the cent for USD — the owner's
 * decision of 2026-12-01. 1.3 kg × 12,345 = 16,049.
 *
 * Computed in tenths × cents (or tenths × soum) as integers, so no float drift can push a .5 the
 * wrong way.
 */
export function lineTotal(quantity, unitPrice, currency) {
  const tenths = toTenths(quantity);
  const price = Number(unitPrice);
  if (!Number.isFinite(price)) return 0;
  if (tenths % 10 === 0) return price * (tenths / 10);
  const uzs = String(currency || '').toUpperCase() === 'UZS';
  const priceUnits = Math.round(price * (uzs ? 1 : 100)); // soum, or cents
  const scaled = tenths * priceUnits; // tenths of soum, or tenths of a cent
  const rounded = Math.floor((scaled + 5) / 10); // half-up, positive amounts
  return uzs ? rounded : rounded / 100;
}

/**
 * A quantity to divide or multiply a price by: the stored figure when positive, else 1.
 *
 * Replaces `Math.max(parseInt(qty) || 1, 1)`, which was a guard against zero for whole pieces and,
 * for a 0.5 kg order, divided the total by 1 -- quoting a per-kg price at half what it is.
 */
export const positiveQuantity = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 1;
};
