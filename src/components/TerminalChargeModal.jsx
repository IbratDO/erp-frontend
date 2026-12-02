import React, { useEffect, useMemo, useRef, useState } from 'react';

import Modal from './Modal';
import './GatewayUI.css';
import { formatPlainAmount } from '../utils/currencyFormat';
import {
  cardLine,
  isOnTerminal,
  isPending,
  newIdempotencyKey,
  nextActionFor,
  statusKey,
  suggestedAmount,
  unapplied,
} from '../utils/gatewayPayHelpers';

/**
 * Taking a card on the payment terminal — Humo today.
 *
 * Different from the scan window in one way that shapes everything: **the payment does not finish in
 * the request that starts it.** The server puts a task in the terminal's queue and answers at once
 * with the payment *in flight*; the customer then taps a card and types a PIN, which can take minutes;
 * the till asks every two seconds until the terminal has answered. So this window has four states,
 * and only the server's answer moves it between them:
 *
 * 1. **Amount** — the box and *Terminalga yuborish*.
 * 2. **Waiting** — "put the card on the terminal", with *Bekor qilish*. A cancel only *asks*: the
 *    customer can finish paying while it travels, so the window keeps waiting for the answer.
 * 3. **Paid** — the amount, the card's last digits and the RRN, in green; the window then closes.
 * 4. **Declined** — the terminal's own words and *Qayta urinish*. **Unclear** — no retry offered,
 *    because the card may have been charged.
 *
 * **One idempotency key per press**, minted when the window opens and replaced only after a decline,
 * exactly as the scan window does: a double-tap or a slow reply lands on one charge.
 */
const TerminalChargeModal = ({
  open,
  onClose,
  dueUzs,
  payments = [],
  busy = false,
  error = '',
  lastPayment = null,
  polling = false,
  pollTimedOut = false,
  onCharge,
  onCancel,
  labels,
}) => {
  const [amount, setAmount] = useState('');
  const keyRef = useRef(null);
  const [cancelAsked, setCancelAsked] = useState(false);

  const suggestion = useMemo(() => suggestedAmount(dueUzs, payments), [dueUzs, payments]);

  useEffect(() => {
    if (!open) return;
    setAmount(suggestion > 0 ? String(suggestion) : '');
    setCancelAsked(false);
    keyRef.current = newIdempotencyKey();
  }, [open, suggestion]);

  // On the terminal: queued or at the keypad. Narrower than "pending", which also covers an
  // unclear answer -- see `isOnTerminal`.
  const inFlight = !!lastPayment && isOnTerminal(lastPayment);
  const unclear = !!lastPayment && !inFlight && isPending(lastPayment);
  const action = nextActionFor(lastPayment);
  const amountValue = parseFloat(amount);
  const amountLooksRight = Number.isFinite(amountValue) && amountValue > 0;
  // Never a second send while one is in flight: that is the double charge this window exists to
  // prevent. The server refuses it too, but the button should not offer it.
  const canSend = !busy && !inFlight && !unclear && amountLooksRight && action !== 'none';

  const send = (e) => {
    e?.preventDefault?.();
    if (!canSend) return undefined;
    return onCharge?.({
      amountUzs: Math.round(amountValue),
      idempotencyKey: keyRef.current,
    });
  };

  const tryAgain = () => {
    // A fresh key only after a decline the server called retryable. Reusing the old key would
    // return the declined row; a new one is a new, deliberate attempt.
    keyRef.current = newIdempotencyKey();
    setCancelAsked(false);
    send();
  };

  const cancel = () => {
    if (!lastPayment) return;
    setCancelAsked(true);
    onCancel?.(lastPayment.merchant_trans_id);
  };

  if (!open) return null;

  const card = cardLine(lastPayment);
  const paid = !!lastPayment && action === 'none';

  return (
    <Modal
      open
      onClose={onClose}
      title={labels.title}
      closeLabel={labels.close}
      className="gw-dialog"
      width={460}
    >
      <p className="form-hint" style={{ marginTop: 0 }}>{labels.intro}</p>

      {payments.length ? (
        <div className="form-card" style={{ padding: 12, marginBottom: 12 }}>
          <strong style={{ fontSize: '0.92em' }}>{labels.alreadyTaken}</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: '0.9em' }}>
            {payments.map((p) => (
              <li key={p.merchant_trans_id}>
                {formatPlainAmount(isPending(p) ? p.amount_uzs : unapplied(p))} {labels.soum}
                {' — '}
                {labels[statusKey(p).replace('gateway.', '')] || p.status}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <form onSubmit={send}>
        <div className="form-group">
          <label htmlFor="terminal-amount">{labels.amount}</label>
          <input
            id="terminal-amount"
            type="number"
            min="1"
            step="1"
            value={amount}
            disabled={inFlight}
            onChange={(e) => setAmount(e.target.value)}
          />
          <small className="form-hint">{labels.amountHint}</small>
        </div>

        {error ? <div className="error-message">{error}</div> : null}

        {inFlight && !pollTimedOut ? (
          <div className="gw-scan-status" aria-live="polite" data-testid="terminal-waiting">
            <span className="gw-scan-status__dot" aria-hidden="true" />
            <span>
              <strong>{labels.waitingForCard}</strong>
              {lastPayment.failure_message ? (
                <small className="form-hint" style={{ display: 'block', marginTop: 2 }}>
                  {lastPayment.failure_message}
                </small>
              ) : null}
              {cancelAsked ? (
                <small className="form-hint" style={{ display: 'block', marginTop: 2 }}>
                  {labels.cancelHint}
                </small>
              ) : null}
            </span>
          </div>
        ) : null}

        {inFlight && pollTimedOut ? (
          <div className="form-card" style={{ padding: 12, marginBottom: 12, background: '#fffbeb' }}>
            <strong style={{ color: '#b45309' }}>{labels.timedOutTitle}</strong>
            <p className="form-hint" style={{ marginBottom: 0 }}>{labels.timedOutBody}</p>
          </div>
        ) : null}

        {paid ? (
          <div className="form-card" style={{ padding: 12, marginBottom: 12 }} data-testid="terminal-paid">
            <strong style={{ color: '#15803d' }}>
              {labels.paidCard}
              {': '}
              {formatPlainAmount(lastPayment.amount_uzs)} {labels.soum}
            </strong>
            {card || lastPayment.rrn ? (
              <p className="form-hint" style={{ marginBottom: 0 }}>
                {card}
                {card && lastPayment.rrn ? ' · ' : ''}
                {lastPayment.rrn ? `RRN ${lastPayment.rrn}` : ''}
              </p>
            ) : null}
          </div>
        ) : null}

        {lastPayment && action === 'retry' ? (
          <div className="form-card" style={{ padding: 12, marginBottom: 12 }} data-testid="terminal-declined">
            <strong style={{ color: '#b91c1c' }}>{labels.declinedTitle}</strong>
            {/* The terminal's own words first: it says what happened in the cashier's language,
                and a customer can be told it exactly. */}
            <p className="form-hint" style={{ marginBottom: 8 }}>
              {labels.failureText}
              {labels.failureNote ? (
                <span className="gw-provider-note">{labels.failureNote}</span>
              ) : null}
            </p>
            <button type="button" className="btn-edit btn-dialog" onClick={tryAgain} disabled={busy}>
              {labels.tryAgain}
            </button>
          </div>
        ) : null}

        {unclear || (lastPayment && lastPayment.status === 'needs_check') ? (
          <div className="form-card" style={{ padding: 12, marginBottom: 12, background: '#fffbeb' }} data-testid="terminal-unclear">
            {/* No retry here, on purpose: the card may have been charged. */}
            <strong style={{ color: '#b45309' }}>{labels.unresolvedTitle}</strong>
            <p className="form-hint" style={{ marginBottom: 0 }}>
              {labels.failureText || labels.unresolvedBody}
            </p>
          </div>
        ) : null}


        <div className="form-actions" style={{ justifyContent: 'flex-end', gap: 8 }}>
          {inFlight && !pollTimedOut ? (
            <button
              type="button"
              className="btn-edit btn-dialog"
              onClick={cancel}
              disabled={cancelAsked}
            >
              {labels.cancel}
            </button>
          ) : (
            <button type="button" className="btn-edit btn-dialog" onClick={onClose}>
              {labels.close}
            </button>
          )}
          {!lastPayment ? (
            <button type="submit" className="btn-primary btn-dialog" disabled={!canSend}>
              {busy ? labels.sending : labels.sendToTerminal}
            </button>
          ) : null}
        </div>
      </form>
    </Modal>
  );
};

export default TerminalChargeModal;
