import React from 'react';
import AmountInput from './AmountInput';
import { formatDisplayAmount } from '../utils/currencyFormat';
import { usePermissions } from '../hooks/usePermissions';
import './ShortfallBreakdown.css';

/**
 * Discount / currency-difference classification for a payment shortfall.
 *
 * Shared by every place a payment can come in under the amount due: delivery settlement
 * Step 1 (courier proposes when under-collecting), Step 2 per-line and combined (shop
 * reviews), Complete & Pay, and Complete-from-Order. Keeping one implementation is what
 * stops a gap from being silently booked as customer debt on whichever form forgot it.
 *
 * `form` needs `balance_shortfall_type`, `balance_shortfall_amount` and
 * `apply_currency_conversion_difference`; `meta` comes from `computePaymentDifferenceMeta`.
 *
 * `allowCredit` opts a call site into the third answer: the customer takes the goods and owes
 * the rest. Opt-in rather than on everywhere, because it is only honest where the caller both
 * sends `credit_due_date` and posts to an endpoint that classifies credit — the courier's own
 * step-1 proposal does neither, and offering it there would promise a debt nothing would open.
 */
export default function ShortfallClassificationFields({
  form, setForm, meta, t, allowCredit = false,
}) {
  // What still has to be explained. `meta.short` is the gap against the **cash**, so it
  // overstates the problem by the whole bank transfer; `shortToExplain` has the wire's share
  // taken off and is the figure the server will accept. Older callers may pass a meta without
  // it, so the old field is the fallback rather than a crash.
  const shortfall = meta.shortToExplain != null ? meta.shortToExplain : meta.short;
  // Gated here rather than at the four call sites, so none of them can forget it. `allowCredit`
  // stays the per-call-site opt-in it always was — the courier's own step 1 passes false — and the
  // permission narrows it further: it is masked for everyone when the shop has nasiya switched off.
  const { hasPermission } = usePermissions();
  const creditOffered = allowCredit && hasPermission('sales.mark_credit');
  const onCredit = !!form.apply_credit;
  // Money over the amount due is a different question with a different pair of answers, and
  // Discount is not one of them — you cannot forgive a surplus. Branching here rather than at
  // each call site is what keeps every form that classifies a difference in step.
  if (isOverpaidMeta(meta)) {
    return <SurplusClassificationFields form={form} setForm={setForm} meta={meta} t={t} />;
  }
  return (
    /*
      ⚠️ **A column, because these were inline.** All three labels were `display: inline-flex`
      with only `marginTop`, so they laid out side by side whenever the panel was wide enough --
      and with no horizontal gap the next checkbox touched the end of the previous label, reading
      as "...sifatida yozish)☐ Konversiya farqi". Narrow panels stacked them and looked right,
      which is why it survived: the group form is the widest place this appears.

      Fixing it here rather than at the call sites is the point of the component -- the delivery
      settlement's three uses and Complete & Pay all get it.
    */
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
      {/*
        **The figure, not just the fact.** This said only "the payment is less than the amount"
        and left the person to work out by how much -- on a group form, against a line priced in
        dollars and paid in som, through a rate printed further up the screen. The number was
        already computed and already in use below, where it pre-fills the Chegirma box; it simply
        was not shown. The delivery-settlement version of this same message has always named it.

        `meta.short` is in the sale's own currency, which is the currency all three answers below
        are entered in, so the figure a person reads here is the figure they can type.
      */}
      <p style={{ margin: '0 0 10px', fontSize: '0.9em', color: '#555', lineHeight: 1.45 }}>
        {t(
          creditOffered ? 'completePay.shortfallHintCredit' : 'completePay.shortfallHint',
          { amount: formatDisplayAmount(shortfall, meta.sc) },
        )}
      </p>
      {/*
        Where the shortage comes from. The owner asked for it on 2026-11-28 after meeting a screen
        that said "$11.68 kam" beside a Nasiya box offering 3.36 and a confirm dialog listing
        200 000 so'm and then a total of $8.32 -- every figure correct on its own and no line
        saying how they fit together.
      */}
      {meta.shortfallBreakdown && (
        <dl className="shortfall-breakdown">
          {[
            ['required', meta.shortfallBreakdown.requiredSom, meta.shortfallBreakdown.requiredUsd, false],
            ['entered', meta.shortfallBreakdown.enteredSom, meta.shortfallBreakdown.enteredUsd, false],
            ['wired', meta.shortfallBreakdown.wiredSom, meta.shortfallBreakdown.wiredUsd, true],
            ['missing', meta.shortfallBreakdown.missingSom, meta.shortfallBreakdown.missingUsd, false],
          ]
            // The wire line only when there is one: on a cash sale it would be a row of zeros
            // explaining nothing.
            .filter(([key, som]) => som != null && (key !== 'wired' || som > 0))
            .map(([key, som, usd, indented]) => (
              <div key={key} className={indented ? 'shortfall-breakdown__row is-sub' : 'shortfall-breakdown__row'}>
                <dt>{t(`completePay.breakdown.${key}`)}</dt>
                <dd>
                  {formatDisplayAmount(som, 'UZS')}
                  {usd != null && <span> ({formatDisplayAmount(usd, 'USD')})</span>}
                </dd>
              </div>
            ))}
        </dl>
      )}
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={form.balance_shortfall_type === 'discount'}
          onChange={(e) => {
            const checked = e.target.checked;
            // **Off `shortfall`, not `meta.short`, and rounded to the cent.**
            //
            // Off `short` it ignored the wire and the server refused it outright -- 11.68
            // against an unpaid remainder of 11.67.
            //
            // Rounded rather than floored, and that was measured both ways: the server compares
            // **cent-rounded** figures, so at rate 12 017.7 it accepts 3.36 and refuses 3.35,
            // while at 12 000 it accepts 3.33 and refuses 3.34. Flooring produced 3.35 at the
            // first rate -- the refused one -- because `shortfall` carries float dust
            // (3.3599999999999994) and the floor took it down a cent.
            const def =
              shortfall > 0
                ? meta.sc === 'UZS'
                  ? String(Math.round(shortfall))
                  : (Math.round(shortfall * 100) / 100).toFixed(2)
                : '';
            setForm((prev) => ({
              ...prev,
              balance_shortfall_type: checked ? 'discount' : '',
              balance_shortfall_amount: checked ? prev.balance_shortfall_amount || def : '',
            }));
          }}
        />
        <span>{t('completePay.discountOption')}</span>
      </label>
      {form.balance_shortfall_type === 'discount' && (
        <div style={{ maxWidth: 280 }}>
          <label style={{ display: 'block', marginBottom: 4, fontSize: '0.9em' }}>
            {t('completePay.discountAmountLabel', { currency: meta.sc || 'UZS/USD' })}
          </label>
          <AmountInput
            step={meta.sc === 'UZS' ? '1' : '0.01'}
            currency={meta.sc}
            value={form.balance_shortfall_amount ?? ''}
            onChange={(e) => setForm((prev) => ({ ...prev, balance_shortfall_amount: e.target.value }))}
          />
        </div>
      )}
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={!!form.apply_currency_conversion_difference}
          onChange={(e) => setForm((prev) => ({ ...prev, apply_currency_conversion_difference: e.target.checked }))}
        />
        <span>{t('completePay.conversionDifferenceOption')}</span>
      </label>
      {creditOffered && (
        <>
          <label
            style={{ display: 'inline-flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}
          >
            <input
              type="checkbox"
              checked={onCredit}
              onChange={(e) => {
                const checked = e.target.checked;
                // Nothing else is touched. Credit sits beside the discount and the conversion
                // difference rather than replacing either — one gap can hold all three.
                setForm((prev) => ({
                  ...prev,
                  apply_credit: checked,
                  credit_amount: checked ? prev.credit_amount || '' : '',
                  credit_due_date: checked ? prev.credit_due_date || '' : '',
                }));
              }}
            />
            <span>{t('completePay.creditOption')}</span>
          </label>
          {onCredit && (
            <div style={{ maxWidth: 280 }}>
              <label style={{ display: 'block', marginBottom: 4, fontSize: '0.9em' }}>
                {t('completePay.creditAmountLabel', { currency: meta.sc || 'USD' })}
              </label>
              <AmountInput
                step={(meta.sc || 'USD').toUpperCase() === 'UZS' ? '1' : '0.01'}
                currency={meta.sc}
                placeholder={
                  meta.creditAmount != null
                    ? ((meta.sc || 'USD').toUpperCase() === 'UZS'
                      ? String(Math.round(meta.creditAmount))
                      : Number(meta.creditAmount).toFixed(2))
                    : '0'
                }
                value={form.credit_amount ?? ''}
                onChange={(e) => setForm((prev) => ({ ...prev, credit_amount: e.target.value }))}
              />
              <small style={{ color: '#666', marginTop: 5, display: 'block' }}>
                {t('completePay.creditAmountHint')}
              </small>
              <label
                style={{ display: 'block', marginTop: 10, marginBottom: 4, fontSize: '0.9em' }}
              >
                {t('completePay.creditDueDateLabel')}
              </label>
              <input
                type="date"
                value={form.credit_due_date ?? ''}
                onChange={(e) => setForm((prev) => ({ ...prev, credit_due_date: e.target.value }))}
                required
              />
              <small style={{ color: '#666', marginTop: 5, display: 'block' }}>
                {t('completePay.creditDueDateHint')}
              </small>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** True when a payment-difference meta reflects a genuine underpayment (not overpayment/exact). */
export function isUnderpaidMeta(meta) {
  if (!meta || meta.short == null || Number.isNaN(meta.short)) return false;
  const tol = (meta.sc || 'USD').toUpperCase() === 'UZS' ? 1 : 0.005;
  return meta.short > tol;
}

/** The mirror of `isUnderpaidMeta`: money came in above the amount due. */
export function isOverpaidMeta(meta) {
  if (!meta || meta.short == null || Number.isNaN(meta.short)) return false;
  const tol = (meta.sc || 'USD').toUpperCase() === 'UZS' ? 1 : 0.005;
  return meta.short < -tol;
}

/**
 * The same choice as above, for money that came in **over** the amount due.
 *
 * Discount has no meaning here — you cannot forgive a surplus — so the pair is different: the
 * money is either a conversion difference (change handed back at a rate that did not divide
 * evenly, which is where most small surpluses come from) or profit the shop genuinely kept.
 * Without this, over-collecting had no classification at all and the only way to absorb it was
 * to raise the sale's price, which reports the surplus as something the goods sold for.
 */
export function SurplusClassificationFields({ form, setForm, meta, t }) {
  const set = (patch) => setForm((prev) => ({ ...prev, ...patch }));
  const wantFx = !!form.apply_currency_conversion_difference;
  const wantProfit = !!form.apply_additional_profit;
  const sc = (meta?.sc || 'USD').toUpperCase();
  const surplus = meta?.short != null ? Math.abs(meta.short) : 0;
  // Only the conversion difference carries an amount, and only once profit is also taking a
  // share — on its own it absorbs the whole surplus and a box would just be a second way to
  // say the same number, which is how the two could disagree.
  const showAmount = wantFx && wantProfit;

  return (
    /*
      The same column as the shortfall panel above, and for the same reason: these two labels were
      `display: inline-flex` with a top margin, so a wide panel put them on one line with the
      second checkbox against the end of the first label. Money over the amount due is rarer than
      money under it, which is the only reason it was not the half that got reported.
    */
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
      <p style={{ margin: '0 0 10px', fontSize: '0.9em', color: '#555', lineHeight: 1.45 }}>
        {t('completePay.surplusHint')}
      </p>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={wantFx}
          onChange={(e) =>
            set({
              apply_currency_conversion_difference: e.target.checked,
              ...(e.target.checked ? {} : { currency_conversion_difference_amount: '' }),
            })
          }
        />
        <span>{t('completePay.conversionDifferenceOption')}</span>
      </label>
      {showAmount && (
        <div style={{ maxWidth: 280 }}>
          <label style={{ display: 'block', marginBottom: 4, fontSize: '0.9em' }}>
            {t('completePay.conversionDifferenceAmountLabel', { currency: sc })}
          </label>
          <AmountInput
            step={sc === 'UZS' ? '1' : '0.01'}
            currency={sc}
            value={form.currency_conversion_difference_amount ?? ''}
            onChange={(e) =>
              set({ currency_conversion_difference_amount: e.target.value })
            }
          />
          <small style={{ display: 'block', marginTop: 4, color: '#666' }}>
            {t('completePay.conversionDifferenceRemainder', {
              amount: formatDisplayAmount(
                Math.max(
                  0,
                  surplus - (parseFloat(form.currency_conversion_difference_amount) || 0),
                ),
                sc,
              ),
            })}
          </small>
        </div>
      )}
      <label
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 10,
          cursor: 'pointer',
        }}
      >
        <input
          type="checkbox"
          checked={wantProfit}
          onChange={(e) => set({ apply_additional_profit: e.target.checked })}
        />
        <span>{t('completePay.additionalProfitOption')}</span>
      </label>
    </div>
  );
}
