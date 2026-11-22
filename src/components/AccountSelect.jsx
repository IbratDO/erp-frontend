import React from 'react';
import useAppTranslation from '../hooks/useAppTranslation';
import { accountsForCurrency } from '../utils/moneyAccounts';

/**
 * "Out of which account?" — one picker, used by every form that pays money out.
 *
 * Exists so the markup is written once. There are four of these on the Orders page alone (the
 * order payment and the freight bill, each with a som and a dollar leg), and a picker copied four
 * times is a picker that will come to disagree with itself about the blank option or the label
 * namespace.
 *
 * **Blank is the first option and the default**, and it is a real choice rather than an empty
 * one: "the route the shop has always used" — cash, then card. Keeping it first and preselected is
 * what makes this component safe to drop into an existing form, because a user who ignores it
 * records exactly what they recorded before Phase 2 existed.
 *
 * **The label and the hint are direction-aware and come for free.** `incoming` chooses between
 * "which account did it leave" and "which account did it arrive in"; pass `label` or `hint` to
 * override, or `hint={null}` to suppress the hint. A form that genuinely moves money both ways
 * passes its own `label` — `account.label` is the direction-neutral fallback kept for it.
 *
 * **Renders nothing when the currency has no accounts.** `accountsForCurrency('EUR')` is empty, so
 * a form asking about a currency the shop does not hold shows no picker instead of an empty
 * select that looks broken.
 */
const AccountSelect = ({
  currency,
  value,
  onChange,
  label,
  hint,
  id,
  disabled = false,
  // Money arriving, not leaving. It changes only the wording of the blank option: the default
  // route for an incoming payment is the currency's cash bucket, with no card step to fall
  // through to, so "cash, then card" would describe something that cannot happen.
  incoming = false,
}) => {
  const { t } = useAppTranslation(['common', 'moneyBalance']);
  const options = accountsForCurrency(currency);
  if (!options.length) return null;

  // **Direction-aware by default, so one field is not asked three different ways.** The owner's
  // call of 2026-11-22: the label says which way the money is going, because "Hisob" alone
  // leaves the reader to work it out from the form around it — and on a page with both an
  // expense and an income form, that is the same word above two opposite questions.
  //
  // The hint is shown by default too. Before this, `hint` was optional and **no call site passed
  // one**, so the only picker in the app that explained itself was the Finance page's hand-rolled
  // copy. Passing `hint={null}` suppresses it where a form already says it in prose.
  const resolvedLabel = label
    || t(incoming ? 'account.labelIncoming' : 'account.labelOutgoing', { ns: 'common' });
  const resolvedHint = hint === undefined
    ? t(incoming ? 'account.hintIncoming' : 'account.hint', { ns: 'common' })
    : hint;

  return (
    <div className="form-group">
      <label htmlFor={id}>{resolvedLabel}</label>
      <select
        id={id}
        value={value || ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">
          {t(incoming ? 'account.autoIncoming' : 'account.auto', { ns: 'common' })}
        </option>
        {options.map((b) => (
          <option key={b.value} value={b.value}>
            {t(b.labelKey, { ns: 'moneyBalance' })}
          </option>
        ))}
      </select>
      {resolvedHint ? <small className="form-hint">{resolvedHint}</small> : null}
    </div>
  );
};

export default AccountSelect;
