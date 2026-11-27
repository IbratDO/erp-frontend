import React from 'react';
import AmountInput from './AmountInput';
import { formatDisplayAmount } from '../utils/currencyFormat';
import { usePermissions } from '../hooks/usePermissions';

/**
 * Perechisleniye — settling part or all of a sale by bank transfer.
 *
 * Shared by every form that finishes a sale: Complete & Pay, and both halves of
 * Buyurtmadan sotuvni yakunlash (the single sale and the group). It was inline in Complete & Pay
 * alone until 2026-11-21, and the cost of that showed up exactly where you would expect — an
 * order-based group sale had no way to take a bank transfer at all, although the server had
 * accepted one since slice 4. The server has a single gate for this question
 * (`_transfer_completion_refusal`) for the same reason; this is its other half.
 *
 * **Rendered outside the shortfall block, never inside it.** That block only appears once money
 * has been typed and come up short, and a transfer sale is the case where nothing is typed at
 * all: the customer takes the goods and the bank pays later. Ticking the box and naming a figure
 * is what *creates* the gap, so a control that waited for one could never be reached.
 *
 * `form` needs `apply_transfer`, `transfer_amount` and `transfer_received`; `meta` comes from
 * `computePaymentDifferenceMeta`, and the caller must have passed the transfer fields into it or
 * the warnings below are computed against a transfer of zero. Whether the box may be offered at
 * all is `transferAvailableFor` in `saleCompletePayHelpers` — one rule, asked by each call site.
 */
export default function TransferClassificationFields({ form, setForm, meta, t, saleCurrency }) {
  // Gated here rather than at the call sites, so none of them can forget it. **"Pul tushgan"
  // only.** Recording a transfer as *expected* needs no extra right: it opens a receivable,
  // which is visible and chaseable, and no money has moved. Declaring the money is already in
  // the bank is the one place in the system where money enters the books on a cashier's word —
  // no provider receipt, no counted drawer — so it is its own permission.
  const { hasPermission } = usePermissions();
  const canConfirmTransfer = hasPermission('transfer.confirm_at_sale');
  const sc = (saleCurrency || meta?.sc || 'USD').toUpperCase();
  const saleIsSoum = sc === 'UZS';
  const on = !!form.apply_transfer;

  return (
    <div className="form-group" style={{ gridColumn: '1 / -1' }}>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            const checked = e.target.checked;
            // **Ticking fills the figure in; unticking is untouched.** The owner asked for both
            // halves in one sentence, and the second half is the load-bearing one: only
            // `transfer_amount` is written here. The money boxes are not, so unticking still just
            // drops the transfer and `Naqd (so'm)` returns to the full som by itself. An earlier
            // version restored a `uzs` the tick had overwritten, and that is the behaviour that
            // made the amount due look as though it moved.
            //
            // `transferPrefillSom` is what is still unpaid, in som — see
            // `computePaymentDifferenceMeta`, where it is computed beside the rest of the transfer
            // arithmetic so all three forms that render this block agree on it. `null` means there
            // is nothing owing, or a dollar sale has no rate yet; the box then stays as it was,
            // which is blank, because unticking cleared it.
            const prefill = meta?.transferPrefillSom;
            setForm((prev) => ({
              ...prev,
              apply_transfer: checked,
              transfer_amount: checked
                ? (prefill != null ? String(prefill) : prev.transfer_amount)
                : '',
              // Clearing the confirmation with the box is what stops a cashier ticking
              // "Pul tushgan", changing their mind, and leaving the flag behind on a transfer
              // nobody has confirmed.
              transfer_received: false,
            }));
          }}
        />
        <span>{t('completePay.transferOption')}</span>
      </label>
      {on && (
        <div style={{ marginTop: 10, display: 'grid', gap: 10 }}>
          <div>
            <label style={{ display: 'block', marginBottom: 4 }}>
              {t('completePay.transferAmountLabel')}
            </label>
            <AmountInput
              // Always som: there is one bank account and it takes one currency.
              wholeOnly
              currency="UZS"
              value={form.transfer_amount ?? ''}
              onChange={(e) => setForm((prev) => ({ ...prev, transfer_amount: e.target.value }))}
              required
            />
            <small style={{ color: '#666' }}>{t('completePay.transferAmountHint')}</small>
            {/* A dollar-priced sale is settled with a som figure, so the one number the cashier
                cannot check in their head is what that som is worth against the price in front
                of them. Shown, not made editable: the som is what the customer wires and the
                dollars are only its reading today. */}
            {!saleIsSoum && meta?.transferAmount > 0 && (
              <small style={{ color: '#666', display: 'block' }}>
                {t('completePay.transferInSaleCurrency', {
                  amount: formatDisplayAmount(meta.transferAmount, sc),
                })}
              </small>
            )}
            {meta?.transferNeedsRate && (
              <small style={{ color: '#b45309', display: 'block' }}>
                {t('completePay.transferNeedsRate')}
              </small>
            )}
          </div>

          {/*
            Two answers to one question: is the money coming, or is it already here. Radios
            rather than two buttons, because they are mutually exclusive and the cashier has to
            be able to see which one is currently selected — a pair of buttons shows neither
            state until one is pressed.
          */}
          <div style={{ display: 'grid', gap: 6 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="radio"
                name={`transfer_timing_${form.saleId ?? 'single'}`}
                checked={!form.transfer_received}
                onChange={() => setForm((prev) => ({ ...prev, transfer_received: false }))}
              />
              <span>{t('completePay.transferExpected')}</span>
            </label>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                cursor: canConfirmTransfer ? 'pointer' : 'not-allowed',
                opacity: canConfirmTransfer ? 1 : 0.55,
              }}
            >
              <input
                type="radio"
                name={`transfer_timing_${form.saleId ?? 'single'}`}
                checked={!!form.transfer_received}
                disabled={!canConfirmTransfer}
                onChange={() => setForm((prev) => ({ ...prev, transfer_received: true }))}
              />
              <span>{t('completePay.transferReceived')}</span>
            </label>
            {!canConfirmTransfer && (
              <small style={{ color: '#b45309' }}>
                {t('completePay.transferReceivedNotPermitted')}
              </small>
            )}
          </div>

          {form.transfer_received && canConfirmTransfer && (
            <p style={{ margin: 0, fontSize: '0.85em', color: '#b45309', lineHeight: 1.45 }}>
              {t('completePay.transferReceivedHint')}
            </p>
          )}
          {meta?.transferNotWholeSom && (
            <small style={{ color: '#b91c1c' }}>{t('completePay.transferWholeSomOnly')}</small>
          )}
        </div>
      )}
    </div>
  );
}
