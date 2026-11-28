/**
 * How big the shortfall is, and where it comes from.
 *
 * The owner's report, 2026-11-28, on a $20 sale with 200 000 som typed and 100 000 of it wired:
 *
 * > *"If I select 'Chegirma', it shows $11.68, if I choose 'Nasiya', it shows $3.36. I think we
 * > need to add short information about shortage."*
 *
 * Two boxes on one screen disagreeing about the size of one gap — and **the one that was wrong was
 * the one that filled itself in**. `meta.short` is the gap against the *cash*, so it overstates the
 * problem by the whole wire; Nasiya read `creditAmount`, which nets the wire off, and was right.
 *
 * Measured against the real server at the time: discount **11.68** came back *"exceeds the unpaid
 * remainder 11.67 USD"*, and **3.36** completed the sale. So the Chegirma box was handing the
 * cashier a figure the server would reject — the same failure as a prefill that creates an error,
 * one box along.
 */
import {
  computePaymentDifferenceMeta,
  emptyPaymentFormState,
} from './saleCompletePayHelpers';

// The rate from the owner's screenshot, so the figures in these tests are the ones he saw.
const RATE = 12017.7;

const usdSale = {
  id: 9, quantity: 1, selling_price: 20, total_amount: 20,
  sale_currency: 'USD', sale_type: 'bought_from_shop',
};
const soumSale = {
  id: 8, quantity: 1, selling_price: 1000000, total_amount: 1000000,
  sale_currency: 'UZS', sale_type: 'bought_from_shop',
};

const meta = (over, sale = usdSale) =>
  computePaymentDifferenceMeta(sale, { ...emptyPaymentFormState(), ...over }, RATE);

// His case: $20 of goods, 200 000 som accounted for, 100 000 of it coming by bank.
const ownersCase = () =>
  meta({ apply_transfer: true, uzs: '200000', transfer_amount: '100000' });

describe('how big the shortfall is', () => {
  test('the wire counts towards it', () => {
    // $3.36, not $11.68. The server accepts 3.36 and refuses 11.68 — measured, not reasoned.
    expect(ownersCase().shortToExplain).toBeCloseTo(3.36, 2);
  });

  test('the old cash-only figure is still there and still bigger', () => {
    // Kept rather than replaced: `short` is the gap against the cash and several callers mean
    // exactly that. Pinned so the difference between the two is deliberate and visible.
    const m = ownersCase();
    expect(m.short).toBeCloseTo(11.68, 2);
    expect(m.shortToExplain).toBeLessThan(m.short);
  });

  test('with no wire the two are the same number', () => {
    // The whole change has to be invisible on a cash sale, which is almost every sale.
    const m = meta({ uzs: '200000' });
    expect(m.shortToExplain).toBeCloseTo(m.short, 2);
  });

  test('it agrees with what Nasiya offers', () => {
    /**
     * The disagreement the owner actually reported. `creditAmount` is the residual after every
     * named share, which was right all along; now the sentence and the Chegirma box read the
     * same thing.
     */
    // Nasiya has to be *selected* for `creditAmount` to be worked out -- which is exactly how
    // he met it: he ticked Nasiya and saw 3.36 beside a Chegirma box offering 11.68.
    const m = meta({
      apply_transfer: true, uzs: '200000', transfer_amount: '100000', apply_credit: true,
    });
    expect(m.shortToExplain).toBeCloseTo(m.creditAmount, 2);
  });

  test('a sale paid in full is short nothing', () => {
    expect(meta({ uzs: '240354' }).shortToExplain).toBeCloseTo(0, 2);
  });

  test('it never goes negative on an overpayment', () => {
    // A surplus is a different screen (`SurplusClassificationFields`), and a negative shortfall
    // printed as "you are short −$5" would be nonsense in the one place people read quickly.
    expect(meta({ uzs: '300000' }).shortToExplain).toBe(0);
  });
});

describe('the breakdown under the warning', () => {
  test('it names what the sale needs and what was entered', () => {
    const b = ownersCase().shortfallBreakdown;
    expect(Math.round(b.requiredSom)).toBe(240354);
    expect(Math.round(b.enteredSom)).toBe(200000);
  });

  test('the entered line is the figure that was typed', () => {
    /**
     * ⚠️ Read off the **typed** boxes, not off `postedGross`.
     *
     * `postedGross` is rounded to the cent, and converting it back to som gave **199 975** for a
     * box holding 200 000 — a figure nobody typed, in the one line whose job is to report what was
     * typed. The same round-trip that produced 699 960 in the transfer prefill.
     */
    expect(Math.round(ownersCase().shortfallBreakdown.enteredSom)).toBe(200000);
  });

  test('the wire is named as part of what was entered', () => {
    // Not a fifth figure beside it: the som box holds the sale's total and the wire is a slice of
    // it, which is exactly what the screen failed to say.
    const b = ownersCase().shortfallBreakdown;
    expect(b.wiredSom).toBe(100000);
    expect(b.wiredUsd).toBeCloseTo(8.32, 2);
    expect(b.wiredSom).toBeLessThan(b.enteredSom);
  });

  test('the four lines add up', () => {
    // The only reason anybody reads a breakdown. Required − entered must be the missing figure,
    // on screen, without the reader having to allow for rounding.
    const b = ownersCase().shortfallBreakdown;
    expect(Math.round(b.requiredSom - b.enteredSom)).toBe(Math.round(b.missingSom));
    expect(Math.round(b.missingSom)).toBe(40354);
  });

  test('the dollar column agrees with the sentence above it', () => {
    const m = ownersCase();
    expect(m.shortfallBreakdown.missingUsd).toBeCloseTo(m.shortToExplain, 2);
  });

  test('a som sale is broken down too', () => {
    const b = meta({ uzs: '600000' }, soumSale).shortfallBreakdown;
    expect(Math.round(b.requiredSom)).toBe(1000000);
    expect(Math.round(b.enteredSom)).toBe(600000);
    expect(Math.round(b.missingSom)).toBe(400000);
  });

  test('a wire on a som sale is named as its own som', () => {
    const b = meta(
      { apply_transfer: true, uzs: '600000', transfer_amount: '400000' }, soumSale,
    ).shortfallBreakdown;
    expect(b.wiredSom).toBe(400000);
  });

  test('a sale with nothing missing reports nothing missing', () => {
    const b = meta({ uzs: '240354' }).shortfallBreakdown;
    expect(Math.round(b.missingSom)).toBe(0);
  });

  test('it is absent when there is no rate to convert with', () => {
    // A dollar sale with no CBU rate cannot be stated in som, and a guessed som figure in a box
    // headed "Kerak" is worse than no box. The caller renders nothing.
    const m = computePaymentDifferenceMeta(
      usdSale, { ...emptyPaymentFormState(), uzs: '200000' }, 0,
    );
    // Falsy rather than strictly null: with no rate the meta returns early on `mixed`, before
    // these fields are built at all. Either way the caller renders nothing, which is the point.
    expect(m.shortfallBreakdown).toBeFalsy();
  });
});

describe('the figure Chegirma fills in', () => {
  /**
   * Mirrors the default in `ShortfallClassificationFields`: rounded to the unit the currency is
   * entered in.
   *
   * ⚠️ **Rounded, not floored, and that was measured both ways.** The server compares cent-rounded
   * figures: at 12 017.7 it accepts 3.36 and refuses 3.35; at 12 000 it accepts 3.33 and refuses
   * 3.34. A first version floored, and produced 3.35 here — the refused one — because
   * `shortToExplain` carries float dust (3.3599999999999994).
   */
  const offered = (m) =>
    m.sc === 'UZS'
      ? Math.round(m.shortToExplain)
      : Math.round(m.shortToExplain * 100) / 100;

  test('it is the shortfall that counts the wire', () => {
    // 3.36. The server completed the sale on exactly this figure and refused 3.35, 3.34 and 3.33
    // as too little — and refused the 11.68 the box used to offer as too much.
    expect(offered(ownersCase())).toBeCloseTo(3.36, 2);
  });

  test('it is never more than a cent from what needs explaining', () => {
    // The property behind the rounding. A cent either way is inside what the server tolerates;
    // more than that is the refusal this whole change exists to stop.
    for (const uzs of ['0', '50000', '123456', '200000', '239999']) {
      const m = meta({ apply_transfer: true, uzs, transfer_amount: '100000' });
      expect(Math.abs(offered(m) - m.shortToExplain)).toBeLessThanOrEqual(0.005 + 1e-9);
    }
  });

  test('a som sale is offered whole som', () => {
    expect(Number.isInteger(offered(meta({ uzs: '600000' }, soumSale)))).toBe(true);
  });
});

/**
 * The confirm popup, which had the same gap as the form and one of its own.
 *
 * The owner's screenshot of 2026-11-28 reads:
 *
 *     MB valyuta kursi bo'yicha: MB valyuta kursi bo'yicha: 1 USD = 12,017.7 UZS
 *     To'lanishi kerak: $20.00 USD
 *     To'layapsiz:
 *     - 200,000 UZS (MB kursi bo'yicha $16.64 USD ga teng)
 *     Jami to'lov (USD): $8.32 USD
 *
 * Two faults. The total is **net of the wire** and nothing said so, so $16.64 of payment became a
 * total of $8.32 with the missing $8.32 written down nowhere. And the rate label is printed
 * **twice**, because `confirmCbuRate` wraps a bare label while `confirmCbuRateUsdUzs` already
 * carries the same prefix.
 */
import { buildSplitCurrencyConfirmMessage } from './saleCompletePayHelpers';

const popup = (over) =>
  buildSplitCurrencyConfirmMessage({
    sale: { sale_currency: 'USD' },
    uzsAmount: 200000,
    usdAmount: 0,
    due: 20,
    sc: 'USD',
    cbuRate: RATE,
    paidInSaleCurrency: 8.32,
    exchangeRate: { rate: RATE },
    ...over,
  });

describe('the confirm popup', () => {
  test('it names the bank transfer', () => {
    // Without it the popup lists $16.64 of payment and a total of $8.32, and the difference is
    // not on the screen anywhere.
    expect(popup({ transferSom: 100000 })).toMatch(/100,000/);
  });

  test('the wire line is absent when there is no wire', () => {
    // A row of zeros explains nothing, and this popup is read in a hurry.
    const plain = popup({ usdAmount: 12, paidInSaleCurrency: 28.64 });
    expect(plain).not.toMatch(/100,000/);
    // Exactly seven: rate, due, "you are paying", the som line, the dollar line, the total and
    // the question. Stated as a count rather than an inequality, so an eighth line has to be a
    // decision somebody takes rather than something that drifts in — and the wire adds exactly
    // one.
    const withWire = popup({ usdAmount: 12, paidInSaleCurrency: 28.64, transferSom: 100000 });
    expect(plain.split('\n').filter((l) => l.trim())).toHaveLength(7);
    expect(withWire.split('\n').filter((l) => l.trim())).toHaveLength(8);
  });

  test('the rate is named once, not twice', () => {
    const lines = popup({ transferSom: 100000 }).split('\n');
    const rateLine = lines.find((l) => l.includes('12,017.7'));
    expect(rateLine).toBeTruthy();
    // The prefix ends in a colon; two of them is the bug.
    expect(rateLine.split(':').length - 1).toBe(1);
  });

  test('it stays compact', () => {
    /**
     * Every line used to be separated by a blank one, so adding the wire line would have made a
     * seven-line popup thirteen lines tall and pushed "Davom etasizmi?" off a phone screen. The
     * figures are now one single-spaced block with blank lines only between the three parts.
     */
    const text = popup({ transferSom: 100000 });
    expect(text.split('\n\n')).toHaveLength(3);
    expect(text.split('\n').length).toBeLessThanOrEqual(9);
  });
});

/**
 * "Jami to'lov" is cash **and** bank transfer.
 *
 * The owner, 2026-11-28: *"the system only recognizes the naqd uzs/usd amount, not including the
 * bank o'tkazmasi, it should include bank o'tkazmasi as well."*
 *
 * `meta.paid` is the **cash** — the wire is subtracted from it, which is right for the ledger and
 * wrong under a heading that says "jami". His screenshot is the proof it could not be right:
 * `To'lanishi kerak $20.00` above `Jami to'lov $8.32`, with the form underneath announcing a
 * shortfall of `$3.36`. Twenty less 8.32 is 11.68, not 3.36 — two figures on one screen that could
 * not both be true.
 */
describe("jami to'lov", () => {
  test('it counts the wire as well as the cash', () => {
    const m = ownersCase();
    expect(m.paid).toBeCloseTo(8.32, 2);
    expect(m.totalPaidWithTransfer).toBeCloseTo(16.64, 2);
  });

  test('the three figures on screen agree', () => {
    /**
     * The property the whole change exists for, and the one a cashier checks by eye:
     * **required − total = missing.** Asserted across the shapes rather than on one case, because
     * a single example can agree by accident.
     */
    const cases = [
      { apply_transfer: true, uzs: '200000', transfer_amount: '100000' },
      { apply_transfer: true, uzs: '240354', transfer_amount: '240354' },
      { apply_transfer: true, uzs: '100000', transfer_amount: '40000' },
      { uzs: '200000' },
      { uzs: '240354' },
    ];
    for (const over of cases) {
      const m = meta(over);
      expect(m.due - m.totalPaidWithTransfer).toBeCloseTo(m.shortToExplain, 2);
    }
  });

  test('a sale paid entirely by bank shows the whole price as paid', () => {
    // The case that reads worst without this: the cash is zero, so the old total said $0.00 on a
    // sale that is fully settled.
    const m = meta({ apply_transfer: true, uzs: '240354', transfer_amount: '240354' });
    expect(m.paid).toBeCloseTo(0, 2);
    expect(m.totalPaidWithTransfer).toBeCloseTo(20, 2);
    expect(m.shortToExplain).toBeCloseTo(0, 2);
  });

  test('with no wire it is the cash, unchanged', () => {
    // Almost every sale. The change has to be invisible on them.
    const m = meta({ uzs: '200000' });
    expect(m.totalPaidWithTransfer).toBeCloseTo(m.paid, 2);
  });

  test('change handed back is still not payment', () => {
    /**
     * Adding the wire back must not undo the change subtraction. `paid` is already net of change,
     * so money handed straight over the counter again stays out of the total — and the breakdown
     * nets it off too, or the rows would stop adding up.
     */
    const withChange = meta({
      apply_transfer: true, uzs: '240354', transfer_amount: '100000',
      apply_change: true, change_uzs: '40354',
    });
    expect(withChange.totalPaidWithTransfer).toBeCloseTo(20 - (40354 / RATE), 2);
    expect(withChange.due - withChange.totalPaidWithTransfer)
      .toBeCloseTo(withChange.shortToExplain, 2);
    const b = withChange.shortfallBreakdown;
    expect(Math.round(b.requiredSom - b.enteredSom)).toBe(Math.round(b.missingSom));
  });

  test('the popup totals the same way', () => {
    // 200 000 som of which 100 000 wired is $16.64 of payment, not $8.32.
    const text = popup({ transferSom: 100000 });
    const total = text.split('\n').find((l) => l.includes('Jami'));
    expect(total).toContain('16.64');
    expect(total).not.toContain('8.32');
  });
});
