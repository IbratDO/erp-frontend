/**
 * `CurrencyLines` — the reading side of the Xodimlar currency fix, 2026-11-26.
 *
 * The owner asked whether the page "correctly shows the UZS/USD amounts, and in their correct
 * currency". It did not: the server added so'm to dollars and the page printed the sum with no
 * symbol at all. One salesman's sales total read **60,205,508**, being 60,199,060 so'm plus
 * $6,448.
 *
 * These are render tests rather than source reads, because every assertion here is about what
 * reaches the screen — a symbol, a line count, a dash — and a source read cannot see any of it.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

import CurrencyLines from './CurrencyLines';

// React 18 wants this before `act` is used outside a testing library, as the other render
// tests in this folder do.
beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; });
afterAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

function draw(element) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(element); });
  const text = host.textContent;
  const lines = Array.from(host.querySelectorAll('span')).map((s) => s.textContent);
  act(() => { root.unmount(); });
  host.remove();
  return { text, lines };
}

describe('two currencies are never one figure', () => {
  it('draws a line each, with the right symbol on each', () => {
    // The exact figures from the dev copy, which is what makes this test the report rather than
    // an example: 60,199,060 so'm and $6,448 against one salesman.
    const { lines } = draw(
      <CurrencyLines amounts={{ USD: '6448.00', UZS: '60199060.00' }} />,
    );
    expect(lines).toEqual(['$6 448.00', '60 199 060 UZS']);
  });

  it('never prints their sum', () => {
    // 60,205,508 is the number the page used to show. If it appears, the currencies have been
    // added together again somewhere.
    const { text } = draw(
      <CurrencyLines amounts={{ USD: '6448.00', UZS: '60199060.00' }} />,
    );
    expect(text.replace(/[\s,]/g, '')).not.toContain('60205508');
  });

  it('does not convert one into the other', () => {
    /**
     * ⚠️ The mutation that would pass every test above: sum at a rate and print one figure.
     *
     * At any plausible rate the dollar leg lands somewhere between 60 and 100 million so'm, so
     * asserting the so'm line is *exactly* the so'm sent is what refuses a conversion. Converting
     * would also freeze a rate onto a report nothing records the rate for.
     */
    const { lines } = draw(
      <CurrencyLines amounts={{ USD: '100.00', UZS: '1000000.00' }} />,
    );
    expect(lines).toHaveLength(2);
    expect(lines).toContain('1 000 000 UZS');
    expect(lines).toContain('$100.00');
  });

  it('keeps so‘m whole and dollars to the cent', () => {
    // `formatDisplayAmount`'s own rule, asserted here because this component is the only thing
    // between the server's strings and the screen.
    const { lines } = draw(<CurrencyLines amounts={{ UZS: '1234567.00', USD: '12.50' }} />);
    expect(lines).toContain('1 234 567 UZS');
    expect(lines).toContain('$12.50');
  });
});

describe('a currency with nothing in it', () => {
  it('draws no line of its own', () => {
    // "0 UZS" beside a dollar figure is a line about money that does not exist. A shop that has
    // never taken a som should not be told how many som it has not taken.
    const { lines } = draw(<CurrencyLines amounts={{ USD: '70.00' }} />);
    expect(lines).toEqual(['$70.00']);
  });

  it('draws a dash when there is nothing at all, not a blank', () => {
    // A blank cell reads as a page that failed to load; a dash reads as "none".
    const { text } = draw(<CurrencyLines amounts={{}} />);
    expect(text).toBe('—');
  });

  it('survives a missing payload', () => {
    // The panel renders before the first response arrives, and an undefined key here would throw
    // and blank the whole page rather than one card.
    expect(draw(<CurrencyLines amounts={undefined} />).text).toBe('—');
    expect(draw(<CurrencyLines amounts={null} />).text).toBe('—');
  });
});

describe('a currency the shop has not had before', () => {
  it('is printed rather than dropped', () => {
    /**
     * The server sends whatever currencies it finds, so a third one must reach the screen even
     * though `formatDisplayAmount` has no special case for it. Dropping it would hide real money;
     * the plan already notes that a `usd_transfer` bucket is a plausible next addition.
     */
    const { lines } = draw(<CurrencyLines amounts={{ EUR: '15.00' }} />);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('15');
  });
});
