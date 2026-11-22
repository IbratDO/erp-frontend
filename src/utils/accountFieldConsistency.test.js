/**
 * One account field, asked the same way everywhere.
 *
 * The owner's instruction of 2026-11-22, after finding the Hisob field worded three different
 * ways across the app: bare "Hisob" on six pages, "Hisob (qaysi hisobdan)" / "(qaysi hisobga)" on
 * the Finance page's own hand-rolled copy of the picker, and a third wording on Egasi kapitali.
 *
 * **The hand-rolled copy is how they came to differ**, so the pin is on both halves: the shared
 * strings must exist in every language, and the Finance page must not own private ones again. A
 * second copy of a label is a label that will drift, and this field is the one that says which
 * pocket real money came out of.
 */
const LANGS = ['uz', 'ru', 'en'];

const common = (lang) => require(`../locales/${lang}/common.json`);
const finance = (lang) => require(`../locales/${lang}/finance.json`);

describe('the shared account strings', () => {
  it.each(LANGS)('%s has both directions, the hints and the fallback', (lang) => {
    const a = common(lang).account;
    for (const key of [
      'label', 'labelOutgoing', 'labelIncoming', 'auto', 'autoIncoming', 'hint', 'hintIncoming',
    ]) {
      expect(typeof a[key]).toBe('string');
      expect(a[key].trim()).not.toBe('');
    }
  });

  it.each(LANGS)('%s says which direction in each label', (lang) => {
    const a = common(lang).account;
    // The whole point of the owner's choice: the two must not read identically, or the label
    // has stopped carrying the direction and is bare "Hisob" again under a longer name.
    expect(a.labelOutgoing).not.toEqual(a.labelIncoming);
    expect(a.hint).not.toEqual(a.hintIncoming);
  });
});

describe('no page owns a private copy', () => {
  it.each(LANGS)('%s: the Finance forms have no account strings of their own', (lang) => {
    const f = finance(lang);
    for (const section of ['expenseForm', 'incomeForm']) {
      for (const key of ['account', 'accountAuto', 'accountHint']) {
        expect(f[section]).not.toHaveProperty(key);
      }
    }
  });
});
