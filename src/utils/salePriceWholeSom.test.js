/**
 * Layer 1 for a som price: the box refuses the decimal point.
 *
 * The owner typed 190 000.50 as a som selling price on 2026-11-22 and the sale went through with
 * the tiyin on it. The server refuses it now, and these pin the mask in front of it -- so the
 * person typing finds out while the number is still under their cursor rather than after pressing
 * the button.
 *
 * **Asserted as source text, like `accountFieldConsistency` and `receiptTransferLabels`.** The
 * three boxes live inside two large page components whose basket state would have to be built to
 * render them, and what can go wrong here is not rendering: it is one of the three boxes being
 * missed, or `wholeOnly` being passed as a bare `true` so a dollar sale loses its cents.
 *
 * ⚠️ `wholeOnly` must be **tied to the currency**, never passed unconditionally. Most sales in
 * this shop are dollar-priced, and a bare `wholeOnly` would stop anybody charging $19.99.
 */
const fs = require('fs');
const path = require('path');

const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

/** Every `<AmountInput …>` tag in a file, as text. */
function amountInputs(source) {
  const tags = [];
  const open = /<AmountInput\b/g;
  let m = open.exec(source);
  while (m !== null) {
    // To the end of the opening tag. These are all self-closing, multi-line props.
    const end = source.indexOf('/>', m.index);
    tags.push(source.slice(m.index, end === -1 ? m.index + 400 : end));
    m = open.exec(source);
  }
  return tags;
}

/** The AmountInput tags that carry one of the named props (i.e. the ones we care about). */
const tagsFor = (source, prop) => amountInputs(source).filter((t) => t.includes(prop));

/** Every money box on the sale forms whose figure a person types as a price or a deposit. */
const TYPED_FIGURE = /selling_price|discount_price|deposit_amount/;

describe('the som price boxes refuse tiyin', () => {
  it.each(['pages/Pos.js', 'pages/Sales.js'])(
    '%s has no typed money box left ungated',
    (file) => {
      // ⚠️ **The sweep, and it is the assertion that earned this module.** Written per field at
      // first, it passed while three boxes were still open: the single Buyurtmadan form's price
      // (its group twin had the prop and it did not) and both deposit boxes. The single/group
      // pairs on this page are where one copy always gets the fix -- the plan records the same
      // shape for the nasiya checks and the transfer block -- so the test has to find the boxes
      // itself rather than be told where to look.
      const open = amountInputs(src(file))
        .filter((t) => TYPED_FIGURE.test(t) && !/wholeOnly/.test(t));
      expect(open).toEqual([]);
    },
  );

  it.each([
    ['pages/Pos.js', 'selling_price'],
    ['pages/Pos.js', 'discount_price'],
    ['pages/Sales.js', 'selling_price'],
    ['pages/Sales.js', 'discount_price'],
    ['pages/Sales.js', 'deposit_amount'],
  ])('%s: the %s box is whole-only on a som sale', (file, field) => {
    const tags = tagsFor(src(file), field);
    expect(tags.length).toBeGreaterThan(0);
    tags.forEach((tag) => {
      expect(tag).toMatch(/wholeOnly=\{[^}]*=== 'UZS'\}/);
    });
  });

  it.each(['pages/Pos.js', 'pages/Sales.js'])(
    '%s never passes wholeOnly unconditionally on a price box',
    (file) => {
      // ⚠️ The failure that would cost the shop money rather than annoy it: a bare `wholeOnly`
      // on a dollar-priced sale refuses $19.99, and most sales here are dollar-priced.
      amountInputs(src(file))
        .filter((t) => TYPED_FIGURE.test(t))
        .forEach((tag) => {
          expect(tag).not.toMatch(/wholeOnly\s*(\/?>|\n\s*[a-zA-Z])/);
          expect(tag).not.toMatch(/wholeOnly=\{true\}/);
        });
    },
  );

  it('the currency it reads is the one the box itself is formatted in', () => {
    // A box formatted as dollars while judged as som is the same bug in a costume: the two have
    // to come off one value, which is what these pairs assert.
    const pairs = [
      ...amountInputs(src('pages/Pos.js')).filter((t) => TYPED_FIGURE.test(t)),
      ...amountInputs(src('pages/Sales.js')).filter((t) => TYPED_FIGURE.test(t)),
    ];
    expect(pairs.length).toBeGreaterThanOrEqual(8);
    pairs.forEach((tag) => {
      const currency = /currency=\{([^}]+)\}/.exec(tag);
      const whole = /wholeOnly=\{([^}]+?) === 'UZS'\}/.exec(tag);
      expect(currency).not.toBeNull();
      expect(whole).not.toBeNull();
      expect(whole[1].trim()).toBe(currency[1].trim());
    });
  });
});

describe('the mask is not the gate', () => {
  it('the server still holds the rule', () => {
    // The mask can be bypassed -- a paste, an older build, a script. `whole_soum.py` is where the
    // refusal actually lives, and `CURRENCY_PAIRED_SOUM_KEYS` is what made a price checkable at
    // all, the key name alone not saying which currency it is in.
    const gate = fs.readFileSync(
      path.join(__dirname, '..', '..', '..', 'backend', 'erp_app', 'whole_soum.py'), 'utf8',
    );
    expect(gate).toMatch(/CURRENCY_PAIRED_SOUM_KEYS/);
    expect(gate).toMatch(/'selling_price':/);
    expect(gate).toMatch(/'discount_amount':/);
    expect(gate).toMatch(/'deposit_amount':/);
  });
});
