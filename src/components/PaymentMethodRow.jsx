import React from 'react';
import './GatewayUI.css';
import {
  formatGrouped,
  LIVE_METHODS,
  ROW_METHODS,
  toAmount as methodAmount,
} from '../utils/paymentMethods';

/**
 * How the soum is divided, and how each part is confirmed — Naqd, Click, Payme, Humo, Uzcard.
 *
 * Lifted out of `SaleCompletePayForm` on 2026-11-21 so Buyurtmadan sotuvni yakunlash could have
 * the same row. Both forms now render this one, which is also what makes them *look* the same:
 * the markup and `GatewayUI.css` are shared, so a change to either reaches both.
 *
 * **Cash is the remainder.** Every other method is entered deliberately and what is left is what
 * the drawer must receive, so the parts cannot fail to add up to the total — there is no second
 * number to disagree with.
 *
 * **The two buttons mean different things.** `To'landi` is a person saying they looked in the
 * drawer: a tick, nothing written, and the sale still records money in one moment when it is
 * completed. `Qabul qilish` opens the scanner and really takes money. So what the cashier typed
 * into the Click box counts for nothing on its own — only the provider's answer settles that part.
 *
 * **Humo** takes a card on the Rahmat terminal: its button opens the terminal window rather than the
 * scanner. **Uzcard is shown and disabled**, so staff know it is coming and nobody waits for it to
 * work. The server refuses it too: a greyed button is a courtesy, not a control.
 *
 * `gw` is the whole return of `useGatewayMethods`. Passing the hook's value rather than fifteen
 * props is deliberate — the two are one thing, and a prop list is where they would drift apart.
 */
export default function PaymentMethodRow({ gw, usdPosted = 0, t }) {
  const {
    methodAmounts, setMethodAmount,
    cashConfirmed, setCashConfirmed,
    usdCashConfirmed, setUsdCashConfirmed,
    cashDue, clickTakenUzs, takenByMethod, openScan, isOverAllocated, pendingCount,
  } = gw;
  // Each column shows **its own** provider's money. One total under every column put Click's
  // payment under Payme and Humo as well, which reads as the customer having paid three times.
  const takenFor = (method) => (takenByMethod ? (takenByMethod[method] || 0) : clickTakenUzs);

  return (
    <div className="form-group" style={{ gridColumn: '1 / -1' }}>
      <label>{t('gateway.methods')}</label>
      <div className="pay-methods">
        {ROW_METHODS.map((method) => {
          // From the shared list, not restated here. Restating it is why adding Payme to
          // `LIVE_METHODS` left the column greyed: the constant and the till disagreed, and only
          // the till was visible.
          const live = LIVE_METHODS.includes(method);
          const isCash = method === 'cash';
          const isUsd = method === 'cash_usd';
          // Both cash columns are shown rather than asked for: soum is the remainder of the
          // split, and dollars are only ever taken in cash so there is nothing to divide.
          const shown = isCash
            ? formatGrouped(cashDue)
            : (isUsd ? formatGrouped(usdPosted, 2) : formatGrouped(methodAmounts[method]));
          const takenHere = isCash
            ? cashConfirmed
            : (isUsd ? usdCashConfirmed : takenFor(method) > 0);
          return (
            <div className="pay-method" key={method}>
              <span className="pay-method__name">
                {t(`gateway.method_${method}`)}
                {live ? '' : ` · ${t('gateway.comingSoon')}`}
              </span>
              {/* Text, not `type="number"`: a number input refuses to hold "400 000" and hands
                  back an empty value, so the figure on screen and the figure that would be
                  charged stop being the same thing. `inputMode` still brings up a numeric keypad
                  on a phone. */}
              <input
                className="pay-method__amount"
                type="text"
                inputMode="numeric"
                value={shown}
                // Both cash columns are readings rather than fields — see above.
                readOnly={isCash || isUsd}
                disabled={!live}
                onChange={(e) => setMethodAmount(method, e.target.value)}
                aria-label={t(`gateway.method_${method}`)}
              />
              {isCash || isUsd ? (
                <button
                  type="button"
                  className="btn-primary btn-dialog pay-method__button"
                  disabled={isUsd
                    ? (methodAmount(usdPosted) <= 0 || usdCashConfirmed)
                    : (cashDue <= 0 || cashConfirmed)}
                  onClick={() => (isUsd ? setUsdCashConfirmed(true) : setCashConfirmed(true))}
                >
                  {t('gateway.markPaid')}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-edit btn-dialog pay-method__button"
                  disabled={!live || methodAmount(methodAmounts[method]) <= 0}
                  title={live ? undefined : t('gateway.comingSoon')}
                  onClick={() => openScan(method)}
                >
                  {t('gateway.accept')}
                </button>
              )}
              {takenHere ? (
                <span className="pay-method__done">
                  {isCash || isUsd
                    ? t('gateway.cashCollected')
                    : t('gateway.clickCollected', {
                      amount: takenFor(method).toLocaleString(
                        undefined, { maximumFractionDigits: 0 },
                      ),
                    })}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>

      {isOverAllocated ? (
        <div className="error-message" style={{ marginTop: 8 }}>
          {t('gateway.overAllocated')}
        </div>
      ) : null}

      {/* The charges that stop Yakunlash. Stated separately from money in hand, with the amount
          **not** added up: nobody knows whether that money exists, and showing a total would
          imply it does. */}
      {pendingCount > 0 ? (
        <div className="form-card gw-panel gw-panel--blocked">
          <strong className="gw-panel__title">
            {t('gateway.blockingTitle', { count: pendingCount })}
          </strong>
          <p className="gw-panel__body">{t('gateway.blockingBody')}</p>
        </div>
      ) : null}
    </div>
  );
}
