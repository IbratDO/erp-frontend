import { readCachedShopSettings } from './shopIdentity';

/**
 * The one timezone the whole app reads and writes dates in.
 *
 * **The problem this exists to solve.** Every date on screen used to be rendered with
 * `getHours()` / `toLocaleDateString()`, which means *the viewer's* timezone. So a sale rung up at
 * 19:46 in Tashkent read as 15:46 to somebody opening the app in Germany, and a sale at 02:00
 * showed a different calendar day in the two places. The owner's words: *"If I open the project in
 * germany, the time kind of changing based on my location."* It is one shop, in one place, and its
 * records happened at one time; where the reader is standing is not information about the sale.
 *
 * So the shop's zone comes from `ShopSettings.timezone` and this module is where it lives, because
 * `formatAppDate` and its siblings are plain functions called from forty-odd files and cannot read
 * a React context.
 *
 * **Three rungs, and the order matters.** `setAppTimeZone` is called by `SettingsProvider` when the
 * row arrives; before that this module reads the localStorage cache at import time; and failing
 * both it falls back to `DEFAULT_TIME_ZONE`. The cache rung is what stops the first paint of a cold
 * start rendering every timestamp in the browser's zone and then visibly correcting itself. Same
 * chain, and the same reasoning, as `shopIdentity.resolveShopName`.
 *
 * **It never falls back to the browser's zone**, which would be the obvious default and is the one
 * thing this module exists to stop. An unreadable setting means dates are an hour or five out for
 * somebody abroad; the browser's zone means the shop's own records change as staff travel.
 */

/** Tashkent, matching `shop_timezone.DEFAULT_TIME_ZONE` on the server. */
export const DEFAULT_TIME_ZONE = 'Asia/Tashkent';

function isUsableZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    // The only honest test: ask Intl to use it. An unknown name throws a RangeError here rather
    // than silently formatting in UTC, which is what we want to find out before storing it.
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

let current = (() => {
  const cached = readCachedShopSettings();
  const tz = cached && cached.timezone;
  return isUsableZone(tz) ? tz : DEFAULT_TIME_ZONE;
})();

/** The shop's zone. Always a usable IANA name — never empty, never the browser's. */
export function getAppTimeZone() {
  return current;
}

/**
 * Point the formatters at a new zone. `SettingsProvider` owns this call.
 *
 * A name Intl cannot use is **ignored, not stored**: a typo in the settings row would otherwise
 * make every date on every page throw, which is a blank app rather than a wrong clock.
 */
export function setAppTimeZone(tz) {
  if (isUsableZone(tz)) current = tz;
  return current;
}

/** Test seam: back to the default, so one test's zone cannot leak into the next. */
export function resetAppTimeZone() {
  current = DEFAULT_TIME_ZONE;
}

const PART_FORMATTERS = new Map();

function partFormatter(tz) {
  if (!PART_FORMATTERS.has(tz)) {
    // Cached because `Intl.DateTimeFormat` construction is the expensive half, and a table of 200
    // rows formats two timestamps per row.
    PART_FORMATTERS.set(
      tz,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    );
  }
  return PART_FORMATTERS.get(tz);
}

/**
 * The wall-clock parts of `date` **in the shop's zone**: `{year, month, day, hour, minute, second}`,
 * all numbers.
 *
 * `hourCycle: 'h23'` rather than `hour12: false`, because the latter still yields `24` for midnight
 * in some engines — so a sale at 00:30 would read `24:30`.
 */
export function zonedParts(date, tz = getAppTimeZone()) {
  const out = {};
  for (const { type, value } of partFormatter(tz).formatToParts(date)) {
    if (type !== 'literal') out[type] = Number(value);
  }
  return out;
}

/**
 * How far `tz` is from UTC at that instant, in minutes. Positive east of Greenwich.
 *
 * Derived by asking Intl for the wall clock and subtracting, rather than from a table, so a zone
 * with daylight saving answers correctly for the instant in question. Uzbekistan has no DST and has
 * not had since 1991, but the setting can name any zone and a wrong hour twice a year is the kind
 * of bug nobody connects to a timezone picker.
 */
export function zoneOffsetMinutes(date, tz = getAppTimeZone()) {
  const p = zonedParts(date, tz);
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  // The instant is whole seconds either way; the millisecond remainder would otherwise show up as
  // a fractional minute.
  return Math.round((asIfUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/**
 * The instant at which it is `00:00` on `YYYY-MM-DD` **in the shop's zone**.
 *
 * Two readings of a bare date are both wrong for this app. `new Date('2026-12-01')` is UTC
 * midnight, so a browser west of Greenwich renders it as 30 November. `new Date(2026, 11, 1)` is
 * midnight *where the reader is*, which is the same fault one layer along — east of the shop it
 * lands on the previous day once the zone is applied.
 */
export function zonedStartOfDay(iso, tz = getAppTimeZone()) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return null;
  const naive = Date.UTC(y, m - 1, d);
  // Two passes. The offset has to be measured at the instant we are solving for, and near a DST
  // boundary the first guess can sit on the wrong side of it; re-measuring at the corrected instant
  // settles it. A no-DST zone reaches the same answer on the first pass.
  const first = new Date(naive - zoneOffsetMinutes(new Date(naive), tz) * 60000);
  return new Date(naive - zoneOffsetMinutes(first, tz) * 60000);
}

/**
 * Today's date in the shop's zone, as `YYYY-MM-DD`.
 *
 * **This is what forms must prefill with, not `new Date().toISOString().slice(0, 10)`.** That one
 * is the *UTC* date, so between midnight and 05:00 in Tashkent it hands back yesterday — a form
 * suggesting the wrong day to the one person who is working late, and in one place a `max=` that
 * refuses today.
 */
export function todayInAppZone(tz = getAppTimeZone()) {
  return appZoneDateKey(new Date(), tz);
}

/**
 * The current year at the shop's clock.
 *
 * `new Date().getFullYear()` is the reader's year, which differs for a few hours around New Year:
 * at 02:00 on 1 January in Tashkent it is still 31 December in Germany, so a dashboard opened from
 * there would default to the year that has just ended. Small, and the same fault as the rest.
 */
export function appZoneYear(tz = getAppTimeZone()) {
  return zonedParts(new Date(), tz).year;
}

/**
 * `YYYY-MM-DD` for any instant, at the shop's clock. The general form of `todayInAppZone`.
 *
 * This is what a page needs whenever it turns a timestamp into a calendar key — a filter bucket, a
 * CSV filename, the default end of a date range. Built from `getFullYear()`/`getMonth()`, every one
 * of those read the viewer's clock, so a row near midnight answered a different key depending on
 * who was looking.
 */
export function appZoneDateKey(value = new Date(), tz = getAppTimeZone()) {
  const d = value instanceof Date ? value : new Date(value);
  if (!d || Number.isNaN(d.getTime())) return '';
  const p = zonedParts(d, tz);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** The year an instant falls in, at the shop's clock. For a year filter. */
export function appZoneYearOf(value, tz = getAppTimeZone()) {
  const d = value instanceof Date ? value : new Date(value);
  if (!d || Number.isNaN(d.getTime())) return null;
  return zonedParts(d, tz).year;
}

/** The month (1–12) an instant falls in, at the shop's clock. For a month filter. */
export function appZoneMonthOf(value, tz = getAppTimeZone()) {
  const d = value instanceof Date ? value : new Date(value);
  if (!d || Number.isNaN(d.getTime())) return null;
  return zonedParts(d, tz).month;
}

/**
 * The instant today began at the shop.
 *
 * Needed wherever a span of days is counted: both ends have to be floored at the **same** clock, or
 * the difference carries a few hours of offset and rounds to the wrong number of days. That is a
 * debt reported as due tomorrow when it is due today.
 */
export function appZoneStartOfToday(tz = getAppTimeZone()) {
  return zonedStartOfDay(appZoneDateKey(new Date(), tz), tz);
}

/** The current month (1–12) at the shop's clock. */
export function appZoneMonth(tz = getAppTimeZone()) {
  return zonedParts(new Date(), tz).month;
}
