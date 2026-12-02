import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  addQuantities,
  allowsDecimal,
  formatByUnit,
  formatQuantity,
  parseQuantity,
  quantityStep,
  subtractQuantities,
  sumByUnit,
  UNIT_PIECE,
} from '../utils/quantity';

import api from '../utils/api';
import cbuRateLabel from '../utils/cbuRateLabel';
import Modal from '../components/Modal';
import useBarcodeScanner from '../hooks/useBarcodeScanner';
import { beepError, beepOk, primeScanBeep } from '../utils/scanBeep';
import { resolveReceiptScan } from '../utils/receiptReturn';
import apiGetAll from '../utils/fetchAllPages';
import { getCachedProducts } from '../utils/catalogCache';
import { cashBalanceTotalByCurrency, formatDisplayAmount, formatInsufficientLedgerMessage } from '../utils/currencyFormat';
import SortableTh from '../components/SortableTh';
import CustomerSearchableSelect from '../components/CustomerSearchableSelect';
import ProductCatalogFilterFields from '../components/ProductCatalogFilterFields';
import FormSearchableSelect from '../components/FormSearchableSelect';
import { matchesProductCatalogFilters, getCascadedFilterOptions, getCascadedDateOptions } from '../utils/productFilterUtils';
import { useClientTableSort, compareForSort } from '../utils/tableSort';
import { usePermissions } from '../hooks/usePermissions';
import {
  computeReturnRefundDue,
  computeReturnRefundDueLegs,
  computeReturnRefundMeta,
  buildReturnRefundRequest,
  refundGapIsSignificant,
  refundSettlementGap,
  buildReturnCrossCurrencyConfirmMessage,
  buildReturnCombinedRefundConfirmMessage,
} from '../utils/returnRefundHelpers';
import useAppTranslation from '../hooks/useAppTranslation';
import PageTitle from '../components/PageTitle';
import { formatAppDateTime } from '../utils/localeFormat';
import i18n from '../i18n';
import './TablePage.css';
import {
  categoryTypeLabel as sharedCategoryTypeLabel,
  productCategoryTypeValues,
  useProductCategoryTypes,
} from '../utils/productCategoryTypes';
import AmountInput from '../components/AmountInput';
import AccountSelect from '../components/AccountSelect';
import FilterPanel from '../components/FilterPanel';
import BusyForm, { SubmitButton } from '../components/BusyForm';
import TableDownloadButton from '../components/TableDownloadButton';
import { appZoneMonthOf, appZoneYearOf } from '../utils/appTimeZone';


/** A row's unit for `formatQuantity`: named for kg, g and m; none for pieces, which print bare. */
const unitLabelFor = (row) => {
  const unit = row?.product_detail?.unit;
  return allowsDecimal(unit) ? unit : undefined;
};

function returnProductPickerLabel(p, tr) {
  if (!p) return '';
  return tr('productPicker', { brand: p.brand, model: p.model, size: p.size, color: p.color });
}

function formatSoldPriceForApi(amount, currency) {
  const ccy = String(currency || 'USD').toUpperCase();
  const n = parseFloat(amount);
  if (!Number.isFinite(n) || n < 0) return null;
  return ccy === 'UZS' ? String(Math.round(n)) : n.toFixed(2);
}

/**
 * What the customer actually handed over for `quantity` units, per currency.
 *
 * Served by the API as `paid_legs` rather than worked out here: "what came in" has to net off the
 * change given back and count the order advance and the reserved deposit, and restating those
 * three rules in the browser is how the page and the balance sheet drift apart.
 *
 * This is the money that arrived, not the list price. The two differ whenever part of the price
 * was written off — a discount, or an accepted currency difference — and refunding the price
 * there hands back money the shop never received.
 */
function salePaidLegs(sale, quantity) {
  const legs = sale?.paid_legs;
  if (!legs) return { uzs: 0, usd: 0 };
  let uzs = Number(legs.uzs) || 0;
  let usd = Number(legs.usd) || 0;
  // `Number`: 0.3 of a 2.5 kg sale refunds 0.12 of it. `parseInt` read both as whole numbers,
  // so 0.3 kg came back as nothing at all.
  const soldQty = Number(sale?.quantity) || 0;
  const qty = Number(quantity) || 0;
  if (soldQty > 0 && qty > 0 && qty < soldQty) {
    uzs = (uzs * qty) / soldQty;
    usd = (usd * qty) / soldQty;
  }
  return { uzs: uzs > 0 ? Math.round(uzs) : 0, usd: usd > 0 ? parseFloat(usd.toFixed(2)) : 0 };
}

function formatLegsDisplay(uzs, usd) {
  const parts = [];
  if (Number(uzs) > 0) parts.push(formatDisplayAmount(Number(uzs), 'UZS'));
  if (Number(usd) > 0) parts.push(formatDisplayAmount(Number(usd), 'USD'));
  return parts.length ? parts.join(' + ') : '—';
}

function extractReturnApiError(data) {
  if (!data || typeof data !== 'object') return null;
  if (typeof data.detail === 'string' && data.detail.trim()) return data.detail;
  if (typeof data.error === 'string' && data.error.trim()) return data.error;
  for (const key of [
    'sold_price_uzs', 'sold_price_usd', 'sold_price', 'sold_price_currency',
    'sale', 'quantity', 'product', 'notes',
  ]) {
    const val = data[key];
    if (Array.isArray(val) && val[0]) return String(val[0]);
    if (typeof val === 'string' && val.trim()) return val;
  }
  return null;
}

function computeFormReturnDue(sale, quantity) {
  if (!sale) return { uzs: 0, usd: 0 };
  return salePaidLegs(sale, quantity);
}

function formatRefundAmounts(uzs, usd) {
  const parts = [];
  if (uzs > 0) parts.push(formatDisplayAmount(uzs, 'UZS'));
  if (usd > 0) parts.push(formatDisplayAmount(usd, 'USD'));
  return parts.length ? parts.join(' + ') : '—';
}

/** @returns {false} if user cancels */
function confirmReturnRefund(returnItem, uzsEntered, usdEntered, meta) {
  const tr = (key, opts) => i18n.t(key, { ns: 'returns', ...opts });
  const uzs = Number(uzsEntered) || 0;
  const usd = Number(usdEntered) || 0;
  const due = meta
    ? { amount: meta.due, currency: meta.sc, unitPrice: computeReturnRefundDue(returnItem).unitPrice }
    : computeReturnRefundDue(returnItem);
  const productLabel = returnItem?.product_detail
    ? tr('confirm.productLine', {
        label: `${returnItem.product_detail.brand} ${returnItem.product_detail.model}`,
      })
    : tr('confirm.productFallback', { id: returnItem?.product ?? '?' });
  const customerLine = returnItem?.customer_detail?.name
    ? `\n${tr('confirm.customerLine', { name: returnItem.customer_detail.name })}`
    : '';
  // Both legs when the sale was settled in both, so the dialog names the real debt rather than
  // a dash (there is no single-currency figure for it) or one leg standing in for two.
  const dueLegs = computeReturnRefundDueLegs(returnItem);
  const dueLine =
    dueLegs.uzs > 0 && dueLegs.usd > 0
      ? formatLegsDisplay(dueLegs.uzs, dueLegs.usd)
      : due.amount != null
        ? formatDisplayAmount(due.amount, due.currency)
        : '—';
  const unitDetail = Number.isFinite(due.unitPrice)
    ? tr('confirm.unitDetail', {
        unit: formatDisplayAmount(due.unitPrice, due.currency),
        qty: returnItem?.quantity ?? 0,
      })
    : '';

  const msg = [
    tr('confirm.markRefundedTitle', { id: returnItem?.id ?? '?' }),
    '',
    productLabel,
    tr('confirm.qtyLine', { qty: returnItem?.quantity ?? '—' }) + customerLine,
    '',
    tr('confirm.soldPriceLine', { amount: dueLine, unitDetail }),
    tr('confirm.refundingLine', { amounts: formatRefundAmounts(uzs, usd) }),
    '',
    tr('confirm.proceed'),
  ].join('\n');

  return window.confirm(msg);
}

/** Pending refunds first; refunded rows sink to the bottom. */
function compareNotRefundedFirst(a, b) {
  const aDone = a.refund_status === 'refunded' ? 1 : 0;
  const bDone = b.refund_status === 'refunded' ? 1 : 0;
  return aDone - bDone;
}

const RETURNS_SORT_ACCESSORS = {
  id: (r) => Number(r.id) || 0,
  category_type: (r) => String(r.product_detail?.category_type ?? '').toLowerCase(),
  category: (r) => String(r.product_detail?.category ?? '').toLowerCase(),
  product: (r) =>
    r.product_detail
      ? `${r.product_detail.brand} ${r.product_detail.model}`.toLowerCase()
      : String(r.product ?? ''),
  brand: (r) => String(r.product_detail?.brand ?? '').toLowerCase(),
  model: (r) => String(r.product_detail?.model ?? '').toLowerCase(),
  size: (r) => String(r.product_detail?.size ?? '').toLowerCase(),
  color: (r) => String(r.product_detail?.color ?? '').toLowerCase(),
  sale: (r) => Number(r.sale) || 0,
  customer: (r) => String(r.customer_detail?.name ?? '').toLowerCase(),
  phone: (r) => String(r.customer_detail?.telephone ?? '').toLowerCase(),
  quantity: (r) => Number(r.quantity) || 0,
  reason: (r) => String(r.reason ?? '').toLowerCase(),
  refund_uzs: (r) =>
    (parseFloat(r.refund_uzs_cash) || 0) + (parseFloat(r.refund_uzs_card) || 0),
  refund_usd: (r) =>
    (parseFloat(r.refund_usd_cash) || 0) + (parseFloat(r.refund_usd_card) || 0),
  refund_status: (r) => String(r.refund_status ?? '').toLowerCase(),
  notes: (r) => String(r.notes ?? '').toLowerCase(),
  processed_by: (r) => String(r.processed_by_detail?.username ?? '').toLowerCase(),
  return_date: (r) => new Date(r.return_date).getTime() || 0,
};

const Returns = () => {
  // The rendered table, so the download button can read exactly what is on the screen —
  // current filters, current sort, current columns. See utils/tableCsv.
  const tableRef = useRef(null);
  const { t, monthOptions } = useAppTranslation(['returns', 'common', 'status', 'products']);
  const categoryTypeLabel = (value) => sharedCategoryTypeLabel(value, t);
  const { hasPermission } = usePermissions();
  const canMarkRefunded = hasPermission('returns.mark_refunded');
  const canCreateReturn = hasPermission('returns.create');
  const knownCategoryTypes = useProductCategoryTypes();
  const [returns, setReturns] = useState([]);
  const returnCategoryTypes = productCategoryTypeValues(
    returns, (r) => r?.product_detail?.category_type, knownCategoryTypes,
  );
  const [filteredReturns, setFilteredReturns] = useState([]);
  const [products, setProducts] = useState([]);
  const [sales, setSales] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [notification, setNotification] = useState({ message: '', type: '', visible: false });

  const showNotification = (message, type = 'success') => {
    setNotification({ message, type, visible: true });
    setTimeout(() => setNotification({ message: '', type: '', visible: false }), 4000);
  };
  const [showForm, setShowForm] = useState(false);
  const [formCategory, setFormCategory] = useState('');
  const [filters, setFilters] = useState({
    category_type: '',
    category: [],
    brand: [],
    model: [],
    sizes: [],
    color: [],
    reason: '',
    year: '',
    month: '',
  });
  const [formData, setFormData] = useState({
    product: '',
    sale: '',
    customer: '',
    quantity: '',
    sold_price_uzs: '',
    sold_price_usd: '',
    reason: 'customer_request',
    notes: '',
  });
  const [refundFormData, setRefundFormData] = useState({
    returnId: null,
    uzs: '',
    usd: '',
    // Phase 2 slice 7: which account each leg of the refund leaves. Blank is the drawer, which
    // is where every refund has come from until now.
    uzs_account: '',
    usd_account: '',
  });
  const [showRefundForm, setShowRefundForm] = useState(false);
  /** How the cashier is accounting for a refund settled for other than the amount owed. */
  const [refundDifference, setRefundDifference] = useState({
    pl: false,
    fx: false,
    plAmount: '',
  });
  const [exchangeRate, setExchangeRate] = useState(null);
  const [exchangeRateError, setExchangeRateError] = useState(null);

  const productDropdownRef = useRef(null);
  const [productSearch, setProductSearch] = useState('');
  const [productDropdownOpen, setProductDropdownOpen] = useState(false);

  useEffect(() => {
    if (!showForm) {
      setProductSearch('');
      setProductDropdownOpen(false);
    }
  }, [showForm]);

  useEffect(() => {
    if (!productDropdownOpen) return;
    const handleClickOutside = (e) => {
      if (productDropdownRef.current && !productDropdownRef.current.contains(e.target)) {
        setProductDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [productDropdownOpen]);

  useEffect(() => {
    fetchReturns();
    fetchProducts();
    fetchSales();
    fetchCustomers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!showRefundForm && !showForm) {
      setExchangeRate(null);
      setExchangeRateError(null);
      return;
    }
    let cancelled = false;
    api
      .get('/exchange-rate/')
      .then((res) => {
        if (!cancelled) {
          setExchangeRate(res.data);
          setExchangeRateError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setExchangeRate(null);
          setExchangeRateError(t('notifications.exchangeRateFailed'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [showRefundForm, showForm, t]);

  const refundReturnItem = useMemo(
    () => (refundFormData.returnId ? returns.find((r) => r.id === refundFormData.returnId) : null),
    [returns, refundFormData.returnId],
  );

  const cbuRate = exchangeRate?.rate ?? null;
  const refundMeta = useMemo(
    () => computeReturnRefundMeta(refundReturnItem, refundFormData, cbuRate),
    [refundReturnItem, refundFormData, cbuRate],
  );
  // Signed: positive means the shop is paying back less than it owes.
  const refundGap = refundSettlementGap(refundMeta) ?? 0;
  const refundGapNeedsClassification = refundGapIsSignificant(refundMeta);

  // Used by Cancel and by the dialog's own X and Esc, so all three leave the same clean slate.
  const closeRefundForm = () => {
    setShowRefundForm(false);
    setRefundFormData({ returnId: null, uzs: '', usd: '', uzs_account: '', usd_account: '' });
    setRefundDifference({ pl: false, fx: false, plAmount: '' });
  };

  const fetchReturns = async () => {
    try {
      const response = await apiGetAll('/returns/');
      const returnsList = response.data.results || response.data;
      setReturns(returnsList);
      applyFilters(returnsList);
    } catch (error) {
      console.error('Error fetching returns:', error);
    } finally {
      setLoading(false);
    }
  };



  const applyFilters = (returnsList) => {
    let filtered = returnsList;
    
    if (filters.category_type) {
      filtered = filtered.filter(
        (returnItem) => returnItem.product_detail?.category_type === filters.category_type,
      );
    }
    filtered = filtered.filter((returnItem) =>
      matchesProductCatalogFilters(returnItem.product_detail, filters),
    );
    if (filters.reason) {
      filtered = filtered.filter(returnItem => returnItem.reason === filters.reason);
    }
    if (filters.year) {
      filtered = filtered.filter(returnItem => {
      // At the shop's clock: a row stamped near midnight belongs to the same month for
      // everybody, rather than to whichever month the reader's own calendar was on.
        const returnYear = appZoneYearOf(returnItem.return_date);
        return returnYear.toString() === filters.year;
      });
    }
    if (filters.month) {
      filtered = filtered.filter(returnItem => {
        const returnMonth = appZoneMonthOf(returnItem.return_date);
        return returnMonth.toString() === filters.month;
      });
    }
    
    setFilteredReturns(filtered);
  };

  useEffect(() => {
    if (returns.length > 0) {
      applyFilters(returns);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters]);

  const returnColumnTotals = useMemo(() => {
    let uzs = 0;
    let usd = 0;
    for (const r of filteredReturns) {
      uzs += (parseFloat(r.refund_uzs_cash) || 0) + (parseFloat(r.refund_uzs_card) || 0);
      usd += (parseFloat(r.refund_usd_cash) || 0) + (parseFloat(r.refund_usd_card) || 0);
    }
    // One total per unit; `quantity` keeps meaning pieces, so a pieces-only page is unchanged.
    const quantitiesByUnit = sumByUnit(
      filteredReturns, (r) => r.product_detail?.unit || UNIT_PIECE, (r) => r.quantity,
    );
    return { quantity: quantitiesByUnit[UNIT_PIECE] || 0, quantitiesByUnit, uzs, usd };
  }, [filteredReturns]);

  /** Units already tied to return rows per sale (any refund status) — prevents over-returning the same sale line. */
  const qtyReturnedBySaleId = useMemo(() => {
    const m = new Map();
    for (const r of returns) {
      let sid = r.sale;
      if (sid == null || sid === '') continue;
      if (typeof sid === 'object' && sid !== null) sid = sid.id;
      sid = Number(sid);
      if (!Number.isFinite(sid)) continue;
      // Exact: 0.3 + 0.7 kg is 1.0, and `parseInt` would have counted both as nothing.
      m.set(sid, addQuantities(m.get(sid) || 0, Number(r.quantity) || 0));
    }
    return m;
  }, [returns]);

  // The unit of the sale being returned, for the input's step and the figures under it.
  const selectedReturnUnit = useMemo(() => {
    const s = formData.sale ? sales.find((x) => x.id === parseInt(formData.sale, 10)) : null;
    return s?.product_detail?.unit || UNIT_PIECE;
  }, [formData.sale, sales]);

  const getRemainingReturnQtyForSale = useCallback(
    (sale) => {
      if (!sale?.id) return 0;
      const used = qtyReturnedBySaleId.get(sale.id) || 0;
      return Math.max(0, subtractQuantities(Number(sale.quantity) || 0, used));
    },
    [qtyReturnedBySaleId]
  );

  const selectedSaleForReturn = useMemo(() => {
    if (!formData.sale) return null;
    const id = parseInt(formData.sale, 10);
    if (!Number.isFinite(id)) return null;
    return sales.find((s) => s.id === id) || null;
  }, [formData.sale, sales]);

  const returnableSales = useMemo(
    () =>
      sales.filter(
        (s) => s.status === 'completed' && getRemainingReturnQtyForSale(s) > 0,
      ),
    [sales, getRemainingReturnQtyForSale],
  );

  const newReturnEligibleSales = useMemo(() => {
    const cid = formData.customer ? parseInt(formData.customer, 10) : null;
    const pid = formData.product ? parseInt(formData.product, 10) : null;
    return returnableSales.filter((s) => {
      if (cid != null && !Number.isNaN(cid) && s.customer !== cid) return false;
      if (pid != null && !Number.isNaN(pid) && s.product !== pid) return false;
      if (formCategory && s.product_detail?.category !== formCategory) return false;
      return true;
    });
  }, [returnableSales, formData.customer, formData.product, formCategory]);

  const newReturnFormCustomerIds = useMemo(() => {
    const pid = formData.product ? parseInt(formData.product, 10) : null;
    const ids = new Set();
    for (const s of returnableSales) {
      if (formCategory && s.product_detail?.category !== formCategory) continue;
      if (pid != null && !Number.isNaN(pid) && s.product !== pid) continue;
      if (s.customer) ids.add(s.customer);
    }
    return ids;
  }, [returnableSales, formCategory, formData.product]);

  const newReturnFormCustomers = useMemo(
    () => customers.filter((c) => newReturnFormCustomerIds.has(c.id)),
    [customers, newReturnFormCustomerIds],
  );

  const newReturnFormProducts = useMemo(() => {
    const cid = formData.customer ? parseInt(formData.customer, 10) : null;
    const productIds = new Set();
    for (const s of returnableSales) {
      if (cid != null && !Number.isNaN(cid) && s.customer !== cid) continue;
      if (formCategory && s.product_detail?.category !== formCategory) continue;
      if (s.product) productIds.add(s.product);
    }
    return products.filter((p) => productIds.has(p.id));
  }, [returnableSales, products, formData.customer, formCategory]);

  const newReturnFormCategories = useMemo(() => {
    const cid = formData.customer ? parseInt(formData.customer, 10) : null;
    const pid = formData.product ? parseInt(formData.product, 10) : null;
    const cats = new Set();
    for (const s of returnableSales) {
      if (cid != null && !Number.isNaN(cid) && s.customer !== cid) continue;
      if (pid != null && !Number.isNaN(pid) && s.product !== pid) continue;
      const cat = s.product_detail?.category;
      if (cat) cats.add(cat);
    }
    return [...cats].sort();
  }, [returnableSales, formData.customer, formData.product]);

  const pruneNewReturnForm = useCallback(
    (patch, categoryValue = formCategory) => {
      const merged = { ...formData, ...patch };
      const cid = merged.customer ? parseInt(merged.customer, 10) : null;
      const pid = merged.product ? parseInt(merged.product, 10) : null;
      const matches = returnableSales.filter((s) => {
        if (cid != null && !Number.isNaN(cid) && s.customer !== cid) return false;
        if (pid != null && !Number.isNaN(pid) && s.product !== pid) return false;
        if (categoryValue && s.product_detail?.category !== categoryValue) return false;
        return true;
      });
      let customer = merged.customer;
      let product = merged.product;
      let sale = merged.sale;
      if (customer && !matches.some((s) => s.customer === cid)) customer = '';
      if (product && !matches.some((s) => s.product === pid)) product = '';
      if (sale && !matches.some((s) => s.id === parseInt(sale, 10))) sale = '';
      const pricingCleared = sale ? {} : { sold_price_uzs: '', sold_price_usd: '' };
      return { ...merged, customer, product, sale, ...pricingCleared };
    },
    [formData, formCategory, returnableSales],
  );

  useEffect(() => {
    if (!showForm) return;
    if (formCategory && !newReturnFormCategories.includes(formCategory)) {
      setFormCategory('');
    }
    const cid = formData.customer ? parseInt(formData.customer, 10) : null;
    if (formData.customer && (Number.isNaN(cid) || !newReturnFormCustomerIds.has(cid))) {
      setFormData((prev) => pruneNewReturnForm({ ...prev, customer: '', sale: '' }));
    }
    const pid = formData.product ? parseInt(formData.product, 10) : null;
    if (
      formData.product &&
      (Number.isNaN(pid) || !newReturnFormProducts.some((p) => p.id === pid))
    ) {
      setFormData((prev) => pruneNewReturnForm({ ...prev, product: '', sale: '' }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    showForm,
    formCategory,
    newReturnFormCategories,
    newReturnFormCustomerIds,
    newReturnFormProducts,
    formData.customer,
    formData.product,
  ]);

  const resolveSaleForPricing = useCallback(() => {
    if (selectedSaleForReturn) return selectedSaleForReturn;
    if (formData.product && newReturnEligibleSales.length === 1) {
      return newReturnEligibleSales[0];
    }
    return null;
  }, [selectedSaleForReturn, formData.product, newReturnEligibleSales]);

  const applySuggestedRefundAmount = useCallback((sale, quantity) => {
    if (!sale) return {};
    const legs = salePaidLegs(sale, quantity);
    // A leg the customer paid nothing in stays blank rather than showing a zero, so the form
    // reads as "this is what was taken" instead of offering two amounts to fill in.
    return {
      sold_price_uzs: legs.uzs > 0 ? String(legs.uzs) : '',
      sold_price_usd: legs.usd > 0 ? legs.usd.toFixed(2) : '',
    };
  }, []);

  // No "has the user typed here" guard any more: the create-form amounts are read-only, so the
  // suggestion is the value and always follows the sale and quantity.
  const mergeSuggestedRefund = useCallback(
    (patch, sale, quantity) => ({ ...patch, ...applySuggestedRefundAmount(sale, quantity) }),
    [applySuggestedRefundAmount],
  );

  // ---- scanning a customer's receipt -------------------------------------------------------
  //
  // Additive: the dropdowns above are untouched and remain the way in when there is no paper, or
  // when the printer has smudged the code. A scan only pre-fills them.
  const [scannedPurchase, setScannedPurchase] = useState(null);
  const [scanFeedback, setScanFeedback] = useState(null);
  const scanSeqRef = useRef(0);

  const sayScan = useCallback((kind, text) => {
    scanSeqRef.current += 1;
    setScanFeedback({ kind, text, seq: scanSeqRef.current });
    if (kind === 'ok') beepOk();
    else beepError();
  }, []);

  useEffect(() => {
    if (!scanFeedback) return undefined;
    const timer = setTimeout(() => setScanFeedback(null), 3000);
    return () => clearTimeout(timer);
  }, [scanFeedback]);

  // Cleared when the window closes, so the next return does not open on the last customer's
  // purchase — the operator would have no reason to look twice.
  useEffect(() => {
    if (showForm) {
      primeScanBeep();
      return;
    }
    setScannedPurchase(null);
    setScanFeedback(null);
  }, [showForm]);

  const handleReceiptScan = useCallback(
    (raw) => {
      const res = resolveReceiptScan(sales, raw, qtyReturnedBySaleId);
      if (res.kind === 'ignore') return;   // not one of ours: say nothing at all
      if (res.kind === 'layer') {
        setScannedPurchase(null);
        sayScan('error', t('scan.isLayerLabel'));
        return;
      }
      if (res.kind === 'unknown') {
        setScannedPurchase(null);
        sayScan('error', t('scan.notFound', { code: res.code }));
        return;
      }
      // Both remaining kinds show the purchase. A receipt with nothing left still opens, because
      // "when did this come back?" is the question the customer is about to ask.
      setScannedPurchase(res);
      if (res.kind === 'all-returned') sayScan('error', t('scan.allReturned'));
      else sayScan('ok', t('scan.found', { code: res.code, count: res.lines.length }));
    },
    [sales, qtyReturnedBySaleId, sayScan, t],
  );

  useBarcodeScanner({ enabled: showForm && canCreateReturn, onScan: handleReceiptScan });

  /**
   * Take one line of the scanned purchase into the form.
   *
   * Fills the existing fields rather than submitting anything: the sale is chosen, the quantity
   * defaults to what is left, and the refund legs follow from `paid_legs` exactly as they do when
   * the dropdowns are used. One line at a time, so the submit path is the one already in use.
   */
  const chooseScannedLine = useCallback(
    (line) => {
      if (!line?.returnable) return;
      const { sale, remaining } = line;
      // The category filter narrows the dropdowns and would fight a chosen sale that sits outside
      // it, so it is cleared rather than left to prune the selection away again.
      setFormCategory('');
      setProductSearch('');
      setProductDropdownOpen(false);
      setFormData((prev) => ({
        ...prev,
        product: sale.product != null ? String(sale.product) : '',
        customer: sale.customer != null ? String(sale.customer) : '',
        sale: String(sale.id),
        quantity: String(remaining),
        ...applySuggestedRefundAmount(sale, remaining),
      }));
    },
    [applySuggestedRefundAmount],
  );

  const formReturnDue = useMemo(() => {
    const sale = resolveSaleForPricing();
    return computeFormReturnDue(sale, formData.quantity);
  }, [resolveSaleForPricing, formData.quantity]);

  const formReturnDuePresent = formReturnDue.uzs > 0 || formReturnDue.usd > 0;

  const fetchProducts = async () => {
    try {
      const list = await getCachedProducts(api);
      setProducts(list);
    } catch (error) {
      console.error('Error fetching products:', error);
    }
  };

  const fetchSales = async () => {
    try {
      const response = await apiGetAll('/sales/');
      setSales(response.data.results || response.data);
    } catch (error) {
      console.error('Error fetching sales:', error);
    }
  };

  const fetchCustomers = async () => {
    try {
      const response = await apiGetAll('/customers/', { params: { lite: 1 } });
      setCustomers(response.data.results || response.data);
    } catch (error) {
      console.error('Error fetching customers:', error);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!e.target.reportValidity()) return;
    if (!formData.sale) {
      showNotification(t('notifications.selectSale'), 'error');
      return;
    }
    if (formData.reason === 'other' && !String(formData.notes || '').trim()) {
      showNotification(t('notifications.notesRequiredOther'), 'error');
      return;
    }
    // In the sold product's own unit, and no more than is still returnable. Refused, never
    // rounded -- the server checks the same again.
    const returnSale = formData.sale
      ? sales.find((x) => x.id === parseInt(formData.sale, 10))
      : null;
    const parsedQty = parseQuantity(formData.quantity, returnSale?.product_detail?.unit, {
      maximum: returnSale ? getRemainingReturnQtyForSale(returnSale) : null,
    });
    if (parsedQty.error) {
      showNotification(t(parsedQty.error, { ns: 'common' }), 'error');
      return;
    }
    const qty = Number(parsedQty.value);
    const refundUzs = parseFloat(String(formData.sold_price_uzs ?? '').trim()) || 0;
    const refundUsd = parseFloat(String(formData.sold_price_usd ?? '').trim()) || 0;
    if (refundUzs < 0 || refundUsd < 0) {
      showNotification(t('notifications.invalidRefund'), 'error');
      return;
    }
    // Zero is the right answer for a sale that took nothing — a Bepul gift, or a price
    // discounted away entirely. Refusing it here left the goods out of stock with no way to
    // record them coming back, which is the other half of the sale #350 problem.
    const saleForRefund = formData.sale
      ? sales.find((x) => x.id === parseInt(formData.sale, 10))
      : null;
    const nothingWasReceived = (() => {
      const legs = salePaidLegs(saleForRefund, formData.quantity);
      return legs.uzs <= 0 && legs.usd <= 0;
    })();
    if (refundUzs <= 0 && refundUsd <= 0 && !nothingWasReceived) {
      showNotification(t('notifications.invalidRefundGreaterZero'), 'error');
      return;
    }
    const refundUzsApi = formatSoldPriceForApi(refundUzs, 'UZS');
    const refundUsdApi = formatSoldPriceForApi(refundUsd, 'USD');
    if (refundUzsApi == null || refundUsdApi == null) {
      showNotification(t('notifications.invalidRefund'), 'error');
      return;
    }
    if (formData.sale) {
      const selectedSale = sales.find((s) => s.id === parseInt(formData.sale, 10));
      if (selectedSale) {
        if (selectedSale.status !== 'completed') {
          showNotification(t('notifications.saleMustBeCompleted'), 'error');
          return;
        }
        const rem = getRemainingReturnQtyForSale(selectedSale);
        const q = qty;
        const used = qtyReturnedBySaleId.get(selectedSale.id) || 0;
        if (q > rem) {
          showNotification(
            t('notifications.qtyExceedsRemainder', { q, rem, used }),
            'error',
          );
          return;
        }
      }
    }
    try {
      const payload = {
        product: parseInt(formData.product, 10),
        quantity: qty,
        reason: formData.reason,
        notes: String(formData.notes || '').trim(),
        sale: parseInt(formData.sale, 10),
        sold_price_uzs: refundUzsApi,
        sold_price_usd: refundUsdApi,
      };
      if (formData.customer) {
        payload.customer = parseInt(formData.customer, 10);
      }
      if (Number.isNaN(payload.product) || Number.isNaN(payload.sale)) {
        showNotification(t('notifications.selectProductSale'), 'error');
        return;
      }
      await api.post('/returns/', payload);
      showNotification(t('notifications.created'), 'success');
      setShowForm(false);
      setFormCategory('');
      setFormData({
        product: '',
        sale: '',
        customer: '',
        quantity: '',
        sold_price_uzs: '',
        sold_price_usd: '',
        reason: 'customer_request',
        notes: '',
      });
      fetchReturns();
    } catch (error) {
      console.error('Error creating return:', error);
      const d = error.response?.data;
      const msg =
        extractReturnApiError(d) ||
        error.message ||
        t('notifications.createFailed');
      showNotification(typeof msg === 'string' ? msg : t('notifications.createFailed'), 'error');
    }
  };

  const handleMarkRefunded = (returnId) => {
    const returnItem = returns.find((r) => r.id === returnId);
    // Prefilled with the legs actually owed, so a refund on a cross-currency sale opens with
    // both amounts rather than one of them and a blank.
    const due = computeReturnRefundDueLegs(returnItem);
    setRefundFormData({
      returnId,
      uzs: due.uzs > 0 ? String(due.uzs) : '',
      usd: due.usd > 0 ? String(due.usd) : '',
    });
    // Cleared per return, or the next one inherits the last one's ticks.
    setRefundDifference({ pl: false, fx: false, plAmount: '' });
    setShowRefundForm(true);
  };

  const handleRefundSubmit = async (e) => {
    e.preventDefault();
    const returnItem = refundReturnItem;
    const uzs = parseFloat(refundFormData.uzs) || 0;
    const usd = parseFloat(refundFormData.usd) || 0;
    // Zero is the whole answer when nothing is owed — a Bepul gift, or a price discounted away
    // entirely. The goods are already back in stock at their cost and no payable was raised, so
    // this step just records that the return is finished.
    //
    // Still required when something *is* owed: zero there would close the obligation while the
    // customer is still waiting for their money.
    const refundDue = computeReturnRefundDueLegs(returnItem);
    const nothingIsOwed = !(refundDue.uzs > 0) && !(refundDue.usd > 0);
    if (uzs + usd === 0 && !nothingIsOwed) {
      showNotification(t('notifications.refundAmountRequired'), 'error');
      return;
    }
    const meta = computeReturnRefundMeta(returnItem, refundFormData, cbuRate);
    if (meta.mixed) {
      showNotification(exchangeRateError || t('notifications.exchangeRateLoading'), 'error');
      return;
    }
    if (meta.dueUnavailable) {
      showNotification(t('notifications.refundDueUnavailable'), 'error');
      return;
    }
    const sc = meta.sc;
    const crossSingle =
      (sc === 'USD' && uzs > 0 && usd === 0) || (sc === 'UZS' && usd > 0 && uzs === 0);
    const isCombinedRefund = uzs > 0 && usd > 0;
    let acceptPartialRefund = false;

    // A difference between what is owed and what is being handed over has to be accounted for.
    // The checkboxes replace the old "are you sure" dialogs: a confirmation only recorded that
    // somebody clicked, while this records where the money went.
    const gapNeedsClassification = refundGapIsSignificant(meta);
    if (gapNeedsClassification && !refundDifference.pl && !refundDifference.fx) {
      showNotification(t('notifications.classifyRefundDifference'), 'error');
      return;
    }
    if (refundDifference.pl && refundDifference.fx
        && String(refundDifference.plAmount ?? '').trim() === '') {
      showNotification(t('notifications.refundPlAmountRequired'), 'error');
      return;
    }

    if (isCombinedRefund && meta.splitCurrency) {
      if (meta.needs && !gapNeedsClassification) {
        acceptPartialRefund = true;
      }
      if (
        !window.confirm(
          buildReturnCombinedRefundConfirmMessage({
            returnItem,
            meta,
            uzsAmount: uzs,
            usdAmount: usd,
            exchangeRate,
            cbuRate,
          }),
        )
      ) {
        return;
      }
    } else {
      if (crossSingle && cbuRate) {
        const otherCurrency = sc === 'USD' ? 'UZS' : 'USD';
        const otherAmount = sc === 'USD' ? uzs : usd;
        if (
          !window.confirm(
            buildReturnCrossCurrencyConfirmMessage({
              due: meta.due,
              sc,
              otherCurrency,
              otherAmount,
              paidInSaleCurrency: meta.paid,
              exchangeRate,
              cbuRate,
            }),
          )
        ) {
          return;
        }
      }
      if (meta.needs && !gapNeedsClassification) {
        acceptPartialRefund = true;
        if (
          !window.confirm(
            buildReturnCombinedRefundConfirmMessage({
              returnItem,
              meta,
              uzsAmount: uzs,
              usdAmount: usd,
              exchangeRate,
              cbuRate,
            }),
          )
        ) {
          return;
        }
      } else if (
        !gapNeedsClassification
        && meta.hasOverpayment && meta.due != null && meta.overpaymentAmount != null
      ) {
        const dueLabel = formatDisplayAmount(meta.due, meta.sc);
        const paidLabel = formatDisplayAmount(meta.paid, meta.sc);
        const excessLabel = formatDisplayAmount(meta.overpaymentAmount, meta.sc);
        const msg = [
          t('notifications.overpaymentTitle'),
          t('notifications.overpaymentDetail', { due: dueLabel, paid: paidLabel, excess: excessLabel }),
          t('notifications.overpaymentBody'),
          t('notifications.overpaymentContinue'),
        ]
          .filter(Boolean)
          .join('\n\n');
        if (!window.confirm(msg)) return;
      }
    }
    try {
      const balanceResponse = await apiGetAll('/cash-balance/');
      const balanceList = balanceResponse.data.results || balanceResponse.data;
      const balChecks = [
        { amount: uzs, currency: 'UZS', account: refundFormData.uzs_account },
        { amount: usd, currency: 'USD', account: refundFormData.usd_account },
      ];
      for (const { amount, currency, account } of balChecks) {
        if (amount > 0) {
          // The named account, when there is one — the same question the server asks before it
          // debits. Summing cash + card here would refuse a bank refund the bank can afford.
          const available = cashBalanceTotalByCurrency(balanceList, currency, account);
          if (available < amount) {
            showNotification(
              formatInsufficientLedgerMessage(currency, available, amount, { context: 'refund' }),
              'error',
            );
            return;
          }
        }
      }
      if (!isCombinedRefund && !meta.needs && !confirmReturnRefund(returnItem, uzs, usd, meta)) {
        return;
      }
      const requestData = buildReturnRefundRequest(refundFormData, exchangeRate, {
        acceptPartialRefund,
        difference: gapNeedsClassification ? refundDifference : null,
      });
      await api.post(`/returns/${refundFormData.returnId}/mark_refunded/`, requestData);
      setShowRefundForm(false);
      setRefundFormData({ returnId: null, uzs: '', usd: '', uzs_account: '', usd_account: '' });
      setRefundDifference({ pl: false, fx: false, plAmount: '' });
      showNotification(t('notifications.markedRefunded'), 'success');
      fetchReturns();
    } catch (error) {
      console.error('Error marking return as refunded:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.markFailed'),
        'error',
      );
    }
  };

  const returnsSort = useClientTableSort(RETURNS_SORT_ACCESSORS);
  const displayReturns = useMemo(() => {
    const rows = filteredReturns;
    if (!rows?.length) return rows;
    if (returnsSort.sortCol && RETURNS_SORT_ACCESSORS[returnsSort.sortCol]) {
      const get = RETURNS_SORT_ACCESSORS[returnsSort.sortCol];
      const sign = returnsSort.sortDir === 'desc' ? -1 : 1;
      return [...rows].sort((a, b) => {
        const pending = compareNotRefundedFirst(a, b);
        if (pending !== 0) return pending;
        return compareForSort(get(a), get(b)) * sign;
      });
    }
    return [...rows].sort((a, b) => {
      const pending = compareNotRefundedFirst(a, b);
      if (pending !== 0) return pending;
      const ta = new Date(a.return_date).getTime() || 0;
      const tb = new Date(b.return_date).getTime() || 0;
      return tb - ta;
    });
  }, [filteredReturns, returnsSort]);

  if (loading) {
    return <div className="page-container">{t('actions.loading', { ns: 'common' })}</div>;
  }

  return (
    <div className="page-container">
      {notification.visible && (
        <div className={`notification ${notification.type}`} style={{
          position: 'fixed', top: '20px', right: '20px', zIndex: 1000,
          padding: '12px 20px', borderRadius: '6px', color: 'white', fontWeight: 500,
          backgroundColor: notification.type === 'success' ? '#4caf50' : '#f44336',
          boxShadow: '0 2px 8px rgba(0,0,0,0.2)', maxWidth: '400px'
        }}>
          {notification.message}
        </div>
      )}
      <div className="page-header">
        <PageTitle ns="returns" />
        {canCreateReturn && (
        <button className="btn-primary" onClick={() => setShowForm(true)}>
          {t('newReturn')}
        </button>
        )}
      </div>

      <Modal
        open={showForm && canCreateReturn}
        onClose={() => setShowForm(false)}
        title={t('form.title')}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
      >
          {/* ---- scan a receipt ------------------------------------------------------------
              Sits above the dropdowns rather than replacing them: paper gets lost, printers
              smudge, and the picker has to keep working. */}
          <div className="return-scan">
            {/* No input box: the wedge is read at the document, so the scan needs no field
                to land in. The hint stays because with nothing on screen it is the only
                thing telling an operator that scanning is possible here at all. */}
            <div className="return-scan__hint">{t('scan.hint')}</div>
            {/* Still needed with the input gone — arguably more so. A failed scan has to say
                *why* ("that is a product label", "receipt not found"), and a beep alone cannot. */}
            <div
              className={`scan-strip__feedback scan-strip__feedback--${
                scanFeedback?.kind === 'ok' ? 'added' : (scanFeedback?.kind || 'idle')
              }`}
              role="status"
              aria-live="polite"
              style={{ display: 'block', minHeight: 20 }}
            >
              {scanFeedback?.text || ''}
            </div>
          </div>

          {scannedPurchase && (
            <div className="return-purchase">
              <div className="return-purchase__head">
                {t('scan.purchaseTitle', {
                  code: scannedPurchase.code,
                  date: formatAppDateTime(scannedPurchase.lines[0]?.sale?.sale_date) || '',
                })}
              </div>
              {scannedPurchase.lines.map((line) => {
                const p = line.sale.product_detail;
                const name = p
                  ? `${p.brand} | ${p.model}${p.size ? ` · ${p.size}` : ''}${p.color ? ` · ${p.color}` : ''}`
                  : `#${line.sale.id}`;
                const chosen = String(formData.sale) === String(line.sale.id);
                return (
                  <div
                    key={line.sale.id}
                    className={
                      'return-purchase__line'
                      + (line.returnable ? '' : ' return-purchase__line--spent')
                      + (chosen ? ' return-purchase__line--chosen' : '')
                    }
                  >
                    <div className="return-purchase__name">{name}</div>
                    <div className="return-purchase__counts">
                      {t('scan.lineCounts', {
                        bought: line.bought,
                        returned: line.returned,
                        remaining: line.remaining,
                      })}
                    </div>
                    {line.returnable ? (
                      <button
                        type="button"
                        className="btn-edit"
                        onClick={() => chooseScannedLine(line)}
                      >
                        {chosen ? t('scan.lineChosen') : t('scan.lineChoose')}
                      </button>
                    ) : (
                      // Shown, not hidden. The customer is holding a receipt that lists this
                      // item, and "already returned" is the answer to their next question.
                      <span className="return-purchase__spent">{t('scan.lineSpent')}</span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <BusyForm onSubmit={handleSubmit}>
            <div className="form-grid">
              {(() => {
                const searchLower = productSearch.toLowerCase();
                const filteredProductOptions = newReturnFormProducts.filter((p) => {
                  if (!productSearch) return true;
                  const haystack = `${p.id} ${p.brand ?? ''} ${p.model ?? ''} ${p.size ?? ''} ${p.color ?? ''}`.toLowerCase();
                  return haystack.includes(searchLower);
                });
                const selectedReturnProduct =
                  newReturnFormProducts.find((p) => p.id === parseInt(formData.product, 10)) || null;

                return (
                  <>
                  <div className="form-group">
                    <label>{t('form.customerOptional')}</label>
                    <CustomerSearchableSelect
                      customers={newReturnFormCustomers}
                      value={formData.customer}
                      allowEmpty
                      emptyLabel={t('form.allCustomers')}
                      placeholder={t('form.allCustomers')}
                      aria-label={t('form.customerAria')}
                      onChange={(customerId) => {
                        setProductSearch('');
                        setProductDropdownOpen(false);
                        setFormData((prev) =>
                          pruneNewReturnForm({
                            ...prev,
                            customer: customerId,
                            sale: '',
                            sold_price_uzs: '',
                            sold_price_usd: '',
                          }),
                        );
                      }}
                    />
                    {(formCategory || formData.product) && (
                      <small style={{ color: '#666', marginTop: '4px', display: 'block' }}>
                        {t('form.customersHint')}
                        {formCategory ? (
                          <> {t('form.inCategory')} <strong>{formCategory}</strong></>
                        ) : null}
                        {formData.product
                          ? (() => {
                              const p = products.find((x) => x.id === parseInt(formData.product, 10));
                              return p ? (
                                <>
                                  {' '}
                                  {t('form.forProduct')}{' '}
                                  <strong>
                                    {p.brand} {p.model}
                                  </strong>
                                </>
                              ) : null;
                            })()
                          : null}
                        .
                      </small>
                    )}
                  </div>
                  <div className="form-group">
                    <label>
                      {t('form.categoryFilter')}{' '}
                      <span style={{ color: '#888', fontWeight: 400, fontSize: '0.85em' }}>
                        {t('form.filterHint')}
                      </span>
                    </label>
                    <FormSearchableSelect
                      value={formCategory}
                      onChange={(nextCat) => {
                        setProductSearch('');
                        setProductDropdownOpen(false);
                        setFormCategory(nextCat);
                        setFormData((prev) =>
                          pruneNewReturnForm(
                            {
                              ...prev,
                              product: '',
                              sale: '',
                              sold_price_uzs: '',
                              sold_price_usd: '',
                            },
                            nextCat,
                          ),
                        );
                      }}
                      options={newReturnFormCategories}
                      emptyLabel={t('form.allCategories')}
                      placeholder={t('form.allCategories')}
                      aria-label={t('form.categoryFilter')}
                    />
                  </div>
                  <div className="form-group" ref={productDropdownRef} style={{ position: 'relative' }}>
                    <label>{t('form.product')}</label>
                    <>
                      <div
                        onClick={() => {
                          setProductDropdownOpen((o) => !o);
                          setProductSearch('');
                        }}
                        style={{
                          border: '1px solid #ddd',
                          borderRadius: '5px',
                          padding: '10px 12px',
                          cursor: 'pointer',
                          background: 'white',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          minHeight: '40px',
                          userSelect: 'none',
                        }}
                      >
                        <span style={{ color: selectedReturnProduct ? '#333' : '#999' }}>
                          {selectedReturnProduct
                            ? returnProductPickerLabel(selectedReturnProduct, t)
                            : t('form.selectProduct')}
                        </span>
                        <span style={{ color: '#666', fontSize: '0.8em' }}>{productDropdownOpen ? '▲' : '▼'}</span>
                      </div>
                      {productDropdownOpen && (
                        <div
                          style={{
                            position: 'absolute',
                            top: '100%',
                            left: 0,
                            right: 0,
                            background: 'white',
                            border: '1px solid #ddd',
                            borderRadius: '5px',
                            boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                            zIndex: 100,
                            maxHeight: '320px',
                            display: 'flex',
                            flexDirection: 'column',
                            marginTop: '4px',
                          }}
                        >
                          <div style={{ padding: '8px', borderBottom: '1px solid #eee' }}>
                            <input
                              type="text"
                              autoFocus
                              placeholder={t('form.searchProduct')}
                              value={productSearch}
                              onChange={(e) => setProductSearch(e.target.value)}
                              onClick={(e) => e.stopPropagation()}
                              style={{
                                width: '100%',
                                padding: '8px 10px',
                                border: '1px solid #ccc',
                                borderRadius: '5px',
                                fontSize: '14px',
                                boxSizing: 'border-box',
                              }}
                            />
                          </div>
                          <div style={{ overflowY: 'auto', flex: 1 }}>
                            {filteredProductOptions.length === 0 ? (
                              <div
                                style={{
                                  padding: '12px',
                                  color: '#999',
                                  textAlign: 'center',
                                  fontSize: '14px',
                                }}
                              >
                                {t('form.noProducts')}
                              </div>
                            ) : (
                              filteredProductOptions.map((product) => (
                                <div
                                  key={product.id}
                                  role="presentation"
                                  onClick={() => {
                                    const nextCategory = product.category || formCategory;
                                    if (product.category) setFormCategory(product.category);
                                    setFormData((prev) =>
                                      pruneNewReturnForm(
                                        {
                                          ...prev,
                                          product: String(product.id),
                                          sale: '',
                                          sold_price_uzs: '',
                                          sold_price_usd: '',
                                        },
                                        nextCategory,
                                      ),
                                    );
                                    setProductDropdownOpen(false);
                                    setProductSearch('');
                                  }}
                                  style={{
                                    padding: '9px 12px',
                                    cursor: 'pointer',
                                    fontSize: '14px',
                                    borderBottom: '1px solid #f0f0f0',
                                    background:
                                      parseInt(formData.product, 10) === product.id ? '#e8f4fd' : 'white',
                                    fontWeight: parseInt(formData.product, 10) === product.id ? 600 : 400,
                                  }}
                                  onMouseEnter={(e) => {
                                    if (parseInt(formData.product, 10) !== product.id)
                                      e.currentTarget.style.background = '#f5f5f5';
                                  }}
                                  onMouseLeave={(e) => {
                                    if (parseInt(formData.product, 10) !== product.id)
                                      e.currentTarget.style.background = 'white';
                                  }}
                                >
                                  {returnProductPickerLabel(product, t)}
                                </div>
                              ))
                            )}
                          </div>
                        </div>
                      )}
                    </>
                    {(formData.customer || formCategory) && (
                      <small style={{ color: '#666', marginTop: '4px', display: 'block' }}>
                        {formData.customer ? (
                          t('form.productsForCustomer', {
                            name: customers.find((c) => c.id === parseInt(formData.customer, 10))?.name || '',
                          })
                        ) : formCategory ? (
                          t('form.productsReturnableInCategory', { category: formCategory })
                        ) : (
                          t('form.productsReturnable')
                        )}
                        .
                      </small>
                    )}
                  </div>
                  </>
                );
              })()}
              <div className="form-group">
                <label>
                  {t('form.saleRequired')} <span style={{ color: '#e53e3e' }}>*</span>
                </label>
                <FormSearchableSelect
                  value={formData.sale}
                  onChange={(saleId) => {
                    const sale = saleId
                      ? sales.find((s) => s.id === parseInt(saleId, 10))
                      : null;
                    const quantity = formData.quantity || '1';
                    if (sale) {
                      if (sale.product_detail?.category) {
                        setFormCategory(sale.product_detail.category);
                      }
                      setFormData((prev) =>
                        mergeSuggestedRefund(
                          {
                            ...prev,
                            sale: saleId,
                            quantity,
                            customer: sale.customer != null ? String(sale.customer) : prev.customer,
                            product: sale.product != null ? String(sale.product) : prev.product,
                          },
                          sale,
                          quantity,
                        ),
                      );
                    } else {
                      setFormData((prev) =>
                        mergeSuggestedRefund(
                          { ...prev, sale: saleId, quantity },
                          sale,
                          quantity,
                        ),
                      );
                    }
                                }}
                  options={newReturnEligibleSales.map((sale) => ({
                    value: String(sale.id),
                    label: t('form.saleOption', {
                      id: sale.id,
                      brand: sale.product_detail?.brand ?? '',
                      model: sale.product_detail?.model ?? '',
                      customer: sale.customer_detail?.name ? ` (${sale.customer_detail.name})` : '',
                    }),
                  }))}
                  emptyLabel={t('form.selectSale')}
                  placeholder={t('form.selectSale')}
                  aria-label={t('form.saleRequired')}
                />
                {(formData.customer || formData.product || formCategory) && (
                  <small style={{ color: '#666', marginTop: '4px', display: 'block' }}>
                    {t('form.filteredBy')}{' '}
                    {formData.customer && (
                      <strong>{customers.find((c) => c.id === parseInt(formData.customer, 10))?.name}</strong>
                    )}
                    {formData.customer && (formCategory || formData.product) && ' · '}
                    {formCategory && <strong>{formCategory}</strong>}
                    {formCategory && formData.product && ' · '}
                    {formData.product && (
                      <strong>
                        {products.find((p) => p.id === parseInt(formData.product, 10))?.brand}{' '}
                        {products.find((p) => p.id === parseInt(formData.product, 10))?.model}
                      </strong>
                    )}
                  </small>
                )}
              </div>
              <div className="form-group">
                <label>{t('form.quantityLabel')}</label>
                <input
                  type="number"
                  min={quantityStep(selectedReturnUnit)}
                  step={quantityStep(selectedReturnUnit)}
                  inputMode={allowsDecimal(selectedReturnUnit) ? 'decimal' : 'numeric'}
                  max={
                    formData.sale
                      ? (() => {
                          const s = sales.find((x) => x.id === parseInt(formData.sale, 10));
                          const rem = s ? getRemainingReturnQtyForSale(s) : 0;
                          return rem > 0 ? rem : undefined;
                        })()
                      : undefined
                  }
                  value={formData.quantity}
                  onChange={(e) => {
                    const quantity = e.target.value;
                    const sale = resolveSaleForPricing();
                    setFormData((prev) =>
                      mergeSuggestedRefund({ ...prev, quantity }, sale, quantity),
                    );
                  }}
                  required
                />
                {formData.sale && (() => {
                  const selectedSale = sales.find((s) => s.id === parseInt(formData.sale, 10));
                  if (!selectedSale) return null;
                  const remaining = getRemainingReturnQtyForSale(selectedSale);
                  const alreadyReturned = qtyReturnedBySaleId.get(selectedSale.id) || 0;
                  return (
                    <small style={{ color: '#666', marginTop: '4px', display: 'block' }}>
                      {t('form.originalSaleQty')} <strong>{formatQuantity(selectedSale.quantity, unitLabelFor(selectedSale))}</strong>
                      {' · '}
                      {t('form.alreadyOnReturns')} <strong>{formatQuantity(alreadyReturned, unitLabelFor(selectedSale))}</strong>
                      {' · '}
                      {t('form.canStillReturn')} <strong>{formatQuantity(remaining, unitLabelFor(selectedSale))}</strong>
                    </small>
                  );
                })()}
              </div>
              {formReturnDuePresent && (
                <div
                  className="form-group"
                  style={{ gridColumn: '1 / -1', marginBottom: 0 }}
                >
                  <div
                    style={{
                      padding: '10px 12px',
                      background: '#f0f4f8',
                      borderRadius: '6px',
                      fontSize: '0.9em',
                    }}
                  >
                    <strong>{t('form.customerPaid')}</strong>{' '}
                    {formatLegsDisplay(formReturnDue.uzs, formReturnDue.usd)}
                  </div>
                </div>
              )}
              <div className="returns-refund-reason-row" style={{ gridColumn: '1 / -1' }}>
                <div className="form-group returns-refund-reason-row__refund">
                  <label>
                    {t('form.refundAmount')} <span style={{ color: '#e53e3e' }}>*</span>
                  </label>
                  {/*
                    Two fields, one per currency, and both read-only. A sale is routinely settled
                    in both at once, so a single field could only ever show one of them — the form
                    had to convert, and the figure it offered was the list price rather than the
                    money that actually arrived.

                    Not editable here on purpose: what the customer paid is a fact of the sale,
                    not a decision to be made while recording the return. Deciding how much
                    actually goes back — and where any difference is booked — belongs to
                    "Qaytarildi deb belgilash", where the cash really moves.
                  */}
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'stretch', flexWrap: 'wrap' }}>
                    <div style={{ flex: '1 1 160px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <small style={{ color: '#666' }}>{t('currency.uzs', { ns: 'common' })}</small>
                      <div className="returns-readonly-amount">
                        {formReturnDue.uzs > 0
                          ? formatDisplayAmount(formReturnDue.uzs, 'UZS')
                          : '—'}
                      </div>
                    </div>
                    <div style={{ flex: '1 1 160px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <small style={{ color: '#666' }}>{t('currency.usd', { ns: 'common' })}</small>
                      <div className="returns-readonly-amount">
                        {formReturnDue.usd > 0
                          ? formatDisplayAmount(formReturnDue.usd, 'USD')
                          : '—'}
                      </div>
                    </div>
                  </div>
                  <small style={{ color: '#666', marginTop: '6px', display: 'block' }}>
                    {t('form.refundAmountHint')}
                  </small>
                  {/* Two different reasons for an empty amount, and they must not read alike:
                      nothing chosen yet, versus a sale that genuinely took no money. The second
                      is a complete answer, not a missing one. */}
                  {!formReturnDuePresent && formData.sale && (
                    <small style={{ color: '#b45309', marginTop: '4px', display: 'block' }}>
                      {t('form.nothingWasReceived')}
                    </small>
                  )}
                  {!formReturnDuePresent && !formData.sale && (
                    <small style={{ color: '#888', marginTop: '4px', display: 'block' }}>
                      {t('form.selectSaleForDue')}
                    </small>
                  )}
                </div>
                <div className="form-group returns-refund-reason-row__reason">
                  <label>{t('form.reason')}</label>
                  <select
                    value={formData.reason}
                    onChange={(e) => setFormData({ ...formData, reason: e.target.value })}
                    required
                  >
                    {['defective', 'wrong_size', 'wrong_item', 'customer_request', 'other'].map((reasonKey) => (
                      <option key={reasonKey} value={reasonKey}>
                        {t(`reasons.${reasonKey}`)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                <label>
                  {formData.reason === 'other' ? t('form.notesRequiredOther') : t('form.notes')}
                </label>
                <textarea
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  rows="3"
                  required={formData.reason === 'other'}
                />
              </div>
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('form.submit')}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={() => setShowForm(false)}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      <Modal
        open={showRefundForm}
        onClose={closeRefundForm}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
        title={t('markRefundedModal.title', { id: refundFormData.returnId })}
      >
          <p style={{ color: '#666', marginBottom: '16px', fontSize: '0.9em' }}>
            {t('markRefundedModal.intro')}
          </p>
          {exchangeRate?.rate && (
            <p style={{ color: '#4a5568', marginBottom: '12px', fontSize: '0.85em' }}>
              {cbuRateLabel(exchangeRate, t)}
            </p>
          )}
          {exchangeRateError && (
            <p style={{ color: '#b45309', marginBottom: '12px', fontSize: '0.85em' }}>{exchangeRateError}</p>
          )}

          {/* Says why the amounts are empty and why that is finished rather than unfinished.
              Without it a zero refund reads as a form somebody forgot to fill in. */}
          {refundReturnItem && (() => {
            const due = computeReturnRefundDueLegs(refundReturnItem);
            if (due.uzs > 0 || due.usd > 0) return null;
            // A nasiya sale nobody had paid into also has nothing to refund, and this message
            // used to blame a giveaway for it. The credit panel below explains that case
            // properly, so the wrong explanation is withheld rather than sitting above the
            // right one.
            if (refundReturnItem?.credit_info) return null;
            return (
              <div
                style={{
                  marginBottom: 16,
                  padding: '12px 14px',
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  borderRadius: 6,
                  fontSize: '0.9em',
                  color: '#78350f',
                  lineHeight: 1.55,
                }}
              >
                {t('markRefundedModal.nothingOwed')}
              </div>
            );
          })()}
          {refundReturnItem?.credit_info && (() => {
            const c = refundReturnItem.credit_info;
            const money = (v) => formatDisplayAmount(Number(v) || 0, c.currency);
            const outstanding = Number(c.outstanding) || 0;
            return (
              <div className="return-credit">
                <div className="return-credit__title">{t('creditPanel.title')}</div>
                <div className="return-credit__row">
                  <span>{t('creditPanel.principal')}</span>
                  <strong>{money(c.principal)}</strong>
                </div>
                <div className="return-credit__row">
                  <span>{t('creditPanel.paid')}</span>
                  <strong>{money(c.paid)}</strong>
                </div>
                {Number(c.cancelled) > 0 && (
                  <div className="return-credit__row">
                    <span>
                      {c.cancelled_by_this_return
                        ? t('creditPanel.cancelledByReturn')
                        : t('creditPanel.cancelled')}
                    </span>
                    <strong>-{money(c.cancelled)}</strong>
                  </div>
                )}
                <div className="return-credit__row return-credit__row--total">
                  <span>{t('creditPanel.outstanding')}</span>
                  <strong className={outstanding > 0 ? 'return-credit__owed' : ''}>
                    {money(outstanding)}
                  </strong>
                </div>
                {outstanding > 0 && c.due_date && (
                  <div className="return-credit__due">
                    {t('creditPanel.due', { date: c.due_date })}
                  </div>
                )}
                {/* The sentence the person at the counter actually needs: the debt is dealt
                    with, so the only decision left is how much of the customer's own money
                    goes back. */}
                <div className="return-credit__note">
                  {outstanding > 0
                    ? t('creditPanel.noteStillOwed', { amount: money(outstanding) })
                    : t('creditPanel.noteSettled')}
                </div>
              </div>
            );
          })()}
          {refundMeta.due != null && !refundMeta.dueUnavailable && (
            <div
              style={{
                marginBottom: 16,
                padding: '12px 14px',
                background: '#f8f9fa',
                borderRadius: 6,
                fontSize: '0.9em',
                color: '#444',
              }}
            >
              <div>
                <strong>{t('markRefundedModal.refundDue')}</strong>{' '}
                {/* The legs, not their converted total: this is what the customer is owed. */}
                {(() => {
                  const dueLegs = computeReturnRefundDueLegs(refundReturnItem);
                  if (dueLegs.uzs > 0 || dueLegs.usd > 0) {
                    return formatLegsDisplay(dueLegs.uzs, dueLegs.usd);
                  }
                  return formatDisplayAmount(refundMeta.due, refundMeta.sc);
                })()}
              </div>
              {refundMeta.paid != null && (parseFloat(refundFormData.uzs) || parseFloat(refundFormData.usd)) ? (
                <div style={{ marginTop: 6 }}>
                  <strong>
                    {refundMeta.splitCurrency || refundMeta.crossCurrency
                      ? t('markRefundedModal.totalAtCbu', { currency: refundMeta.sc })
                      : t('markRefundedModal.enteredInCurrency', { currency: refundMeta.sc })}
                  </strong>{' '}
                  {formatDisplayAmount(refundMeta.paid, refundMeta.sc)}
                  {refundMeta.needs && (
                    <span style={{ color: '#c62828', marginLeft: 8 }}>
                      {t('markRefundedModal.belowDue', {
                        short: formatDisplayAmount(refundMeta.short, refundMeta.sc),
                      })}
                    </span>
                  )}
                </div>
              ) : null}
            </div>
          )}
          <BusyForm onSubmit={handleRefundSubmit}>
            <div className="form-grid">
              <div className="form-group">
                <label>{t('refundForm.uzsRefund')}</label>
                <AmountInput wholeOnly currency="UZS" placeholder="0"
                  value={refundFormData.uzs}
                  onChange={(e) => setRefundFormData({ ...refundFormData, uzs: e.target.value })} />
              </div>
              {/* Shown only once an amount is typed, so an ordinary cash refund looks exactly as
                  it did. A sale paid by perechisleniye is refunded out of the bank here. */}
              {(parseFloat(refundFormData.uzs) || 0) > 0 && (
                <AccountSelect
                  id="refund-uzs-account"
                  currency="UZS"
                  value={refundFormData.uzs_account}
                  onChange={(v) => setRefundFormData({ ...refundFormData, uzs_account: v })}
                />
              )}
              <div className="form-group">
                <label>{t('refundForm.usdRefund')}</label>
                <AmountInput currency="USD" placeholder="0"
                  value={refundFormData.usd}
                  onChange={(e) => setRefundFormData({ ...refundFormData, usd: e.target.value })} />
              </div>
              {(parseFloat(refundFormData.usd) || 0) > 0 && (
                <AccountSelect
                  id="refund-usd-account"
                  currency="USD"
                  value={refundFormData.usd_account}
                  onChange={(v) => setRefundFormData({ ...refundFormData, usd_account: v })}
                />
              )}
            </div>
            {/*
              Shown only when the two sides differ. The cashier says where the difference goes
              instead of confirming a dialog: a confirmation recorded that somebody clicked, this
              records which line of the books the money landed on.
            */}
            {refundGapNeedsClassification && (
              <div className="returns-refund-difference">
                <div className="returns-refund-difference__head">
                  <strong>
                    {refundGap > 0
                      ? t('refundForm.payingLessBy', {
                          amount: formatDisplayAmount(Math.abs(refundGap), refundMeta.sc),
                        })
                      : t('refundForm.payingMoreBy', {
                          amount: formatDisplayAmount(Math.abs(refundGap), refundMeta.sc),
                        })}
                  </strong>
                  <div className="returns-refund-difference__hint">
                    {t('refundForm.classifyHint')}
                  </div>
                </div>
                <label className="returns-refund-difference__option">
                  <input
                    type="checkbox"
                    checked={refundDifference.pl}
                    onChange={(e) =>
                      setRefundDifference((prev) => ({ ...prev, pl: e.target.checked }))
                    }
                  />
                  <span>{t('refundForm.takeToProfitLoss')}</span>
                </label>
                <label className="returns-refund-difference__option">
                  <input
                    type="checkbox"
                    checked={refundDifference.fx}
                    onChange={(e) =>
                      setRefundDifference((prev) => ({ ...prev, fx: e.target.checked }))
                    }
                  />
                  <span>{t('refundForm.takeToConversionDifference')}</span>
                </label>
                {refundDifference.pl && refundDifference.fx && (
                  <div className="returns-refund-difference__amount">
                    <label>
                      {t('refundForm.profitLossShare', { currency: refundMeta.sc })}
                    </label>
                    <AmountInput
                      placeholder={Math.abs(refundGap).toFixed(2)}
                      currency={refundMeta.sc}
                      value={refundDifference.plAmount}
                      onChange={(e) =>
                        setRefundDifference((prev) => ({ ...prev, plAmount: e.target.value }))
                      }
                    />
                    <small>
                      {t('refundForm.remainderGoesToConversion', {
                        amount: formatDisplayAmount(
                          Math.max(
                            Math.abs(refundGap) - (parseFloat(refundDifference.plAmount) || 0),
                            0,
                          ),
                          refundMeta.sc,
                        ),
                      })}
                    </small>
                  </div>
                )}
              </div>
            )}
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('table.markRefunded')}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={closeRefundForm}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      {/* Filters */}
      {!showRefundForm && (
        <FilterPanel title={t('filters.title')} filters={filters} style={{ marginBottom: '16px' }}>
        <div className="filter-toolbar">
          <div className="filter-field">
            <label>{t('filters.categoryType')}</label>
            <select
              value={filters.category_type}
              onChange={(e) => setFilters({ ...filters, category_type: e.target.value })}
            >
              <option value="">{t('filters.allTypes')}</option>
              {returnCategoryTypes.map((value) => (
                <option key={value} value={value}>
                  {categoryTypeLabel(value)}
                </option>
              ))}
            </select>
          </div>
          <ProductCatalogFilterFields
            filters={filters}
            onFiltersChange={setFilters}
            options={getCascadedFilterOptions(returns, filters, (r) => r.product_detail, null, (ret, _excl) => {
              if (filters.year) {
                const y = String(appZoneYearOf(ret.return_date));
                if (y !== filters.year) return false;
              }
              if (filters.month) {
                const m = String(appZoneMonthOf(ret.return_date));
                if (m !== filters.month) return false;
              }
              return true;
            })}
            t={t}
            fieldLabels={{
              category: t('filters.category'),
              brand: t('filters.brand'),
              model: t('filters.model'),
              size: t('filters.size'),
              color: t('filters.color'),
            }}
            emptyLabels={{
              category: t('form.allCategories'),
              brand: t('filters.allBrands'),
              model: t('filters.allModels'),
              size: t('filters.allSizes'),
              color: t('filters.allColors'),
            }}
          />
          <div className="filter-field">
            <label>{t('filters.reason')}</label>
            <select
              value={filters.reason}
              onChange={(e) => setFilters({ ...filters, reason: e.target.value })}
            >
              <option value="">{t('filters.allReasons')}</option>
              {['defective', 'wrong_size', 'wrong_item', 'customer_request', 'other'].map((value) => (
                <option key={value} value={value}>{t(`reasons.${value}`)}</option>
              ))}
            </select>
          </div>
          {(() => {
            const dateOpts = getCascadedDateOptions(returns, filters, (r) => r.return_date, (r) => r.product_detail);
            return (
              <>
                <div className="filter-field">
                  <label>{t('filters.year')}</label>
                  <select
                    value={filters.year}
                    onChange={(e) => setFilters({ ...filters, year: e.target.value })}
                  >
                    <option value="">{t('filters.allYears')}</option>
                    {dateOpts.years.map((y) => (
                      <option key={y} value={y}>{y}</option>
                    ))}
                  </select>
                </div>
                <div className="filter-field">
                  <label>{t('filters.month')}</label>
                  <select
                    value={filters.month}
                    onChange={(e) => setFilters({ ...filters, month: e.target.value })}
                  >
                    <option value="">{t('filters.allMonths')}</option>
                    {dateOpts.months.map((m) => {
                      const mo = monthOptions.find((o) => o.value === m);
                      return (
                        <option key={m} value={m}>{mo ? mo.label : m}</option>
                      );
                    })}
                  </select>
                </div>
              </>
            );
          })()}
          <div className="filter-toolbar__actions">
            <button
              type="button"
              className="btn-edit"
              onClick={() =>
                setFilters({
                  category_type: '',
                  category: [],
                  brand: [],
                  model: [],
                  sizes: [],
                  color: [],
                  reason: '',
                  year: '',
                  month: '',
                })
              }
            >
              {t('filters.clearAll')}
            </button>
          </div>
        </div>
        </FilterPanel>
      )}

      <div className="table-card">
        <div className="table-card__toolbar">
          <TableDownloadButton
            tableRef={tableRef}
            filename="qaytarilgan"
            rowCount={filteredReturns.length}
          />
        </div>
        <div className="data-table-scroll">
        <table className="data-table" ref={tableRef}>
          <thead>
            <tr>
              <SortableTh columnId="id" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.id')}
              </SortableTh>
              <th>{t('table.actions')}</th>
              <SortableTh columnId="refund_status" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.refundStatus')}
              </SortableTh>
              <SortableTh columnId="category_type" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.categoryType')}
              </SortableTh>
              <SortableTh columnId="category" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.category')}
              </SortableTh>
              <SortableTh columnId="brand" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.brand')}
              </SortableTh>
              <SortableTh columnId="model" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.model')}
              </SortableTh>
              <SortableTh columnId="size" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.size')}
              </SortableTh>
              <SortableTh columnId="color" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.color')}
              </SortableTh>
              <SortableTh columnId="sale" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.sale')}
              </SortableTh>
              <SortableTh columnId="customer" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.customer')}
              </SortableTh>
              <SortableTh columnId="phone" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.phone')}
              </SortableTh>
              <SortableTh columnId="quantity" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.quantity')}
              </SortableTh>
              <SortableTh columnId="reason" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.reason')}
              </SortableTh>
              <SortableTh columnId="refund_uzs" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.refundUzs')}
              </SortableTh>
              <SortableTh columnId="refund_usd" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.refundUsd')}
              </SortableTh>
              <SortableTh columnId="notes" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.notes')}
              </SortableTh>
              <SortableTh columnId="processed_by" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.processedBy')}
              </SortableTh>
              <SortableTh columnId="return_date" sortCol={returnsSort.sortCol} sortDir={returnsSort.sortDir} onSort={returnsSort.onHeaderClick}>
                {t('table.date')}
              </SortableTh>
            </tr>
          </thead>
          <tbody>
            {filteredReturns.length === 0 ? (
              <tr>
                <td colSpan="19" style={{ textAlign: 'center' }}>
                  {t('table.noRows')}
                </td>
              </tr>
            ) : (
              displayReturns.map((returnItem) => (
                <tr key={returnItem.id}>
                  <td>#{returnItem.id}</td>
                  <td>
                    {returnItem.refund_status === 'not_refunded' && canMarkRefunded && (
                      <button
                        className="btn-status"
                        onClick={() => handleMarkRefunded(returnItem.id)}
                      >
                        {t('table.markRefunded')}
                      </button>
                    )}
                  </td>
                  <td>
                    <span className={`status-badge ${returnItem.refund_status === 'refunded' ? 'completed' : 'pending'}`}>
                      {t(`refundStatus.${returnItem.refund_status}`, { defaultValue: returnItem.refund_status })}
                    </span>
                  </td>
                  <td>
                    {categoryTypeLabel(returnItem.product_detail?.category_type) || (
                      <span style={{ color: '#999' }}>—</span>
                    )}
                  </td>
                  <td>{returnItem.product_detail?.category || <span style={{ color: '#999' }}>—</span>}</td>
                  <td>{returnItem.product_detail?.brand || '-'}</td>
                  <td>{returnItem.product_detail?.model || '-'}</td>
                  <td><strong>{returnItem.product_detail?.size || '-'}</strong></td>
                  <td><strong>{returnItem.product_detail?.color || '-'}</strong></td>
                  <td>
                    {returnItem.sale ? t('table.saleRef', { id: returnItem.sale }) : '-'}
                  </td>
                  <td>{returnItem.customer_detail?.name || <span style={{ color: '#bbb' }}>—</span>}</td>
                  <td>{returnItem.customer_detail?.telephone || <span style={{ color: '#bbb' }}>—</span>}</td>
                  <td>
                    {formatQuantity(returnItem.quantity, unitLabelFor(returnItem))}
                  </td>
                  <td>{t(`reasons.${returnItem.reason}`, { defaultValue: returnItem.reason })}</td>
                  <td>
                    {(() => { const v = (parseFloat(returnItem.refund_uzs_cash) || 0) + (parseFloat(returnItem.refund_uzs_card) || 0); return v > 0 ? <span style={{ color: '#4caf50' }}>{v.toLocaleString()} UZS</span> : <span style={{ color: '#bbb' }}>—</span>; })()}
                  </td>
                  <td>
                    {(() => { const v = (parseFloat(returnItem.refund_usd_cash) || 0) + (parseFloat(returnItem.refund_usd_card) || 0); return v > 0 ? <span style={{ color: '#4caf50' }}>${v.toFixed(2)}</span> : <span style={{ color: '#bbb' }}>—</span>; })()}
                  </td>
                  <td>{returnItem.notes || <span style={{ color: '#bbb' }}>—</span>}</td>
                  <td>{returnItem.processed_by_detail?.username || '-'}</td>
                  <td>{formatAppDateTime(returnItem.return_date)}</td>
                </tr>
              ))
            )}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan="12" style={{ textAlign: 'right' }}>
                {t('table.total')}
              </td>
              <td style={{ fontWeight: 600 }}>
                {Object.keys(returnColumnTotals.quantitiesByUnit).some((u) => u !== UNIT_PIECE)
                  ? formatByUnit(returnColumnTotals.quantitiesByUnit)
                  : returnColumnTotals.quantity.toLocaleString()}
              </td>
              <td>—</td>
              <td style={{ fontWeight: 600 }}>
                {returnColumnTotals.uzs > 0 ? `${returnColumnTotals.uzs.toLocaleString()} UZS` : '—'}
              </td>
              <td style={{ fontWeight: 600 }}>
                {returnColumnTotals.usd > 0 ? `$${returnColumnTotals.usd.toFixed(2)}` : '—'}
              </td>
              <td colSpan="3">—</td>
            </tr>
          </tfoot>
        </table>
        </div>
      </div>
    </div>
  );
};

export default Returns;

