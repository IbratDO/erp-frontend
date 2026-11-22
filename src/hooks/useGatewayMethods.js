import { useCallback, useEffect, useState } from 'react';
import api from '../utils/api';
import gatewayApi from '../utils/gatewayPayApi';
import {
  cashShare,
  methodsSettled,
  overAllocated,
  parseGrouped,
  toAmount as methodAmount,
} from '../utils/paymentMethods';
import { completionBlock, failureText, isPending, totalUsable } from '../utils/gatewayPayHelpers';

/**
 * Splitting a sale's soum across Naqd, Click, Payme, Humo and Uzcard — the state behind the row.
 *
 * Lived inside `SaleCompletePayForm` until 2026-11-21, which is why **Buyurtmadan sotuvni
 * yakunlash could only ever take cash**: an order-based sale paid by Click had to be rung up as
 * notes, so the drawer read over by it at close and the farq absorbed the difference. Extracted
 * rather than copied, because a second copy of the till's money arithmetic is the one thing worth
 * refusing outright — there are twelve pieces of state here and two of them decide whether a
 * customer is charged twice.
 *
 * **Cash is the remainder, never typed.** Every other method is entered deliberately and what is
 * left is what the drawer must receive, so the parts cannot fail to add up to the total: there is
 * no second number to disagree with.
 *
 * **What the cashier typed into the Click box counts for nothing.** Only the provider's own answer
 * settles that part — `clickTakenUzs` is money Click says it took. A tick on cash is a person
 * saying they looked in the drawer; `Qabul qilish` on Click really takes money.
 *
 * The caller supplies `uzsForSplit` — the soum this sale is taking, less anything going to the
 * bank by transfer — and `usdPosted`. Both are read from the form's own boxes rather than
 * recomputed, so the row and the form can never disagree about the total.
 *
 * `modalProps` is handed back rather than rendered, because `ClickChargeModal` has to sit
 * **outside** the completion form: a form nested in a form is invalid HTML, and the inner submit
 * would bubble up and complete the sale instead of charging the card.
 */
export default function useGatewayMethods({
  sale,
  saleGroupId = null,
  uzsForSplit = 0,
  usdPosted = 0,
  dueUzs = 0,
  t,
  showNotification,
}) {
  // Loaded on open, which is the resume-after-a-crash path: the till creates its sale rows before
  // this window opens, so a crash kills the browser and not the sale. Reopening has to show what
  // has already been paid, or the cashier charges the customer a second time for money sitting
  // right there.
  const [gatewayPayments, setGatewayPayments] = useState([]);
  const [scanOpen, setScanOpen] = useState(false);
  // Which provider the scan window is charging. The gesture is identical for both, so one window
  // serves both rather than a second copy that drifts.
  const [scanProvider, setScanProvider] = useState('click');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastPayment, setLastPayment] = useState(null);
  // What the cashier intends to put on each method. Cash is absent on purpose — it is the
  // remainder of the soum, computed rather than typed.
  const [methodAmounts, setMethodAmounts] = useState({});
  // A person saying they have the notes in hand. Nothing is written when it is pressed; the sale
  // still records money in one moment, when it is completed.
  const [cashConfirmed, setCashConfirmed] = useState(false);
  // Counted separately from the soum, because that is how notes are counted in a drawer.
  const [usdCashConfirmed, setUsdCashConfirmed] = useState(false);

  const saleId = sale?.id ?? null;

  const reload = useCallback(async () => {
    // Guarded rather than conditioned on by the caller: these hooks run above the component's own
    // early returns, and hooks must run in the same order on every render.
    if (!saleId) return;
    try {
      const { data } = await gatewayApi.forSale(api, { saleId, saleGroupId });
      setGatewayPayments(data?.results || []);
    } catch {
      // A role without the permission, or the provider switched off. Not an error worth showing:
      // the button simply will not appear, and a cash sale is unaffected.
      setGatewayPayments([]);
    }
  }, [saleId, saleGroupId]);

  useEffect(() => { reload(); }, [reload]);

  // A tick given for one figure means nothing once that figure changes, so editing the dollars
  // clears the dollar tick. The soum side does the same in `setMethodAmount`.
  useEffect(() => { setUsdCashConfirmed(false); }, [usdPosted]);

  const setMethodAmount = useCallback((method, value) => {
    // Stored as a plain number string; `formatGrouped` decides how it is displayed. Keeping those
    // apart is what lets the box show "400 000" without the amount that reaches Click changing.
    setMethodAmounts((prev) => ({ ...prev, [method]: parseGrouped(value) }));
    // Any change to the split means the drawer figure has changed, so a tick given for the old
    // figure no longer means anything. Making the cashier look again is the point.
    setCashConfirmed(false);
  }, []);

  const openScan = useCallback((method) => {
    setError('');
    setLastPayment(null);
    setScanProvider(method);
    setScanOpen(true);
  }, []);

  /** Everything the form has to reset when it closes, so the next sale starts clean. */
  const reset = useCallback(() => {
    setMethodAmounts({});
    setCashConfirmed(false);
    setUsdCashConfirmed(false);
    setLastPayment(null);
    setError('');
    setScanOpen(false);
  }, []);

  const handleCharge = useCallback(async ({ otpData, amountUzs, idempotencyKey }) => {
    setError('');
    setBusy(true);
    try {
      const { data } = await gatewayApi.charge(api, {
        otpData, amountUzs, idempotencyKey, provider: scanProvider, saleId, saleGroupId,
      });
      setLastPayment(data);
      await reload();
      if (data?.consumable) {
        // Paid. The window closes and the cashier carries on with any cash — but **only now that
        // the payment window behind it states the amount in green**. Closing on its own was the
        // whole of the feedback during the first live payment, and it read as nothing happening.
        setScanOpen(false);
        showNotification?.(
          t('gateway.taken', {
            amount: Number(data.amount_uzs).toLocaleString(
              undefined, { maximumFractionDigits: 0 },
            ),
          }),
          'success',
        );
      }
    } catch (err) {
      setError(
        err.response?.data?.error
        || err.response?.data?.otp_data?.[0]
        || err.response?.data?.amount_uzs?.[0]
        || err.response?.data?.detail
        || t('gateway.errCharge'),
      );
    } finally {
      setBusy(false);
    }
  }, [scanProvider, saleId, saleGroupId, reload, showNotification, t]);

  const providerName = t(`gateway.method_${scanProvider}`);

  const handleCheck = useCallback(async (ref) => {
    setError('');
    setBusy(true);
    try {
      const { data } = await gatewayApi.refresh(api, ref);
      setLastPayment(data);
      await reload();
    } catch (err) {
      setError(err.response?.data?.error || t('gateway.errCheck', { provider: providerName }));
    } finally {
      setBusy(false);
    }
  }, [reload, providerName, t]);

  const clickTakenUzs = totalUsable(gatewayPayments);
  const cashDue = cashShare(uzsForSplit, methodAmounts);
  const methodState = methodsSettled({
    uzsPosted: uzsForSplit, amounts: methodAmounts, cashConfirmed, clickTakenUzs,
    usdPosted, usdCashConfirmed,
  });

  /**
   * Why the sale may not be completed yet, as a message, or `null`.
   *
   * One function so that every form asking it says the same thing. **Yakunlash is withheld while
   * any charge is unresolved**: completing against a charge that may not have succeeded credits
   * the till with money the shop might not have, and every report downstream believes it. The
   * opposite failure — the provider paid and the sale is still open — is visible, blocks nothing
   * and is recoverable from the needs-check list.
   */
  const blockingMessage = useCallback(() => {
    if (!methodState.ready) {
      return methodState.missing.includes('over')
        ? t('gateway.overAllocated')
        : t('gateway.errNotCollected');
    }
    const block = completionBlock(gatewayPayments);
    if (block.blocked) return t('gateway.errUnresolved', { count: block.count });
    return null;
  }, [methodState, gatewayPayments, t]);

  // Named for the provider being charged, so a Payme window does not say Click. The scan
  // instructions and the waiting state are identical for both, because the gesture is.
  const modalProps = {
    open: scanOpen,
    onClose: () => setScanOpen(false),
    // The amount typed into this provider's box, when there is one: the cashier has already
    // decided how much of the sale goes on it, and re-suggesting the whole sale would invite
    // charging the customer for the cash part as well.
    dueUzs: methodAmount(methodAmounts[scanProvider]) || dueUzs,
    payments: gatewayPayments,
    busy,
    error,
    lastPayment,
    onCharge: handleCharge,
    onCheck: handleCheck,
    labels: {
      title: t('gateway.titleFor', { provider: providerName }),
      intro: t('gateway.introFor', { provider: providerName }),
      close: t('actions.close', { ns: 'common' }),
      amount: t('gateway.amount'),
      amountHint: t('gateway.amountHint'),
      scan: t('gateway.scan'),
      scanHint: t('gateway.scanHintFor', { provider: providerName }),
      waitingForScan: t('gateway.waitingForScan'),
      typeByHand: t('gateway.typeByHand'),
      chargeButton: t('gateway.chargeButton'),
      charging: t('gateway.charging'),
      check: t('gateway.check', { provider: providerName }),
      checking: t('gateway.checking'),
      tryAgain: t('gateway.tryAgain'),
      alreadyTaken: t('gateway.alreadyTaken'),
      soum: t('currency.uzs', { ns: 'common' }),
      unresolvedTitle: t('gateway.unresolvedTitle'),
      unresolvedBody: t('gateway.unresolvedBody', { provider: providerName }),
      declinedTitle: t('gateway.declinedTitle'),
      declinedBody: t('gateway.declinedBody', { provider: providerName }),
      // Resolved here rather than inside the dialog so the precedence between our wording and the
      // provider's lives in one tested helper instead of in a component.
      ...(() => {
        const { text, note } = failureText(lastPayment, t);
        return { failureText: text, failureNote: note };
      })(),
      statePaid: t('gateway.statePaid'),
      stateFailed: t('gateway.stateFailed'),
      statePending: t('gateway.statePending'),
      stateOwed: t('gateway.stateOwed'),
      stateReversed: t('gateway.stateReversed'),
      stateUnknown: t('gateway.stateUnknown'),
    },
  };

  return {
    gatewayPayments,
    reload,
    reset,
    methodAmounts,
    setMethodAmount,
    cashConfirmed,
    setCashConfirmed,
    usdCashConfirmed,
    setUsdCashConfirmed,
    cashDue,
    clickTakenUzs,
    methodState,
    blockingMessage,
    openScan,
    modalProps,
    isOverAllocated: overAllocated(uzsForSplit, methodAmounts),
    pendingCount: gatewayPayments.filter(isPending).length,
  };
}
