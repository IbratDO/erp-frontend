/**
 * Naming a debt, and the strings the two Billing subtabs are made of.
 *
 * `payableKinds` exists because two pages now ask what kind of debt a row is: Kreditorlik, which
 * always did, and the "To'lanadigan to'lovlar" tab the owner asked for on 2026-11-22. The module
 * is one copy of a branch list that had drifted — the version living on the page knew seven of
 * the nine things a `Payable` can hang off.
 *
 * **The gap mattered in one direction only, which is why it is the first thing asserted here.** A
 * missing branch coded as `''`, and `''` matched no filter option, so on Kreditorlik those rows
 * merely never answered the Turi filter. On the new tab they would have been the *unnamed* rows —
 * and a stock purchase bought on supplier credit is the commonest debt in the whole system to
 * carry a bank intention, so the most important rows would have read "—".
 */
const fs = require('fs');
const path = require('path');

const {
  PAYABLE_KIND_LABEL_KEYS,
  isCustomerDepositPayable,
  payableKindCode,
  payableLegs,
  payableReference,
} = require('./payableKinds');

const LANGS = ['uz', 'ru', 'en'];
const ns = (lang, file) => require(`../locales/${lang}/${file}.json`);

/** Resolve a key path like `payableKinds.stock` against a namespace object. */
const at = (obj, keyPath) => keyPath.split('.').reduce((o, k) => (o || {})[k], obj);

describe('every kind of debt is named', () => {
  // The nine links on the model, plus the synthesised deposit row. Spelled out rather than
  // derived, because the point is to notice when a tenth link is added to `Payable` and this
  // list is not — which is the failure the module was written for.
  const CASES = [
    [{ record_kind: 'customer_deposit', order: 7 }, 'customerdeposit'],
    [{ order: 7 }, 'supplier'],
    [{ dispatch: 7 }, 'dispatch'],
    [{ package_history: 7 }, 'package'],
    [{ inventory_batch: 7 }, 'stock'],
    [{ fixed_asset: 7 }, 'fixedasset'],
    [{ return_refund: 7 }, 'returnrefund'],
    [{ delivery_change_sale: 7 }, 'courierchange'],
    [{ gateway_payment: 7 }, 'gateway'],
    [{ finance_record: 7 }, 'finance'],
  ];

  it.each(CASES)('%o codes as %s', (row, code) => {
    expect(payableKindCode(row)).toBe(code);
  });

  it('every code it can return has a label key', () => {
    // The general form, so a new branch cannot be added without its wording.
    CASES.forEach(([, code]) => {
      expect(PAYABLE_KIND_LABEL_KEYS[code]).toBeTruthy();
    });
  });

  it.each(LANGS)('%s has a word for all ten', (lang) => {
    const receivables = ns(lang, 'receivables');
    Object.values(PAYABLE_KIND_LABEL_KEYS).forEach((key) => {
      const label = at(receivables, key);
      expect(typeof label).toBe('string');
      expect(label.trim()).not.toBe('');
    });
  });

  it('a deposit is read before the order it hangs off', () => {
    // It carries an `order` id, so the order branch would claim it and a customer's own
    // prepayment would read as money owed to a supplier.
    expect(payableKindCode({ record_kind: 'customer_deposit', order: 7 })).toBe('customerdeposit');
    expect(isCustomerDepositPayable({ record_kind: 'customer_deposit' })).toBe(true);
    expect(isCustomerDepositPayable({ order: 7 })).toBe(false);
  });

  it('a row linked to nothing codes as nothing rather than throwing', () => {
    expect(payableKindCode({})).toBe('');
    expect(payableKindCode(null)).toBe('');
  });
});

describe('what the debt is for', () => {
  // `t` stubbed as "key + the values it was given", so these assert which reference was chosen
  // and what was put in it, without depending on any wording.
  const t = (key, vals) => `${key}:${JSON.stringify(vals || {})}`;

  it('names the product on a stock line rather than the layer id', () => {
    // "Ombor #412" is not a thing anybody can recognise.
    const out = payableReference(
      { inventory_batch: 412, inventory_batch_detail: { product: 'Nike 43', quantity: 6 } },
      t,
    );
    expect(out).toContain('payableRefs.stockLine');
    expect(out).toContain('Nike 43');
    expect(out).toContain('6');
  });

  it('falls back to the layer id when the detail did not arrive', () => {
    const out = payableReference({ inventory_batch: 412 }, t);
    expect(out).toContain('payableRefs.stock');
    expect(out).toContain('412');
  });

  it.each([
    [{ order: 7 }, 'payableRefs.order'],
    [{ fixed_asset: 7 }, 'payableRefs.fixedAsset'],
    [{ gateway_payment: 7 }, 'payableRefs.gateway'],
    [{ finance_record: 7 }, 'payableRefs.finance'],
  ])('%o references %s', (row, key) => {
    expect(payableReference(row, t)).toContain(key);
  });

  it.each(LANGS)('%s can render every reference it may be asked for', (lang) => {
    const refs = ns(lang, 'receivables').payableRefs;
    ['order', 'dispatch', 'packageHistory', 'stock', 'stockLine', 'fixedAsset', 'returnRefund',
      'courierChange', 'gateway', 'finance'].forEach((key) => {
      expect(typeof refs[key]).toBe('string');
      expect(refs[key].trim()).not.toBe('');
    });
  });
});

describe('what a debt owes', () => {
  it('reads both legs when a debt spans both currencies', () => {
    // A hand-added stock line can cost part dollars and part som on one layer.
    expect(payableLegs({ amount_uzs: '100000', amount_usd: '8', amount: '0', currency: 'USD' }))
      .toEqual({ uzs: 100000, usd: 8 });
  });

  it('reads the legs before amount/currency, not after', () => {
    // ⚠️ The precedence is the assertion. `amount` first would report a two-currency debt as
    // whichever leg `currency` happened to name and lose the other one entirely.
    expect(payableLegs({ amount_uzs: '100000', amount_usd: '8', amount: '8', currency: 'USD' }))
      .toEqual({ uzs: 100000, usd: 8 });
  });

  it('falls back to amount/currency for a single-currency debt', () => {
    expect(payableLegs({ amount: '50', currency: 'USD' })).toEqual({ uzs: 0, usd: 50 });
    expect(payableLegs({ amount: '400000', currency: 'UZS' })).toEqual({ uzs: 400000, usd: 0 });
  });

  it('answers zeroes rather than NaN for a row with nothing on it', () => {
    expect(payableLegs({})).toEqual({ uzs: 0, usd: 0 });
    expect(payableLegs(null)).toEqual({ uzs: 0, usd: 0 });
  });
});

describe('the two subtabs', () => {
  const KEYS = [
    'tabReceive', 'tabPay', 'payablesIntro', 'payablesTableTitle', 'payablesEmpty',
    'payablesTotal', 'colPayableId', 'colPayableKind', 'colPayableFor', 'colPayableAmount',
    'colPayableAccount', 'colPayableOpened', 'errLoadPayables',
  ];

  it.each(LANGS)('%s names both sides and the table', (lang) => {
    const transfers = ns(lang, 'sales').transfers;
    KEYS.forEach((key) => {
      expect(typeof transfers[key]).toBe('string');
      expect(transfers[key].trim()).not.toBe('');
    });
  });

  it.each(LANGS)('%s says opposite things on the two tabs', (lang) => {
    // One is money coming in and the other money going out. A receipt page that used one wording
    // for both would be worse than having no tabs at all.
    const { tabReceive, tabPay } = ns(lang, 'sales').transfers;
    expect(tabReceive).not.toEqual(tabPay);
  });

  it.each(LANGS)('%s does not tell the reader nothing is owed when the tab is empty', (lang) => {
    // The empty state is the one string on this tab that can mislead: most debts name no account,
    // so an empty table means nobody has chosen yet. It has to point somewhere else, so it is
    // asserted to mention the page that does list every debt.
    const { payablesEmpty, payablesIntro } = ns(lang, 'sales').transfers;
    const mentionsTheOtherPage = (s) => /ebitor|ебитор/i.test(s);
    expect(mentionsTheOtherPage(payablesEmpty)).toBe(true);
    expect(mentionsTheOtherPage(payablesIntro)).toBe(true);
  });
});

describe('the Kreditorlik turi filter can select every kind', () => {
  // Fixed on the owner's instruction, 2026-11-22. `stock`, `fixedasset` and `gateway` were in
  // neither the filter's options nor the label renderer, so those rows sat in the table with a
  // real amount against them, printed "—" as their Turi, and answered no selection. A debt
  // somebody has to pay that the page cannot name is the one row this table must not produce.
  const { PAYABLE_KIND_OPTIONS } = require('../pages/ReceivablesPayables');

  it('every code the helper can return is an option', () => {
    // The general form, asserted against the shared label keys rather than a written-out list,
    // so a tenth link on `Payable` cannot reach the page without an option.
    const offered = PAYABLE_KIND_OPTIONS.map((o) => o.value).sort();
    expect(offered).toEqual(Object.keys(PAYABLE_KIND_LABEL_KEYS).sort());
  });

  it('every option carries the same label key the tab uses', () => {
    // One debt, one name, wherever it is shown. Two label maps is how Kreditorlik and Billing
    // would end up calling the same row different things.
    PAYABLE_KIND_OPTIONS.forEach((option) => {
      expect(option.labelKey).toBe(PAYABLE_KIND_LABEL_KEYS[option.value]);
    });
  });

  it.each(['stock', 'fixedasset', 'gateway'])('%s is selectable', (code) => {
    expect(PAYABLE_KIND_OPTIONS.some((o) => o.value === code)).toBe(true);
  });

  it('every option can actually be reached by a row', () => {
    // The other direction: an option nothing codes as is a filter that always empties the table.
    const codes = new Set([
      payableKindCode({ record_kind: 'customer_deposit' }),
      payableKindCode({ order: 1 }),
      payableKindCode({ dispatch: 1 }),
      payableKindCode({ package_history: 1 }),
      payableKindCode({ inventory_batch: 1 }),
      payableKindCode({ fixed_asset: 1 }),
      payableKindCode({ return_refund: 1 }),
      payableKindCode({ delivery_change_sale: 1 }),
      payableKindCode({ gateway_payment: 1 }),
      payableKindCode({ finance_record: 1 }),
    ]);
    PAYABLE_KIND_OPTIONS.forEach((option) => {
      expect(codes.has(option.value)).toBe(true);
    });
  });
});

describe('the page and the component agree', () => {
  const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

  it('Kreditorlik has no second copy of the branch list', () => {
    // The whole reason the module exists. A reintroduced local `payableKindCode` would not fail
    // anything else: both copies would work, and they would drift the next time one is extended.
    const page = src('pages/ReceivablesPayables.js');
    expect(page).toMatch(/from '\.\.\/utils\/payableKinds'/);
    expect(page).not.toMatch(/function payableKindCode/);
    // Nor a second ladder of label branches. `payableKind` stays -- it shapes `{ kind, ref }` for
    // the JSX -- but it reads the shared keys, so it cannot drift from the code function the way
    // the two ladders here did.
    const renderer = page.slice(page.indexOf('function payableKind(p, t)'));
    expect(renderer.slice(0, 400)).toMatch(/PAYABLE_KIND_LABEL_KEYS/);
  });

  it('the tab asks the server which debts are bank debts', () => {
    // ⚠️ `settled_by: 'transfer'` and never a bucket name. A page holding its own list of bank
    // buckets stops covering one added later — the rule MoneyBalance.js is under — and a
    // `usd_transfer` day would show an empty tab rather than a wired debt.
    const component = src('components/BillingPayablesTable.jsx');
    expect(component).toMatch(/settled_by: 'transfer'/);
    // Matched against the code with the comments stripped out. The prose in this component names
    // `uzs_transfer` in order to explain why it must not appear in the code, so a plain substring
    // search reads the explanation as the very thing it warns about.
    const code = component
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/uzs_transfer/);
  });

  it('the money-out tab is only offered to somebody who can read its rows', () => {
    // The page is reached on `transfer.view` and the rows need `payables.view`. A reader holding
    // the first and not the second would press the tab and be refused by it: a missing tab reads
    // as "not your job", an error reads as "the system is broken". The Buxgalter role was that
    // case until the owner granted her `payables.view` on 2026-11-22; the check stays because it
    // is the general rule, not a workaround for one role.
    const page = src('pages/TransferPayments.js');
    expect(page).toMatch(/hasPermission\('payables\.view'\)/);
    // And the table itself, not only the button: a tab strip is a courtesy, never a gate.
    expect(page).toMatch(/activeTab === 'pay' && canSeePayables/);
  });

  it('the receive side still renders when the other tab is not available', () => {
    // Without the fallback the accountant would see a page with one tab and nothing under it.
    expect(src('pages/TransferPayments.js'))
      .toMatch(/activeTab === 'receive' \|\| !canSeePayables/);
  });

  it('the page opens on the side it has always shown', () => {
    // Opening on the new tab would move the page out from under everybody who reads the bank
    // statement on it daily.
    expect(src('pages/TransferPayments.js')).toMatch(/useState\('receive'\)/);
  });
});
