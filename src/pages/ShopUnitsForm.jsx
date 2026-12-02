import React, { useEffect, useState } from 'react';
import BusyForm, { SubmitButton } from '../components/BusyForm';
import { UNIT_GRAM, UNIT_KG, UNIT_METER, UNIT_SETTING_FIELD } from '../utils/quantity';

/**
 * Mahsulotlar va o'lchov birliklari — which units a new product may be given. Its own card, its
 * own Save, like its siblings.
 *
 * **Dona is always on** and shown that way: ticked and locked, so nobody wonders whether pieces
 * can be switched off. The other three default off, so a shop that sells only by the piece never
 * sees a unit selector it did not ask for.
 *
 * **Switching a unit off never touches a product already in it.** 125.5 kg of sugar stays on the
 * shelf, sellable, countable and on the books; only *new* products can no longer be given kg. The
 * hint says so out loud, because the obvious fear is the opposite.
 *
 * Prop-driven, like `ShopFeaturesForm`: no form in this repo is rendered inside its providers in a
 * test.
 */
const OPTIONAL = [UNIT_KG, UNIT_GRAM, UNIT_METER];

const ShopUnitsForm = ({
  initial = {},
  loading = false,
  saving = false,
  error = '',
  success = '',
  onSave,
  labels,
}) => {
  const [on, setOn] = useState({});

  // Catch up once the row arrives, and only when a saved value actually changes, so a re-render
  // cannot throw away a click that has not been saved yet.
  const savedKey = OPTIONAL.map((u) => !!initial?.[UNIT_SETTING_FIELD[u]]).join(',');
  useEffect(() => {
    setOn(Object.fromEntries(OPTIONAL.map((u) => [u, !!initial?.[UNIT_SETTING_FIELD[u]]])));
    // `savedKey` is the dependency on purpose: it changes exactly when a saved switch does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (saving) return undefined;
    return onSave?.(Object.fromEntries(OPTIONAL.map((u) => [UNIT_SETTING_FIELD[u], !!on[u]])));
  };

  if (loading) {
    return <div className="loading-screen">{labels.loading}</div>;
  }

  return (
    <BusyForm className="form-card" onSubmit={handleSubmit}>
      <h2 style={{ fontSize: '1.05rem', margin: '0 0 0.25rem' }}>{labels.unitsTitle}</h2>
      <p className="form-hint" style={{ marginTop: 0, marginBottom: '1rem' }}>
        {labels.unitsIntro}
      </p>

      <div className="form-group">
        <label
          htmlFor="unit-piece"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}
        >
          <input id="unit-piece" type="checkbox" checked disabled readOnly />
          <span>{labels.unit_piece}</span>
        </label>
        <small className="form-hint">{labels.pieceAlwaysOn}</small>
      </div>

      {OPTIONAL.map((unit) => (
        <div className="form-group" key={unit}>
          <label
            htmlFor={`unit-${unit}`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}
          >
            <input
              id={`unit-${unit}`}
              type="checkbox"
              checked={!!on[unit]}
              onChange={(e) => setOn((prev) => ({ ...prev, [unit]: e.target.checked }))}
            />
            <span>{labels[`unit_${unit}`]}</span>
          </label>
        </div>
      ))}

      <small className="form-hint" style={{ display: 'block', marginBottom: 12 }}>
        {labels.disableHint}
      </small>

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

export default ShopUnitsForm;
