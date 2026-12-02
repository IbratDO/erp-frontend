/**
 * Counting goods sold by weight (UAT 2026-12-02, P1 #2).
 *
 * "7.5 kg could not be entered during the stocktake." The weight box only ever opened after a
 * label was scanned, and a sack of sugar usually has no label -- so a kg layer could not be
 * counted at all. Each kg, g or m row now has a button that opens the same box, and the box
 * takes "7,5" as well as "7.5". Pieces are unchanged: no button, the scan is their only door.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import api from '../utils/api';
import StockCountModal from './StockCountModal';

jest.mock('react-i18next', () => {
  const t = (key) => key;
  return {
    ...jest.requireActual('react-i18next'),
    useTranslation: () => ({ t, i18n: { language: 'uz' } }),
  };
});
jest.mock('../utils/api', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
jest.mock('../utils/catalogCache', () => ({ getCachedProducts: () => Promise.resolve([]) }));
jest.mock('../utils/scanBeep', () => ({ beepOk: () => {}, beepError: () => {}, primeScanBeep: () => {} }));

beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; });
afterAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

const line = (id, unit, over = {}) => ({
  id, batch_id: id, counted_quantity: null, system_now: unit === 'piece' ? '3' : '7.0',
  product_detail: { brand: 'B', model: `M${id}`, size: '-', unit },
  ...over,
});

let container;
let root;
let lines;

beforeEach(() => {
  lines = [line(11, 'kg'), line(12, 'piece')];
  api.get.mockImplementation((url) => {
    if (url === '/stock-counts/open/') {
      return Promise.resolve({ data: { stock_count: { id: 5, status: 'open', scope: 'partial' } } });
    }
    if (url === '/stock-counts/5/lines/') return Promise.resolve({ data: { lines } });
    return Promise.resolve({ data: {} });
  });
  api.post.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

async function render() {
  await act(async () => { root.render(<StockCountModal open onClose={() => {}} />); });
  await flush();
  await flush();
}

const buttons = () => [...document.querySelectorAll('button')].filter(
  (b) => b.textContent === 'stockCount.weighButton',
);

function type(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('a kg layer is listed with a weigh button even though nothing was scanned', async () => {
  await render();
  expect(document.body.textContent).toContain('M11');
  expect(buttons()).toHaveLength(1); // the kg row only; the piece row has none
});

it('7,5 typed with a comma is sent as 7.5 kg for that layer', async () => {
  api.post.mockResolvedValue({ data: { line: { ...lines[0], counted_quantity: '7.5' } } });
  await render();
  act(() => buttons()[0].click());
  const input = document.getElementById('stock-count-weighed');
  expect(input).not.toBeNull();
  expect(input.type).toBe('text');
  type(input, '7,5');
  await act(async () => {
    input.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(api.post).toHaveBeenCalledWith('/stock-counts/5/scan/', { batch_id: 11, units: '7.5' });
});

it('two decimal places are refused before anything is sent', async () => {
  await render();
  act(() => buttons()[0].click());
  const input = document.getElementById('stock-count-weighed');
  type(input, '7.55');
  await act(async () => {
    input.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(api.post).not.toHaveBeenCalled();
});
