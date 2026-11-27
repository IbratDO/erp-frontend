/**
 * The Xodimlar page: the four things the owner asked about on 2026-11-26.
 *
 * *"1. UI is not consistent. 2. analyse the responsiveness on Mobile/Desktop. 3. Check whether it
 * correctly shows the UZS/USD amounts, and in their correct currency. 4. Allow the filtering the
 * results in order to know about daily, monthly and yearly sales of a 'xodim'."*
 *
 * Every assertion here is of the kind that survives a passing suite: nothing threw, nothing was
 * miscalculated, the screen was simply unreadable, in the wrong language, out of reach on a phone,
 * or — in the currency case — a number that was not a quantity of anything. **This page had zero
 * tests of any kind before today**, which is most of the reason all four went unnoticed.
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');
const LANGS = ['uz', 'ru', 'en'];
const ns = (lang, file) => require(`../locales/${lang}/${file}.json`);

const page = () => read('pages/Workers.js');

/** The file with comments stripped, for assertions about code rather than prose. */
const code = () => page()
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

describe('the tables can be reached on a phone', () => {
  /**
   * ⚠️ **The columns were clipped, not scrollable — so they could not be reached at all.**
   *
   * `.table-card` is `overflow: visible` and `.main-content` is `overflow-x: hidden`, so a table
   * wider than the viewport overflowed into a parent that cut it off. Twenty other pages wrap
   * their tables in `.data-table-scroll`, which is where the scrolling lives; these three were
   * the exception. On a phone the 8-column sales table lost its right-hand columns, and on the
   * worker list that included the Actions cell with both buttons in it.
   */
  it('every table on the page sits inside a scroll container', () => {
    const src = code();
    const tables = (src.match(/<table className="data-table/g) || []).length;
    const scrolls = (src.match(/className="data-table-scroll"/g) || []).length;
    expect(tables).toBe(3);
    expect(scrolls).toBe(tables);
  });

  it('the wrapper is the house one, not a hand-rolled overflow style', () => {
    // A local `overflow: auto` would scroll but would miss the max-height, the sticky header row
    // and the mobile override that come with the shared class.
    expect(code()).not.toMatch(/overflowX:/);
    expect(code()).toMatch(/className="data-table-scroll"/);
  });

  it('the widest table declares itself wide', () => {
    // `.data-table--wide` gives the table a min-width floor. Without one it shrinks to the
    // viewport instead of overflowing, so the columns squash rather than scroll — which is the
    // same end result as the clipping, reached a different way.
    expect(code()).toMatch(/data-table data-table--wide/);
  });

  it('the action buttons are not wrapped onto two lines mid-row', () => {
    expect(code()).toMatch(/whiteSpace: 'nowrap'/);
  });
});

describe('the page is on the house patterns', () => {
  it('uses the shared filter panel', () => {
    // 15 pages have one; this was the only table page with no filter panel at all, and its two
    // period selects sat loose in the heading row instead.
    expect(code()).toMatch(/import FilterPanel from/);
    expect(code()).toMatch(/<FilterPanel/);
  });

  it('offers the tables as a download', () => {
    // 12 pages do. A performance table somebody is reading to decide a bonus is exactly the one
    // worth having as a file.
    expect(code()).toMatch(/import TableDownloadButton from/);
    expect((code().match(/<TableDownloadButton/g) || []).length).toBe(3);
  });

  it('writes its column counts once each', () => {
    /**
     * The figure used to be typed at four sites. A column added to a table then leaves its "no
     * rows" cell one short, which draws a stray gap nobody connects to the column they just
     * added.
     */
    const src = code();
    expect(src).toMatch(/const WORKERS_COLUMNS =/);
    expect(src).toMatch(/const PERF_COLUMNS =/);
    expect(src).toMatch(/const TX_COLUMNS =/);
    // No literal span left behind, in either the string or the numeric form.
    expect(src).not.toMatch(/colSpan="\d/);
    expect(src).not.toMatch(/colSpan=\{[0-9]/);
  });

  it('says "nothing here" the same way in every column', () => {
    // The old page used an em dash in the login column and a hyphen in the two beside it, for the
    // same empty value, in the same row.
    const src = code();
    expect(src).not.toMatch(/\|\| '-'/);
    expect(src).toMatch(/\|\| '—'/);
  });

  it('marks which row the open panel belongs to', () => {
    // Two panels open from two buttons per row and the panels appear below the fold, so with
    // several staff nothing on screen said whose figures were being shown.
    expect(code()).toMatch(/row-selected/);
  });
});

describe('the amounts are in their own currency', () => {
  /**
   * ⚠️ Item 3, and the one that was wrong rather than merely awkward.
   *
   * `performance` summed `float(sale.total_amount)` across every sale whatever its currency.
   * Measured on the dev copy: Abbosxon's "Jami summa" read **60,205,508** — 60,199,060 so'm plus
   * $6,448 — and three of the five salesmen had both currencies.
   */
  it('no money figure is drawn without a currency', () => {
    /**
     * `formatPlainAmount` drops the symbol on purpose, "for mixed-currency rollups where a single
     * symbol would be wrong". **The page used it for exactly that, and the comment recorded the
     * workaround as a feature** — which is why this survived: the one thing on screen that could
     * have raised the alarm read as an explanation instead.
     */
    expect(code()).not.toMatch(/formatPlainAmount/);
  });

  it('no currency symbol is hard-coded', () => {
    // The transactions summary printed `$${parseFloat(total).toLocaleString(...)}` three times, so
    // a som salary would have read as dollars — disagreeing with the rows directly beneath it,
    // which were already labelled from `record.currency`.
    const src = code();
    expect(src).not.toMatch(/\$\$\{/);
    expect(src).not.toMatch(/'\$'/);
    expect(src).not.toMatch(/toLocaleString/);
  });

  it('reads the per-currency keys and not the flat ones', () => {
    const src = code();
    expect(src).toMatch(/total_amount_by_currency/);
    expect(src).toMatch(/reserved_amount_by_currency/);
    expect(src).toMatch(/reserved_deposits_by_currency/);
    expect(src).toMatch(/total_salary_by_currency/);
    expect(src).toMatch(/total_lunch_by_currency/);
    expect(src).toMatch(/total_prepayments_by_currency/);
    // The old keys are gone from the server, so reading one would print nothing and look like a
    // missing figure rather than a missing field.
    expect(src).not.toMatch(/statistics\.total_amount\b/);
    expect(src).not.toMatch(/summary\.total_salary\b/);
  });

  it('draws every one of them through the one component', () => {
    // Six figures, one implementation. Three copies of a currency rule is how one of them keeps
    // the old behaviour, which is the shape this project has already been bitten by.
    expect((code().match(/<CurrencyLines/g) || []).length).toBe(6);
  });

  it.each(LANGS)('%s no longer warns that the currencies may be mixed', (lang) => {
    /**
     * ⚠️ Deleted rather than left for a possible restore, unlike the login subtitle.
     *
     * `mixedCurrencyHint` said the figure above it might be so'm and dollars together. That was
     * true, and is no longer — and a string that states something false about the screen is worse
     * than a missing one.
     */
    expect(ns(lang, 'workers').performance.mixedCurrencyHint).toBeUndefined();
  });
});

describe('the period filter', () => {
  /**
   * Item 4. The owner asked to see a xodim's sales "daily, monthly and yearly" and, asked what
   * that should look like, said he meant **a calendar-like filter**. So one free range answers all
   * three: the same date twice is a day, the ends of a month are a month, and January to December
   * is a year — and there is no scope selector that can disagree with the dates it sits beside.
   */
  it('is two calendar boxes', () => {
    const src = code();
    expect((src.match(/type="date"/g) || []).length).toBe(2);
    expect(src).toMatch(/filters\.start/);
    expect(src).toMatch(/filters\.end/);
  });

  it('will not let the range be built backwards', () => {
    // `min` / `max` on the pickers, so the server's `end_before_start` refusal is the backstop
    // rather than the first thing a reader meets.
    const src = code();
    expect(src).toMatch(/max=\{filters\.end \|\| undefined\}/);
    expect(src).toMatch(/min=\{filters\.start \|\| undefined\}/);
  });

  it('fetches from an effect, never from inside the change handler', () => {
    /**
     * ⚠️ **The filter was permanently one change behind, and this is the regression guard.**
     *
     * The old handler did `setSelectedYear(...)` and then called the fetcher in the same arrow —
     * so the fetcher read `selectedYear` out of its own closure, which still held the *previous*
     * value. Picking November fetched October. Nothing on screen said so, because the answer it
     * drew was a real month's data.
     *
     * The two setters that carried the bug must not come back, and the fetch must hang off the
     * serialised range.
     */
    const src = code();
    expect(src).not.toMatch(/setSelectedYear/);
    expect(src).not.toMatch(/setSelectedMonth/);
    expect(src).toMatch(/const periodKey =/);
    expect(src).toMatch(/\}, \[periodKey\]\)/);
  });

  it('sends only the ends that were filled in', () => {
    // An empty box must be absent from the query rather than sent as '', which the server would
    // have to decide how to read. Absent means unbounded, and that is one rule in one place.
    const src = code();
    expect(src).toMatch(/if \(range\.start\) params\.start = range\.start;/);
    expect(src).toMatch(/if \(range\.end\) params\.end = range\.end;/);
  });

  it('can be cleared back to all time in one press', () => {
    const src = code();
    expect(src).toMatch(/const EMPTY_FILTERS = \{ start: '', end: '' \}/);
    expect(src).toMatch(/setFilters\(EMPTY_FILTERS\)/);
  });

  it.each(LANGS)('%s names both ends and explains the three spans', (lang) => {
    const f = ns(lang, 'workers').filters;
    expect(typeof f.title).toBe('string');
    expect(typeof f.from).toBe('string');
    expect(typeof f.to).toBe('string');
    expect(typeof f.reset).toBe('string');
    // The hint is what turns a free range into the answer to "daily, monthly, yearly": without it
    // nothing tells the reader that one day means the same date twice.
    expect(f.hint.length).toBeGreaterThan(20);
  });

  it.each(LANGS)('%s reads differently from the other languages', (lang) => {
    // Guards against a locale file "translated" by copying the English in.
    const others = LANGS.filter((l) => l !== lang);
    const mine = ns(lang, 'workers').filters.title;
    others.forEach((other) => {
      expect(mine).not.toBe(ns(other, 'workers').filters.title);
    });
  });
});

describe('the period is written in the reader language', () => {
  /**
   * ⚠️ The server used to send it ready-made as `strftime('%B %Y')`, so an Uzbek till printed
   * "November 2026" above the figures and no translation could reach it — the same defect the CBU
   * rate line had, and fixed the same way: the payload carries two dates, the reader formats them.
   */
  it('the page builds the label from the two dates', () => {
    const src = code();
    expect(src).not.toMatch(/month_name/);
    expect(src).toMatch(/period\?\.start/);
    expect(src).toMatch(/period\?\.end/);
    expect(src).toMatch(/formatAppDate/);
  });

  it('a calendar date is parsed as local, not as UTC midnight', () => {
    // `new Date('2026-11-01')` is UTC midnight, which renders as 31 October west of Greenwich —
    // a period boundary that moves depending on where the page is opened.
    expect(code()).toMatch(/dateOnlyToLocalDate/);
  });

  it.each(LANGS)('%s has all four shapes of the label', (lang) => {
    // Four, because each end is independently optional and "since March" is a real answer.
    const p = ns(lang, 'workers').period;
    expect(p.all.length).toBeGreaterThan(0);
    expect(p.range).toContain('{{from}}');
    expect(p.range).toContain('{{to}}');
    expect(p.since).toContain('{{from}}');
    expect(p.until).toContain('{{to}}');
  });

  it('a single-day period is not printed as a range of one day to itself', () => {
    // "26/11/2026 – 26/11/2026" is the commonest period somebody will pick, being how a day is
    // asked for, and it should read as the date.
    expect(code()).toMatch(/from === to \? from :/);
  });
});

describe('the status cards add up', () => {
  /**
   * ⚠️ `Sale.status` has seven states and the page carried a card for four of them.
   *
   * Measured on the dev copy: **36 returned sales**, counted inside "Jami sotuvlar" and shown on
   * no card, so the cards never reconciled to the total and nothing on screen said why. They are
   * now drawn from a per-status count the server sends, so a status added to the model appears
   * without anybody having to remember this page.
   */
  it('the cards come from the data, not from a written-out list', () => {
    const src = code();
    expect(src).toMatch(/counts_by_status/);
    expect(src).toMatch(/statusCards\.map/);
  });

  it('a status the colour map has not heard of still gets a card', () => {
    // No colour is a reason to draw it plainly, never a reason to leave real sales off the screen.
    expect(code()).toMatch(/STATUS_COLORS\[state\] \|\| '#/);
  });

  it('their labels come from the shared status namespace', () => {
    const src = code();
    expect(src).toMatch(/tStatus\(state, 'sale'\)/);
    // And the page's own copies of three of those words are gone, so the two cannot drift.
    LANGS.forEach((lang) => {
      const perf = ns(lang, 'workers').performance;
      expect(perf.completedSales).toBeUndefined();
      expect(perf.reservedSales).toBeUndefined();
      expect(perf.pendingSales).toBeUndefined();
    });
  });

  it.each(LANGS)('%s names every sale status the model can hold', (lang) => {
    // The cards are only as good as the labels behind them: a status with no word would draw a
    // card headed by its raw code.
    const states = ['pending', 'reserved', 'confirmed', 'dispatched', 'completed', 'returned', 'cancelled'];
    const labels = ns(lang, 'status').sale;
    states.forEach((state) => expect(typeof labels[state]).toBe('string'));
  });
});

describe('a refusal from the server is shown, not swallowed', () => {
  it('the period refusals reach the reader', () => {
    // The server answers a backwards or unreadable period with a sentence. Replacing it with the
    // page's own "could not load" would send somebody looking for a broken page instead of at the
    // two dates they had just typed.
    expect(code()).toMatch(/error\?\.response\?\.data\?\.error/);
  });

  it('the buttons cannot be pressed twice while a panel loads', () => {
    // Two presses raced, and the second answer could arrive first — so the panel showed one
    // worker's figures under another worker's name.
    expect(code()).toMatch(/disabled=\{panelBusy\}/);
  });
});

describe('a date box in a filter panel is styled like the controls beside it', () => {
  /**
   * ⚠️ **`input[type="date"]` was in neither selector list, and that was already live.**
   *
   * `.filter-field` styles its select and its text, search and number inputs, in the desktop
   * rules and again in the mobile block. A calendar box matched none of them, so it fell through
   * to the browser's own styling: a different height from the select beside it, and on a phone no
   * 44px target and a font under 16px — which is the size iOS zooms the whole page for, so
   * touching the box scrolls the table out from under the reader.
   *
   * Found while looking at the Xodimlar period filter, and **`BalanceSheet.js` has had a date box
   * in a `.filter-field` for as long as that panel has existed**, so the gap was reached from two
   * pages. One selector list, one fix.
   */
  const css = () => read('pages/TablePage.css');

  /**
   * The selector lists that size a typed filter control.
   *
   * ⚠️ Narrowed to blocks that already name at least one `input[type=...]`. Without that it also
   * caught `.filter-field select:focus, .filter-field input:focus`, which uses the bare `input`
   * selector on purpose and has no type list to be missing from -- my own first version of this
   * test failed on it.
   */
  const filterControlBlocks = () => {
    const out = [];
    const re = /((?:^[ \t]*\.filter-field [^,{]+,\n)+[ \t]*\.filter-field [^,{]+\{)/gm;
    let m = re.exec(css());
    while (m) {
      if (m[1].includes('input[type=')) out.push(m[1]);
      m = re.exec(css());
    }
    return out;
  };

  it('both selector lists name it', () => {
    const blocks = filterControlBlocks();
    // One for the desktop rules, one inside the mobile media query.
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    blocks.forEach((block) => {
      expect(block).toMatch(/input\[type="date"\]/);
    });
  });

  it('every typed input a filter panel actually renders is in those lists', () => {
    /**
     * The general form, so the next filter control cannot be added and then styled nowhere. This
     * is the assertion that earns the module: written as "check that date is listed" it would pass
     * while a `type="time"` or `type="month"` box sat unstyled, which is exactly how the date one
     * came to be missing.
     */
    const pages = fs.readdirSync(path.join(SRC, 'pages')).filter((f) => f.endsWith('.js'));
    const used = new Set();
    pages.forEach((file) => {
      const src = read(`pages/${file}`);
      /*
       * ⚠️ The `<input` is required, not just a `type="..."` attribute within reach.
       *
       * Without it the window ran past the end of the field and picked up the `type="button"` on
       * a `<button>`, so the test demanded a CSS rule for a control that is not an input at all.
       * Only inputs inside a filter field are swept; a `form-group` input is sized by its own
       * rule in the same media query.
       */
      const re = /className="filter-field"[\s\S]{0,600}?<input[^>]*type="([a-z]+)"/g;
      let m = re.exec(src);
      while (m) { used.add(m[1]); m = re.exec(src); }
    });
    const lists = filterControlBlocks().join('\n');
    // Checkboxes and radios are sized by the browser and by their own rules; a width and a 44px
    // height on either would draw a box the size of a text field with a tick floating in it.
    const sizedElsewhere = new Set(['checkbox', 'radio']);
    const missing = [...used].filter(
      (type) => !sizedElsewhere.has(type) && !lists.includes(`input[type="${type}"]`),
    );
    expect(missing).toEqual([]);
  });
});
