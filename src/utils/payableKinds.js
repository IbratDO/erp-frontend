/**
 * What kind of debt a `Payable` row is, and how to say it.
 *
 * **One copy, because two pages now ask the same question.** Kreditorlik has asked it since it
 * was written; the "To'lanadigan to'lovlar" tab on Billing asks it of the same rows, filtered to
 * the ones somebody said they would pay by bank transfer. `ReceivablesPayables.js` imports
 * `payableKindCode` from here and re-exports it under its own name, so its tests and its sort
 * accessor are untouched and there is still exactly one list of branches.
 *
 * **The branch list is longer than the one it replaces, and that is the point.** A `Payable` can
 * hang off nine things; the page's own version knew seven, so a stock debt, an unpaid fixed asset
 * and a gateway's money owed back all coded as `''`. Harmless there — an empty code matches no
 * filter option, so those rows simply never answered the Kreditorlik turi filter — and **not**
 * harmless here, because a stock purchase bought on supplier credit is the commonest thing in the
 * whole system to carry a bank intention, so the new tab's rows would have been the unnamed ones.
 *
 * Order of checks matters and is deliberately the same as the label renderer's: the customer
 * deposit first, because those rows are synthesised rather than stored and carry an `order` id
 * that would otherwise read as a supplier debt.
 */

/** A prepayment a customer made on an order, built on demand rather than stored. */
export function isCustomerDepositPayable(p) {
  return p?.record_kind === 'customer_deposit';
}

/** Stable code for a payable's type — what a filter and a sort can agree on. */
export function payableKindCode(p) {
  if (!p) return '';
  if (isCustomerDepositPayable(p)) return 'customerdeposit';
  if (p.order) return 'supplier';
  if (p.dispatch) return 'dispatch';
  if (p.package_history) return 'package';
  if (p.inventory_batch) return 'stock';
  if (p.fixed_asset) return 'fixedasset';
  if (p.return_refund) return 'returnrefund';
  if (p.delivery_change_sale) return 'courierchange';
  if (p.gateway_payment) return 'gateway';
  if (p.finance_record) return 'finance';
  return '';
}

/**
 * The locale key naming each kind, in the `receivables` namespace.
 *
 * Deliberately **the same strings Kreditorlik prints**, not a second set written for this tab.
 * One debt has one name wherever it is shown; slice 12 made that rule for the Hisob field after
 * the same question ended up worded three ways, and two pages listing the same row are exactly
 * where a second copy would be noticed by the person reading both.
 */
export const PAYABLE_KIND_LABEL_KEYS = {
  customerdeposit: 'payableKinds.customerDeposit',
  supplier: 'payableKinds.supplier',
  dispatch: 'payableKinds.dispatch',
  package: 'payableKinds.package',
  stock: 'payableKinds.stock',
  fixedasset: 'payableKinds.fixedAsset',
  returnrefund: 'payableKinds.returnRefund',
  courierchange: 'payableKinds.courierChange',
  gateway: 'payableKinds.gatewayRefund',
  finance: 'payableKinds.otherExpense',
};

/**
 * What the debt is for, as a short reference a person can act on.
 *
 * A row reading only its own id tells the person paying it nothing — which is the reason the
 * serializer carries `inventory_batch_detail` at all. Where a detail object exists it is used;
 * where it does not, the id of the thing the debt hangs off is still better than the payable's
 * own, because that is the record somebody goes and looks at.
 */
export function payableReference(p, t) {
  if (!p) return '—';
  if (isCustomerDepositPayable(p)) {
    return t('payableRefs.order', { id: p.order_detail?.id || p.order || '—' });
  }
  if (p.order) return t('payableRefs.order', { id: p.order });
  if (p.dispatch) {
    return t('payableRefs.dispatch', {
      dispatch: p.dispatch,
      sale: p.dispatch_detail?.sale || '—',
    });
  }
  if (p.package_history) return t('payableRefs.packageHistory', { id: p.package_history });
  if (p.inventory_batch) {
    const d = p.inventory_batch_detail;
    // The product and quantity when the serializer sent them, because "Ombor #412" is not a
    // thing anybody can recognise and "Nike 43 x6" is.
    if (d?.product) {
      return t('payableRefs.stockLine', { product: d.product, quantity: d.quantity ?? '—' });
    }
    return t('payableRefs.stock', { id: p.inventory_batch });
  }
  if (p.fixed_asset) return t('payableRefs.fixedAsset', { id: p.fixed_asset });
  if (p.return_refund) {
    return t('payableRefs.returnRefund', {
      id: p.return_refund,
      sale: p.return_refund_detail?.sale_id || '—',
    });
  }
  if (p.delivery_change_sale) {
    return t('payableRefs.courierChange', { sale: p.delivery_change_sale });
  }
  if (p.gateway_payment) return t('payableRefs.gateway', { id: p.gateway_payment });
  if (p.finance_record) return t('payableRefs.finance', { id: p.finance_record });
  return '—';
}

/**
 * What a payable owes, as `{ uzs, usd }`.
 *
 * A debt can be owed in both currencies at once — a customer refund reverses a sale that was paid
 * in both, and a hand-added stock line can cost part dollars and part som on one layer. So the
 * two leg columns are read first and `amount`/`currency` only when both are zero, which is the
 * same precedence `payable_legs()` uses on the server. Reading `amount` first would report a
 * two-currency debt as whichever leg happened to be named in `currency`.
 */
export function payableLegs(p) {
  const uzs = parseFloat(p?.amount_uzs) || 0;
  const usd = parseFloat(p?.amount_usd) || 0;
  if (uzs > 0 || usd > 0) return { uzs, usd };
  const amount = parseFloat(p?.amount) || 0;
  const currency = String(p?.currency || 'USD').toUpperCase();
  return currency === 'UZS' ? { uzs: amount, usd: 0 } : { uzs: 0, usd: amount };
}
