import i18n from '../i18n';
import { getAppTimeZone, zonedParts, zonedStartOfDay } from './appTimeZone';

/** Uzbekistan locale for numbers/dates in UI (backend values unchanged). */
export function getAppLocale() {
  if (i18n.language === 'uz') return 'uz-UZ';
  if (i18n.language === 'ru') return 'ru-RU';
  return 'en-US';
}

export function formatAppNumber(value, options = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString(getAppLocale(), options);
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A date for a reader, in the **shop's** timezone — never the browser's.
 *
 * **A bare `YYYY-MM-DD` is passed through untouched**, and that is not an optimisation. A due date,
 * a value date or a CBU rate date is a calendar date, not an instant: it has no hour, so there is
 * nothing to convert and any conversion can only move it. Converting one is how `2026-12-01`
 * becomes 30 November. Anything with a time in it — an ISO timestamp, or a `Date` — is rendered at
 * the shop's wall clock, so the same row reads the same in Tashkent and in Germany.
 */
export function formatAppDate(date, options = {}) {
  if (!date) return '';
  if (typeof date === 'string' && DATE_ONLY.test(date.trim())) {
    const [y, m, d] = date.trim().split('-').map(Number);
    // Formatted through UTC on purpose: the parts came from the string, so the only job left is to
    // put them in the reader's language. Any zone here would be a conversion of a date that has
    // nothing to convert.
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(getAppLocale(), {
      timeZone: 'UTC',
      ...options,
    });
  }
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(getAppLocale(), { timeZone: getAppTimeZone(), ...options });
}

/**
 * A plain `YYYY-MM-DD` as the instant that day **starts in the shop's zone**.
 *
 * `new Date('2026-09-01')` reads the string as UTC midnight, so a browser west of Greenwich
 * renders it as 31 August — a due date that moves by a day depending on where you open the page.
 * This used to build midnight *where the reader is*, which fixed that and left the same fault one
 * layer along: east of the shop, the reader's midnight is the previous day at the shop's clock, so
 * every comparison against it was a day out.
 *
 * It is still here for the one thing it is actually needed for — comparing a due date against now,
 * which needs an instant. **For display, hand `formatAppDate` the string itself**: it keeps a
 * calendar date whole without going near a timezone.
 */
export function dateOnlyToLocalDate(iso) {
  return zonedStartOfDay(iso);
}

/** Fixed app-wide date/time format: DD/MM/YYYY, HH:MM:SS (24h), at the **shop's** wall clock —
 * deliberately neither locale-dependent nor reader-dependent, so it stays identical across every
 * page regardless of UI language, browser locale, or which country the reader opened the app in.
 * (`toLocaleString` would flip to MM/DD/YYYY + AM/PM under an en-US locale; `getHours()` would read
 * the browser's zone, which is the bug this whole module exists to remove.) */
export function formatAppDateTime(date) {
  if (!date) return '';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  const p = zonedParts(d);
  return (
    `${pad(p.day)}/${pad(p.month)}/${p.year}, ` +
    `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`
  );
}

/** Month filter options for dashboards (value 1-12 or ''). */
export function getMonthFilterOptions(t) {
  return [
    { value: '', label: t('months.all', { ns: 'common' }) },
    ...Array.from({ length: 12 }, (_, i) => ({
      value: String(i + 1),
      label: t(`months.${i + 1}`, { ns: 'common' }),
    })),
  ];
}
