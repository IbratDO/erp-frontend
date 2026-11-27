/**
 * The shop timezone's wiring: the places that must *use* the setting, and the places that must stop
 * reading a clock of their own.
 *
 * Source-reading, deliberately. `appTimeZone.test.js` measures the functions; what cannot fail
 * loudly is a call site that never adopted them — a form still prefilling the UTC date, or a new
 * `getHours()` added next month. None of those throw, and a render test passes straight through
 * them because the value they produce is a plausible date.
 */
import fs from 'fs';
import path from 'path';

const SRC = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');
const ALL_JS = [];

(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.jsx')) {
      if (!entry.name.includes('.test.')) ALL_JS.push(full);
    }
  }
})(SRC);

const relative = (full) => path.relative(SRC, full).replace(/\\/g, '/');

describe('nothing reads the browser clock to make a date', () => {
  test('no file prefills today from toISOString', () => {
    /**
     * ⚠️ `new Date().toISOString().slice(0, 10)` is the **UTC** date, so between midnight and 05:00
     * in Tashkent it hands back yesterday. There were seven of these, and one was the fixed-asset
     * `max=` — the slice-15 future-date guard — so in that window it refused today.
     *
     * The sweep is over every file rather than over a list of the seven, because a list is what
     * lets the eighth be added without anybody noticing.
     */
    const offenders = ALL_JS.filter((f) => {
      const src = fs.readFileSync(f, 'utf8');
      return /new Date\(\)\s*\.toISOString\(\)/.test(src) && !relative(f).endsWith('appTimeZone.js');
    });
    expect(offenders.map(relative)).toEqual([]);
  });

  test('the four files that used to do it now ask the shop', () => {
    for (const f of [
      'components/AccountTransferForm.js',
      'components/CurrencyConversionForm.js',
      'pages/FixedAssets.js',
      'pages/Jarimalar.js',
    ]) {
      const src = read(f);
      expect(src).toContain('todayInAppZone');
      expect(src).toContain("from '../utils/appTimeZone'");
    }
  });

  test('no file anywhere reads a wall-clock part off a Date', () => {
    /**
     * ⚠️ The sweep that found the two the first pass missed, and both because the first grep was
     * written `--include=*.js` and the app has `.jsx` files too.
     *
     * The worse one was **`receiptPrint.js`**: the chek is the one date in this app that leaves the
     * building on paper, and it was built out of `getDate()` and `getHours()`. A receipt printed by
     * somebody signed in from abroad carried their local time into a customer's hand, disagreeing
     * with the shop's own records and with the chek beside it in the drawer. The other was
     * `PeriodLockPanel.jsx`, whose `max=` refused today between midnight and 05:00.
     *
     * Allowed: arithmetic on a `Date` the code constructed itself, such as "the last day of this
     * month", where reading the day back is the answer rather than a clock reading.
     */
    /**
     * The two modules that are *allowed* to read a wall clock, because reading it in the shop's
     * zone is their job.
     */
    const ALLOWED = new Set(['utils/appTimeZone.js', 'utils/localeFormat.js']);

    /**
     * `new Date(year, month, 0).getDate()` — the last day of a named month.
     *
     * Stripped rather than whitelisted by file. Excusing the whole file would have excused every
     * other clock read in it, and it would have: `ReceivablesPayables.js` holds this idiom four
     * times and also held two real `new Date().getFullYear()` reads, which a file-level allowance
     * would have hidden.
     */
    const LAST_DAY_OF_MONTH = /new Date\([^;]*?,[^;]*?,\s*0\s*\)\.getDate\(\)/g;

    const offenders = [];
    for (const full of ALL_JS) {
      const rel = relative(full);
      if (ALLOWED.has(rel)) continue;
      const src = fs
        .readFileSync(full, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '')
        .replace(LAST_DAY_OF_MONTH, 'LAST_DAY');
      for (const method of ['getHours', 'getMinutes', 'getSeconds', 'getDate', 'getMonth', 'getFullYear']) {
        if (src.includes(`.${method}(`)) offenders.push(`${rel} -> .${method}()`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('the date formatters do not read local wall-clock parts', () => {
    /**
     * `getHours`, `getDate`, `getMonth`, `getFullYear` are all the browser's zone. This is the exact
     * code the owner's report was about: `formatAppDateTime` was built out of six of them.
     */
    // Comments stripped first, and matched as a method call on something. Written as a bare
    // substring search this caught the word `getHours()` inside the docstring that explains why it
    // is not used, and `getMonthFilterOptions` for containing `getMonth(` — two failures that
    // said nothing about the code.
    const src = read('utils/localeFormat.js')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    for (const method of ['getHours', 'getMinutes', 'getSeconds', 'getDate', 'getMonth', 'getFullYear']) {
      expect(src).not.toContain(`.${method}(`);
    }
  });

  test('formatAppDate and formatAppDateTime both go through the shop zone', () => {
    const src = read('utils/localeFormat.js');
    expect(src).toContain('getAppTimeZone');
    expect(src).toContain('zonedParts');
    // A `toLocaleDateString` with no `timeZone` is the browser's zone again. Matched to the end of
    // the statement rather than to the next `)`: the first paren closes `getAppLocale()`, so the
    // narrower lookahead reported every correct call as a bare one.
    for (const call of src.match(/toLocaleDateString\([^;]*/g) || []) {
      expect(call).toContain('timeZone');
    }
    expect(src).toContain('toLocaleDateString');
  });
});

describe('the setting reaches the formatters', () => {
  test('the provider pushes it in', () => {
    /**
     * The formatters are plain functions called from forty-odd files, so they read a module
     * variable rather than a context. `SettingsProvider` is the single place that sets it; without
     * this call the picker would save, the server would agree, and every date on screen would carry
     * on in the browser's zone.
     */
    const src = read('contexts/SettingsContext.js');
    expect(src).toContain('setAppTimeZone');
    expect(src).toContain('settings?.timezone');
  });

  test('it is seeded from the cache, so the first paint is already right', () => {
    // Otherwise a cold start renders every timestamp in the browser's zone and then visibly
    // corrects itself, and a figure that corrects itself teaches the reader not to trust it.
    expect(read('utils/appTimeZone.js')).toContain('readCachedShopSettings');
  });
});

describe('the settings card', () => {
  const form = read('pages/ShopTimeZoneForm.jsx');
  const page = read('pages/Settings.js');

  test('it is its own card with its own save', () => {
    expect(page).toContain('ShopTimeZoneForm');
    expect(page).toContain('handleSaveTimeZone');
    // Its own PATCH, so a timezone choice cannot be committed by a press that was about the name.
    expect(form).toContain('onSave?.({ timezone: zone })');
  });

  test('the options come from the server, not from a copy in the page', () => {
    /**
     * Two hand-kept lists end with the page offering a value the server refuses. The list served is
     * the model's own `choices`.
     */
    expect(page).toContain('timezone_choices');
    expect(form).toContain('choices.map');
    expect(form).not.toMatch(/Asia\/Tashkent/);
    expect(page).not.toMatch(/Asia\/Tashkent/);
  });

  test('a saved zone that is not in the list is still shown', () => {
    // Rather than a dropdown silently displaying somebody else's zone while the server uses this
    // one — a screen disagreeing with every report on it.
    expect(form).toContain('known');
    expect(form).toContain('timeZoneUnset');
  });

  test('saving refreshes the settings so the page redraws in the new zone', () => {
    const block = page.slice(page.indexOf('handleSaveTimeZone'), page.indexOf('handleSaveFeatures'));
    expect(block).toContain('refreshSettings');
  });
});

describe('the words', () => {
  const LANGS = ['uz', 'ru', 'en'];
  const locale = (lang) => JSON.parse(read(`locales/${lang}/settings.json`));

  test.each(LANGS)('%s has every string the card renders', (lang) => {
    const d = locale(lang);
    expect(typeof d.timeZoneTitle).toBe('string');
    expect(d.timeZoneTitle.length).toBeGreaterThan(0);
    expect(d.timeZoneIntro.length).toBeGreaterThan(20);
    for (const key of ['timeZone', 'timeZoneHint', 'timeZoneUnset']) {
      expect(typeof d.form[key]).toBe('string');
      expect(d.form[key].length).toBeGreaterThan(0);
    }
  });

  test.each(LANGS)('%s warns that reports may shift', (lang) => {
    /**
     * Not a style check. Changing the zone moves which calendar day some rows are reported under,
     * so a daily figure can change without any money moving. An Admin who was not told reads that
     * as the books having broken.
     */
    const hint = locale(lang).form.timeZoneHint.toLowerCase();
    const mentionsReports = ['hisobot', 'отчёт', 'отчет', 'report'].some((w) =>
      hint.includes(w),
    );
    expect(mentionsReports).toBe(true);
  });
});
