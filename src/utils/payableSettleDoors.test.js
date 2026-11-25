/**
 * Which page pays a perechisleniye debt, and which only shows it.
 *
 * The owner's instruction of 2026-11-25: an ombor line bought on credit with the bank named shows
 * a To'lash button on Debitor/Kreditorlik that **did not work**, and he moved the act to Billing
 * rather than have it repaired in two places — *"debitor/kreditorlik page should just display it,
 * and billing should do the actual to'lash action"*, with a hint there pointing to Billing. He
 * also chose **every** debt the Billing tab lists, not only ombor purchases.
 *
 * ⚠️ **The fault being fixed is a button that looks pressable and does nothing.** So the thing
 * worth pinning is not that a button exists, but that one is drawn **only** where a real door
 * exists and the reader may use it — and that a hint is drawn everywhere else, because a reader
 * who finds no control concludes the money is paid elsewhere, while one who finds a dead control
 * concludes the system is broken.
 */
const fs = require('fs');
const path = require('path');

const { SETTLE_DOORS, settleBody, settleDoorFor } = require('./payableSettleDoors');
const { isTransferBucket } = require('./ledgerBuckets');

const SRC = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

describe('each kind of debt is paid through its own door', () => {
  it('a stock layer is settled through the payable', () => {
    const door = settleDoorFor({ id: 7, inventory_batch: 3 });
    expect(door.url).toBe('/payables/7/settle_stock_purchase/');
    expect(door.permission).toBe('inventory.create');
  });

  it('a manual expense is settled through its finance record, not the payable', () => {
    // That row *is* the expense, and `settle` lives on its own viewset because completing it is
    // the same act as creating it paid. Keying this off the payable id would 404.
    const door = settleDoorFor({ id: 7, finance_record: 42 });
    expect(door.url).toBe('/finance/42/settle/');
    expect(door.permission).toBe('finance.settle');
  });

  it('an expense row with no finance record has no door', () => {
    expect(settleDoorFor({ id: 7, finance_record: null })).toBeNull();
  });

  it.each([
    ['a supplier order', { id: 1, order: 2 }],
    ['a cargo dispatch', { id: 1, dispatch: 2 }],
    ['a package purchase', { id: 1, package_history: 2 }],
    ['a customer refund', { id: 1, return_refund: 2 }],
    ['a courier change', { id: 1, delivery_change_sale: 2 }],
    ['a gateway refund', { id: 1, gateway_payment: 2 }],
    ['an unpaid fixed asset', { id: 1, fixed_asset: 2 }],
    ['a customer deposit', { id: 1, record_kind: 'customer_deposit', order: 2 }],
    ['a row linked to nothing', { id: 1 }],
  ])('%s has no door here, so it gets no button', (_label, row) => {
    // ⚠️ Each of these is paid on the page that owns the thing. A button here would be the tenth
    // door onto money that already has nine, which is the arrangement where one forgets a guard.
    expect(settleDoorFor(row)).toBeNull();
  });

  it('every door it can return is declared with a permission', () => {
    Object.values(SETTLE_DOORS).forEach((door) => {
      expect(typeof door.permission).toBe('string');
      expect(door.permission).toMatch(/\w+\.\w+/);
    });
  });
});

describe('the request body', () => {
  it('leaves out an account nobody chose', () => {
    // ⚠️ Both doors read "nothing sent" as "use the account the row was saved with". An empty
    // string would instead be a malformed account, and on the expense door it would wipe the
    // stored choice — which is what makes paying a wired debt a single press.
    expect(settleBody({ uzs: '', usd: '' })).toEqual({});
    expect(settleBody(null)).toEqual({});
  });

  it('sends the accounts that were chosen', () => {
    expect(settleBody({ uzs: 'uzs_transfer', usd: '' }))
      .toEqual({ uzs_account: 'uzs_transfer' });
    expect(settleBody({ uzs: 'uzs_cash', usd: 'usd_cash' }))
      .toEqual({ uzs_account: 'uzs_cash', usd_account: 'usd_cash' });
  });
});

describe('Billing draws the button, Kreditorlik draws a hint', () => {
  it('Billing posts to the door rather than to an endpoint of its own', () => {
    // No general "pay this payable" route was added, deliberately.
    const src = read('components/BillingPayablesTable.jsx');
    expect(src).toMatch(/settleDoorFor/);
    expect(src).toMatch(/api\.post\(door\.url, settleBody\(accounts\)\)/);
  });

  it('Billing draws no button when there is no door or no permission', () => {
    const src = read('components/BillingPayablesTable.jsx');
    expect(src).toMatch(/door && may \?/);
    expect(src).toMatch(/hasPermission\(door\.permission\)/);
    expect(src).toMatch(/transfers\.payableNoDoor/);
  });

  it('Billing reloads the list after paying, so the row leaves it', () => {
    expect(read('components/BillingPayablesTable.jsx')).toMatch(/await load\(\)/);
  });

  it('Kreditorlik offers a hint instead of its own button for these rows', () => {
    const src = read('pages/ReceivablesPayables.js');
    expect(src).toMatch(/function isPaidFromBilling/);
    expect(src).toMatch(/payablesTable\.paidOnBilling/);
    // The hint branch has to come **first** in the action chain, or the stock and expense
    // branches below it would still draw their buttons.
    const chain = src.slice(src.indexOf('isPaidFromBilling(payable) && payable.status'));
    expect(chain.indexOf('settleStockPurchase')).toBeGreaterThan(0);
    expect(chain.indexOf('paidOnBilling')).toBeLessThan(chain.indexOf('settleStockPurchase'));
  });

  it('Kreditorlik still lists the row, it just does not pay it', () => {
    // "Just display it" — the population is unchanged, only the action cell.
    const src = read('pages/ReceivablesPayables.js');
    expect(src).not.toMatch(/filter\([^)]*isPaidFromBilling/);
  });
});

describe('what counts as a bank account', () => {
  it('is derived by suffix, not listed', () => {
    expect(isTransferBucket('uzs_transfer')).toBe(true);
    ['uzs_cash', 'usd_cash', 'uzs_card', 'usd_card', '', null, 'uzs_mattress_transfer']
      .forEach((bt) => expect(isTransferBucket(bt)).toBe(false));
  });

  it('agrees with the server about which buckets are banks', () => {
    // The two sides derive the same way, which is what stops them disagreeing the day a
    // `usd_transfer` is added. The server still owns the *population*; this only decides what
    // Kreditorlik draws.
    const gate = fs.readFileSync(
      path.join(SRC, '..', '..', 'backend', 'erp_app', 'money_accounts.py'), 'utf8',
    );
    expect(gate).toMatch(/endswith\('_transfer'\)/);
  });
});
