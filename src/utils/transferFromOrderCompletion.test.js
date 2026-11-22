/**
 * Perechisleniye on **Buyurtmadan sotuvni yakunlash**, and the one rule it had to be taught in a
 * fifth place.
 *
 * Reported 2026-11-21 against a two-line group sale from an order: the form offered Chegirma,
 * Konversiya farqi and Nasiya and **no Bank o'tkazmasi at all**. The server had accepted a
 * transfer on that path since slice 4 — `_complete_from_order_core` goes through
 * `_validate_and_set_sale_completion_shortfall`, which carries the gate — so nothing was missing
 * from the books. The control simply did not exist, which is the quietest kind of gap: a cashier
 * settles a bank-paid order sale as cash, the drawer reads short that evening, and the farq
 * absorbs it.
 *
 * Two things are pinned here, and the second is the one that matters.
 *
 * **1. One rule for whether the box may be shown.** `transferAvailableFor` is asked by Complete
 * & Pay and by both halves of Complete-from-Order. Three copies of three conditions is the
 * arrangement the nasiya checks are in, and the server's own `_transfer_completion_refusal`
 * docstring says plainly why it refused to join them: the second copy is the one a later edit
 * forgets.
 *
 * **2. "Nothing typed" is an answer, not a missing one.** The guard that refuses a completion
 * with no money in either box is correct everywhere money is still expected and wrong for a sale
 * settled entirely by bank transfer, where nothing is handed over by design. That rule has now
 * been found in five layers — the counter `update_status` gate, the from-order gate, the
 * shortfall validator, the form's own `emptyIsTheAnswer`, and `runSalePaymentSubmitFlow` here.
 * The symptom is identical each time and never an error: the sale completes, the transfer is
 * dropped, and the record says paid in full. Nasiya's own comments name the sales its version of
 * this cost — #344 and #350.
 */
import {
  transferAvailableFor,
  transferRequestFields,
  payableLegsAfterTransfer,
} from './saleCompletePayHelpers';
import { runSalePaymentSubmitFlow } from './salePaymentFlowHelpers';

const RATE = 12500;

const soumSale = {
  id: 901,
  quantity: 1,
  selling_price: 1000000,
  total_amount: 1000000,
  sale_currency: 'UZS',
  sale_type: 'from_order',
  customer: 7,
  customer_detail: { id: 7, name: 'Alisher' },
};

const dollarSale = { ...soumSale, id: 902, selling_price: 80, total_amount: 80, sale_currency: 'USD' };

describe('one rule for whether a transfer may be offered', () => {
  test('a som sale with a customer may take one', () => {
    expect(transferAvailableFor({ sale: soumSale })).toBe(true);
  });

  test('a sale with nobody on it may not — a receivable owed by nobody cannot be collected', () => {
    const anonymous = { ...soumSale, customer: null, customer_detail: null };
    expect(transferAvailableFor({ sale: anonymous })).toBe(false);
  });

  test('`customer_detail` alone is enough, because that is what a nested sale row carries', () => {
    expect(transferAvailableFor({ sale: { ...soumSale, customer: null } })).toBe(true);
  });

  test('a dollar sale waits for the CBU rate, then may take one', () => {
    // The amount wired is always som; on a dollar sale that som has to be valued. Offering the
    // box before the rate lands means offering a figure the form cannot check.
    expect(transferAvailableFor({ sale: dollarSale })).toBe(false);
    expect(transferAvailableFor({ sale: dollarSale, cbuRate: RATE })).toBe(true);
  });

  test('a mixed-currency basket may not, even though its first line could', () => {
    // The synthetic group borrows its first line's currency, so trusting that alone would let a
    // mixed basket offer a transfer on the strength of one line.
    const lines = [soumSale, dollarSale];
    expect(transferAvailableFor({ sale: soumSale, lines })).toBe(false);
    expect(transferAvailableFor({ sale: soumSale, lines: [soumSale, { ...soumSale, id: 903 }] }))
      .toBe(true);
  });

  test('no sale at all is not an invitation', () => {
    expect(transferAvailableFor({ sale: null })).toBe(false);
    expect(transferAvailableFor()).toBe(false);
  });
});

describe('what a completion request carries', () => {
  test('the box off sends nothing', () => {
    expect(transferRequestFields({ transfer_amount: '400000' })).toEqual({});
  });

  test('the amount travels as a number', () => {
    expect(transferRequestFields({ apply_transfer: true, transfer_amount: '400000' }))
      .toEqual({ transfer_amount: 400000 });
  });

  test('"Pul tushgan" never travels alone', () => {
    // On its own it is a half-filled form, and the server refuses it with a message about the
    // missing amount — an error about a field the user cannot see is still set.
    expect(transferRequestFields({
      apply_transfer: true, transfer_amount: '', transfer_received: true,
    })).toEqual({});
  });

  test('a ticked box with a zero amount sends nothing rather than a transfer of zero', () => {
    expect(transferRequestFields({ apply_transfer: true, transfer_amount: '0' })).toEqual({});
  });

  test('confirmed, it rides alongside the amount', () => {
    expect(transferRequestFields({
      apply_transfer: true, transfer_amount: '1000000', transfer_received: true,
    })).toEqual({ transfer_amount: 1000000, transfer_received: true });
  });
});

describe('the fifth layer: nothing typed is the whole answer', () => {
  const run = (paymentFormData, sale = soumSale) => {
    const notes = [];
    return runSalePaymentSubmitFlow({
      sale,
      paymentFormData: { uzs: '', usd: '', ...paymentFormData },
      exchangeRate: { rate: RATE },
      exchangeRateError: null,
      showNotification: (msg) => notes.push(msg),
      sellingPriceOverride: sale.selling_price,
    }).then((r) => ({ ...r, notes }));
  };

  beforeEach(() => {
    // "Pul tushgan" is the only thing in this flow that asks, and the tests below that reach it
    // mean to answer yes. A real cashier is shown the customer and the sum.
    jest.spyOn(window, 'confirm').mockReturnValue(true);
  });
  afterEach(() => jest.restoreAllMocks());

  test('a sale settled wholly by transfer is not refused for an empty till', async () => {
    // **This is the bug.** Without the transfer exception the guard fires, the cashier is told
    // to enter a payment, and the only way past it is to record bank money as cash.
    const r = await run({ apply_transfer: true, transfer_amount: '1000000', uzs: '1000000' });
    expect(r.ok).toBe(true);
    expect(r.requestData.transfer_amount).toBe(1000000);
    // Nothing reaches the drawer: the box held the total and the whole of it is coming by bank.
    expect(r.requestData.uzs).toBe(0);
    expect(r.notes).toEqual([]);
  });

  test('clearing the money boxes and naming the wire is accepted, not refused', async () => {
    // **This is the guard, and the path that actually hits it.** A cashier told "the customer
    // pays nothing in cash, it comes by bank" clears the som box. Without the exception the form
    // answers "enter a payment", and the only way past it is to record bank money as cash.
    //
    // Both spellings reach the server as the same request — leaving the total in the box and
    // letting the wire come off it, or emptying the box and naming the wire — which is what
    // makes the form forgiving about which one a cashier reasons their way to.
    const r = await run({ apply_transfer: true, transfer_amount: '1000000', uzs: '' });
    expect(r.ok).toBe(true);
    expect(r.requestData.uzs).toBe(0);
    expect(r.requestData.transfer_amount).toBe(1000000);
    expect(r.notes).toEqual([]);
  });

  test('without the transfer, an empty payment is still refused', async () => {
    // The guard is right everywhere else, and widening it is not the fix.
    const r = await run({});
    expect(r.ok).toBe(false);
    expect(r.notes).toHaveLength(1);
  });

  test('a ticked box with no amount is refused, and says so about the amount', async () => {
    const r = await run({ apply_transfer: true, transfer_amount: '' });
    expect(r.ok).toBe(false);
    // Not "these do not add up" — the amount box is empty, and that is a different sentence.
    expect(r.notes[0]).toBeTruthy();
  });

  test('tiyin are refused: the som ledger carries whole som only', async () => {
    const r = await run({ apply_transfer: true, transfer_amount: '999999.5' });
    expect(r.ok).toBe(false);
  });

  test('part cash, part transfer: the box holds the total and the wire comes off it', async () => {
    // **The convention, and the thing a hand-built payload gets wrong.** The som box holds the
    // sale's whole 1 000 000; 600 000 of it is coming by bank, so the drawer sees 400 000.
    // Sending the box untouched would credit the till with cash nobody put in it and report the
    // sale as overpaid by the whole wire.
    const r = await run({ apply_transfer: true, transfer_amount: '600000', uzs: '1000000' });
    expect(r.ok).toBe(true);
    expect(r.requestData.uzs).toBe(400000);
    expect(r.requestData.transfer_amount).toBe(600000);
  });

  test('a wire larger than the payment being settled is refused', async () => {
    // The owner's rule of 2026-11-12: the wire may never exceed the total being settled. This is
    // the only layer that can hold it — the server is told the cash and the wire separately, so
    // "more than the total" is always false there.
    const r = await run({ apply_transfer: true, transfer_amount: '600000', uzs: '400000' });
    expect(r.ok).toBe(false);
  });

  test('"Pul tushgan" is asked before the sale posts, and a refusal stops it', async () => {
    window.confirm.mockReturnValue(false);
    const r = await run({
      apply_transfer: true, transfer_amount: '1000000', transfer_received: true,
    });
    expect(r.ok).toBe(false);
    expect(window.confirm).toHaveBeenCalled();
  });

  test('a dollar-priced sale settled by a som wire goes through once the rate is in', async () => {
    const r = await run({ apply_transfer: true, transfer_amount: '1000000' }, dollarSale);
    expect(r.ok).toBe(true);
    expect(r.requestData.transfer_amount).toBe(1000000);
    // The rate the form showed travels with it. Left off, the server falls back to the latest
    // CBU row, which is usually the same number and silently is not on the day it moves.
    expect(r.requestData.exchange_rate).toBe(RATE);
  });
});

describe('the group payload must not double-count the wire', () => {
  // The group form builds its own request body line by line rather than going through
  // `buildCompleteSaleRequest`, so it is the one caller that could send the boxes untouched.
  // These assert the function it has to come through instead.
  const line = (patch) => ({ uzs: '1000000', usd: '', sale_currency: 'UZS', ...patch });

  test('no transfer leaves the boxes exactly as typed', () => {
    expect(payableLegsAfterTransfer(line(), 'UZS', RATE)).toMatchObject({ uzs: 1000000, usd: 0 });
  });

  test('the whole line by wire leaves the drawer with nothing', () => {
    expect(payableLegsAfterTransfer(
      line({ apply_transfer: true, transfer_amount: '1000000' }), 'UZS', RATE,
    )).toMatchObject({ uzs: 0, usd: 0 });
  });

  test('part by wire leaves the remainder in the drawer', () => {
    expect(payableLegsAfterTransfer(
      line({ apply_transfer: true, transfer_amount: '600000' }), 'UZS', RATE,
    )).toMatchObject({ uzs: 400000, usd: 0 });
  });

  test('a wire past the som box crosses into the dollars at the CBU rate, not past zero', () => {
    // 1 250 000 som is $100 at 12 500. The som box covers 1 000 000 of it; the remaining
    // 250 000 ($20) comes off the dollar box.
    expect(payableLegsAfterTransfer(
      line({ usd: '50', apply_transfer: true, transfer_amount: '1250000' }), 'USD', RATE,
    )).toMatchObject({ uzs: 0, usd: 30 });
  });

  test('without a rate nothing comes off the dollars, rather than a guess coming off them', () => {
    // `transferNeedsRate` blocks the form in this state, so the untaken subtraction never
    // reaches the books — but the helper must not invent a conversion in the meantime.
    expect(payableLegsAfterTransfer(
      line({ usd: '50', apply_transfer: true, transfer_amount: '1250000' }), 'USD', null,
    )).toMatchObject({ uzs: 0, usd: 50 });
  });
});
