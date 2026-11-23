/**
 * No som box accepts tiyin, and nothing rounds the cashier's figure for them.
 *
 * The owner's UAT of 2026-11-22 found two escapes after the first pass covered only a sale's
 * price:
 *
 * * **Sale #630** took 799999.5 against 800,000 due, and the cash was **rounded to 800,000**.
 *   `payableLegsAfterTransfer` did a flat `Math.round(uzsTyped - somOff)`, so the server's own
 *   refusal -- which was working the whole time -- could never fire: what reached it was already
 *   whole. ⚠️ **A silent correction upstream makes a downstream gate unreachable.**
 * * **Finance #2212** booked a 2,000.5 som expense, because the generic `amount` key was checked
 *   nowhere.
 *
 * So this module sweeps rather than lists: **every** `<AmountInput>` hard-coded to som must carry
 * `wholeOnly`, with per-unit rates the one documented exception. Listing the boxes is what let 19
 * of them sit open while the four on the sale forms were covered.
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');

/** Every .js/.jsx file under src, excluding tests. */
function sourceFiles(dir = SRC, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!/node_modules|build/.test(entry.name)) sourceFiles(p, out);
    } else if (/\.(js|jsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(p);
    }
  }
  return out;
}

/** Every `<AmountInput …>` opening tag in a file. */
function amountInputs(src) {
  const tags = [];
  const re = /<AmountInput\b/g;
  let m = re.exec(src);
  while (m !== null) {
    const end = src.indexOf('/>', m.index);
    tags.push(src.slice(m.index, end === -1 ? m.index + 600 : end));
    m = re.exec(src);
  }
  return tags;
}

const isSomBox = (tag) => /currency="UZS"|currency={'UZS'}/.test(tag);
// A quotient, not money anybody hands over: 1,234.5678 som per unit is a correct answer, and
// rounding one moves the landed cost of every unit on the shelf. The backend excludes
// `cost_per_unit_uzs` and `unit_supplier_cost_uzs` for the same reason.
const isPerUnitRate = (tag) => /per_unit|perUnit/.test(tag);

describe('every som box refuses tiyin', () => {
  it('no som-only AmountInput is missing wholeOnly', () => {
    const open = [];
    for (const file of sourceFiles()) {
      for (const tag of amountInputs(fs.readFileSync(file, 'utf8'))) {
        if (!isSomBox(tag) || isPerUnitRate(tag) || /wholeOnly/.test(tag)) continue;
        open.push(`${path.relative(SRC, file)} :: ${(/value={([^}]+)}/.exec(tag) || [, '?'])[1]}`);
      }
    }
    expect(open).toEqual([]);
  });

  it('the sweep actually finds boxes, so an empty pass means something', () => {
    // Without this, a broken matcher would report "no gaps" for ever.
    const som = sourceFiles()
      .flatMap((f) => amountInputs(fs.readFileSync(f, 'utf8')))
      .filter(isSomBox);
    expect(som.length).toBeGreaterThan(15);
  });

  it('a per-unit rate is left fractional on purpose', () => {
    // The exception, asserted so nobody "finishes the job" by masking these too.
    const rates = sourceFiles()
      .flatMap((f) => amountInputs(fs.readFileSync(f, 'utf8')))
      .filter((t) => isSomBox(t) && isPerUnitRate(t));
    expect(rates.length).toBeGreaterThan(0);
    rates.forEach((tag) => expect(tag).not.toMatch(/wholeOnly/));
  });
});

describe('nothing rounds the typed som away', () => {
  const helpers = () => fs.readFileSync(path.join(SRC, 'utils', 'saleCompletePayHelpers.js'), 'utf8');

  it('payableLegsAfterTransfer keeps a fraction the cashier typed', () => {
    // ⚠️ Sale #630. A flat `Math.round(uzsTyped - somOff)` sent 799999.5 as 800000, and the sale
    // closed for a figure nobody had entered.
    const src = helpers();
    expect(src).toMatch(/wholeSomTyped/);
    expect(src).not.toMatch(/uzs: Math\.max\(0, Math\.round\(uzsTyped - somOff\)\)/);
  });

  it('the rounding it still does is only for float dust', () => {
    // Kept for `800000 - 96000` style subtraction residue, which is the system's own artefact and
    // not anybody's typing.
    expect(helpers()).toMatch(/wholeSomTyped\s*\n?\s*\?\s*Math\.max\(0, Math\.round\(uzsTyped - somOff\)\)/);
  });

  it('the function is reached by all three completion forms', () => {
    // The reason one fix covered Kassa, Complete & Pay and both Buyurtmadan forms: they share
    // this one subtraction. If that stops being true, the fix stops being complete.
    expect(helpers()).toMatch(/export function payableLegsAfterTransfer/);
    const sales = fs.readFileSync(path.join(SRC, 'pages', 'Sales.js'), 'utf8');
    expect(sales).toMatch(/payableLegsAfterTransfer/);
  });
});

describe('the server is the gate, not the mask', () => {
  it('the generic amount key is covered on the backend', () => {
    // Finance #2212: `amount` was in neither key list, so the Finance page, Egasi kapitali and
    // half the API were unchecked. The mask can be bypassed; this is where the refusal lives.
    const gate = fs.readFileSync(
      path.join(SRC, '..', '..', 'backend', 'erp_app', 'whole_soum.py'), 'utf8',
    );
    expect(gate).toMatch(/'amount': _AMOUNT_CURRENCY_FIELDS/);
    // And the currency may be named by an account, which is what covers the endpoints that send
    // no currency field at all.
    expect(gate).toMatch(/balance_type/);
    expect(gate).toMatch(/from_account/);
  });
});
