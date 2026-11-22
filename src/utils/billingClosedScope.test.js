/**
 * Yopilgan — the third option on Billing's Ko'rsatish field.
 *
 * The owner's request of 2026-11-22: he wanted to see the perechisleniye records that are already
 * finished. Until then they could be reached only by asking for "Barchasi" and reading past
 * everything still open, which on a busy page is the same as not being able to find them.
 *
 * The three options **partition** the page: open is what the shop is still waiting for, closed is
 * what it has stopped waiting for — received in full, or written off — and "all" is both. Nothing
 * is reachable under one and under none of the others, which is the state nobody thinks to look
 * for. The server owns that split (`scope=closed` → `paid`, `waived`) and a backend test asserts
 * it against `TransferSale.STATUS_CHOICES`, so a fifth status cannot be added into a gap.
 */
const fs = require('fs');
const path = require('path');

const LANGS = ['uz', 'ru', 'en'];
const sales = (lang) => require(`../locales/${lang}/sales.json`);
const page = () => fs.readFileSync(path.join(__dirname, '..', 'pages', 'TransferPayments.js'), 'utf8');

describe('the option exists and reads distinctly', () => {
  it.each(LANGS)('%s names all three views', (lang) => {
    const t = sales(lang).transfers;
    ['scopeOpen', 'scopeClosed', 'scopeAll'].forEach((key) => {
      expect(typeof t[key]).toBe('string');
      expect(t[key].trim()).not.toBe('');
    });
  });

  it.each(LANGS)('%s does not say the same thing twice', (lang) => {
    // "Closed" reading like "all" is worse than having two options: the reader picks one, sees a
    // different list, and cannot tell which is the one they wanted.
    const { scopeOpen, scopeClosed, scopeAll } = sales(lang).transfers;
    expect(new Set([scopeOpen, scopeClosed, scopeAll]).size).toBe(3);
  });
});

describe('the page offers it', () => {
  it('the select carries the closed option', () => {
    expect(page()).toMatch(/<option value="closed">\{t\('transfers\.scopeClosed'\)\}<\/option>/);
  });

  it('all three options are there, and open is still the default', () => {
    const src = page();
    ['open', 'closed', 'all'].forEach((value) => {
      expect(src).toContain(`<option value="${value}">`);
    });
    // Opening on anything else would change what the page shows to everybody who uses it daily
    // to chase money that has not arrived.
    expect(src).toMatch(/useState\('open'\)/);
  });

  it('the scope goes to the server rather than filtering what arrived', () => {
    // The list is a bounded window, so filtering it in the browser would show whichever part of
    // that window happened to match and read as "that is all there is" — the same fault the Amal
    // filter was built to avoid one page over.
    expect(page()).toMatch(/const params = \{ scope \}/);
  });
});
