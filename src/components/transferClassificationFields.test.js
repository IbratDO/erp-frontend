/**
 * The checkbox the cashier actually ticks.
 *
 * ⚠️ **Why this module exists.** The prefill's arithmetic lives in `transferPrefillSomFor` and is
 * covered by `transferSaleCompletion.test.js` — and when those tests were mutation-checked, two
 * reverts killed **nothing**: "ticking no longer fills the box" and "unticking stops clearing the
 * box". Both are the owner's request, verbatim, and both live in this component's `onChange`.
 * The helper was tested; the thing a person touches was not. That is this project's own rule — test
 * the endpoint, not the builder — and the mutation run is what noticed.
 *
 * The owner's ask, 2026-11-27: *"when Bank o'tkazmasi is chosen, its field should be prefilled. and
 * when unticked again, the amount should behave as it is now."* The second half is the load-bearing
 * one, so most of what follows is about what ticking must **not** disturb.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import TransferClassificationFields from './TransferClassificationFields';

jest.mock('../hooks/usePermissions', () => ({ usePermissions: jest.fn() }));
// eslint-disable-next-line import/first
import { usePermissions } from '../hooks/usePermissions';

const t = (key) => key;

let container;
let root;

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

beforeEach(() => {
  usePermissions.mockReturnValue({ hasPermission: () => true });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/**
 * Renders the block against a form object this test owns, so the assertions are about the state
 * the component produces rather than about what it draws.
 *
 * The money boxes are seeded with real values on purpose: the half of the request that matters is
 * that neither tick nor untick goes anywhere near them.
 */
function mount({ meta = {}, initial = {} } = {}) {
  const state = {
    current: {
      apply_transfer: false,
      transfer_amount: '',
      transfer_received: false,
      uzs: '200000',
      usd: '15',
      ...initial,
    },
  };
  const render = () => {
    root.render(
      <TransferClassificationFields
        form={state.current}
        setForm={(updater) => {
          state.current =
            typeof updater === 'function' ? updater(state.current) : { ...state.current, ...updater };
          render();
        }}
        meta={meta}
        t={t}
        saleCurrency={meta.sc || 'UZS'}
      />,
    );
  };
  act(() => render());
  return {
    state,
    box: () => container.querySelector('input[type="checkbox"]'),
    amount: () => container.querySelector('input[inputmode], input[type="text"]'),
    // `el.click()`, not a hand-set `checked` plus a dispatched event. React tracks an input's
    // value itself, and assigning `checked` behind its back leaves the tracker thinking nothing
    // changed, so `onChange` never fires -- five of these tests failed that way first. A real
    // click toggles the box and goes through the same path a cashier's does.
    toggle: () => {
      const el = container.querySelector('input[type="checkbox"]');
      act(() => el.click());
    },
  };
}

describe('ticking it', () => {
  test('fills the figure in', () => {
    const ui = mount({ meta: { transferPrefillSom: 800000, sc: 'UZS' } });
    ui.toggle();
    expect(ui.state.current.apply_transfer).toBe(true);
    expect(ui.state.current.transfer_amount).toBe('800000');
  });

  test('leaves the money boxes exactly as they were', () => {
    /**
     * ⚠️ **The half the owner asked me not to break**, and it has been broken here before: an
     * earlier version of this control wrote the som box on tick and restored it on untick, which
     * is what he reported on 2026-11-12 as making the amount due look as though it moved.
     *
     * Asserted as "these keys are untouched" rather than by reading the screen, because a form
     * field can look right while the state behind it has already moved.
     */
    const ui = mount({ meta: { transferPrefillSom: 800000, sc: 'UZS' } });
    ui.toggle();
    expect(ui.state.current.uzs).toBe('200000');
    expect(ui.state.current.usd).toBe('15');
  });

  test('writes nothing but the transfer keys', () => {
    // The general form of the test above, so a key added to this handler later has to be a
    // deliberate decision rather than an accident.
    const ui = mount({ meta: { transferPrefillSom: 500000, sc: 'UZS' } });
    const before = { ...ui.state.current };
    ui.toggle();
    const changed = Object.keys(ui.state.current).filter(
      (k) => ui.state.current[k] !== before[k],
    );
    expect(changed.sort()).toEqual(['apply_transfer', 'transfer_amount']);
  });

  test('leaves the box alone when there is no figure to offer', () => {
    // A sale that owes nothing, or a dollar sale with no rate yet. Blank is the honest answer and
    // `transferNeedsRate` is what explains the second.
    const ui = mount({ meta: { transferPrefillSom: null, sc: 'UZS' } });
    ui.toggle();
    expect(ui.state.current.apply_transfer).toBe(true);
    expect(ui.state.current.transfer_amount).toBe('');
  });

  test('never carries "Pul tushgan" in with it', () => {
    // Money entering the books on a cashier's word is the one thing this form must not assume.
    const ui = mount({
      meta: { transferPrefillSom: 800000, sc: 'UZS' },
      initial: { transfer_received: true },
    });
    ui.toggle();
    expect(ui.state.current.transfer_received).toBe(false);
  });
});

describe('unticking it', () => {
  test('clears the figure', () => {
    const ui = mount({ meta: { transferPrefillSom: 800000, sc: 'UZS' } });
    ui.toggle();
    ui.toggle();
    expect(ui.state.current.apply_transfer).toBe(false);
    expect(ui.state.current.transfer_amount).toBe('');
  });

  test('still leaves the money boxes alone', () => {
    const ui = mount({ meta: { transferPrefillSom: 800000, sc: 'UZS' } });
    ui.toggle();
    ui.toggle();
    expect(ui.state.current.uzs).toBe('200000');
    expect(ui.state.current.usd).toBe('15');
  });

  test('drops a confirmation that had been given', () => {
    /**
     * What stops a cashier ticking "Pul tushgan", changing their mind, and leaving the flag behind
     * on a transfer nobody has confirmed.
     */
    const ui = mount({ meta: { transferPrefillSom: 800000, sc: 'UZS' } });
    ui.toggle();
    ui.state.current = { ...ui.state.current, transfer_received: true };
    ui.toggle();
    expect(ui.state.current.transfer_received).toBe(false);
  });
});

describe('ticking it again', () => {
  test('fills in fresh rather than restoring what was typed', () => {
    /**
     * The owner's choice when shown the three options. Unticking already clears the figure, so
     * there is nothing to restore and re-ticking is a fresh start — one rule, and it leaves the
     * untick behaviour he asked me not to touch exactly as it was.
     */
    const ui = mount({ meta: { transferPrefillSom: 800000, sc: 'UZS' } });
    ui.toggle();
    ui.state.current = { ...ui.state.current, transfer_amount: '500000' };
    ui.toggle();
    ui.toggle();
    expect(ui.state.current.transfer_amount).toBe('800000');
  });
});
