import { useCallback, useEffect, useRef, useState } from 'react';
import i18n from '../i18n';
import api from '../utils/api';
import gatewayApi from '../utils/gatewayPayApi';
import {
  cashShare,
  methodsSettled,
  overAllocated,
  parseGrouped,
  toAmount as methodAmount,
} from '../utils/paymentMethods';
import {
  cardLine,
  completionBlock,
  failureText,
  inLanguage,
  isOnTerminal,
  isPending,
  isTerminalProvider,
  totalUsable,
  usableByProvider,
} from '../utils/gatewayPayHelpers';

/** How often the till asks about a terminal payment. The guide asks for one to two seconds. */
export const TERMINAL_POLL_MS = 2000;

/**
 * How long the till keeps asking before handing the payment to the needs-check list.
 *
 * Longer than the terminal's own three-minute limit and the server's grace on top of it, so a
 * payment that succeeds in its last second is still seen here. Stopping sooner is how a customer
 * who has paid is told they have not.
 */
export const TERMINAL_POLL_LIMIT_MS = 7 * 60 * 1000;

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

  // A terminal payment is settled by asking, every two seconds, until it is not in flight.
  const [polling, setPolling] = useState(false);
  // Asked for seven minutes with no answer: the payment is on the needs-check list now.
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const pollTimer = useRef(null);
  const mounted = useRef(true);

  const saleId = sale?.id ?? null;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = null;
    setPolling(false);
  }, []);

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
    setPollTimedOut(false);
    // Reopening the terminal window while one of its payments is still in flight shows that
    // payment, not a fresh amount box: offering a second charge beside one that may yet succeed is
    // how a customer pays twice.
    const inFlight = isTerminalProvider(method)
      ? gatewayPayments.find((p) => p.provider === method && isOnTerminal(p))
      : null;
    setLastPayment(inFlight || null);
    setScanProvider(method);
    setScanOpen(true);
  }, [gatewayPayments]);

  /** Everything the form has to reset when it closes, so the next sale starts clean. */
  const reset = useCallback(() => {
    stopPolling();
    setPollTimedOut(false);
    setMethodAmounts({});
    setCashConfirmed(false);
    setUsdCashConfirmed(false);
    setLastPayment(null);
    setError('');
    setScanOpen(false);
  }, [stopPolling]);

  /** The one place a settled payment is announced, whether it settled at once or by polling. */
  const announce = useCallback((data) => {
    if (!data?.consumable) return;
    // Paid. The window closes and the cashier carries on with any cash -- but **only now that
    // the payment window behind it states the amount in green**. Closing on its own was the
    // whole of the feedback during the first live payment, and it read as nothing happening.
    setScanOpen(false);
    const card = cardLine(data);
    showNotification?.(
      t(card ? 'gateway.takenCard' : 'gateway.taken', {
        amount: Number(data.amount_uzs).toLocaleString(
          undefined, { maximumFractionDigits: 0 },
        ),
        card,
        rrn: data.rrn || '',
      }),
      'success',
    );
  }, [showNotification, t]);

  /**
   * Ask about a terminal payment until it is no longer in flight.
   *
   * **A failed question is not a failed payment.** A network blip keeps the loop going; only the
   * deadline stops it, and then the payment is left pending -- on the needs-check list -- rather
   * than declared anything.
   */
  const pollTerminal = useCallback((ref, deadline) => {
    const step = async () => {
      if (!mounted.current) return;
      let data = null;
      try {
        ({ data } = await gatewayApi.refresh(api, ref));
      } catch {
        data = null;
      }
      if (!mounted.current) return;
      if (data) setLastPayment(data);
      // Stops once the terminal has answered, clearly or not. An unclear answer is left to the
      // reconciler and the needs-check list; asking it every two seconds would not change it.
      if (data && !isOnTerminal(data)) {
        pollTimer.current = null;
        setPolling(false);
        await reload();
        announce(data);
        return;
      }
      if (Date.now() >= deadline) {
        pollTimer.current = null;
        setPolling(false);
        setPollTimedOut(true);
        await reload();
        return;
      }
      pollTimer.current = setTimeout(step, TERMINAL_POLL_MS);
    };
    if (pollTimer.current) clearTimeout(pollTimer.current);
    setPolling(true);
    setPollTimedOut(false);
    pollTimer.current = setTimeout(step, TERMINAL_POLL_MS);
  }, [reload, announce]);

  const handleCharge = useCallback(async ({ otpData, amountUzs, idempotencyKey }) => {
    setError('');
    setBusy(true);
    try {
      const { data } = await gatewayApi.charge(api, {
        otpData, amountUzs, idempotencyKey, provider: scanProvider, saleId, saleGroupId,
      });
      setLastPayment(data);
      await reload();
      if (isTerminalProvider(scanProvider) && isOnTerminal(data)) {
        // In flight on the terminal. Settled by asking, never by waiting inside this request.
        pollTerminal(data.merchant_trans_id, Date.now() + TERMINAL_POLL_LIMIT_MS);
      } else {
        announce(data);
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
  }, [scanProvider, saleId, saleGroupId, reload, announce, pollTerminal, t]);

  /** Resume asking about a terminal payment that was already in flight when the window opened. */
  useEffect(() => {
    if (!scanOpen || !isTerminalProvider(scanProvider)) return;
    if (polling || pollTimer.current) return;
    if (lastPayment && isOnTerminal(lastPayment) && lastPayment.provider === scanProvider) {
      pollTerminal(lastPayment.merchant_trans_id, Date.now() + TERMINAL_POLL_LIMIT_MS);
    }
  }, [scanOpen, scanProvider, lastPayment, polling, pollTerminal]);

  /**
   * Ask the terminal to stop. **Changes nothing here**: polling continues, and the next answer says
   * whether the payment was stopped or the customer had already paid.
   */
  const handleCancel = useCallback(async (ref) => {
    setError('');
    try {
      await gatewayApi.cancel(api, ref);
    } catch (err) {
      setError(
        err.response?.data?.error
        || (Array.isArray(err.response?.data) ? err.response.data[0] : '')
        || t('gateway.errCancel'),
      );
    }
  }, [t]);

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
  // Per provider: each box is settled by its own provider's money, never by another's.
  const takenByMethod = usableByProvider(gatewayPayments);
  const cashDue = cashShare(uzsForSplit, methodAmounts);
  const methodState = methodsSettled({
    uzsPosted: uzsForSplit, amounts: methodAmounts, cashConfirmed, takenByMethod,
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
  const terminal = isTerminalProvider(scanProvider);
  const modalProps = {
    kind: terminal ? 'terminal' : 'scan',
    provider: scanProvider,
    polling,
    pollTimedOut,
    onCancel: handleCancel,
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
      intro: terminal
        ? t('gateway.introTerminal', { provider: providerName })
        : t('gateway.introFor', { provider: providerName }),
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
      unresolvedBody: terminal
        ? t('gateway.unresolvedTerminalBody')
        : t('gateway.unresolvedBody', { provider: providerName }),
      declinedTitle: t('gateway.declinedTitle'),
      declinedBody: t('gateway.declinedBody', { provider: providerName }),
      // Resolved here rather than inside the dialog so the precedence between our wording and the
      // provider's lives in one tested helper instead of in a component.
      ...(() => {
        const { text, note } = failureText(inLanguage(lastPayment, i18n.language), t);
        return { failureText: text, failureNote: note };
      })(),
      statePaid: t('gateway.statePaid'),
      stateFailed: t('gateway.stateFailed'),
      statePending: t('gateway.statePending'),
      stateOwed: t('gateway.stateOwed'),
      stateReversed: t('gateway.stateReversed'),
      stateUnknown: t('gateway.stateUnknown'),
      // The terminal window's own words. Unused by the scan window.
      sendToTerminal: t('gateway.sendToTerminal'),
      sending: t('gateway.sendingToTerminal'),
      waitingForCard: t('gateway.waitingForCard'),
      cancel: t('gateway.cancelTerminal'),
      cancelHint: t('gateway.cancelTerminalHint'),
      paidCard: t('gateway.paidCard'),
      timedOutTitle: t('gateway.terminalTimedOutTitle'),
      timedOutBody: t('gateway.terminalTimedOutBody'),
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
    takenByMethod,
    methodState,
    blockingMessage,
    openScan,
    modalProps,
    isOverAllocated: overAllocated(uzsForSplit, methodAmounts),
    pendingCount: gatewayPayments.filter(isPending).length,
  };
}
