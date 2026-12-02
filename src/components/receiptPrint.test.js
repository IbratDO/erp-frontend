/**
 * The printed chek.
 *
 * The receipt is the only artefact of a sale that leaves the building, and the customer keeps it.
 * So the properties worth pinning are the ones that would be discovered weeks later, by someone
 * standing at the counter with a piece of paper the software no longer agrees with:
 *
 *   * the barcode is on it, and it is the purchase's code — the Returns scanner has nothing else
 *     to go on;
 *   * a discount is shown as a reduction, with the three figures adding up, because a customer
 *     who cannot reconcile their own receipt will assume they were overcharged;
 *   * a debt and its due date survive onto the paper, since that is the whole record the customer
 *     has of what they promised;
 *   * the page is 80×300mm and the last sheet is not blank.
 */
import {
  buildReceiptHtml,
  formatReceiptDate,
  formatReceiptDay,
  formatReceiptMoney,
} from './receiptPrint';

const labels = {
  shopName: 'Immense Shop',
  subtotal: 'Jami',
  discount: 'Chegirma',
  total: "To'lov",
  creditTitle: 'Nasiya (qarz)',
  creditDue: "To'lash sanasi",
  giveaway: 'Bepul',
  thanks: 'Xaridingiz uchun rahmat!',
  returned: 'QAYTARILGAN',
  returnedPartial: 'QAYTARILGAN: {{n}} dona',
  refundPending: "to'lov kutilmoqda",
  refundedTotal: 'Qaytarildi',
  netTotal: 'Sof jami',
  // Deliberately not "To'lov": that is already the totals line, and a heading repeating it would
  // read as the total again rather than as a breakdown of it.
  paidWith: "To'lov usuli",
  changeGiven: 'Qaytim',
  methods: {
    cash: 'Naqd', transfer: "Bank o'tkazmasi", click: 'Click', payme: 'Payme', card: 'Karta',
  },
  // Not a method name: som the bank has not sent is a claim, and it prints in its own block.
  transferExpectedTitle: "BANK O'TKAZMASI KUTILMOQDA",
  transferExpectedHint: 'Bu summa hali bankka tushmagan.',
};

const receipt = (over = {}) => ({
  code: 'RC00000412',
  currency: 'USD',
  sale_date: '2026-09-05T15:58:00Z',
  customer_name: 'Sanjar aka',
  salesman_name: 'admin',
  items: [{
    sale_id: 412, brand: 'On', model: 'Cloudtilt', size: '41', color: 'White',
    quantity: 1, unit_price: '240.00', total: '240.00', is_giveaway: false,
  }],
  subtotal: '240.00',
  discount_total: '0.00',
  total: '240.00',
  credit_amount: null,
  credit_currency: null,
  credit_due_date: null,
  ...over,
});

describe('the paper is the right size', () => {
  it('is 80 by 300 with no margin', () => {
    // Without this Chrome treats the size as a hint and falls back to A4 with the chek in the
    // corner — the single commonest failure of browser label printing.
    const html = buildReceiptHtml(receipt(), labels);
    expect(html).toContain('size: 80mm 300mm');
    expect(html).toContain('margin: 0');
  });

  it('does not clip a long purchase', () => {
    // A label must never spill; a receipt for six pairs legitimately runs to a second sheet, the
    // way every till roll does. A fixed height here would silently cut items off the bottom.
    const many = Array.from({ length: 12 }, (_, i) => ({
      sale_id: i, brand: 'On', model: `Cloud ${i}`, size: '41', color: 'White',
      quantity: 1, unit_price: '100.00', total: '100.00', is_giveaway: false,
    }));
    const html = buildReceiptHtml(receipt({ items: many }), labels);
    expect(html).not.toMatch(/\.receipt\s*\{[^}]*overflow:\s*hidden/);
    expect(html.match(/class="receipt__item"/g)).toHaveLength(12);
  });
});

describe('the barcode', () => {
  it('is drawn, because Returns has nothing else to scan', () => {
    const html = buildReceiptHtml(receipt(), labels);
    expect(html).toContain('<svg');
    expect(html).toContain('receipt__code');
  });

  it('is printed underneath in readable characters too', () => {
    // A smudged thermal print still has to be typeable by hand.
    expect(buildReceiptHtml(receipt(), labels)).toContain('RC00000412');
  });

  it('leaves the block out rather than drawing a broken symbol', () => {
    const html = buildReceiptHtml(receipt({ code: null }), labels);
    expect(html).not.toContain('<svg');
    expect(html).toContain('Immense Shop');
  });
});

describe('what the customer can check', () => {
  it('names the shop', () => {
    expect(buildReceiptHtml(receipt(), labels)).toContain('Immense Shop');
  });

  it('names the item, its size and its colour', () => {
    const html = buildReceiptHtml(receipt(), labels);
    expect(html).toContain('On | Cloudtilt');
    expect(html).toContain('41 · White');
  });

  it('shows quantity times price', () => {
    const html = buildReceiptHtml(receipt({
      items: [{ ...receipt().items[0], quantity: 3, unit_price: '40.00', total: '120.00' }],
      subtotal: '120.00', total: '120.00',
    }), labels);
    expect(html).toContain('3 × 40.00 y.e');
  });

  it('a weighed line says its unit, and a piece line stays bare', () => {
    const base = receipt().items[0];
    const html = buildReceiptHtml(receipt({
      items: [
        { ...base, quantity: 2.5, unit: 'kg', unit_price: '4.00', total: '10.00' },
        { ...base, quantity: 2, unit: 'piece', unit_price: '5.00', total: '10.00' },
      ],
      subtotal: '20.00', total: '20.00',
    }), labels);
    expect(html).toContain('2.5 kg × 4.00 y.e');
    expect(html).toContain('2 × 5.00 y.e');
    expect(html).not.toContain('2 dona');
  });

  it('carries the purchase date', () => {
    expect(buildReceiptHtml(receipt(), labels)).toContain('05.09.2026');
  });

  it('does not print the customer name', () => {
    // Left off deliberately. The person holding the paper knows who they are, and a receipt gets
    // dropped, left in a bag, or handed to whoever brings the item back.
    expect(buildReceiptHtml(receipt(), labels)).not.toContain('Sanjar aka');
  });

  it('lists every item of a multi-item purchase', () => {
    const html = buildReceiptHtml(receipt({
      items: [
        receipt().items[0],
        { sale_id: 413, brand: 'Nike', model: 'Pegasus', size: '42', color: 'Black',
          quantity: 2, unit_price: '90.00', total: '180.00', is_giveaway: false },
      ],
      subtotal: '420.00', total: '420.00',
    }), labels);
    expect(html).toContain('On | Cloudtilt');
    expect(html).toContain('Nike | Pegasus');
    expect(html).toContain('420.00 y.e');
  });
});

describe('a discount', () => {
  const discounted = receipt({ subtotal: '240.00', discount_total: '20.00', total: '220.00' });

  it('shows the three figures so they can be added up', () => {
    // A customer who cannot reconcile their own receipt assumes they were overcharged.
    const html = buildReceiptHtml(discounted, labels);
    expect(html).toContain('240.00 y.e');
    expect(html).toContain('-20.00 y.e');
    expect(html).toContain('220.00 y.e');
  });

  it('is not mentioned at all when there was none', () => {
    // The subtotal would otherwise repeat the total on the line above it.
    const html = buildReceiptHtml(receipt(), labels);
    expect(html).not.toContain('Chegirma');
    expect(html).not.toContain('Jami');
  });
});

describe('nasiya', () => {
  const owed = receipt({
    credit_amount: '150.00', credit_currency: 'USD', credit_due_date: '2026-12-01',
  });

  it('prints what is owed and when it is due', () => {
    const html = buildReceiptHtml(owed, labels);
    expect(html).toContain('Nasiya (qarz)');
    expect(html).toContain('150.00 y.e');
    expect(html).toContain('01.12.2026');
  });

  it('still prints the amount when no date was recorded', () => {
    const html = buildReceiptHtml(receipt({ credit_amount: '150.00' }), labels);
    expect(html).toContain('150.00 y.e');
    expect(html).not.toContain("To'lash sanasi");
  });

  it('is absent on a sale that was paid', () => {
    expect(buildReceiptHtml(receipt(), labels)).not.toContain('Nasiya');
  });
});

describe('money is written the way the shop writes it', () => {
  it('gives dollars two decimals, written y.e as the labels write it', () => {
    expect(formatReceiptMoney('240.5', 'USD')).toBe('240.50 y.e');
  });

  it('groups som and drops the decimals nobody can hand over', () => {
    expect(formatReceiptMoney('1356425', 'UZS')).toBe('1 356 425 uzs');
  });

  it.each([[null], [undefined], ['abc']])('survives %j', (v) => {
    expect(formatReceiptMoney(v, 'USD')).toBe('');
  });
});

describe('dates', () => {
  it('prints a purchase moment to the minute', () => {
    expect(formatReceiptDate('2026-09-05T15:58:00')).toBe('05.09.2026 15:58');
  });

  it('prints a due date without an hour, which would be noise', () => {
    expect(formatReceiptDay('2026-12-01')).toBe('01.12.2026');
  });

  it.each([[null], [''], ['not a date']])('survives %j', (v) => {
    expect(formatReceiptDate(v)).toBe('');
    expect(formatReceiptDay(v)).toBe('');
  });
});

describe('hostile content', () => {
  it('escapes a model name containing markup', () => {
    const html = buildReceiptHtml(receipt({
      items: [{ ...receipt().items[0], model: 'A & B <x>' }],
    }), labels);
    expect(html).not.toContain('<x>');
    expect(html).toContain('&amp;');
  });

  it('survives a receipt with no items', () => {
    expect(() => buildReceiptHtml(receipt({ items: [] }), labels)).not.toThrow();
  });

  it.each([[null], [undefined]])('returns nothing for %j', (v) => {
    expect(buildReceiptHtml(v, labels)).toBe('');
  });
});


describe('an item that came back', () => {
  /**
   * The returned line stays on the paper, because the customer did take it home and the chek in
   * their pocket lists it. What changes is that it says so, and that the summary stops claiming
   * they paid for it.
   */
  const twoItems = (overFirst = {}, overSecond = {}) => receipt({
    items: [
      {
        sale_id: 1, brand: 'On', model: 'Cloudtilt', size: '41', color: 'White',
        quantity: 1, unit_price: '100.00', total: '100.00', is_giveaway: false,
        returned_quantity: 0, refund_pending_quantity: 0, ...overFirst,
      },
      {
        sale_id: 2, brand: 'On', model: 'Cloudrunner', size: '42', color: 'Black',
        quantity: 1, unit_price: '60.00', total: '60.00', is_giveaway: false,
        returned_quantity: 1, refund_pending_quantity: 0, ...overSecond,
      },
    ],
    subtotal: '160.00', total: '160.00',
    refunded_total: '60.00', net_total: '100.00',
  });

  it('marks the line it came back on, and only that one', () => {
    const html = buildReceiptHtml(twoItems(), labels);
    expect(html).toContain('QAYTARILGAN');
    // Matched as an element: the class name also appears in the embedded stylesheet, so searching
    // for the bare string is true of every receipt ever printed.
    expect(html.match(/<div class="receipt__returned">/g)).toHaveLength(1);
  });

  it('keeps the returned item on the paper', () => {
    // A reprint that dropped it would not match the chek the customer is holding, and the Returns
    // page scans that code expecting to find the line.
    const html = buildReceiptHtml(twoItems(), labels);
    expect(html).toContain('Cloudrunner');
  });

  it('shows what was paid back and what the purchase came to', () => {
    const html = buildReceiptHtml(twoItems(), labels);
    expect(html).toContain('Qaytarildi');
    expect(html).toContain('-60.00 y.e');
    expect(html).toContain('Sof jami');
    expect(html).toContain('100.00 y.e');
  });

  it('says how many came back when only part of a line did', () => {
    // The line above still reads "2 ×", so a bare "returned" would contradict it.
    const html = buildReceiptHtml(twoItems({}, {
      quantity: 2, unit_price: '30.00', total: '60.00', returned_quantity: 1,
    }), labels);
    expect(html).toContain('QAYTARILGAN: 1 dona');
  });

  it('says the refund is still owed when it has not been paid', () => {
    // The goods are back but the money is not, and the customer must not be handed paper implying
    // the matter is closed.
    const html = buildReceiptHtml(twoItems({}, {
      returned_quantity: 1, refund_pending_quantity: 1,
    }), labels);
    expect(html).toContain("to'lov kutilmoqda");
  });

  it('adds nothing to an ordinary sale', () => {
    // The great majority of cheks. Both figures absent means the paper is byte-for-byte what it was.
    const html = buildReceiptHtml(receipt(), labels);
    expect(html).not.toContain('<div class="receipt__returned">');
    expect(html).not.toContain('Qaytarildi');
    expect(html).not.toContain('Sof jami');
  });

  it('survives an older payload that carries no return fields', () => {
    // A receipt fetched before this shipped, or a cached response, has neither key.
    const html = buildReceiptHtml(twoItems({}, { returned_quantity: undefined }), labels);
    expect(html).toBeTruthy();
    expect(html).not.toContain('<div class="receipt__returned">');
  });
});

describe('how the purchase was paid', () => {
  // A receipt said what was bought and what it cost and nothing about how it was settled. With
  // Click at the counter that gap matters: a customer holding a receipt for 1,000 soum had no way
  // to tell from the paper that 400 of it came off their card.
  const paid = (payments, change = []) => buildReceiptHtml(
    receipt({ payments, change_given: change }), labels,
  );

  it('names each method and its amount', () => {
    const html = paid([
      { method: 'cash', currency: 'UZS', amount: '600' },
      { method: 'click', currency: 'UZS', amount: '400' },
    ]);
    expect(html).toContain('Naqd');
    expect(html).toContain('Click');
    expect(html).toContain(labels.paidWith);
  });

  it('prints each amount in the currency it was paid in', () => {
    // A dollar sale settled partly in soum. Converting would print figures the customer never
    // handed over, which is the one thing a receipt must not do -- so two currencies on one chek
    // is correct rather than untidy.
    const html = paid([
      { method: 'cash', currency: 'USD', amount: '40.00' },
      { method: 'cash', currency: 'UZS', amount: '700000' },
    ]);
    expect(html).toContain('40.00 y.e');
    expect(html).toMatch(/700[\s ,]?000/);
  });

  it('shows change as a deduction, not netted into the cash line', () => {
    // The payment lines are what the shop kept; change is what went back across the counter.
    // Netting them would make the cash line disagree with the notes the customer handed over.
    const html = paid(
      [{ method: 'cash', currency: 'UZS', amount: '1000' }],
      [{ currency: 'UZS', amount: '250' }],
    );
    expect(html).toContain('Qaytim');
    expect(html).toMatch(/-[^<]*250/);
  });

  it('prints nothing at all when nothing was collected', () => {
    // A nasiya sale handed over with no money taken: the block has nothing to say, so it does not
    // appear and the paper is unchanged.
    const html = buildReceiptHtml(receipt({ payments: [], change_given: [] }), labels);
    expect(html).not.toContain(labels.paidWith);
  });

  it('leaves an older receipt untouched', () => {
    // Reprinting a sale from before this existed sends no `payments` key at all.
    const html = buildReceiptHtml(receipt(), labels);
    expect(html).not.toContain(labels.paidWith);
  });

  it('names each gateway separately rather than lumping them together', () => {
    // Click and Payme share one table server-side, so a receipt that printed one combined gateway
    // line would put Click's name on money Payme took. The provider's name is what the customer
    // reads, and it has to be the one that actually took the money.
    const html = paid([
      { method: 'click', currency: 'UZS', amount: '400' },
      { method: 'payme', currency: 'UZS', amount: '600' },
    ]);
    expect(html).toContain('Click');
    expect(html).toContain('Payme');
  });

  it('falls back to the code for a method it does not know', () => {
    // A new provider added server-side before the printer learns its name. An unlabelled amount is
    // still information; a blank line is a bug nobody can read. This is what lets the server grow
    // a third gateway without this module changing.
    const html = paid([{ method: 'uzum', currency: 'UZS', amount: '500' }]);
    expect(html).toContain('uzum');
  });

  it('escapes what it prints', () => {
    const html = buildReceiptHtml(
      receipt({ payments: [{ method: 'cash', currency: 'UZS', amount: '1' }] }),
      { ...labels, paidWith: '<script>x</script>' },
    );
    expect(html).not.toContain('<script>');
  });
});

describe('a bank transfer', () => {
  // The gap the payment block had since perechisleniye shipped. A transfer is not one of the four
  // payment columns -- the claim lives beside them on `TransferSale` -- so a sale settled by wire
  // printed a total with no account of where the money came from.
  //
  // **The rule these tests are here for:** som the bank has sent is a payment and prints under
  // "To'lov usuli"; som it has not sent is a claim and prints after the total, as a nasiya debt
  // does. Printing an unarrived wire as paid is the one error that matters on this paper, because
  // the receipt would then say the purchase was settled while the shop is still waiting.

  it('names the method for money the bank has sent', () => {
    const html = buildReceiptHtml(
      receipt({ payments: [{ method: 'transfer', currency: 'UZS', amount: '700000' }] }),
      labels,
    );
    expect(html).toContain("Bank o'tkazmasi");
    expect(html).toContain(labels.paidWith);
    // Not folded into the card or gateway wording: no card and no provider was involved.
    expect(html).not.toContain('Karta');
    expect(html).not.toContain('Click');
  });

  it('prints som even on a dollar-priced sale', () => {
    // A transfer claim is denominated in som whatever the goods were priced in, so the same chek
    // carries a dollar line and a som line. Converting either would print a figure nobody handed
    // over.
    const html = buildReceiptHtml(
      receipt({
        currency: 'USD',
        payments: [
          { method: 'cash', currency: 'USD', amount: '40.00' },
          { method: 'transfer', currency: 'UZS', amount: '1200000' },
        ],
      }),
      labels,
    );
    expect(html).toContain('40.00 y.e');
    expect(html).toMatch(/1[\s ,]?200[\s ,]?000/);
  });

  it('states what the bank still owes outside the paid block', () => {
    const html = buildReceiptHtml(receipt({ transfer_expected: '700000' }), labels);
    expect(html).toContain(labels.transferExpectedTitle);
    expect(html).toMatch(/700[\s ,]?000/);
    // Nothing has been paid, so there is no payment block at all for it to sit in.
    expect(html).not.toContain(labels.paidWith);
  });

  it('tells the customer the money has not arrived', () => {
    // The sentence is the point. Without it the figure reads as one more total.
    const html = buildReceiptHtml(receipt({ transfer_expected: '700000' }), labels);
    expect(html).toContain(labels.transferExpectedHint);
  });

  it('prints both halves when part of the wire has landed', () => {
    const html = buildReceiptHtml(
      receipt({
        payments: [{ method: 'transfer', currency: 'UZS', amount: '400000' }],
        transfer_expected: '600000',
      }),
      labels,
    );
    expect(html).toContain("Bank o'tkazmasi");
    expect(html).toContain(labels.transferExpectedTitle);
    expect(html).toMatch(/400[\s ,]?000/);
    expect(html).toMatch(/600[\s ,]?000/);
  });

  it('draws nothing on a sale with no transfer', () => {
    // Null, zero and absent all mean the same thing here, and an ordinary chek must be unchanged.
    [{}, { transfer_expected: null }, { transfer_expected: '0' }].forEach((over) => {
      expect(buildReceiptHtml(receipt(over), labels))
        .not.toContain(labels.transferExpectedTitle);
    });
  });

  it('escapes the wording of the expected block', () => {
    const html = buildReceiptHtml(
      receipt({ transfer_expected: '700000' }),
      { ...labels, transferExpectedTitle: '<script>x</script>' },
    );
    expect(html).not.toContain('<script>');
  });
});
