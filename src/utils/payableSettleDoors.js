import { payableKindCode } from './payableKinds';

/**
 * Which endpoint pays which kind of debt, and what it needs.
 *
 * **Each kind of debt unwinds something different**, so each has its own door: a stock layer is
 * settled through the payable, a manual expense through the finance record it hangs off, a
 * courier's fee and a customer's deposit through theirs. There is no single "pay this payable"
 * endpoint and there should not be -- the plan's note on the Billing tab says a tenth door onto
 * money that already has nine is where one of them forgets a guard.
 *
 * What this module adds is **one place that knows the mapping**, because two pages now need it:
 * Kreditorlik, which has always had the buttons, and the "To'lanadigan to'lovlar" tab on Billing,
 * which the owner asked on 2026-11-25 to be where a perechisleniye debt is actually paid.
 *
 * ⚠️ **A kind with no door must not be given a button.** That is the fault being fixed: a button
 * that looks pressable and does nothing is worse than no button, because the reader concludes the
 * system is broken rather than that the money is paid somewhere else. `settleDoorFor` answers
 * `null` for those, and the caller shows a hint instead.
 */

/**
 * The permission each door requires.
 *
 * Named here so a page can hide a button the server would refuse. **The server is still the
 * gate** -- these mirror `rbac_view_config`'s maps, and a page hiding a button is a courtesy.
 * Getting one wrong shows a button that errors, never one that bypasses anything.
 */
export const SETTLE_DOORS = {
  // Paying for stock already on the shelf is the second half of buying it, so it takes the code
  // that buys -- `PAYABLE_ACTIONS['settle_stock_purchase']`.
  stock: { permission: 'inventory.create' },
  // A manual Xarajat saved with "Keyin to'laymiz". `FINANCE_ACTIONS['settle']`.
  finance: { permission: 'finance.settle' },
};

/**
 * Where to post to settle this debt, or `null` when this page cannot pay it.
 *
 * Returns `{ url, permission, needsAccount }`:
 *
 * * `url` is relative to the api client's base, as every other call on these pages is.
 * * `needsAccount` says whether the door reads `uzs_account` / `usd_account`. Both current doors
 *   do, and both **fall back to the account stored on the row** when none is sent -- which is why
 *   the picker can be pre-filled and left alone in the common case.
 */
export function settleDoorFor(payable) {
  const kind = payableKindCode(payable);
  if (kind === 'stock') {
    return {
      kind,
      url: `/payables/${payable.id}/settle_stock_purchase/`,
      permission: SETTLE_DOORS.stock.permission,
      needsAccount: true,
    };
  }
  if (kind === 'finance') {
    // Keyed by the **finance record**, not the payable: that row is the expense, and `settle`
    // lives on its own viewset because completing it is the same act as creating it paid.
    if (!payable?.finance_record) return null;
    return {
      kind,
      url: `/finance/${payable.finance_record}/settle/`,
      permission: SETTLE_DOORS.finance.permission,
      needsAccount: true,
    };
  }
  return null;
}

/**
 * The body for a settle request: only the accounts that were chosen.
 *
 * **An unchosen account is left out rather than sent empty**, because both doors read "nothing
 * sent" as "use the account the row was saved with" -- an empty string would instead be a
 * malformed account, and on the expense door it would wipe the stored choice. That fallback is
 * what makes paying a perechisleniye debt a single press.
 */
export function settleBody(accounts) {
  const body = {};
  if (accounts?.uzs) body.uzs_account = accounts.uzs;
  if (accounts?.usd) body.usd_account = accounts.usd;
  return body;
}
