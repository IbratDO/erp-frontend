/**
 * The chek's bank-transfer wording, pinned at the three places it can go missing.
 *
 * `receiptPrint.js` holds no language of its own: every word on the paper arrives in `labels`,
 * supplied by whichever page is printing. **There are two such pages** — Kassa and Sotuvlar — and
 * a label added to one and not the other is the failure this module exists for. It does not throw
 * and it does not blank the line: `paymentsMarkup` falls back to the method *code*, so one of the
 * two screens would quietly print `transfer` in place of "Bank o'tkazmasi", and the expected-money
 * block would print with no heading at all.
 *
 * That fallback is deliberate and worth keeping — it is what lets the server add a provider
 * without this module changing — which is exactly why it cannot be relied on to surface a missing
 * label. Hence a test that reads both call sites as text, the same technique the account-field
 * consistency module uses for the pickers.
 */
const fs = require('fs');
const path = require('path');

const LANGS = ['uz', 'ru', 'en'];
const sales = (lang) => require(`../locales/${lang}/sales.json`);

const source = (file) => fs.readFileSync(path.join(__dirname, '..', 'pages', file), 'utf8');

//: Both pages print the same paper, so both must hand over the same words. Kassa reads the
//: `sales` namespace too (`tr` is `t` bound to it), so one set of keys serves both.
const PRINTERS = ['Pos.js', 'Sales.js'];

describe('the strings exist', () => {
  it.each(LANGS)('%s names the method and the expected-money block', (lang) => {
    const r = sales(lang).receipt;
    for (const key of ['methodTransfer', 'transferExpectedTitle', 'transferExpectedHint']) {
      expect(typeof r[key]).toBe('string');
      expect(r[key].trim()).not.toBe('');
    }
  });

  it.each(LANGS)('%s does not reuse the method name as the claim heading', (lang) => {
    // They say different things on purpose. One is "this was paid by bank transfer"; the other is
    // "the bank has not sent this yet", and a receipt that used one wording for both would tell
    // the customer their purchase was settled when it was not.
    const r = sales(lang).receipt;
    expect(r.transferExpectedTitle).not.toEqual(r.methodTransfer);
    expect(r.transferExpectedHint).not.toEqual(r.transferExpectedTitle);
  });
});

describe('both printers hand them over', () => {
  it.each(PRINTERS)('%s passes the transfer method label', (file) => {
    const src = source(file);
    expect(src).toMatch(/transfer:\s*t?r?\(\s*'receipt\.methodTransfer'/);
  });

  it.each(PRINTERS)('%s passes the expected-money wording', (file) => {
    const src = source(file);
    expect(src).toMatch(/transferExpectedTitle:/);
    expect(src).toMatch(/transferExpectedHint:/);
  });

  it('neither printer has drifted away from the other', () => {
    // The general form: whatever keys one page sends under `methods`, the other sends too. Catches
    // the next method as well as this one, which is the only reason this assertion is worth having
    // on top of the three above.
    // Read as `name: t('receipt.methodX')` pairs rather than by slicing the block, because the
    // two pages spell the call differently -- Kassa binds the namespace into its own `tr`, while
    // Sotuvlar passes `{ ns: 'sales' }` inline, and a brace-counting parser trips over the second.
    const methodKeys = (file) => (
      [...source(file).matchAll(/(\w+):\s*tr?\(\s*'receipt\.method/g)].map((m) => m[1]).sort()
    );
    expect(methodKeys('Pos.js')).toEqual(methodKeys('Sales.js'));
  });
});
