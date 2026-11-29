/**
 * The popup that asks what to do with money paid above the price.
 *
 * ⚠️ **Neither of these two builders had a single test before this file**, which is how they came
 * to ship a question that could not state its own figure. The owner met it on 2026-11-29 --
 * *"if the paying amount is greater than due amount, it proceeds without asking what to do the
 * extra amount"* -- and he was describing this:
 *
 *     Kerak: $89.00 · Kiritilgan: $0.00 · Ortiqcha: —
 *
 * `$0.00` entered, for 1 070 000 so'm handed over, and the surplus an em-dash. A question that
 * names no amount reads as no question at all.
 *
 * The cause is the one slice 31 chased out of two other places and missed here: **`meta.paid` is
 * the cash, net of the bank transfer**, and `overpaymentAmount` is `paid - due`, so a wire-paid
 * sale has `paid = 0`, which is never above what is due. *A rule fixed in one layer usually lives
 * in three more* -- [[plain-serializers-silently-drop-fields]].
 *
 * It also matters more than it used to. While a wire above the price was refused outright, this
 * popup was a courtesy; once slice 32 allowed it, the popup became **the only thing between a
 * mistyped wire and a completed sale** -- and that slice's own note claimed it "names the
 * surplus", which was not true until this file.
 */
import {
  computePaymentDifferenceMeta,
  emptyPaymentFormState,
  buildAdditionalProfitConfirmMessage,
  buildOverpayConfirmMessage,
  surplusForDisplay,
} from './saleCompletePayHelpers';

const RATE = 12002.1;

const usdSale = {
  id: 1, quantity: 1, selling_price: 89, total_amount: 89,
  sale_currency: 'USD', sale_type: 'bought_from_shop',
  customer_detail: { id: 7, name: 'Mijoz' },
};
const somSale = {
  id: 2, quantity: 1, selling_price: 1000000, total_amount: 1000000,
  sale_currency: 'UZS', sale_type: 'bought_from_shop',
  customer_detail: { id: 7, name: 'Mijoz' },
};

const form = (over) => ({ ...emptyPaymentFormState(), ...over });
const metaFor = (sale, over) => computePaymentDifferenceMeta(sale, form(over), RATE);

/** The owner's case: $89 sold, a round 1 070 000 so'm wired, nothing in the drawer. */
const wiredABitOver = () => metaFor(usdSale, {
  apply_transfer: true, uzs: '1070000', transfer_amount: '1070000',
});

describe('the surplus popup states its own figures', () => {
  test('it names what was entered, counting the wire', () => {
    const text = buildAdditionalProfitConfirmMessage(wiredABitOver(), RATE);
    // 1 070 000 at 12 002.10. The bug printed $0.00 here.
    expect(text).toContain('$89.15');
    expect(text).not.toContain('$0.00');
  });

  test('it names the surplus instead of an em-dash', () => {
    const text = buildAdditionalProfitConfirmMessage(wiredABitOver(), RATE);
    expect(text).toContain('$0.15');
    // The exact symptom the owner reported, pinned so it cannot come back quietly.
    expect(text).not.toMatch(/Ortiqcha:\s*—/);
  });

  test('the three figures reconcile: required + surplus = entered', () => {
    // The only property worth asserting about a popup of numbers, and the one that was false:
    // $89.00 required against $0.00 entered cannot leave $0.15 over.
    const meta = wiredABitOver();
    const entered = meta.totalPaidWithTransfer;
    expect(entered - meta.due).toBeCloseTo(surplusForDisplay(meta), 4);
  });

  test('an extra zero is loud rather than silent', () => {
    // 10 700 000 instead of 1 070 000 -- the case slice 32 leaves to this popup and nothing else.
    const meta = metaFor(usdSale, {
      apply_transfer: true, uzs: '10700000', transfer_amount: '10700000',
    });
    const text = buildAdditionalProfitConfirmMessage(meta, RATE);
    expect(text).toContain('$802.51');
    expect(text).toContain('$891.51');
  });

  test('a som sale reads in som', () => {
    const meta = metaFor(somSale, {
      apply_transfer: true, uzs: '1200000', transfer_amount: '1200000',
    });
    const text = buildAdditionalProfitConfirmMessage(meta, RATE);
    // Matched with a tolerant separator on purpose: som is grouped with a space (`200 000 UZS`),
    // and which space depends on the runtime's locale data — a literal `200,000` here asserted
    // the formatter's output rather than the figure, and failed against correct code.
    expect(text).toMatch(/1[\s  ]200[\s  ]000\s*UZS/);
    expect(text).toMatch(/200[\s  ]000\s*UZS\./);
  });

  test('plain cash with no wire is unchanged', () => {
    // The regression guard: `totalPaidWithTransfer` must equal the cash when nothing was wired,
    // so the fix cannot have moved the figure on the ordinary case.
    const meta = metaFor(usdSale, { usd: '100' });
    const text = buildAdditionalProfitConfirmMessage(meta, RATE);
    expect(text).toContain('$100.00');
    expect(text).toContain('$11.00');
  });

  test('the other overpay popup says the same figures', () => {
    // Two builders, three identical lines between them. They were wrong together and are now
    // right together, which is the only reason one helper is worth having.
    const meta = wiredABitOver();
    const a = buildAdditionalProfitConfirmMessage(meta, RATE);
    const b = buildOverpayConfirmMessage(meta, RATE);
    for (const figure of ['$89.00', '$89.15', '$0.15']) {
      expect(a).toContain(figure);
      expect(b).toContain(figure);
    }
  });
});

describe('surplusForDisplay', () => {
  test('it prefers the figure the form already acted on', () => {
    // `remainingAfterDiscount` is what `needsAdditionalProfitConfirm` tests, so the popup states
    // the same number that decided to show it rather than a second, differently-derived one.
    const meta = wiredABitOver();
    expect(surplusForDisplay(meta)).toBeCloseTo(meta.remainingAfterDiscount, 6);
  });

  test('it falls back to the old field for a meta from elsewhere', () => {
    expect(surplusForDisplay({ overpaymentAmount: 5 })).toBe(5);
  });

  test('it answers null when there is no surplus at all', () => {
    expect(surplusForDisplay({ remainingAfterDiscount: -3 })).toBeNull();
    expect(surplusForDisplay({})).toBeNull();
    expect(surplusForDisplay(null)).toBeNull();
  });
});
