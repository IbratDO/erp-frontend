/**
 * The UI defects the owner found on the group completion form, 2026-11-25.
 *
 * He sent two screenshots of "Guruhdagi sotuvlarni yakunlash" and asked what was wrong with them.
 * Six things were, and each is pinned here because every one of them is the kind that survives a
 * passing test suite: nothing throws, nothing is miscalculated, the screen is simply harder to
 * read or in the wrong language.
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');
const LANGS = ['uz', 'ru', 'en'];
const ns = (lang, file) => require(`../locales/${lang}/${file}.json`);

describe('the exchange-rate line is built in the reader language', () => {
  /**
   * ⚠️ The server sends the sentence ready-made **in English**
   * (`exchange_rate_utils.exchange_rate_display`), and the screens printed it verbatim -- so an
   * Uzbek till showed "(CBU rate as of 25.11.2026)" above the money boxes and no translation
   * could reach it. The same payload has always carried `rate` and `rate_date` separately.
   */
  it.each(LANGS)('%s has both forms of the line', (lang) => {
    const block = ns(lang, 'common').exchangeRate;
    expect(block.cbuLabel).toContain('{{rate}}');
    expect(block.cbuLabel).toContain('{{date}}');
    // Without a date the rate is still worth printing: it is what the boxes convert at.
    expect(block.cbuLabelNoDate).toContain('{{rate}}');
    expect(block.cbuLabelNoDate).not.toContain('{{date}}');
  });

  it('only English says "CBU rate as of"', () => {
    // The point of the fix. If the Uzbek or Russian string carries the English clause, the line
    // has been "translated" by copying it.
    expect(ns('en', 'common').exchangeRate.cbuLabel).toMatch(/CBU rate as of/);
    expect(ns('uz', 'common').exchangeRate.cbuLabel).not.toMatch(/CBU rate as of/);
    expect(ns('ru', 'common').exchangeRate.cbuLabel).not.toMatch(/CBU rate as of/);
  });

  it('no screen prints the server label any more', () => {
    // The general form, so the next screen to show a rate cannot reintroduce it. Nine call sites
    // across five files read `.label`; none should now.
    const files = [
      'pages/Sales.js', 'pages/Returns.js', 'pages/ProfitLoss.js',
      'components/SaleCompletePayForm.jsx', 'components/SaleDeliverySettlementForm.jsx',
      'components/CurrencyConversionForm.js',
      'utils/returnRefundHelpers.js', 'utils/saleCompletePayHelpers.js',
    ];
    const offenders = files.filter((f) => {
      const code = read(f)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      return /exchangeRate(\?)?\.label|exchange_rate\.label/.test(code);
    });
    expect(offenders).toEqual([]);
  });

  it('the helper refuses to half-build the line', () => {
    // "1 USD = — UZS" is worse than no line at all, the rate being an aside.
    const cbuRateLabel = require('./cbuRateLabel').default;
    const t = (key, opts) => `${key}:${opts.rate}`;
    expect(cbuRateLabel(null, t)).toBe('');
    expect(cbuRateLabel({ rate: 0 }, t)).toBe('');
    expect(cbuRateLabel({ rate: 'nonsense' }, t)).toBe('');
    expect(cbuRateLabel({ rate: 11990.54 }, t)).toMatch(/cbuLabelNoDate/);
  });
});

describe('no hard-coded English reaches a confirm dialog', () => {
  it('the refund confirm builds its equivalence line from a key', () => {
    // ⚠️ Found beside the rate line and the same defect: `(≈ $41.70 at CBU)` and
    // `(equivalent to ... at CBU rate)` were template literals in the source.
    const code = read('utils/returnRefundHelpers.js')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/at CBU\)/);
    expect(code).not.toMatch(/equivalent to /);
    expect(code).toMatch(/confirm\.cbuEquivalent/);
  });

  it.each(LANGS)('%s has the equivalence string', (lang) => {
    const s = ns(lang, 'returns').confirm.cbuEquivalent;
    expect(typeof s).toBe('string');
    expect(s).toContain('{{amount}}');
  });
});

describe('the shortfall panel', () => {
  const panel = () => read('components/ShortfallClassificationFields.jsx');

  it('says how much is short', () => {
    // ⚠️ It said only "the payment is less than the amount". The figure was already computed and
    // already used below to pre-fill the discount box; it simply was not shown.
    //
    // **Inverted on 2026-11-28, not repaired.** It pinned `meta.short`, which is the gap against
    // the *cash* and therefore overstates the problem by the whole bank transfer: a $20 sale with
    // 200 000 som typed and 100 000 wired announced "$11.68 kam" and filled Chegirma with 11.68,
    // which the server refused outright while Nasiya offered the true 3.36. The panel now reads
    // `shortfall`, which nets the wire off. This test caught the change, which is what it is for.
    expect(panel()).toMatch(/formatDisplayAmount\(shortfall, meta\.sc\)/);
    expect(panel()).toMatch(/meta\.shortToExplain/);
  });

  it('shows where the shortage comes from', () => {
    // The owner's ask of 2026-11-28: every figure was already on the screen somewhere and none of
    // them could be reconciled with the others.
    const p = panel();
    for (const row of ['required', 'entered', 'wired', 'missing']) {
      expect(p).toContain(`'${row}'`);
    }
    expect(p).toContain('meta.shortfallBreakdown');
  });

  it.each(LANGS)('%s names the four breakdown rows', (lang) => {
    const b = ns(lang, 'sales').completePay.breakdown;
    for (const row of ['required', 'entered', 'wired', 'missing']) {
      expect(typeof b[row]).toBe('string');
      expect(b[row].length).toBeGreaterThan(0);
    }
    // The wire is part of what was entered, so its label has to read as a sub-line rather than
    // as a fifth figure beside it.
    expect(b.wired).not.toBe(b.entered);
  });

  it.each(LANGS)('%s carries the amount in both hints', (lang) => {
    const cp = ns(lang, 'sales').completePay;
    expect(cp.shortfallHint).toContain('{{amount}}');
    expect(cp.shortfallHintCredit).toContain('{{amount}}');
  });

  it('lays the three answers out in a column', () => {
    // ⚠️ They were `display: inline-flex` with only a top margin, so in a wide panel they sat on
    // one line with no gap and the next checkbox touched the end of the previous label.
    expect(panel()).toMatch(/flexDirection: 'column'/);
    expect(panel()).toMatch(/gap: 12/);
  });

  it('no option label is left inline with a stale top margin', () => {
    const labels = panel().match(/display: 'inline-flex'[^}]*}/g) || [];
    expect(labels.length).toBeGreaterThan(0);
    labels.forEach((style) => expect(style).not.toMatch(/marginTop/));
  });

  it.each(LANGS)('%s lists the answers in the order they are drawn', (lang) => {
    // The controls render Chegirma, then Konversiya farqi, then Nasiya. The prose used to name
    // them in a different order, so the second option was looked for in the third place.
    const cp = ns(lang, 'sales').completePay;
    const word = (s) => s.split(/[\s(]/)[0];
    const hint = cp.shortfallHintCredit;
    const positions = [cp.discountOption, cp.conversionDifferenceOption, cp.creditOption]
      .map((label) => hint.indexOf(word(label)));
    positions.forEach((p) => expect(p).toBeGreaterThan(-1));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it.each(LANGS)('%s capitalises the three option labels the same way', (lang) => {
    // "Chegirma (qolganini...)" beside "Konversiya farqi (Qolganini...)" -- one capital out of
    // three, in the middle of the group.
    const cp = ns(lang, 'sales').completePay;
    const insideBrackets = (s) => (/\(([^)]*)\)/.exec(s) || [, ''])[1];
    const starts = [cp.discountOption, cp.conversionDifferenceOption, cp.creditOption]
      .map((s) => insideBrackets(s).charAt(0))
      .filter(Boolean);
    expect(starts.length).toBe(3);
    const upper = starts.map((c) => c === c.toUpperCase() && c !== c.toLowerCase());
    expect(new Set(upper).size).toBe(1);
  });
});

describe('fields that are readings do not look like fields', () => {
  it('the cash totals are styled as read-only, matching the other read-only box', () => {
    // ⚠️ Both cash columns are totals of the lines above, not inputs. At `#f1f5f9` beside the
    // editable gateway boxes they read as another place to type money already entered per line.
    const css = read('components/GatewayUI.css');
    const rule = css.slice(css.indexOf('.pay-method__amount[readonly]'));
    expect(rule).toMatch(/cursor: not-allowed/);
    expect(rule).toMatch(/background: #f5f5f5/);
  });

  it('they are still genuinely read-only', () => {
    // The styling is the signal; this is the thing it signals.
    expect(read('components/PaymentMethodRow.jsx')).toMatch(/readOnly=\{isCash \|\| isUsd\}/);
  });
});

describe('the packaging editor stays inside its cell', () => {
  it('wraps instead of overflowing into the next column', () => {
    // ⚠️ The quantity box and the button are both `flexShrink: 0` and the button is `nowrap`, so
    // a squeezed table cell pushed the button over the money box beside it.
    const code = read('pages/Sales.js');
    const row = code.slice(code.indexOf('function PackageLinesSelector'));
    expect(row.slice(0, 3000)).toMatch(/flexWrap: 'wrap'/);
  });

  it('the button is not clipped away instead', () => {
    // Hiding the overflow would have hidden the only way to add a second packaging type.
    const code = read('pages/Sales.js');
    const row = code.slice(code.indexOf('function PackageLinesSelector'), code.indexOf('function PackageLinesSelector') + 3000);
    expect(row).not.toMatch(/overflow: 'hidden'/);
  });
});

describe('one shortfall panel, not three', () => {
  /**
   * ⚠️ The structural cause of the two forms looking different.
   *
   * `ShortfallClassificationFields` was written to be the single implementation — its own
   * docstring says "keeping one implementation is what stops a gap from being silently booked as
   * customer debt on whichever form forgot it" — and two forms had quietly grown their own copy
   * anyway. So when the spacing, the missing figure, the option order and the capitalisation
   * were fixed on 2026-11-25, **the fixes reached only the forms using the shared one**, and the
   * till kept every defect. The owner saw the two screens differ and asked for them matched.
   */
  const files = ['components/SaleCompletePayForm.jsx', 'pages/Sales.js'];

  it.each(files)('%s does not carry its own copy of the options', (file) => {
    const code = read(file)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    // **The pair is the signature of a copy**: discount and conversion difference are what the
    // shared panel draws, and a file drawing both is drawing the panel again.
    //
    // `creditOption` on its own is not, and Sell-reserved legitimately has one: a reserved item
    // can be taken wholly on credit with nothing typed, which the shortfall panel never sees, so
    // that form offers credit outside the panel and passes `allowCredit={false}` into it.
    const copySignature = [
      'completePay.discountOption', 'completePay.conversionDifferenceOption',
    ];
    const present = copySignature.filter((k) => code.includes(k));
    expect(present).toEqual([]);
  });

  it('Complete & Pay renders the shared panel', () => {
    const code = read('components/SaleCompletePayForm.jsx');
    expect(code).toMatch(/import ShortfallClassificationFields from '\.\/ShortfallClassificationFields'/);
    expect(code).toMatch(/<ShortfallClassificationFields/);
  });

  it('it keeps its own rule about Bepul, on the setter rather than in a copy', () => {
    // Choosing any of the three answers means the sale is not a giveaway, and the server refuses
    // a sale that claims to be both. That rule is this form's, because Bepul is this form's —
    // so it rides on the setter and the shared panel stays general.
    const code = read('components/SaleCompletePayForm.jsx');
    expect(code).toMatch(/const setShortfallForm/);
    expect(code).toMatch(/apply_giveaway: false/);
    expect(code).toMatch(/setForm=\{setShortfallForm\}/);
  });

  it('Bepul itself is still on the form', () => {
    // ⚠️ It sits inside the range the swap replaced and was removed with it. Restored, and
    // pinned here: the giveaway is a whole feature, and losing it would not fail anything else.
    const code = read('components/SaleCompletePayForm.jsx');
    expect(code).toMatch(/completePay\.giveawayOption/);
    expect(code).toMatch(/applyGiveawayToggle\(paymentFormData/);
  });
});
