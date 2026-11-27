import React, { useEffect, useState } from 'react';
import BusyForm, { SubmitButton } from '../components/BusyForm';

/**
 * Where the shop is, in time — its own card, its own Save.
 *
 * **What it changes, and why it is not a feature switch.** Three things read a clock in this app:
 * what a timestamp says on screen, which calendar day a row is reported under, and what date a form
 * prefills. Before this setting, the first and third came from *the reader's browser* and the second
 * from UTC — so the same sale showed a different time in Tashkent and in Germany, and the shop's day
 * ended at 05:00 rather than midnight. This is one answer for all three.
 *
 * So it sits apart from the features card on purpose. A feature switch decides whether something can
 * be **started**; this decides what every date in the system *means*, including on rows that already
 * exist. Nothing is recomputed and nothing stored changes — an instant is an instant — but every
 * report redraws, so it deserves its own press rather than riding on a Save that was about nasiya.
 *
 * Prop-driven like its two siblings, for the reason written in `ShopFeaturesForm`: no component here
 * is rendered inside its providers in a test, so a form reaching for `useSettings()` would be a form
 * no test could drive.
 *
 * **The options come from the server.** They are `ShopSettings.timezone`'s own `choices`, served as
 * `timezone_choices`, so this card cannot offer a value the server would refuse — which is what two
 * hand-kept copies of a list eventually do.
 */
const ShopTimeZoneForm = ({
  initialTimeZone = '',
  choices = [],
  loading = false,
  saving = false,
  error = '',
  success = '',
  onSave,
  labels,
}) => {
  const [zone, setZone] = useState(initialTimeZone);

  // The row arrives after the first paint, so the select has to catch up once — and only when the
  // saved value changes, or a re-render would throw away a choice that has not been saved yet.
  useEffect(() => {
    setZone(initialTimeZone);
  }, [initialTimeZone]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (saving) return undefined;
    // Returned so `BusyForm` can hold the button down for the real duration of the request.
    return onSave?.({ timezone: zone });
  };

  if (loading) {
    return <div className="loading-screen">{labels.loading}</div>;
  }

  // An empty row is a legitimate state — it is where a deployment starts — and the server reads it
  // as the default. Rather than show a blank select, the saved value is matched against the list and
  // a value that is not in it is kept as its own option, so an Admin can see what is actually stored
  // instead of a dropdown silently showing them somebody else's zone.
  const known = choices.some((c) => c.value === zone);

  return (
    <BusyForm className="form-card" onSubmit={handleSubmit}>
      <h2 style={{ fontSize: '1.05rem', margin: '0 0 0.25rem' }}>{labels.timeZoneTitle}</h2>
      <p className="form-hint" style={{ marginTop: 0, marginBottom: '1rem' }}>
        {labels.timeZoneIntro}
      </p>

      <div className="form-group">
        <label htmlFor="shop-timezone">{labels.timeZoneLabel}</label>
        <select
          id="shop-timezone"
          value={zone}
          onChange={(e) => setZone(e.target.value)}
        >
          {!known ? <option value={zone}>{zone || labels.timeZoneUnset}</option> : null}
          {choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        <small className="form-hint">{labels.timeZoneHint}</small>
      </div>

      {error ? <div className="error-message">{error}</div> : null}
      {success ? (
        <div className="success-message" style={{ color: '#15803d', marginBottom: 12 }}>
          {success}
        </div>
      ) : null}
      <div className="form-actions">
        <SubmitButton className="btn-primary" disabled={saving}>
          {saving ? labels.saving : labels.save}
        </SubmitButton>
      </div>
    </BusyForm>
  );
};

export default ShopTimeZoneForm;
