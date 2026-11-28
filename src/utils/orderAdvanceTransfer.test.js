/**
 * Choosing how an order's deposit is paid, and recording a wire when it lands.
 *
 * The owner's ask, 2026-11-28: perechisleniye on oldindan to'lov, with both arrival options.
 *
 * **The rules themselves are the server's** and are tested there, through the endpoints, in
 * `test_order_advance_transfer.py` — what a promised deposit does to the balance sheet, that a
 * dollar deposit cannot be wired, that a PATCH cannot say the money arrived. This module covers
 * the half that lives only on the screen: that the control exists, that it cannot offer what the
 * server refuses, and that both layers are told the same thing.
 *
 * Read from the source rather than rendered. `Orders.js` needs a great deal of context to mount
 * and the questions here are about wiring, not behaviour — the same approach
 * `inventorySellingColumns.test.js` takes one page along.
 */
import fs from 'fs';
import path from 'path';

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const orders = () => read('pages/Orders.js');
const locale = (lang) => JSON.parse(read(`locales/${lang}/orders.json`));

const LANGS = ['uz', 'ru', 'en'];

describe('the deposit method control', () => {
  test('all three methods are offered', () => {
    const src = orders();
    expect(src).toContain("<option value=\"cash\">");
    expect(src).toContain("<option value=\"card\">");
    expect(src).toContain("value=\"transfer\"");
  });

  test('a wire is offered only when the deposit is som-only', () => {
    /**
     * The server refuses a dollar deposit agreed as a wire — a dollar figure settled in som
     * freezes a rate onto the record with nothing carrying the exposure. So the option is
     * **disabled**, not offered and then refused: a control that produces an error is worse than
     * one that is not there, which is this project's own rule about prefills and buttons alike.
     */
    const src = orders();
    expect(src).toContain('disabled={!advanceIsSomOnly}');
    expect(src).toMatch(/const advanceIsSomOnly = useMemo/);
    // som in the box and no dollars — asserted on the expression, because getting it the wrong
    // way round would offer a wire on exactly the deposits the server rejects.
    expect(src).toMatch(/return uzs > 0 && usd <= 0;/);
  });

  test('leaving the wire resets the arrival question', () => {
    // Otherwise an order could carry "not yet received" against notes somebody handed over.
    const src = orders();
    expect(src).toContain("advance_is_received: e.target.value === 'transfer'");
  });

  test('the arrival control appears only for a wire', () => {
    const src = orders();
    expect(src).toContain("batchShared.advance_payment_type === 'transfer' && (");
  });
});

describe('what the server is told', () => {
  test('the method is sent per line and on the envelope', () => {
    /**
     * ⚠️ Both, and for a reason that is easy to get wrong: the **serializer** reads the per-line
     * `advance_payment_type` when it checks that a wire is som, while `apply_advance_arrival`
     * reads the **envelope**. Send only the line and the envelope default overwrites it back to
     * cash; send only the envelope and the som check never fires.
     */
    const src = orders();
    expect(src).toContain(
      "advance_payment_type: batchShared.advance_payment_type || 'cash',",
    );
    expect(src).toContain('is_received: batchShared.advance_is_received !== false,');
    // The per-line and envelope copies are the same expression, so they cannot drift.
    const occurrences = src.match(
      /advance_payment_type: batchShared\.advance_payment_type \|\| 'cash',/g,
    );
    expect(occurrences).toHaveLength(2);
  });

  test('the hard-coded cash is gone', () => {
    // It used to send `advance_payment_type: 'cash'` whatever the deposit was, which is why a
    // wired deposit would have been recorded as money in the drawer.
    expect(orders()).not.toContain("advance_payment_type: 'cash',\n        } : {}),");
  });

  test('a new order does not inherit the last one method', () => {
    // The reset block names both new fields, for the reason the two amounts beside them are
    // named: the next order must not inherit this one's deposit.
    const src = orders();
    const reset = src.slice(src.indexOf('setBatchShared({\n        order_type: canManageStockOrders'));
    expect(reset).toContain("advance_payment_type: 'cash',");
    expect(reset).toContain('advance_is_received: true,');
  });
});

describe('receiving a deposit that has landed', () => {
  test('the button posts to the confirm action', () => {
    expect(orders()).toContain('confirm_advance_received/');
  });

  test('it is offered only to whoever may record a receipt', () => {
    // `transfer.record_payment` — reading a bank statement, which is the accountant's job and the
    // same code the server maps the action to. Not an order permission.
    const src = orders();
    expect(src).toContain("hasPermission('transfer.record_payment')");
    expect(src).toContain('canReceiveAdvance && (');
  });

  test('only the lines still waiting are offered', () => {
    // One deposit is split across an order's lines and each carries its own flag, so a group
    // must not re-confirm the lines that already arrived — the server refuses them, and an error
    // the person did not cause is worse than no button.
    const src = orders();
    expect(src).toContain("=== 'transfer'");
    expect(src).toContain('advance_is_received === false');
  });

  test('an expected deposit is marked in words, not by colour alone', () => {
    // The figure is on the row either way, and "the shop has this money" against "the shop is
    // waiting for it" is a difference a colour cannot carry on its own.
    expect(orders()).toContain("t('table.advanceExpected'");
  });
});

describe('the strings', () => {
  const KEYS = [
    ['batch', 'advanceMethod'],
    ['batch', 'advanceCash'],
    ['batch', 'advanceCard'],
    ['batch', 'advanceTransfer'],
    ['batch', 'advanceTransferSomOnly'],
    ['batch', 'advanceArrival'],
    ['batch', 'advanceArrived'],
    ['batch', 'advanceExpected'],
    ['batch', 'advanceArrivedHint'],
    ['batch', 'advanceExpectedHint'],
    ['table', 'advanceExpected'],
    ['table', 'advanceReceive'],
    ['notifications', 'advanceReceived'],
    ['notifications', 'advanceReceiveError'],
  ];

  test.each(LANGS)('%s carries every new string', (lang) => {
    const d = locale(lang);
    for (const [section, key] of KEYS) {
      expect(typeof d[section]?.[key]).toBe('string');
      expect(d[section][key].length).toBeGreaterThan(0);
    }
  });

  test.each(LANGS)('%s tells the two arrival options apart', (lang) => {
    // Two options that read the same are one option with extra steps, and this pair decides
    // whether money is booked.
    const b = locale(lang).batch;
    expect(b.advanceArrived).not.toBe(b.advanceExpected);
    expect(b.advanceArrivedHint).not.toBe(b.advanceExpectedHint);
  });

  test.each(LANGS)('%s counts the receipts in its message', (lang) => {
    // A group can take several presses, so the message has to be able to say how many.
    expect(locale(lang).notifications.advanceReceived).toContain('{{count}}');
  });
});
