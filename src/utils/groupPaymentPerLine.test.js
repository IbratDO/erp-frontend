/**
 * What each item of a basket is paid, shown and editable at the till.
 *
 * The owner asked on 2026-11-25 whether group payment could be per item "whether it is
 * order-based or not". Buyurtmadan already was. The till was not — not because the server could
 * not take per-line figures (**it always has**: a group posts one `update_status` request per
 * line) but because the browser computed the split invisibly and nobody could read or correct it.
 *
 * He chose the pre-filled form: the single total box stays, typing into it fills a box per line,
 * and any line can be corrected. So the property this module exists for is that **the boxes and
 * the request are the same numbers** — one `splitGroupPaymentByDue`, used to fill the boxes and
 * then handed back to the builder.
 */
const {
  buildGroupCompleteRequests,
  splitGroupPaymentByDue,
} = require('./saleCompletePayHelpers');

/** A group line: priced in `price`, with `advance` already paid against it. */
const line = (id, price, advance = 0, currency = 'USD') => ({
  id,
  sale_currency: currency,
  selling_price: String(price),
  quantity: 1,
  advance_payment_amount: advance ? String(advance) : undefined,
  advance_payment_currency: advance ? currency : undefined,
  order: advance ? { id, advance_payment_amount: String(advance),
    advance_payment_currency: currency } : undefined,
});

describe('the split', () => {
  it('weights by what each line still owes, not by its price', () => {
    // The owner's own screenshot: 79.00 and 165.00 with 32.38 and 67.62 already advanced, so
    // 46.62 and 97.38 remain and 144.00 is handed over.
    const shares = splitGroupPaymentByDue(
      [line(644, 79, 32.38), line(645, 165, 67.62)], 0, 144, null,
    );
    expect(shares.map((s) => s.usd)).toEqual([46.62, 97.38]);
  });

  it('adds back to exactly what was handed over', () => {
    // ⚠️ The last line takes the remainder rather than its own rounded share, so three items
    // splitting an awkward figure leave no dust. Dust here would be money unaccounted for.
    const sales = [line(1, 100), line(2, 100), line(3, 100)];
    const shares = splitGroupPaymentByDue(sales, 0, 100, null);
    const total = shares.reduce((n, s) => n + s.usd, 0);
    expect(Math.round(total * 100) / 100).toBe(100);
  });

  it('adds back exactly in som too', () => {
    const sales = [line(1, 1000, 0, 'UZS'), line(2, 2000, 0, 'UZS'), line(3, 3000, 0, 'UZS')];
    const shares = splitGroupPaymentByDue(sales, 100001, 0, null);
    expect(shares.reduce((n, s) => n + s.uzs, 0)).toBe(100001);
  });

  it('gives whole som and cents, the smallest things anybody can hand over', () => {
    const shares = splitGroupPaymentByDue(
      [line(1, 1000, 0, 'UZS'), line(2, 2000, 0, 'UZS')], 1000, 0, null,
    );
    shares.forEach((s) => expect(Number.isInteger(s.uzs)).toBe(true));
  });

  it('divides evenly when nothing is owed, rather than dividing by zero', () => {
    const shares = splitGroupPaymentByDue([line(1, 0), line(2, 0)], 0, 50, null);
    expect(shares.reduce((n, s) => n + s.usd, 0)).toBe(50);
  });

  it('answers nothing for no lines', () => {
    expect(splitGroupPaymentByDue([], 0, 100, null)).toEqual([]);
    expect(splitGroupPaymentByDue(null, 0, 100, null)).toEqual([]);
  });
});

describe('the boxes are what gets sent', () => {
  const sales = [line(644, 79, 32.38), line(645, 165, 67.62)];
  const form = { uzs: '', usd: '144' };

  it('without boxes it splits exactly as it always did', () => {
    // The old call shape, which every other caller and test still uses. This is the assertion
    // that the extraction changed no behaviour.
    const reqs = buildGroupCompleteRequests(sales, form, {}, null);
    expect(reqs.map((r) => r.data.usd)).toEqual([46.62, 97.38]);
  });

  it('with boxes it sends the boxes', () => {
    // ⚠️ The point of the whole change. A cashier who corrects a line must have the correction
    // posted, not a fresh split that discards it.
    const edited = [{ uzs: 0, usd: 40 }, { uzs: 0, usd: 104 }];
    const reqs = buildGroupCompleteRequests(sales, form, {}, null, edited);
    expect(reqs.map((r) => r.data.usd)).toEqual([40, 104]);
  });

  it('boxes that match the split produce the same request as no boxes', () => {
    // The common case: nobody touched anything. Passing the pre-filled boxes must not change a
    // single figure, or simply opening the form would alter what is recorded.
    const shares = splitGroupPaymentByDue(sales, 0, 144, null);
    const withBoxes = buildGroupCompleteRequests(sales, form, {}, null, shares);
    const without = buildGroupCompleteRequests(sales, form, {}, null);
    expect(withBoxes).toEqual(without);
  });

  it('ignores boxes that do not match the lines', () => {
    // A stale array from a previous basket would otherwise pay the wrong items. Falling back to
    // the split is the safe reading: it is what the total says.
    const reqs = buildGroupCompleteRequests(sales, form, {}, null, [{ uzs: 0, usd: 999 }]);
    expect(reqs.map((r) => r.data.usd)).toEqual([46.62, 97.38]);
  });

  it('still posts one request per line', () => {
    // The server has always settled a group line by line; that is what made this change small.
    const reqs = buildGroupCompleteRequests(sales, form, {}, null);
    expect(reqs.map((r) => r.id)).toEqual([644, 645]);
  });
});

describe('only the payment is taken from the boxes', () => {
  const sales = [line(1, 100, 0, 'UZS'), line(2, 100, 0, 'UZS')];

  it('a discount is still divided by due, not copied to every line', () => {
    // ⚠️ The fault the splitter's own comment records: the group's whole discount used to ride
    // down to each line, and the server refused every multi-line group because a whole discount
    // exceeds any one line's share of itself. It must stay divided even when the payment is not.
    const reqs = buildGroupCompleteRequests(
      sales,
      { uzs: '150', usd: '', balance_shortfall_type: 'discount',
        balance_shortfall_amount: '50' },
      {}, null,
      [{ uzs: 100, usd: 0 }, { uzs: 50, usd: 0 }],
    );
    const discounts = reqs.map((r) => parseFloat(r.data.balance_shortfall_amount || 0));
    expect(discounts.reduce((a, b) => a + b, 0)).toBe(50);
    discounts.forEach((d) => expect(d).toBeLessThan(50));
  });

  it('a bank transfer is still divided by due', () => {
    // Un-apportioned it would be recorded once per line: two items settled by one 500 000 wire
    // would open 1 000 000 of receivable. The splitter's comment calls this the quiet kind of
    // wrong, because the server does not refuse a named figure.
    const reqs = buildGroupCompleteRequests(
      sales,
      { uzs: '150', usd: '', apply_transfer: true, transfer_amount: '500000' },
      {}, null,
      [{ uzs: 100, usd: 0 }, { uzs: 50, usd: 0 }],
    );
    const transfers = reqs.map((r) => parseFloat(r.data.transfer_amount || 0));
    expect(transfers.reduce((a, b) => a + b, 0)).toBe(500000);
  });
});
