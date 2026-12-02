/**
 * No quantity box may silently insist on whole numbers (UAT 2026-12-02, P1 #1).
 *
 * The Sotuvlar "Sotuv" form had `<input type="number" min="1">` with no `step`: the browser's own
 * validation then allows only whole steps and refused 1.5 m with "the two nearest valid values are
 * 1 and 2" -- before any of our code ran. The Kassa, order and stock forms had been given a step
 * for the line's unit; this one was missed. Rather than trust every future form to remember, this
 * reads the source:
 *
 * a `type="number"` box whose value is a quantity must either set `step=` (from the unit) or be
 * whole by design -- packaging, which parses with `parseInt`.
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const QUANTITY_VALUE = /value=\{[^}]*\b(quantity|qty|received|ordered_quantity|weighed)\b/;

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'locales' ? [] : sourceFiles(full);
    return /\.(js|jsx)$/.test(entry.name) && !/\.test\.js$/.test(entry.name) ? [full] : [];
  });
}

function inputBlocks(text) {
  const blocks = [];
  let at = text.indexOf('<input');
  while (at !== -1) {
    const end = text.indexOf('/>', at);
    blocks.push({ body: text.slice(at, end + 2), line: text.slice(0, at).split('\n').length });
    at = text.indexOf('<input', end);
  }
  return blocks;
}

it('every numeric quantity box has a unit step, or is whole on purpose', () => {
  const offenders = [];
  for (const file of sourceFiles(SRC)) {
    if (/Packages\.js$/.test(file)) continue; // packaging stays whole (owner, 2026-12-01)
    const text = fs.readFileSync(file, 'utf8');
    for (const { body, line } of inputBlocks(text)) {
      if (!/type="number"/.test(body) || !QUANTITY_VALUE.test(body)) continue;
      if (/\bstep=/.test(body) || /parseInt\(/.test(body)) continue;
      offenders.push(`${path.relative(SRC, file)}:${line}`);
    }
  }
  expect(offenders).toEqual([]);
});
