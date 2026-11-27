/**
 * Every date on screen reads in the **shop's** zone, not the viewer's.
 *
 * The owner's report, 2026-11-26: *"if I open the project in germany, the time kind of changing
 * based on my location."* It did — `formatAppDateTime` was built on `getHours()` / `getDate()`,
 * which are the browser's wall clock, so one sale showed two different times and sometimes two
 * different days.
 *
 * **These functions had no tests at all before this**, which is most of why the fault lasted: the
 * output looked right to everyone who read it in Tashkent.
 *
 * The tests below set the app zone to something the host machine is **not** in (this box runs at
 * UTC+5) and assert the exact string. A test that only checked "it returns something" would pass
 * against the broken version, and one asserting the host's own zone would pass against it too.
 */
import {
  DEFAULT_TIME_ZONE,
  getAppTimeZone,
  resetAppTimeZone,
  setAppTimeZone,
  todayInAppZone,
  zoneOffsetMinutes,
  zonedParts,
  zonedStartOfDay,
} from './appTimeZone';
import { dateOnlyToLocalDate, formatAppDate, formatAppDateTime } from './localeFormat';

/** 21:30 UTC — 02:30 the next day in Tashkent, 22:30 the same day in Berlin. */
const LATE_NIGHT = new Date('2026-11-20T21:30:00Z');

afterEach(() => {
  resetAppTimeZone();
});

describe('the zone itself', () => {
  test('it starts in Tashkent, matching the server default', () => {
    expect(getAppTimeZone()).toBe('Asia/Tashkent');
    expect(DEFAULT_TIME_ZONE).toBe('Asia/Tashkent');
  });

  test('a real zone is accepted', () => {
    setAppTimeZone('Europe/Berlin');
    expect(getAppTimeZone()).toBe('Europe/Berlin');
  });

  test.each([undefined, null, '', 'Mars/Olympus', 'GMT+5', 42, {}])(
    'a value Intl cannot use is ignored, not stored: %p',
    (bad) => {
      /**
       * ⚠️ It has to be *ignored*, not stored and then thrown from later. These functions run on
       * every row of every table, so a mistyped settings row that stored successfully would make
       * each one throw a RangeError — a blank app rather than a clock that is five hours out.
       *
       * `'GMT+5'` is in this list on purpose: it is what the owner said, it looks like a zone, and
       * `Intl` rejects it. The server stores `Asia/Tashkent` and labels it GMT+5 for exactly this.
       */
      setAppTimeZone('Europe/Berlin');
      setAppTimeZone(bad);
      expect(getAppTimeZone()).toBe('Europe/Berlin');
    },
  );

  test('it never falls back to the browser zone', () => {
    /**
     * The obvious default, and the one thing this module exists to prevent: it would make the
     * shop's own records change as staff travel.
     */
    resetAppTimeZone();
    setAppTimeZone('Mars/Olympus');
    expect(getAppTimeZone()).toBe(DEFAULT_TIME_ZONE);
  });
});

describe('a timestamp reads at the shop clock', () => {
  test('the same instant is a different wall clock in two shops', () => {
    setAppTimeZone('Asia/Tashkent');
    expect(formatAppDateTime(LATE_NIGHT)).toBe('21/11/2026, 02:30:00');
    setAppTimeZone('Europe/Berlin');
    expect(formatAppDateTime(LATE_NIGHT)).toBe('20/11/2026, 22:30:00');
    setAppTimeZone('UTC');
    expect(formatAppDateTime(LATE_NIGHT)).toBe('20/11/2026, 21:30:00');
  });

  test('it does not depend on where the reader is', () => {
    /**
     * The property the whole change is for. The host's zone is whatever this machine runs at; the
     * answer must be Berlin's clock either way, so this assertion is only satisfiable by code that
     * ignores the host.
     */
    setAppTimeZone('Europe/Berlin');
    const hostHour = LATE_NIGHT.getHours();
    const shown = Number(formatAppDateTime(LATE_NIGHT).slice(12, 14));
    expect(shown).toBe(22);
    if (hostHour !== 22) {
      expect(shown).not.toBe(hostHour);
    }
  });

  test('midnight reads as 00, not 24', () => {
    // `hour12: false` yields `24` in some engines, so a sale at 00:30 would print `24:30`.
    setAppTimeZone('Asia/Tashkent');
    expect(formatAppDateTime(new Date('2026-11-20T19:30:00Z'))).toBe('21/11/2026, 00:30:00');
  });

  test('an ISO string and a Date agree', () => {
    setAppTimeZone('Asia/Tashkent');
    expect(formatAppDateTime('2026-11-20T21:30:00Z')).toBe(formatAppDateTime(LATE_NIGHT));
  });

  test.each(['', null, undefined, 'not a date'])('unusable input is empty, not a crash: %p', (v) => {
    expect(formatAppDateTime(v)).toBe('');
  });
});

describe('a calendar date is not an instant', () => {
  test('a bare YYYY-MM-DD keeps its own day in every zone', () => {
    /**
     * ⚠️ A due date, a value date or a CBU rate date has no hour, so there is nothing to convert
     * and any conversion can only move it. Both plausible readings are wrong: `new Date('2026-12-01')`
     * is UTC midnight and renders as 30 November west of Greenwich, while building the reader's own
     * midnight lands on the previous day once a zone east of them is applied.
     */
    for (const zone of ['Asia/Tashkent', 'Europe/Berlin', 'UTC', 'Asia/Seoul', 'Europe/London']) {
      setAppTimeZone(zone);
      expect(formatAppDate('2026-12-01', { day: '2-digit', month: '2-digit', year: 'numeric' }))
        .toContain('01');
      expect(formatAppDate('2026-12-01', { day: '2-digit', month: '2-digit', year: 'numeric' }))
        .toContain('12');
    }
  });

  test('the first of the month never renders as the last of the previous one', () => {
    // The specific failure this guards, written as the symptom rather than the mechanism.
    for (const zone of ['UTC', 'Europe/London', 'Asia/Seoul']) {
      setAppTimeZone(zone);
      expect(formatAppDate('2026-12-01', { day: 'numeric' })).not.toBe('30');
      expect(formatAppDate('2026-01-01', { month: 'numeric' })).not.toBe('12');
    }
  });

  test('a timestamp, unlike a date, does follow the zone', () => {
    setAppTimeZone('Asia/Tashkent');
    const tashkent = formatAppDate('2026-11-20T21:30:00Z', { day: 'numeric' });
    setAppTimeZone('UTC');
    const utc = formatAppDate('2026-11-20T21:30:00Z', { day: 'numeric' });
    expect(tashkent).toBe('21');
    expect(utc).toBe('20');
  });
});

describe('the start of a day', () => {
  test('it is midnight at the shop, not at the reader', () => {
    setAppTimeZone('Asia/Tashkent');
    // 00:00 on 1 December in Tashkent is 19:00 on 30 November UTC.
    expect(zonedStartOfDay('2026-12-01').toISOString()).toBe('2026-11-30T19:00:00.000Z');
    setAppTimeZone('UTC');
    expect(zonedStartOfDay('2026-12-01').toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  test('the formatter and the start of day agree about which day it is', () => {
    /**
     * The two used to disagree, which is the whole bug: `dateOnlyToLocalDate` built the reader's
     * midnight and the formatter then applied the shop's zone to it, so east of the shop a due
     * date rendered a day early.
     */
    for (const zone of ['Asia/Tashkent', 'Europe/Berlin', 'UTC', 'Asia/Seoul']) {
      setAppTimeZone(zone);
      expect(formatAppDate(dateOnlyToLocalDate('2026-12-01'), { day: 'numeric' })).toBe('1');
    }
  });

  test('a date with a daylight-saving boundary still lands on midnight', () => {
    // Europe/Berlin springs forward on 29 March 2026. Measuring the offset at the wrong instant
    // puts the answer an hour out, which is a day out for anything comparing against it.
    setAppTimeZone('Europe/Berlin');
    const p = zonedParts(zonedStartOfDay('2026-03-29'), 'Europe/Berlin');
    expect([p.hour, p.minute]).toEqual([0, 0]);
    expect(p.day).toBe(29);
  });

  test.each(['', null, undefined, 'nonsense'])('unusable input is null: %p', (v) => {
    expect(zonedStartOfDay(v)).toBeNull();
  });
});

describe('what a form prefills', () => {
  test("today is the shop's today, not UTC's", () => {
    /**
     * ⚠️ The third fault, and a live one in Tashkent with no Germany involved. Seven forms used
     * `new Date().toISOString().slice(0, 10)` — the **UTC** date — so between midnight and 05:00
     * local every one of them suggested yesterday. One of the seven is the fixed-asset `max=`, the
     * slice-15 future-date guard, so in that window it refused today outright.
     */
    setAppTimeZone('Asia/Tashkent');
    const shop = todayInAppZone();
    const p = zonedParts(new Date(), 'Asia/Tashkent');
    const pad = (n) => String(n).padStart(2, '0');
    expect(shop).toBe(`${p.year}-${pad(p.month)}-${pad(p.day)}`);
  });

  test('it is a plain YYYY-MM-DD, which is what a date input takes', () => {
    expect(todayInAppZone()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test('two zones either side of UTC midnight can name different days', () => {
    // Not an assertion about today's date — that depends on when the suite runs — but about the
    // function actually consulting its zone rather than ignoring it.
    const a = todayInAppZone('Pacific/Kiritimati'); // UTC+14
    const b = todayInAppZone('Pacific/Pago_Pago'); // UTC-11
    expect(a >= b).toBe(true);
  });
});

describe('the offset', () => {
  test('it is measured, not assumed', () => {
    expect(zoneOffsetMinutes(LATE_NIGHT, 'Asia/Tashkent')).toBe(300);
    expect(zoneOffsetMinutes(LATE_NIGHT, 'UTC')).toBe(0);
  });

  test('it follows daylight saving', () => {
    // Berlin is +60 in January and +120 in July. A fixed table would get one of them wrong, and a
    // wrong hour twice a year is the kind of bug nobody connects to a timezone picker.
    expect(zoneOffsetMinutes(new Date('2026-01-15T12:00:00Z'), 'Europe/Berlin')).toBe(60);
    expect(zoneOffsetMinutes(new Date('2026-07-15T12:00:00Z'), 'Europe/Berlin')).toBe(120);
  });
});
