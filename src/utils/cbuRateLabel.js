import { formatPlainAmount } from './currencyFormat';
import { formatAppDate } from './localeFormat';

/**
 * "1 USD = 11 990,54 UZS (MB kursi, 25.11.2026)", in the reader's language.
 *
 * ⚠️ **The server sends this sentence ready-made, in English, and seven screens printed it as it
 * came.** `exchange_rate_utils.exchange_rate_display` builds
 * `f'1 USD = {rate:,.2f} UZS (CBU rate as of {date})'` and hands it over as `label`, so an Uzbek
 * till showed an English clause above the money boxes and no translation could ever reach it.
 * Reported by the owner on 2026-11-25 from the group completion form.
 *
 * **The pieces were always there**: the same payload carries `rate` and `rate_date` beside the
 * label. So this builds the sentence here, where the language is known, from those two fields --
 * the label is left untouched on the wire for any caller that still wants it, and no backend
 * change is needed.
 *
 * It formats both halves the way the rest of the app does: `formatPlainAmount` for the rate, so
 * the thousands separator matches every other figure on the same screen, and `formatAppDate` for
 * the date, so it matches every other date.
 *
 * Returns `''` when there is no rate, which every call site already treats as "print nothing" --
 * the rate line is an aside, and a half-built one saying "1 USD = — UZS" would be worse than its
 * absence.
 */
export default function cbuRateLabel(exchangeRate, t) {
  const rate = Number(exchangeRate?.rate);
  if (!Number.isFinite(rate) || rate <= 0) return '';
  const date = formatAppDate(exchangeRate?.rate_date);
  const rateText = formatPlainAmount(rate, 2);
  // Without a date it is still worth printing the rate: the figure is what the boxes are
  // converted at, and the date only says how fresh it is.
  return date
    ? t('exchangeRate.cbuLabel', { ns: 'common', rate: rateText, date })
    : t('exchangeRate.cbuLabelNoDate', { ns: 'common', rate: rateText });
}
