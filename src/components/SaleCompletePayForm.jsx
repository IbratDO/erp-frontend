import React, { useEffect, useState } from 'react';
import BusyForm, { SubmitButton } from './BusyForm';
import Modal from './Modal';
import usePermissions from '../hooks/usePermissions';
import AmountInput from './AmountInput';
import ShortfallClassificationFields from './ShortfallClassificationFields';
import cbuRateLabel from '../utils/cbuRateLabel';
import GatewayChargeModal from './GatewayChargeModal';
import './GatewayUI.css';
import {
  formatGrouped,
  toAmount as methodAmount,
} from '../utils/paymentMethods';
import {
  withGatewayRefs,
  withGatewayRefsOnEveryLine,
} from '../utils/gatewayPayHelpers';
import useGatewayMethods from '../hooks/useGatewayMethods';
import PaymentMethodRow from './PaymentMethodRow';
import SaleChangeFields from './SaleChangeFields';
import TransferClassificationFields from './TransferClassificationFields';
import api from '../utils/api';
import { formatDisplayAmount, formatPlainAmount } from '../utils/currencyFormat';
import { lineTotal } from '../utils/quantity';
import useAppTranslation from '../hooks/useAppTranslation';
import {
  emptyPaymentFormState,
  buildPaymentFormDataFromSale,
  computePaymentDifferenceMeta,
  buildCompleteSaleRequest,
  buildGroupCompleteRequests,
  splitGroupPaymentByDue,
  validateAdvanceCompletionPayment,
  buildCrossCurrencyAdvanceConfirmMessage,
  buildSplitCurrencyConfirmMessage,
  buildAdditionalProfitConfirmMessage,
  buildCreditConfirmMessage,
  buildGiveawayConfirmMessage,
  saleHasOrderAdvance,
  saleAcceptsChange,
  applyGiveawayToggle,
  shortfallOptionsVisible,
  transferInSaleCurrency,
  transferAvailableFor,
} from '../utils/saleCompletePayHelpers';

/**
 * Complete sale & pay (status → completed). Shared by Sales and Dispatchers tabs.
 */
export default function SaleCompletePayForm({ sale, onClose, onSuccess, showNotification }) {
  const { t } = useAppTranslation(['sales', 'common']);
  const { hasPermission } = usePermissions();
  const canGiveaway = hasPermission('sales.giveaway');
  // Masked for everybody when the shop has Nasiya savdo switched off, so the same check answers
  // both "may this person lend?" and "does this shop lend at all?". See `feature_flags` on the server.
  const canMarkCredit = hasPermission('sales.mark_credit');
  // `transfer.confirm_at_sale` is checked inside `TransferClassificationFields`, not here, so
  // that no form offering the transfer box can forget it.
  const groupSales = sale?.groupSales?.length ? sale.groupSales : null;

  /**
   * What each line of the basket is being paid, and whether a person said so.
   *
   * **The split was always happening; it was just invisible.** `buildGroupCompleteRequests` has
   * divided the typed figure by each line's due since groups existed, and posted a separate
   * request per line -- so the server has always settled items individually. What the cashier
   * could not do was see the result, or correct it when one item was paid differently from the
   * rest. The owner asked for that on 2026-11-25.
   *
   * `touched` is the whole of the interaction design. Until somebody edits a line, the boxes
   * follow the total: type 244 and they refill 46.62 / 97.38. Once a line is edited the boxes
   * stop following and the **total follows them** instead, because at that point the sum of the
   * lines is what the customer actually handed over. Pressing "qayta taqsimlash" drops back to
   * following the total.
   *
   * Keeping the arrow one-way at any moment is what stops the two from chasing each other: the
   * total writes to the lines, or the lines write to the total, never both in one render.
   */
  const [lineAmounts, setLineAmounts] = useState([]);
  const [lineAmountsTouched, setLineAmountsTouched] = useState(false);
  const [paymentFormData, setPaymentFormData] = useState(() => emptyPaymentFormState());
  const [exchangeRate, setExchangeRate] = useState(null);
  const [exchangeRateError, setExchangeRateError] = useState(null);

  // Gateway charges already taken for this sale. Loaded on open, which is the resume-after-a-crash
  // path: the till creates its sale rows before this window opens, so a crash kills the browser and
  // not the sale. Reopening it has to show what has already been paid, or the cashier charges the
  // customer a second time for money sitting right there.

  useEffect(() => {
    if (!sale) {
      setExchangeRate(null);
      setExchangeRateError(null);
      setPaymentFormData(emptyPaymentFormState());
      return;
    }
    // Prefill immediately (same-currency advances work without rate); rebuild when CBU loads.
    setPaymentFormData(buildPaymentFormDataFromSale(sale, null));
    let cancelled = false;
    api
      .get('/exchange-rate/')
      .then((res) => {
        if (!cancelled) {
          setExchangeRate(res.data);
          setExchangeRateError(null);
          setPaymentFormData(buildPaymentFormDataFromSale(sale, res.data?.rate ?? null));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setExchangeRate(null);
          setExchangeRateError(t('completePay.errCbuRate'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sale, t]);

  // **Everything from here to the hook runs above the early return**, because hooks must be
  // called in the same order on every render and `useGatewayMethods` needs these figures.
  // `computePaymentShortfallMeta` answers for a missing sale, which is what makes that safe.
  const cbuRate = exchangeRate?.rate ?? null;

  /**
   * The boxes follow the total, until somebody edits one.
   *
   * One direction at a time: this writes lines **from** the total and never the reverse, and it
   * stops entirely once `lineAmountsTouched` is set -- after which `setLinePayment` below writes
   * the total **from** the lines. Two effects pointing at each other is how this kind of pair
   * ends up oscillating, so there is only ever one arrow live.
   */
  useEffect(() => {
    if (!groupSales?.length) {
      if (lineAmounts.length) setLineAmounts([]);
      return;
    }
    if (lineAmountsTouched) return;
    const next = splitGroupPaymentByDue(
      groupSales,
      parseFloat(paymentFormData.uzs) || 0,
      parseFloat(paymentFormData.usd) || 0,
      cbuRate,
    );
    const same = next.length === lineAmounts.length
      && next.every((a, i) => a.uzs === lineAmounts[i]?.uzs && a.usd === lineAmounts[i]?.usd);
    if (!same) setLineAmounts(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupSales, paymentFormData.uzs, paymentFormData.usd, cbuRate, lineAmountsTouched]);

  /**
   * A line was typed into: keep it, and make the total say the sum.
   *
   * The total is a statement about what the customer handed over, so once the lines disagree
   * with it the lines are right -- they are the per-item record that is actually posted. Writing
   * the sum back keeps every group-level reading honest: the shortfall, the change and the
   * gateway split all read `paymentFormData.uzs` / `.usd`.
   */
  /**
   * The form setter the shortfall panel writes through.
   *
   * **Choosing a discount, a conversion difference or credit means the sale is not Bepul**, and
   * the server refuses a sale that claims to be both. The rule used to live inside this form's
   * own copy of the panel; the shared panel knows nothing about giveaways, so it rides on the
   * setter instead -- which is the right place for it anyway, Bepul being this form's feature.
   */
  const setShortfallForm = (updater) => {
    setPaymentFormData((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : { ...prev, ...updater };
      const chose = next.balance_shortfall_type === 'discount'
        || !!next.apply_credit
        || !!next.apply_currency_conversion_difference;
      return chose ? { ...next, apply_giveaway: false } : next;
    });
  };

  const uzsTypedForLines = parseFloat(paymentFormData.uzs) || 0;
  const usdTypedForLines = parseFloat(paymentFormData.usd) || 0;

  const setLinePayment = (idx, field, value) => {
    setLineAmountsTouched(true);
    setLineAmounts((prev) => {
      const next = prev.map((a, i) => (
        i === idx ? { ...a, [field]: parseFloat(value) || 0 } : a
      ));
      const sumUzs = next.reduce((n, a) => n + (a.uzs || 0), 0);
      const sumUsd = next.reduce((n, a) => n + (a.usd || 0), 0);
      setPaymentFormData((form) => ({
        ...form,
        uzs: sumUzs > 0 ? String(sumUzs) : '',
        usd: sumUsd > 0 ? String(Math.round(sumUsd * 100) / 100) : '',
      }));
      return next;
    });
  };
  const shortfallMeta = computePaymentDifferenceMeta(sale, paymentFormData, cbuRate);
  const sc = paymentFormData.sale_currency || sale?.sale_currency || 'USD';
  // The soum the sale is taking, which is what the method row divides up. Read from the form's
  // own box rather than recomputed, so the two can never disagree about the total.
  const uzsPosted = methodAmount(paymentFormData.uzs);
  // Dollars take no part in the soum split: they are only ever cash, so this column mirrors the
  // box above rather than dividing anything.
  const usdPosted = methodAmount(paymentFormData.usd);
  // The transfer, valued once and read by everything below. Som on a som sale; on a dollar sale
  // the som still matters here, because the method row is the **som** arithmetic.
  const transferPart = transferInSaleCurrency(paymentFormData, sc, cbuRate);
  // **What the method row divides: the som total, less the part going to the bank.** The box
  // above keeps the sale's full figure -- a cashier entering a transfer must not watch the
  // amount due appear to change -- so the transfer's share is taken off here instead, and
  // `Naqd (so'm)` falls out as the remainder exactly as it does for Click Pass and Payme.
  //
  // Why the som box above falls while the sale's total does not: nothing types into this. A
  // transfer says how the total is *divided*, not what it is. This used to be done by lowering
  // the typed box instead, and the owner's report of it is the plainest statement of why that
  // was wrong: "due amount is changing if I enter the Bank o'tkazmasi field -- it should not
  // change unless I change it manually, it should be split only." The matching subtraction on
  // the way to the server happens once, in `buildCompleteSaleRequest`, which is what lets the
  // screen show the sale's full figure while the books record only what reached the drawer.
  const uzsForSplit = Math.max(0, uzsPosted - transferPart.som);

  // What to suggest charging, in soum. The sale is usually priced in dollars, so this goes through
  // the rate the form already holds rather than forming a second opinion about it.
  const clickDueUzs = (() => {
    const due = shortfallMeta?.due;
    if (due == null || Number.isNaN(due)) return 0;
    if (shortfallMeta.sc === 'UZS') return Math.round(due);
    const rate = parseFloat(exchangeRate?.rate);
    return Number.isFinite(rate) && rate > 0 ? Math.round(due * rate) : 0;
  })();

  // The method row's whole state, shared with Buyurtmadan sotuvni yakunlash.
  const gw = useGatewayMethods({
    sale,
    saleGroupId: groupSales?.length ? sale?.sale_group : null,
    uzsForSplit,
    usdPosted,
    dueUzs: clickDueUzs,
    t,
    showNotification,
  });

  if (!sale) return null;

  const listUnit = paymentFormData.list_unit_price ?? (parseFloat(sale.selling_price) || 0);
  const discountAmountPerUnit = paymentFormData.discount_amount_per_unit ?? (parseFloat(sale.discount_price) || 0);
  const finalUnit = paymentFormData.final_unit_price ?? Math.max(0, listUnit - discountAmountPerUnit);
  const qty = parseFloat(sale.quantity) || 1;
  const saleDiscountTotal = paymentFormData.sale_discount_total
    ?? lineTotal(qty, discountAmountPerUnit, sale.sale_currency);
  const finalDue =
    shortfallMeta.due != null && !Number.isNaN(shortfallMeta.due)
      ? shortfallMeta.due
      : paymentFormData.final_amount_due ?? lineTotal(qty, finalUnit, sale.sale_currency);

  // The change panel keys off the *gross* surplus, not `shortfallMeta.needs`: once change
  // covers the surplus the payment reads as exact and `needs` goes false, which would pull the
  // panel out from under the amounts the user just typed.
  const changeTol = shortfallMeta.sc === 'UZS' ? 1 : 0.005;
  // Credit is offered only against a genuine shortfall. There is nothing to owe on a surplus,
  // and the server would reject it, so the box should not be there to tick.
  //
  // The permission is folded in here rather than at the checkbox so everything downstream follows:
  // the shortfall hint stops mentioning nasiya, and `staleCredit` clears an `apply_credit` that a
  // stale form still carries — which matters the moment an Admin switches the feature off mid-shift.
  // A debt has to be owed by somebody, so a sale with no customer cannot go on nasiya. The till
  // can now ring a basket up anonymously (`ShopSettings.pos_customer_required`), and a
  // `CreditSale` reads its debtor off the sale rather than storing one — so the receivable would
  // sit on Qarzdorlik for ever with a blank name and nobody to ask.
  //
  // `=== null` and not `!= null`: only an **explicitly** absent customer hides the box. A sale
  // serialized without the field at all is a shape this form has never had to think about, and
  // silently hiding nasiya from every one of them would be a far worse failure than the server
  // refusing the odd request. The server carries the same check and is the real guard.
  const customerUnknown = sale?.customer === null;
  const creditAvailable =
    canMarkCredit
    && !customerUnknown
    && shortfallMeta.short != null && shortfallMeta.short > changeTol;
  // Bank transfer is offered only where it can actually be taken, and each condition is a
  // decision rather than a convenience:
  //
  //   * **a CBU rate, on a dollar-priced sale.** ~~A som-priced sale~~ — that was the owner's
  //     decision of 2026-11-08 and he reversed it on 2026-11-11: "perechisleniye should work in
  //     uzs, usd should only work in naqd". The amount is always som; on a dollar sale it is
  //     valued at the CBU rate, which is why the rate is a condition rather than a convenience.
  //     What it costs is a som claim standing against revenue frozen in dollars, reported by
  //     `sale_transfer_soum_legs` on the sheet's FX line rather than avoided;
  //   * **somebody on the sale** — a transfer opens a receivable, and a debt owed by nobody
  //     cannot be collected; the same rule nasiya has whatever `pos_customer_required` says. This
  //     condition used to read `is_organisation`: the owner's original specification allowed a
  //     transfer only to a registered organisation and he **dropped that on 2026-11-09**, because
  //     anybody can wire money from their phone, and the rule's one real cost was refusing a
  //     private customer who had *already paid* — which left the cashier recording bank money as
  //     cash. `is_organisation` is still served by `CustomerLiteSerializer` and still worth
  //     recording; nothing gates on it;
  //   * **one currency across a group.** A group is paid once and divided per line, so the
  //     transfer is apportioned by each line's due in `buildGroupCompleteRequests` — the same
  //     weights the payment, the discount, the FX amount and the change already use, with the
  //     last share taken by subtraction so the parts add back to the typed figure exactly. The
  //     first build hid the box on a group because that apportioning did not exist; it does now.
  //     The synthetic group sale borrows the *first* line's currency, so a mixed basket would
  //     have every line valued at a currency only one of them is priced in.
  //
  // The server re-checks every one of these, line by line: every line of a group completes
  // through the same `update_status` endpoint a single sale does, so there is no group path for
  // a check to be missing from. The box is a courtesy, not a control.
  // **Offered on every som sale with a customer, whether anything is owing or not.**
  //
  // It used to carry `shortfallMeta.short > changeTol` as well, copied from the nasiya checkbox
  // beside it, and that made it invisible in the one situation a cashier reaches it from: the
  // amount due already filled into the som box. You cannot choose how a sale is paid from a form
  // that only offers the choice once you have under-paid. Ticking it and typing an amount now
  // *creates* the shortfall, by lowering the som box -- see `uzsForSplit`.
  //
  // The rule itself lives in `transferAvailableFor`, because Buyurtmadan sotuvni yakunlash asks
  // the same question of the same sale and the two must not be able to disagree.
  const transferAvailable = transferAvailableFor({
    sale, lines: groupSales, cbuRate,
  });
  // Bepul is offered only when the sale really is free: nothing typed in either currency, and
  // something actually owing. Part-paid is a discount on a real sale, and the server refuses
  // the flag in that case anyway — so showing the box there would only invite a rejection.
  const nothingReceived =
    !(parseFloat(paymentFormData.uzs) > 0) && !(parseFloat(paymentFormData.usd) > 0);
  const giveawayAvailable =
    canGiveaway && nothingReceived && shortfallMeta.due != null && shortfallMeta.due > 0;
  const isGiveaway = !!paymentFormData.apply_giveaway;
  const changeAvailable =
    saleAcceptsChange(sale)
    && (
      paymentFormData.apply_change
      || (shortfallMeta.requiredChange != null && shortfallMeta.requiredChange > changeTol)
    );

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      const meta = computePaymentDifferenceMeta(sale, paymentFormData, cbuRate);
      const uzsT = parseFloat(paymentFormData.uzs) || 0;
      const usdT = parseFloat(paymentFormData.usd) || 0;
      const advanceCheck = validateAdvanceCompletionPayment(
        sale,
        paymentFormData.uzs,
        paymentFormData.usd,
        undefined,
        cbuRate,
        meta.changeInSc || 0,
      );
      if (!advanceCheck.ok) {
        showNotification(advanceCheck.error, 'error');
        return;
      }

      if (meta.mixed) {
        showNotification(t('completePay.errRateLoading'), 'error');
        return;
      }

      if (advanceCheck.needsSplitCurrencyConfirm) {
        if (
          !window.confirm(
            buildSplitCurrencyConfirmMessage({
              sale,
              uzsAmount: advanceCheck.uzsAmount,
              usdAmount: advanceCheck.usdAmount,
              due: advanceCheck.due,
              sc: advanceCheck.sc,
              cbuRate: advanceCheck.cbuRate,
              paidInSaleCurrency: advanceCheck.paidInSaleCurrency,
              exchangeRate,
              transferSom: meta.transferSom,
            }),
          )
        ) {
          return;
        }
      } else if (advanceCheck.needsCrossCurrencyConfirm) {
        if (!window.confirm(buildCrossCurrencyAdvanceConfirmMessage(advanceCheck, exchangeRate))) return;
      } else if ((meta.splitCurrency || meta.crossCurrency) && (uzsT > 0 || usdT > 0)) {
        if (
          !window.confirm(
            buildSplitCurrencyConfirmMessage({
              sale,
              uzsAmount: uzsT,
              usdAmount: usdT,
              due: meta.due,
              sc: meta.sc,
              cbuRate,
              paidInSaleCurrency: meta.paid,
              exchangeRate,
              transferSom: meta.transferSom,
            }),
          )
        ) {
          return;
        }
      }

      if (meta.exceedsRemainingDue) {
        showNotification(
          t('completePay.errExceedsDue', { due: meta.due.toFixed(2), currency: meta.sc }),
          'error',
        );
        return;
      }

      if (paymentFormData.dispatch_payment_needed) {
        const dAmt = parseFloat(String(paymentFormData.dispatch_payment_amount).replace(',', '.')) || 0;
        if (dAmt <= 0) {
          showNotification(t('completePay.errDispatchAmount'), 'error');
          return;
        }
      }

      if (
        paymentFormData.balance_shortfall_type === 'discount'
        && !(parseFloat(paymentFormData.balance_shortfall_amount) > 0)
      ) {
        showNotification(t('completePay.errDiscountAmount'), 'error');
        return;
      }

      // Asked before anything is sent, because this is the one completion where the shop ends
      // up with less than it started and nobody hands anything over to make that obvious.
      if (paymentFormData.apply_giveaway) {
        if (!window.confirm(buildGiveawayConfirmMessage(meta))) return;
      }

      const wantsCredit = !!paymentFormData.apply_credit;
      if (wantsCredit) {
        if (meta.creditWithNothingOwing) {
          showNotification(t('completePay.errCreditNothingOwing'), 'error');
          return;
        }
        if (meta.sharesExceedGap) {
          showNotification(t('completePay.errSharesExceedGap'), 'error');
          return;
        }
        if (meta.creditDueDateMissing) {
          showNotification(t('completePay.errCreditDueDate'), 'error');
          return;
        }
        if (!window.confirm(buildCreditConfirmMessage(meta, paymentFormData.credit_due_date))) return;
      }

      if (paymentFormData.apply_change) {
        const chUzs = parseFloat(paymentFormData.change_uzs) || 0;
        const chUsd = parseFloat(paymentFormData.change_usd) || 0;
        if (chUzs <= 0 && chUsd <= 0) {
          showNotification(t('completePay.errChangeAmount'), 'error');
          return;
        }
        if (meta.changePending) {
          showNotification(t('completePay.errRateLoading'), 'error');
          return;
        }
      }

      // **"Pul tushgan" asks once, and names the customer and the sum rather than saying
      // "are you sure".** A confirm that only asks is one people learn to dismiss; one that
      // states what is about to be asserted is one they read. This is money entering the books
      // on the cashier's word, so it is the one place in this form that deserves the friction.
      if (paymentFormData.apply_transfer && paymentFormData.transfer_received) {
        const confirmed = window.confirm(
          t('completePay.transferReceivedConfirm', {
            customer: sale?.customer_detail?.name || '',
            amount: formatGrouped(parseFloat(paymentFormData.transfer_amount) || 0),
          }),
        );
        if (!confirmed) return;
      }

      // Ticked credit, then raised the payment until nothing was owing. The box has already
      // gone from the form, so drop the stale flag rather than sending a debt of nothing.
      const staleCredit = wantsCredit && !creditAvailable;
      let effForm = staleCredit
        ? { ...paymentFormData, apply_credit: false, credit_amount: '', credit_due_date: '' }
        : paymentFormData;
      // The same staleness for a transfer: ticked, then the payment was raised until nothing was
      // owing, or the customer was cleared off the sale. The box is gone from the form, so the
      // flag must not travel with the request.
      if (effForm.apply_transfer && !transferAvailable) {
        effForm = {
          ...effForm, apply_transfer: false, transfer_amount: '', transfer_received: false,
        };
      }
      let effMeta = staleCredit ? computePaymentDifferenceMeta(sale, effForm, cbuRate) : meta;
      if (meta.needsAdditionalProfitConfirm) {
        if (!window.confirm(buildAdditionalProfitConfirmMessage(meta, exchangeRate))) return;
        effForm = { ...effForm, apply_additional_profit: true };
        effMeta = computePaymentDifferenceMeta(sale, effForm, cbuRate);
      }

      // Nothing typed in either currency and none of the options ticked, on a sale that is owed
      // money. Its own message rather than the generic shortfall one, because there is no
      // "difference" to classify here — the form has simply been told nothing, and completing
      // would record the sale as paid in full against a till that never saw a som.
      if (
        !effMeta.mixed
        && effMeta.paid == null
        && effMeta.due != null
        && effMeta.due > 0
      ) {
        showNotification(t('completePay.errNothingEntered'), 'error');
        return;
      }

      if (effMeta.differenceNeedsClassification) {
        showNotification(t('completePay.errShortfall'), 'error');
        return;
      }

      // **Withheld while any Click charge is unresolved.** Completing against a charge that may not
      // have succeeded credits the till with money the shop might not have, and every report
      // downstream believes it. The opposite failure -- Click paid and the sale still open -- is
      // visible, blocks nothing and is recoverable from the needs-check list.
      // Every part of the soum has to have been collected, each by its own kind of evidence: the
      // drawer by a person who looked in it, Click by Click. A sale completed short credits the
      // till with money the shop does not have, and every report downstream believes it.
      const blocked = gw.blockingMessage();
      if (blocked) {
        showNotification(blocked, 'error');
        return;
      }

      // References only -- never an amount. The server moves the matching slice from the cash leg
      // to the card leg itself, from charges it made and recorded; a `uzs_card` figure sent from
      // here would be folded straight back into cash by its sanitiser.
      const requestData = withGatewayRefs(
        buildCompleteSaleRequest(effForm, effMeta, exchangeRate), gw.gatewayPayments,
      );
      if (groupSales?.length) {
        const requests = withGatewayRefsOnEveryLine(
          // The boxes, not a fresh split: a line the cashier corrected must post as corrected.
          buildGroupCompleteRequests(groupSales, effForm, effMeta, exchangeRate, lineAmounts),
          gw.gatewayPayments,
        );
        for (const req of requests) {
          await api.post(`/sales/${req.id}/update_status/`, req.data);
        }
        showNotification(t('completePay.successGroup', { count: groupSales.length }), 'success');
      } else {
        await api.post(`/sales/${sale.id}/update_status/`, requestData);
        showNotification(t('completePay.success'), 'success');
      }
      onSuccess?.();
      onClose?.();
    } catch (error) {
      console.error('Error completing sale:', error);
      showNotification(error.response?.data?.error || t('completePay.errComplete'), 'error');
    }
  };

  const handleCancel = () => {
    setPaymentFormData(emptyPaymentFormState());
    onClose?.();
  };

  // The caller only renders this component when there is a sale to settle, so it is open
  // whenever it exists; `onClose` unmounts it from the parent's side.
  return (
    <Modal
      open
      onClose={handleCancel}
      closeLabel={t('actions.close', { ns: 'common' })}
      closeOnBackdrop={false}
      title={t('completePay.title', { id: sale.id })}
    >
      <p style={{ color: '#666', marginBottom: '16px', fontSize: '0.9em' }}>{t('completePay.intro')}</p>
      {exchangeRate?.rate && (
        <p style={{ color: '#4a5568', marginBottom: '12px', fontSize: '0.85em' }}>{cbuRateLabel(exchangeRate, t)}</p>
      )}
      {exchangeRateError && (
        <p style={{ color: '#b45309', marginBottom: '12px', fontSize: '0.85em' }}>{exchangeRateError}</p>
      )}
      <div
        style={{
          marginBottom: 16,
          padding: '12px 14px',
          background: '#f8f9fa',
          borderRadius: 6,
          fontSize: '0.9em',
          color: '#444',
          lineHeight: 1.5,
        }}
      >
        {/* Two readings, not four. The list price and the final price were removed on the
            owner's instruction (2026-11-11): with no discount they are the same number printed
            twice and then a third time as the amount due, and the discount line below already
            says what came off. `completePay.listPrice` / `completePay.finalPrice` are left in
            the locale files, and `list_unit_price` / `final_unit_price` on the form state, so
            restoring the pair is a JSX change and no re-translation. */}
        <div className="pay-summary">
          <span>
            <strong>{t('completePay.discount')}</strong>{' '}
            {formatDisplayAmount(discountAmountPerUnit, sc)} {t('completePay.perUnit')}
            {saleDiscountTotal > 0 && qty > 1
              ? ` · ${formatDisplayAmount(saleDiscountTotal, sc)} ${t('completePay.total')}`
              : ''}
          </span>
          <span className="pay-summary__due">
            <strong>{t('completePay.amountDue')}</strong> {formatDisplayAmount(finalDue, sc)}
          </span>
        </div>
      </div>
      <BusyForm onSubmit={handleSubmit}>
        <div className="form-grid">
          {paymentFormData.prepayment_amount && parseFloat(paymentFormData.prepayment_amount) > 0 && (
            <div className="form-group" style={{ gridColumn: '1 / -1' }}>
              <label>{t('completePay.prepayment')}</label>
              <input
                type="text"
                value={formatDisplayAmount(
                  paymentFormData.prepayment_amount,
                  paymentFormData.prepayment_currency || sc,
                )}
                readOnly
                style={{ backgroundColor: '#f5f5f5', cursor: 'not-allowed' }}
              />
              <small style={{ color: '#666', marginTop: '5px', display: 'block' }}>
                {t('completePay.prepaymentHint')}
              </small>
            </div>
          )}
          <div className="form-group">
            <label>{t('currency.uzs', { ns: 'common' })}</label>
            <AmountInput currency="UZS"
              placeholder="0"
              // Som is whole. The field will not take a decimal point, and the server refuses
              // one too -- the same rule in two layers, because a mask is not a guard.
              wholeOnly
              value={paymentFormData.uzs ?? ''}
              onChange={(e) => setPaymentFormData({ ...paymentFormData, uzs: e.target.value })}
            />
          </div>
          <div className="form-group">
            <label>{t('currency.usd', { ns: 'common' })}</label>
            <AmountInput currency="USD"
              placeholder="0"
              value={paymentFormData.usd ?? ''}
              onChange={(e) => setPaymentFormData({ ...paymentFormData, usd: e.target.value })}
            />
          </div>

          {/*
            **What each item is being paid.** The split has always happened on the way out; this
            is the first time anybody can see it, and the first time a line can be corrected when
            one item was settled differently from the rest.

            Shown only for a basket, and only once there is money to divide: an empty breakdown
            above an empty payment is noise, and the row of zeroes would read as a demand to fill
            them in. A single sale has nothing to split.
          */}
          {groupSales?.length > 1 && lineAmounts.length === groupSales.length
            && (uzsTypedForLines > 0 || usdTypedForLines > 0) ? (
            <div className="form-group" style={{ gridColumn: '1 / -1' }}>
              <label>{t('completePay.perLineTitle')}</label>
              <p style={{ margin: '0 0 8px', fontSize: '0.85em', color: '#666' }}>
                {lineAmountsTouched
                  ? t('completePay.perLineEdited')
                  : t('completePay.perLineHint')}
              </p>
              <div className="data-table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t('completePay.perLineItem')}</th>
                      <th className="batch-sale-lines__td--num">
                        {t('currency.uzs', { ns: 'common' })}
                      </th>
                      <th className="batch-sale-lines__td--num">
                        {t('currency.usd', { ns: 'common' })}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {groupSales.map((line, idx) => (
                      <tr key={line.id}>
                        <td>
                          #{line.id} {'\u2014'} {line.product_detail?.brand}{' '}
                          {line.product_detail?.model}
                        </td>
                        <td className="batch-sale-lines__td--num">
                          <AmountInput wholeOnly currency="UZS"
                            className="batch-sale-lines__control"
                            placeholder="0"
                            value={lineAmounts[idx]?.uzs ? String(lineAmounts[idx].uzs) : ''}
                            onChange={(e) => setLinePayment(idx, 'uzs', e.target.value)}
                          />
                        </td>
                        <td className="batch-sale-lines__td--num">
                          <AmountInput currency="USD"
                            className="batch-sale-lines__control"
                            placeholder="0"
                            value={lineAmounts[idx]?.usd ? String(lineAmounts[idx].usd) : ''}
                            onChange={(e) => setLinePayment(idx, 'usd', e.target.value)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {lineAmountsTouched ? (
                <button
                  type="button"
                  className="btn-edit"
                  style={{ marginTop: 8 }}
                  onClick={() => setLineAmountsTouched(false)}
                >
                  {t('completePay.perLineResplit')}
                </button>
              ) : null}
            </div>
          ) : null}

          {shortfallMeta.due != null && !Number.isNaN(shortfallMeta.due) && (
            <div className="form-group" style={{ gridColumn: '1 / -1' }}>
              <p style={{ margin: 0, fontSize: '0.9em', color: '#444' }}>
                <strong>{t('completePay.amountDueAfterPrepay')}</strong>{' '}
                {shortfallMeta.sc === 'UZS'
                  ? `${shortfallMeta.due.toLocaleString(undefined, { maximumFractionDigits: 0 })} UZS`
                  : `${shortfallMeta.due.toFixed(2)} USD`}
                {saleHasOrderAdvance(sale) && (
                  <>
                    {' '}
                    {t('completePay.maxInCurrency', {
                      currency: shortfallMeta.sc,
                      other: shortfallMeta.sc === 'USD' ? 'UZS' : 'USD',
                    })}
                  </>
                )}
                {shortfallMeta.paid != null &&
                (parseFloat(paymentFormData.uzs) || parseFloat(paymentFormData.usd)) ? (
                  <>
                    {' '}
                    ·{' '}
                    <strong>
                      {shortfallMeta.splitCurrency || shortfallMeta.crossCurrency
                        ? t('completePay.totalAtCbuIn', { currency: shortfallMeta.sc })
                        : t('completePay.enteredIn', { currency: shortfallMeta.sc })}
                    </strong>{' '}
                    {/*
                      Cash **and** bank transfer. `paid` is the cash alone -- right for the
                      ledger, wrong under a heading that says "jami", and it made this line
                      disagree with the shortfall printed directly beneath it.
                    */}
                    {(() => {
                      const total = shortfallMeta.totalPaidWithTransfer != null
                        ? shortfallMeta.totalPaidWithTransfer
                        : shortfallMeta.paid;
                      return shortfallMeta.sc === 'UZS'
                        ? total.toLocaleString(undefined, { maximumFractionDigits: 0 })
                        : total.toFixed(2);
                    })()}{' '}
                    {shortfallMeta.sc === 'UZS' ? 'UZS' : 'USD'}
                  </>
                ) : null}
              </p>
            </div>
          )}
          {changeAvailable && (
            <div className="form-group" style={{ gridColumn: '1 / -1' }}>
              <SaleChangeFields
                form={paymentFormData}
                setForm={setPaymentFormData}
                sc={shortfallMeta.sc}
                required={shortfallMeta.requiredChange}
                cbuRate={cbuRate}
                t={t}
              />
            </div>
          )}
          {/*
            **The shared panel, not a copy of it.** This form carried its own 190-line version of
            the discount / conversion-difference / credit options, identical in intent to
            `ShortfallClassificationFields` and drifting from it in practice: when the spacing, the
            missing figure, the option order and the capitalisation were fixed on 2026-11-25, the
            fixes landed on the shared component and this form kept every one of the defects. The
            owner found the two screens looking different and asked for them matched.

            `setShortfallForm` is the one thing this form needs that the others do not: choosing
            any of the three answers means the sale is **not** a giveaway, and the server refuses a
            sale that claims to be both. That rule lived inside the copy; it now wraps the setter,
            so the panel stays general and the rule stays here where Bepul is.
          */}
          {shortfallOptionsVisible(shortfallMeta, paymentFormData) && (
            <div className="form-group" style={{ gridColumn: '1 / -1' }}>
              <ShortfallClassificationFields
                form={paymentFormData}
                setForm={setShortfallForm}
                meta={shortfallMeta}
                t={t}
                allowCredit={creditAvailable}
              />
            </div>
          )}

          {/*
            **Bepul sits outside the shortfall block, and must.** That block asks where missing
            money went, which is only a question once money was typed and fell short. Under Bepul
            nothing was typed and nothing is missing -- `shortfallOptionsVisible` returns false --
            so offering Chegirma here would be a way to describe a gift as a discount.

            `applyGiveawayToggle` clears the other three answers when it is switched on, and
            `setShortfallForm` clears Bepul when any of them is switched on, so the two can never
            both be set. The server refuses a sale claiming to be both.
          */}
          {giveawayAvailable && (
            <div className="form-group" style={{ gridColumn: '1 / -1' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={isGiveaway}
                  onChange={(e) => setPaymentFormData(
                    applyGiveawayToggle(paymentFormData, e.target.checked),
                  )}
                />
                <span>{t('completePay.giveawayOption')}</span>
              </label>
              {isGiveaway && (
                <small style={{ color: '#666', marginTop: 6, display: 'block' }}>
                  {t('completePay.giveawayHint', {
                    amount: formatPlainAmount(finalDue, sc === 'UZS' ? 0 : 2),
                    currency: sc,
                  })}
                </small>
              )}
            </div>
          )}

          {/*
            Beside the credit box and outside the shortfall block, for the same reason credit is
            outside it: that block only appears once money has been typed and come up short, and a
            transfer sale is exactly the case where nothing is typed at all — the organisation
            takes the goods and the bank pays later.
          */}
          {transferAvailable && (
            <TransferClassificationFields
              form={paymentFormData}
              setForm={setPaymentFormData}
              meta={shortfallMeta}
              t={t}
              saleCurrency={sc}
            />
          )}

          {paymentFormData.dispatch_payment_needed && (
            <>
              <div
                className="form-group"
                style={{ gridColumn: '1 / -1', marginTop: '20px', paddingTop: '20px', borderTop: '2px solid #e0e0e0' }}
              >
                <h3 style={{ margin: '0 0 12px 0', color: '#333' }}>{t('completePay.dispatchPayment')}</h3>
              </div>
              <div className="form-group">
                <label>
                  {t('completePay.dispatchAmount', {
                    currency: paymentFormData.dispatch_payment_currency,
                  })}
                </label>
                <AmountInput
                  currency={paymentFormData.dispatch_payment_currency}
                  value={paymentFormData.dispatch_payment_amount ?? ''}
                  onChange={(e) =>
                    setPaymentFormData({ ...paymentFormData, dispatch_payment_amount: e.target.value })
                  }
                  required={paymentFormData.dispatch_payment_needed}
                />
              </div>
              <div className="form-group">
                <label>{t('completePay.dispatchCurrency')}</label>
                <select
                  value={paymentFormData.dispatch_payment_currency || 'UZS'}
                  onChange={(e) =>
                    setPaymentFormData({ ...paymentFormData, dispatch_payment_currency: e.target.value })
                  }
                  required={paymentFormData.dispatch_payment_needed}
                >
                  <option value="USD">{t('currency.usd', { ns: 'common' })}</option>
                  <option value="UZS">{t('currency.uzs', { ns: 'common' })}</option>
                </select>
              </div>
            </>
          )}

          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label>{t('completePay.notes')}</label>
            <textarea
              rows={2}
              value={paymentFormData.completion_notes ?? ''}
              onChange={(e) => setPaymentFormData({ ...paymentFormData, completion_notes: e.target.value })}
            />
            <small style={{ color: '#666', marginTop: '5px', display: 'block' }}>
              {shortfallMeta.needs ? t('completePay.notesDiscountHint') : t('completePay.notesOptional')}
            </small>
          </div>

          {/*
            How the soum is divided, and how each part is confirmed.

            **Cash is the remainder.** Every other method is entered deliberately and what is left
            is what the drawer must receive, so the parts cannot fail to add up to the total --
            there is no second number to disagree with.

            **The two buttons mean different things.** `To'landi` is a person saying they looked in
            the drawer: a tick, nothing written, and the sale still records money in one moment
            when it is completed. `Qabul qilish` on Click opens the scanner and really takes money.
            So what the cashier typed into the Click box counts for nothing on its own -- only
            Click's own answer settles that part.
          */}
          <PaymentMethodRow gw={gw} usdPosted={usdPosted} t={t} />
        </div>
        <div className="form-actions">
          <SubmitButton className="btn-primary">
            {t('completeSale')}
          </SubmitButton>
          <button type="button" className="btn-edit" onClick={handleCancel}>
            {t('actions.cancel', { ns: 'common' })}
          </button>
        </div>
      </BusyForm>

      {/* Outside the completion form on purpose: a form nested in a form is invalid HTML, and the
          inner submit would bubble up and complete the sale instead of charging the card. */}
      <GatewayChargeModal {...gw.modalProps} />
    </Modal>
  );
}
