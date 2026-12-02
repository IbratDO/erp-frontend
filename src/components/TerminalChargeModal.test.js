/**
 * The terminal payment window at the counter.
 *
 * The assertions that matter are all about not taking a card twice:
 *
 * 1. **While a payment is on the terminal, there is no send button** — only Cancel.
 * 2. **Cancel asks and decides nothing**: the window keeps waiting for the terminal's answer.
 * 3. **An unclear answer offers no retry** — the card may have been charged.
 * 4. **A decline shows the terminal's own words** and offers a retry with a fresh key.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import TerminalChargeModal from './TerminalChargeModal';
import GatewayChargeModal from './GatewayChargeModal';

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; });
afterAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

const LABELS = {
  title: 'Pay with Humo',
  intro: 'Send to the terminal',
  close: 'Close',
  amount: 'Amount',
  amountHint: 'editable',
  tryAgain: 'Try again',
  alreadyTaken: 'Already taken',
  soum: 'soum',
  unresolvedTitle: 'Outcome unclear',
  unresolvedBody: 'The terminal did not say.',
  declinedTitle: 'Declined',
  failureText: "Rad etildi: mablag' yetarli emas",
  failureNote: '',
  statePaid: 'paid',
  stateFailed: 'declined',
  statePending: 'waiting',
  stateOwed: 'owed back',
  stateReversed: 'reversed',
  stateUnknown: 'unknown',
  sendToTerminal: 'Send to terminal',
  sending: 'Sending',
  waitingForCard: 'Put the card on the terminal',
  cancel: 'Cancel payment',
  cancelHint: 'Cancelling',
  paidCard: 'Paid',
  timedOutTitle: 'No answer',
  timedOutBody: 'Check the terminal.',
};

const mounted = [];
afterEach(() => {
  while (mounted.length) {
    const { root, container } = mounted.pop();
    act(() => root.unmount());
    container.remove();
  }
  jest.clearAllMocks();
});

function mount(props = {}, Component = TerminalChargeModal) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  const render = (next = {}) => act(() => {
    root.render(
      <Component open dueUzs={500000} labels={LABELS} onClose={() => {}} {...props} {...next} />,
    );
  });
  render();
  return { render };
}

const buttons = () => Array.from(document.querySelectorAll('button'));
const button = (text) => buttons().find((b) => b.textContent === text);
const click = (el) => act(() => { el.click(); });

const payment = (over = {}) => ({
  merchant_trans_id: 'GP-1', provider: 'humo', status: 'sending', amount_uzs: '500000',
  applied_uzs: '0', unapplied_uzs: '500000', consumable: false, retryable: false,
  card_pan: '', rrn: '', failure_message: '', ...over,
});

describe('sending', () => {
  it('sends the amount with a key and no scanned code', () => {
    const onCharge = jest.fn();
    mount({ onCharge });
    click(button('Send to terminal'));
    expect(onCharge).toHaveBeenCalledTimes(1);
    const args = onCharge.mock.calls[0][0];
    expect(args.amountUzs).toBe(500000);
    expect(args.idempotencyKey).toBeTruthy();
    expect('otpData' in args).toBe(false);
  });
});

describe('while the payment is on the terminal', () => {
  it('offers no second send, only a cancel', () => {
    mount({ lastPayment: payment() });
    expect(button('Send to terminal')).toBeUndefined();
    expect(button('Cancel payment')).toBeDefined();
    expect(document.body.textContent).toContain('Put the card on the terminal');
  });

  it('cancel only asks, and keeps waiting', () => {
    const onCancel = jest.fn();
    mount({ lastPayment: payment(), onCancel });
    click(button('Cancel payment'));
    expect(onCancel).toHaveBeenCalledWith('GP-1');
    // Still waiting: the customer may have paid while the cancel travelled.
    expect(document.body.textContent).toContain('Put the card on the terminal');
    expect(document.body.textContent).toContain('Cancelling');
    expect(button('Cancel payment').disabled).toBe(true);
  });

  it('after the time limit says so, and still offers no retry', () => {
    mount({ lastPayment: payment(), pollTimedOut: true });
    expect(document.body.textContent).toContain('No answer');
    expect(button('Try again')).toBeUndefined();
    expect(button('Send to terminal')).toBeUndefined();
  });
});

describe('the answer', () => {
  it('paid shows the amount, the card and the RRN', () => {
    mount({
      lastPayment: payment({
        status: 'paid', consumable: true, card_pan: '986060******4233', rrn: '623611212393',
      }),
    });
    const box = document.querySelector('[data-testid="terminal-paid"]');
    expect(box.textContent).toContain('9860 •••• 4233');
    expect(box.textContent).toContain('RRN 623611212393');
  });

  it('a decline shows the terminal\'s words and offers a retry with a fresh key', () => {
    const onCharge = jest.fn();
    const { render } = mount({ onCharge });
    click(button('Send to terminal'));
    const firstKey = onCharge.mock.calls[0][0].idempotencyKey;

    render({ lastPayment: payment({ status: 'failed', retryable: true }) });
    const box = document.querySelector('[data-testid="terminal-declined"]');
    expect(box.textContent).toContain("Rad etildi: mablag' yetarli emas");
    click(button('Try again'));
    expect(onCharge).toHaveBeenCalledTimes(2);
    expect(onCharge.mock.calls[1][0].idempotencyKey).not.toBe(firstKey);
  });

  it('an unclear answer offers no retry and no send', () => {
    // The mutation: offering a retry after `unknown`. The card may already have paid.
    mount({ lastPayment: payment({ status: 'unknown' }) });
    expect(document.querySelector('[data-testid="terminal-unclear"]')).not.toBeNull();
    expect(button('Try again')).toBeUndefined();
    expect(button('Send to terminal')).toBeUndefined();
    expect(document.body.textContent).not.toContain('Put the card on the terminal');
  });
});

describe('which window opens', () => {
  it('a terminal provider gets the terminal window', () => {
    mount({ kind: 'terminal' }, GatewayChargeModal);
    expect(button('Send to terminal')).toBeDefined();
  });
});
