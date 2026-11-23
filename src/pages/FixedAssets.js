import React, { useState, useEffect, useMemo, useRef } from 'react';
import api from '../utils/api';
import Modal from '../components/Modal';
import apiGetAll from '../utils/fetchAllPages';
import { useAuth } from '../contexts/AuthContext';
import {
  cashBalanceTotalByCurrency,
  formatDisplayAmount,
  formatInsufficientLedgerMessage,
} from '../utils/currencyFormat';
import useAppTranslation from '../hooks/useAppTranslation';
import PageTitle from '../components/PageTitle';
import { formatAppNumber } from '../utils/localeFormat';
import './TablePage.css';
import AmountInput from '../components/AmountInput';
import AccountSelect from '../components/AccountSelect';
import BusyForm, { SubmitButton } from '../components/BusyForm';
import ActionButton from '../components/ActionButton';
import TableDownloadButton from '../components/TableDownloadButton';
import SimpleImportModal from '../components/SimpleImportModal';
import { fixedAssetImportApi } from '../utils/simpleImportApi';

const CATEGORY_VALUES = [
  'vehicle',
  'equipment',
  'computer',
  'machinery',
  'furniture',
  'building',
  'office_equipment',
  'other',
];

const defaultPaymentState = {
  assetId: null,
  action: 'pay',
  payment_uzs: '',
  payment_usd: '',
  // Phase 2: which account the money leaves from, per currency. Blank is "the route the shop
  // has always used" -- cash, then card -- so a form opened and not touched records exactly
  // what it recorded before the picker existed.
  uzs_account: '',
  usd_account: '',
  // Selling: has the buyer paid? The same question and the same field name the till and Egasi
  // kapitali use, so one reader can read all three.
  is_received: true,
  notes: '',
};

const sanitizePaymentAmountInput = (raw) => {
  if (raw === '' || raw == null) return '';
  return String(raw).replace(/[$\s,]/g, '');
};

function formatApiError(data) {
  if (data == null) return null;
  if (typeof data === 'string') return data;
  if (data.error) return String(data.error);
  if (data.detail) return String(data.detail);
  return null;
}

const FixedAssets = () => {
  // The rendered table, so the download button can read exactly what is on the screen —
  // current filters, current sort, current columns. See utils/tableCsv.
  const tableRef = useRef(null);
  const { t, language } = useAppTranslation(['fixedAssets', 'common']);
  const uzsLabel = t('currency.uzs', { ns: 'common' });
  const { hasPermission } = useAuth();
  const [showImport, setShowImport] = useState(false);
  const isAdmin = hasPermission('fixed_assets.create');
  const [assets, setAssets] = useState([]);
  const [balances, setBalances] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [paymentForm, setPaymentForm] = useState(defaultPaymentState);
  const [notification, setNotification] = useState({ show: false, message: '', type: 'success' });
  const [form, setForm] = useState({
    name: '',
    category: 'other',
    purchase_date: new Date().toISOString().slice(0, 10),
    purchase_cost: '',
    currency: 'USD',
    current_value: '',
    depreciation: '',
    notes: '',
  });

  const categoryOptions = useMemo(
    () => CATEGORY_VALUES.map((value) => ({ value, label: t(`categories.${value}`) })),
    [t],
  );

  const showNotification = (message, type = 'success') => {
    setNotification({ show: true, message, type });
    setTimeout(() => setNotification({ show: false, message: '', type: 'success' }), 5000);
  };

  const fetchAssets = async () => {
    setLoading(true);
    try {
      const { data } = await apiGetAll('/fixed-assets/');
      setAssets(data.results || data);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const fetchBalances = async () => {
    try {
      const { data } = await apiGetAll('/cash-balance/');
      setBalances(data.results || data);
    } catch (e) {
      setBalances([]);
    }
  };

  useEffect(() => {
    fetchAssets();
    fetchBalances();
  }, []);

  /**
   * What is available for a leg of this payment.
   *
   * **The account has to be passed in.** Without it this sums cash and card, so a purchase the
   * bank could cover would be refused by the page with the money visible on Pul balansi — and a
   * purchase the bank could *not* cover would be waved through here and refused by the server.
   * That is the same fault slice 7 found in the refund form's own pre-flight; the rule is that a
   * page checking affordability must ask the question the server will ask.
   */
  const getAvailableBalance = (currency, account = '') =>
    cashBalanceTotalByCurrency(balances, currency, account);

  const formatCurrency = (currency) =>
    (currency || 'USD').toUpperCase() === 'UZS' ? uzsLabel : t('currency.usd', { ns: 'common' });

  /**
   * Recording that a credit buyer finally paid.
   *
   * **The account is asked again rather than reused.** What the buyer said at sale time was
   * their intention; what the books need is where the money landed, which is only knowable now.
   * The server reads it the same way and falls back to the account named at sale.
   */
  const [proceedsTarget, setProceedsTarget] = useState(null);
  const [proceedsAccount, setProceedsAccount] = useState('');

  const openProceeds = (asset) => {
    setProceedsTarget(asset);
    setProceedsAccount(asset.sale_proceeds_account || '');
  };

  const confirmProceeds = async (e) => {
    e.preventDefault();
    try {
      await api.post(`/fixed-assets/${proceedsTarget.id}/confirm_sale_receipt/`, {
        ...(proceedsAccount ? { balance_type: proceedsAccount } : {}),
      });
      setProceedsTarget(null);
      fetchAssets();
      fetchBalances();
      showNotification(t('notifications.saved'));
    } catch (err) {
      showNotification(
        err.response?.data?.error || t('notifications.saveFailed'),
        'error',
      );
    }
  };

  const prefillPaymentForAsset = (asset, action) => {
    const cost = parseFloat(asset.purchase_cost) || 0;
    const ccy = (asset.currency || 'USD').toUpperCase();
    const uzs = ccy === 'UZS' && cost > 0 ? String(cost) : '';
    const usd = ccy === 'USD' && cost > 0 ? String(cost) : '';
    setPaymentForm({
      assetId: asset.id,
      action,
      payment_uzs: uzs,
      payment_usd: usd,
      notes: '',
    });
    setShowPaymentForm(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      await api.post('/fixed-assets/', {
        name: form.name,
        category: form.category,
        purchase_date: form.purchase_date,
        purchase_cost: form.purchase_cost || 0,
        currency: form.currency,
        current_value: form.current_value || form.purchase_cost || 0,
        depreciation: form.depreciation || null,
        notes: form.notes,
        // **Adding an asset no longer moves money.** The form records the purchase; paying for
        // it is the separate To'lash step, on the owner's instruction of 2026-11-22.
        //
        // That is the better of the two routes rather than merely the simpler one: this path
        // creates a pending `FinanceRecord` (`create_pending_finance_for_asset`) which To'lash
        // then completes, so the expense row can record **which account paid**. The one-press
        // route had no pending row to fill, so the account reached the ledger and never the
        // expense row. The server still accepts `pay_immediately` for API callers.
      });
      setShowForm(false);
      setForm({
        name: '',
        category: 'other',
        purchase_date: new Date().toISOString().slice(0, 10),
        purchase_cost: '',
        currency: 'USD',
        current_value: '',
        depreciation: '',
        notes: '',
      });
      fetchAssets();
      fetchBalances();
      showNotification(t('notifications.saved'));
    } catch (err) {
      showNotification(formatApiError(err.response?.data) || t('notifications.saveFailed'), 'error');
    }
  };

  const handlePaymentSubmit = async (e) => {
    e.preventDefault();
    const asset = assets.find((a) => a.id === paymentForm.assetId);
    if (!asset) return;

    const uzs = parseFloat(paymentForm.payment_uzs) || 0;
    const usd = parseFloat(paymentForm.payment_usd) || 0;
    // **Both directions name an account; only one of them is spending.** Paying asks which
    // pocket the money leaves, selling asks which it arrives in — the server reads the same two
    // keys either way. What must not be shared is the affordability check below: money arriving
    // needs no funds behind it.
    const spending = paymentForm.action === 'pay';
    const receiving = paymentForm.action === 'sell';
    const uzsAccount = spending || receiving ? paymentForm.uzs_account : '';
    const usdAccount = spending || receiving ? paymentForm.usd_account : '';
    const payload = {
      payment_uzs: uzs,
      payment_usd: usd,
      notes: paymentForm.notes,
      ...(uzsAccount ? { uzs_account: uzsAccount } : {}),
      ...(usdAccount ? { usd_account: usdAccount } : {}),
      ...(receiving && !paymentForm.is_received ? { is_received: false } : {}),
    };

    if (paymentForm.action !== 'receive') {
      if (uzs + usd === 0) {
        showNotification(t('notifications.enterPayment'), 'error');
        return;
      }
    }
    // **⚠️ Only a payment is checked for funds, and this used to check a sale too.** Selling is
    // money arriving, so the shop having less than the price is the normal case — yet the page
    // refused it with "insufficient balance" before the server was asked, which is the same
    // wrong question `sell_fixed_asset` was asking on the other side. Found on 2026-11-22.
    if (spending) {
      const availUzs = getAvailableBalance('UZS', uzsAccount);
      const availUsd = getAvailableBalance('USD', usdAccount);
      if (uzs > 0 && availUzs < uzs) {
        showNotification(formatInsufficientLedgerMessage('UZS', availUzs, uzs), 'error');
        return;
      }
      if (usd > 0 && availUsd < usd) {
        showNotification(formatInsufficientLedgerMessage('USD', availUsd, usd), 'error');
        return;
      }
    }

    let url = '';
    if (paymentForm.action === 'pay') url = `/fixed-assets/${asset.id}/pay_purchase/`;
    else if (paymentForm.action === 'receive') url = `/fixed-assets/${asset.id}/receive_asset/`;
    else if (paymentForm.action === 'sell') url = `/fixed-assets/${asset.id}/sell_asset/`;

    const finish = () => {
      setShowPaymentForm(false);
      setPaymentForm(defaultPaymentState);
      fetchAssets();
      fetchBalances();
      showNotification(t('notifications.updated'));
    };

    try {
      await api.post(url, payload);
      finish();
    } catch (err) {
      const data = err.response?.data;
      // Paying less than the recorded cost is allowed, but only once the user has seen what
      // it does: the asset's cost drops to what was actually handed over.
      if (data?.code === 'fixed_asset_underpayment') {
        const confirmed = window.confirm(
          t('confirmUnderpayment', {
            cost: formatAppNumber(data.cost),
            paid: formatAppNumber(data.paid),
            shortfall: formatAppNumber(data.shortfall),
            currency: formatCurrency(data.currency),
          })
        );
        if (!confirmed) return;
        try {
          await api.post(url, { ...payload, confirm_underpayment: true });
          finish();
        } catch (retryErr) {
          showNotification(
            formatApiError(retryErr.response?.data) || t('notifications.actionFailed'),
            'error'
          );
        }
        return;
      }
      showNotification(formatApiError(data) || t('notifications.actionFailed'), 'error');
    }
  };

  const handleReceive = async (asset) => {
    try {
      await api.post(`/fixed-assets/${asset.id}/receive_asset/`, {});
      fetchAssets();
      showNotification(t('notifications.received'));
    } catch (err) {
      showNotification(formatApiError(err.response?.data) || t('notifications.receiveFailed'), 'error');
    }
  };

  const handleWriteOff = async (asset) => {
    const notes = window.prompt(t('promptWriteOffNotes'), '') ?? '';
    if (!window.confirm(t('confirmWriteOff', { name: asset.name }))) return;
    try {
      await api.post(`/fixed-assets/${asset.id}/write_off/`, { notes });
      fetchAssets();
      fetchBalances();
      showNotification(t('notifications.writtenOff'));
    } catch (err) {
      showNotification(formatApiError(err.response?.data) || t('notifications.writeOffFailed'), 'error');
    }
  };

  const handleDelete = async (asset) => {
    if (!window.confirm(t('confirmDelete', { name: asset.name }))) return;
    try {
      await api.delete(`/fixed-assets/${asset.id}/`);
      fetchAssets();
      showNotification(t('notifications.removed'));
    } catch (err) {
      showNotification(formatApiError(err.response?.data) || t('notifications.deleteFailed'), 'error');
    }
  };

  // Used by Cancel and by the dialog's own X and Esc, so all three leave the same clean slate.
  const closePaymentForm = () => {
    setShowPaymentForm(false);
    setPaymentForm(defaultPaymentState);
  };

  const paymentAsset = assets.find((a) => a.id === paymentForm.assetId) || null;

  const paymentTitle = () => {
    const a = assets.find((x) => x.id === paymentForm.assetId);
    if (!a) return t('payment.title');
    if (paymentForm.action === 'pay') return t('payment.payTitle', { id: a.id, name: a.name });
    if (paymentForm.action === 'receive') return t('payment.receiveTitle', { id: a.id, name: a.name });
    if (paymentForm.action === 'sell') return t('payment.sellTitle', { name: a.name });
    return t('payment.title');
  };

  if (loading) return <div className="page-container">{t('actions.loading', { ns: 'common' })}</div>;

  return (
    <div className="page-container">
      <div className="page-header">
        <PageTitle ns="fixedAssets" />
        {isAdmin && (
          <button type="button" className="btn-primary" onClick={() => setShowForm(true)}>
            {t('addAsset')}
          </button>
        )}
      </div>

      {notification.show && (
        <div className={`notification ${notification.type}`} style={{ marginBottom: 12 }}>
          {notification.message}
        </div>
      )}

      <p style={{ color: '#666', marginBottom: 16, fontSize: '0.9em', maxWidth: 820 }}>
        {t('intro')}
      </p>

      <Modal
        open={showForm && isAdmin}
        onClose={() => setShowForm(false)}
        title={t('form.newTitle')}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
      >
          <BusyForm onSubmit={handleSubmit}>
            <div className="form-grid">
              <div className="form-group">
                <label>{t('form.assetName')}</label>
                <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div className="form-group">
                <label>{t('form.category')}</label>
                <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                  {categoryOptions.map(({ value, label }) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label>{t('form.purchaseDate')}</label>
                {/* An asset bought "in the future" is invisible to the balance sheet until
                    that day arrives, while the money for it leaves now — so the picker will
                    not offer a later date. The server refuses one too; this is so nobody has
                    to be refused to find out. */}
                <input
                  type="date"
                  required
                  max={new Date().toISOString().slice(0, 10)}
                  value={form.purchase_date}
                  onChange={(e) => setForm({ ...form, purchase_date: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>{t('form.currency')}</label>
                <select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                  <option value="USD">{t('currency.usd', { ns: 'common' })}</option>
                  <option value="UZS">{uzsLabel}</option>
                </select>
              </div>
              <div className="form-group">
                <label>{t('form.purchaseCost')}</label>
                <AmountInput
                  required
                  currency={form.currency}
                  value={form.purchase_cost}
                  onChange={(e) => setForm({ ...form, purchase_cost: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>{t('form.currentValue')}</label>
                <AmountInput
                  currency={form.currency}
                  value={form.current_value}
                  onChange={(e) => setForm({ ...form, current_value: e.target.value })}
                />
                {/* **A typed 0 is not an empty box.** Blank here copies the price; `0` is a
                    real answer and is kept, which is how an asset came to be paid for and
                    carried at nothing. Said on screen because neither the form nor the server
                    can tell a deliberate zero from a mistaken one. */}
                <small className="form-hint">
                  {(parseFloat(form.current_value) === 0 && form.current_value !== ''
                    && (parseFloat(form.purchase_cost) || 0) > 0)
                    ? t('form.currentValueZero')
                    : t('form.currentValueHint')}
                </small>
              </div>
              <div className="form-group">
                <label>{t('form.depreciation')}</label>
                <AmountInput
                  currency={form.currency}
                  value={form.depreciation}
                  onChange={(e) => setForm({ ...form, depreciation: e.target.value })}
                />
              </div>
              <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                <label>{t('form.notes')}</label>
                <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </div>
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('form.createPurchaseOrder')}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={() => setShowForm(false)}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      <Modal
        open={showPaymentForm}
        onClose={closePaymentForm}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
        title={paymentTitle()}
      >
          <BusyForm onSubmit={handlePaymentSubmit}>
            {/* What this dialog is about to do, in words.
             *
             * "Qabul qilish" hides the amount boxes and the notes field, so without this the whole
             * dialog was a title, a gap, and two buttons — a confirmation that never said what it
             * was confirming. Paying showed two empty boxes and no mention of what was owed or what
             * the till held, while refusing the submission afterwards if either was wrong. */}
            {paymentAsset ? (
              <div className="form-card" style={{ marginBottom: 12, padding: 12 }}>
                {paymentForm.action === 'receive' ? (
                  <p style={{ margin: 0, fontSize: '0.92em', color: '#2c3e50' }}>
                    {t('payment.receiveExplain', { name: paymentAsset.name })}
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4,
                                fontSize: '0.92em' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
                      <span style={{ color: '#718096' }}>{t('payment.owed')}</span>
                      <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {formatDisplayAmount(
                          paymentAsset.payable_amount ?? paymentAsset.purchase_cost,
                          paymentAsset.currency,
                        )}
                      </strong>
                    </div>
                    {/* The till, because the form refuses an amount it cannot cover and the
                        operator should see that before typing, not after. */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16,
                                  color: '#718096' }}>
                      <span>{t('payment.availableNow')}</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {formatDisplayAmount(getAvailableBalance('USD'), 'USD')}
                        {' · '}
                        {formatDisplayAmount(getAvailableBalance('UZS'), 'UZS')}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
            {paymentForm.action !== 'receive' && (
              <div className="form-grid">
                <div className="form-group">
                  <label>{t('payment.uzsPayment')}</label>
                  <AmountInput wholeOnly currency="UZS"
                    value={paymentForm.payment_uzs}
                    onChange={(e) =>
                      setPaymentForm({
                        ...paymentForm,
                        payment_uzs: sanitizePaymentAmountInput(e.target.value),
                      })
                    }
                  />
                </div>
                {/* Shown once an amount is typed. **Both directions ask**: paying asks which
                    pocket the money leaves, selling which it arrives in, and `incoming` is what
                    changes the wording between the two. Receiving an asset moves no money, so it
                    asks nothing. One picker per currency, because an account is
                    currency-specific. `AccountSelect` draws its own `form-group`, so it is a
                    sibling in the grid, not a child of the amount's. */}
                {paymentForm.action !== 'receive'
                  && (parseFloat(paymentForm.payment_uzs) || 0) > 0 && (
                  <AccountSelect
                    id="pay-asset-uzs-account"
                    currency="UZS"
                    value={paymentForm.uzs_account}
                    onChange={(v) => setPaymentForm({ ...paymentForm, uzs_account: v })}
                    incoming={paymentForm.action === 'sell'}
                  />
                )}
                <div className="form-group">
                  <label>{t('payment.usdPayment')}</label>
                  <AmountInput currency="USD"
                    value={paymentForm.payment_usd}
                    onChange={(e) =>
                      setPaymentForm({
                        ...paymentForm,
                        payment_usd: sanitizePaymentAmountInput(e.target.value),
                      })
                    }
                  />
                </div>
                {paymentForm.action !== 'receive'
                  && (parseFloat(paymentForm.payment_usd) || 0) > 0 && (
                  <AccountSelect
                    id="pay-asset-usd-account"
                    currency="USD"
                    value={paymentForm.usd_account}
                    onChange={(v) => setPaymentForm({ ...paymentForm, usd_account: v })}
                    incoming={paymentForm.action === 'sell'}
                  />
                )}
              </div>
            )}
            {paymentForm.action === 'sell' && (
              <div className="form-group" style={{ marginTop: 8 }}>
                <label>{t('payment.arrivalLabel')}</label>
                {/*
                  Equipment sold between businesses is normally paid for later, and before this
                  the only way to record that was to type it as cash — money in the till that
                  nobody had handed over.
                */}
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="asset-sale-arrival"
                    checked={paymentForm.is_received}
                    onChange={() => setPaymentForm({ ...paymentForm, is_received: true })}
                  />
                  <span>{t('payment.arrivalReceived')}</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="asset-sale-arrival"
                    checked={!paymentForm.is_received}
                    onChange={() => setPaymentForm({ ...paymentForm, is_received: false })}
                  />
                  <span>{t('payment.arrivalExpected')}</span>
                </label>
                <small className="form-hint">
                  {paymentForm.is_received
                    ? t('payment.arrivalReceivedHint')
                    : t('payment.arrivalExpectedHint')}
                </small>
              </div>
            )}
            {paymentForm.action === 'sell' && (
              <div className="form-group" style={{ marginTop: 8 }}>
                <label>{t('form.notes')}</label>
                <input
                  value={paymentForm.notes}
                  onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })}
                />
              </div>
            )}
            {/* `btn-secondary` had no style outside a phone media query, so Cancel rendered as a
                bare browser button beside a styled Confirm. `btn-dialog` gives the pair one box. */}
            <div className="form-actions" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
              <button type="button" className="btn-edit btn-dialog" onClick={closePaymentForm}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
              <SubmitButton className="btn-primary btn-dialog">
                {paymentForm.action === 'receive'
                  ? t('payment.confirmReceive')
                  : t('payment.confirm')}
              </SubmitButton>
            </div>
          </BusyForm>
      </Modal>

      <SimpleImportModal
        open={showImport && isAdmin}
        onClose={() => setShowImport(false)}
        api={api}
        t={t}
        lang={language}
        importApi={fixedAssetImportApi}
        templateName="asosiy_vositalar_shablon.xlsx"
        columns={[
          { key: 'name', label: t('importExcel.colName') },
          { key: 'purchase_date', label: t('importExcel.colDate'),
            from: (r) => r.purchase_date },
          { key: 'purchase_cost', label: t('importExcel.colCost'), align: 'right',
            from: (r) => (r.cost ? `${r.cost} ${r.currency || ''}`.trim() : '') },
        ]}
        chips={[{
          key: 'owed',
          // What the shop will owe once these are in — not what leaves the till, which is nothing.
          label: (sum) => (sum.owed ? t('importExcel.countOwed', sum.owed) : ''),
        }]}
        onImported={() => { fetchAssets(); fetchBalances(); }}
      />

      <div className="table-card">
        <div className="table-card__toolbar">
          <TableDownloadButton
            tableRef={tableRef}
            filename="asosiy-vositalar"
            rowCount={assets.length}
          />
          {isAdmin ? (
            <ActionButton
              type="button"
              className="btn-edit table-download-btn"
              onClick={() => setShowImport(true)}
              title={t('importExcel.buttonHint')}
            >
              {t('importExcel.button')}
            </ActionButton>
          ) : null}
        </div>
        <table className="data-table" ref={tableRef}>
          <thead>
            <tr>
              <th>{t('table.name')}</th>
              <th>{t('table.category')}</th>
              <th>{t('table.purchaseDate')}</th>
              <th>{t('table.cost')}</th>
              <th>{t('table.bookValue')}</th>
              <th>{t('table.purchase')}</th>
              <th>{t('table.status')}</th>
              {isAdmin && <th>{t('table.actions')}</th>}
            </tr>
          </thead>
          <tbody>
            {assets.length === 0 ? (
              <tr>
                <td colSpan={isAdmin ? 8 : 7} style={{ textAlign: 'center' }}>
                  {t('table.noRows')}
                </td>
              </tr>
            ) : (
              assets.map((a) => {
                const cost = parseFloat(a.purchase_cost) || 0;
                const showPay =
                  !a.is_paid &&
                  cost > 0 &&
                  (a.purchase_status === 'ordered' || a.purchase_status === 'received');
                const showReceive =
                  a.status === 'active' &&
                  a.purchase_status !== 'received' &&
                  (a.purchase_status === 'order_paid' || a.purchase_status === 'ordered');
                const onBooks = a.purchase_status === 'received' && a.status === 'active';
                const canDelete = a.purchase_status === 'ordered' && !a.is_paid;

                return (
                  <tr key={a.id}>
                    <td>{a.name}</td>
                    <td>{t(`categories.${a.category}`, { defaultValue: a.category })}</td>
                    <td>{a.purchase_date}</td>
                    <td>
                      {formatAppNumber(cost)} {formatCurrency(a.currency)}
                      {a.payable_status === 'pending' && a.purchase_status === 'received' && (
                        <div style={{ fontSize: '0.8em', color: '#c62828' }}>{t('table.payableOnCredit')}</div>
                      )}
                    </td>
                    <td>
                      {a.book_value_display} {formatCurrency(a.currency)}
                    </td>
                    <td>
                      <span className={`status-badge ${a.purchase_status}`}>
                        {t(`purchaseStatus.${a.purchase_status}`, { defaultValue: a.purchase_status })}
                      </span>
                      {a.is_paid && a.purchase_status !== 'received' && (
                        <span style={{ marginLeft: 6, fontSize: '0.8em', color: '#2e7d32' }}>{t('table.paid')}</span>
                      )}
                    </td>
                    <td>
                      <span className={`status-badge ${a.status}`}>
                        {t(`assetStatus.${a.status}`, { defaultValue: a.status })}
                      </span>
                      {a.sale_price != null && a.status === 'sold' && (
                        <div style={{ fontSize: '0.8em' }}>
                          {t('table.sold', {
                            amount: formatAppNumber(a.sale_price),
                            currency: formatCurrency(a.sale_currency || a.currency),
                          })}
                          {/*
                            Shown only when the money is still out. A sale paid at the time says
                            nothing extra, because "paid" is what every sale before this feature
                            meant and the row would otherwise grow a line that tells nobody
                            anything.
                          */}
                          {a.sale_proceeds_received === false && (
                            <div style={{ marginTop: 4 }}>
                              <span className="status-badge status-pending">
                                {t('table.proceedsWaiting')}
                              </span>
                              {isAdmin && (
                                <button
                                  type="button"
                                  className="btn-edit"
                                  style={{ marginLeft: 6 }}
                                  onClick={() => openProceeds(a)}
                                >
                                  {t('table.proceedsConfirm')}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    {isAdmin && (
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {showPay && (
                          <button
                            type="button"
                            className="btn-status"
                            style={{ marginRight: 4 }}
                            onClick={() => prefillPaymentForAsset(a, 'pay')}
                          >
                            {t('actions.pay')}
                          </button>
                        )}
                        {showReceive && (
                          <ActionButton
                            type="button"
                            className="btn-status"
                            style={{ marginRight: 4 }}
                            onClick={() => handleReceive(a)}
                          >
                            {t('actions.receive')}
                          </ActionButton>
                        )}
                        {onBooks && (
                          <>
                            <button
                              type="button"
                              className="btn-status"
                              style={{ marginRight: 4, backgroundColor: '#4caf50', color: '#fff' }}
                              onClick={() => prefillPaymentForAsset(a, 'sell')}
                            >
                              {t('actions.sell')}
                            </button>
                            <ActionButton
                              type="button"
                              className="btn-status"
                              style={{ marginRight: 4 }}
                              onClick={() => handleWriteOff(a)}
                            >
                              {t('actions.writeOff')}
                            </ActionButton>
                          </>
                        )}
                        {canDelete && (
                          <ActionButton
                            type="button"
                            className="btn-status"
                            onClick={() => handleDelete(a)}
                          >
                            {t('actions.remove')}
                          </ActionButton>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/*
        Recording the proceeds of a credit sale. Its own modal, because the one question it asks
        decides which bucket is credited, and a dropdown inside a table row is the sort of thing
        people change by accident while scrolling.
      */}
      <Modal
        open={!!proceedsTarget}
        onClose={() => setProceedsTarget(null)}
        title={t('proceeds.title')}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
      >
        {proceedsTarget && (
          <BusyForm onSubmit={confirmProceeds}>
            <p style={{ margin: '0 0 12px' }}>
              {t('proceeds.body', {
                name: proceedsTarget.name,
                amount: formatAppNumber(proceedsTarget.sale_price),
                currency: formatCurrency(
                  proceedsTarget.sale_currency || proceedsTarget.currency,
                ),
              })}
            </p>
            <AccountSelect
              id="asset-proceeds-account"
              currency={(proceedsTarget.sale_currency || proceedsTarget.currency || 'USD')
                .toUpperCase()}
              value={proceedsAccount}
              onChange={setProceedsAccount}
              incoming
            />
            <div className="form-actions" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn-edit btn-dialog"
                onClick={() => setProceedsTarget(null)}
              >
                {t('actions.cancel', { ns: 'common' })}
              </button>
              <SubmitButton className="btn-primary btn-dialog">
                {t('proceeds.confirm')}
              </SubmitButton>
            </div>
          </BusyForm>
        )}
      </Modal>
    </div>
  );
};

export default FixedAssets;
