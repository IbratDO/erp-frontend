/**
 * The browser's quantity rules — the same table the server tests (`test_quantity_units`), so the
 * two cannot disagree about what a cashier may type.
 */
import {
  addQuantities,
  enabledUnits,
  formatByUnit,
  formatQuantity,
  lineTotal,
  parseQuantity,
  QUANTITY_ERRORS,
  quantityStep,
  sumByUnit,
} from './quantity';

describe("the spec's validation table", () => {
  const TABLE = {
    10: [true, true, true, true],
    10.1: [false, true, true, true],
    10.15: [false, false, false, false],
    0.1: [false, true, true, true],
    '-1': [false, false, false, false],
  };
  it.each(Object.entries(TABLE))('%s', (raw, expected) => {
    ['piece', 'kg', 'g', 'm'].forEach((unit, i) => {
      expect(parseQuantity(String(raw), unit).error === null).toBe(expected[i]);
    });
  });
});

describe('parseQuantity', () => {
  it('refuses half a piece and a second decimal, never rounding', () => {
    expect(parseQuantity('5.5', 'piece').error).toBe(QUANTITY_ERRORS.whole);
    expect(parseQuantity('2.55', 'kg').error).toBe(QUANTITY_ERRORS.onePlace);
  });

  it('accepts 2.0 pieces as 2 and 2.50 kg as 2.5', () => {
    expect(parseQuantity('2.0', 'piece').value).toBe('2');
    expect(parseQuantity('2.50', 'kg').value).toBe('2.5');
  });

  it('reads a comma only where it cannot be thousands', () => {
    expect(parseQuantity('125,5', 'kg').value).toBe('125.5');
    expect(parseQuantity('1,250', 'kg').error).toBe(QUANTITY_ERRORS.notANumber);
  });

  it('zero only where the operation allows it', () => {
    expect(parseQuantity('0', 'kg').error).toBe(QUANTITY_ERRORS.zero);
    expect(parseQuantity('0', 'kg', { allowZero: true }).value).toBe('0');
  });

  it('blank is not zero', () => {
    expect(parseQuantity('', 'kg', { allowZero: true }).error).toBe(QUANTITY_ERRORS.notANumber);
  });

  it('more than is available', () => {
    expect(parseQuantity('2.6', 'kg', { maximum: 2.5 }).error).toBe(QUANTITY_ERRORS.notEnough);
    expect(parseQuantity('2.5', 'kg', { maximum: 2.5 }).error).toBeNull();
  });

  it('malformed', () => {
    ['abc', '1e3', '1.2.3', '-', '.5'].forEach((t) => {
      expect(parseQuantity(t, 'kg').error).not.toBeNull();
    });
  });
});

describe('exact arithmetic', () => {
  it('0.1 + 0.2 is 0.3', () => {
    expect(addQuantities(0.1, 0.2)).toBe(0.3);
  });

  it('never adds across units', () => {
    const rows = [
      { unit: 'piece', quantity: 25 }, { unit: 'kg', quantity: 125.5 },
      { unit: 'kg', quantity: 0.1 }, { unit: 'g', quantity: 750.5 },
    ];
    expect(sumByUnit(rows)).toEqual({ piece: 25, kg: 125.6, g: 750.5 });
  });

  it('a missing unit is pieces', () => {
    expect(sumByUnit([{ quantity: 3 }])).toEqual({ piece: 3 });
  });
});

describe('display', () => {
  it('25 not 25.0', () => {
    expect(formatQuantity(25)).toBe('25');
    expect(formatQuantity('25.0', 'piece')).toBe('25 dona');
    expect(formatQuantity(125.5, 'kg')).toBe('125.5 kg');
  });

  it('per-unit totals in a fixed order', () => {
    expect(formatByUnit({ kg: 125.5, piece: 25 })).toBe('25 dona · 125.5 kg');
    expect(formatByUnit({ piece: 0, m: 3.2 })).toBe('3.2 m');
  });

  it('the step', () => {
    expect(quantityStep('piece')).toBe('1');
    expect(quantityStep('kg')).toBe('0.1');
  });
});

describe('lineTotal — the server rule, to the digit', () => {
  it('spec examples', () => {
    expect(lineTotal(2.5, 14000, 'UZS')).toBe(35000);
    expect(lineTotal(12.7, 8000, 'UZS')).toBe(101600);
    expect(lineTotal(125.5, 200, 'UZS')).toBe(25100);
  });

  it('half a soum rounds up', () => {
    expect(lineTotal(1.3, 12345, 'UZS')).toBe(16049);
  });

  it('dollars to the cent', () => {
    expect(lineTotal(1.3, 3.33, 'USD')).toBe(4.33);
    expect(lineTotal(12.5, 15, 'USD')).toBe(187.5);
  });

  it('a whole quantity is price times count, unrounded', () => {
    expect(lineTotal(3, 25, 'USD')).toBe(75);
    expect(lineTotal(2, 12345, 'UZS')).toBe(24690);
  });
});

describe('enabledUnits', () => {
  it('pieces always, the rest by switch', () => {
    expect(enabledUnits({})).toEqual(['piece']);
    expect(enabledUnits({ kg_enabled: true, meter_enabled: true })).toEqual(['piece', 'kg', 'm']);
  });
});
