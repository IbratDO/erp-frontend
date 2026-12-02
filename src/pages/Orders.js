import {
  allowsDecimal,
  formatQuantity,
  parseQuantity,
  positiveQuantity,
  QUANTITY_ERRORS,
  quantityStep,
  subtractQuantities,
  UNIT_PIECE,
} from '../utils/quantity';
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import api from '../utils/api';
import apiGetAll from '../utils/fetchAllPages';
import { formatDisplayAmount, cashBalanceTotalByCurrency, formatInsufficientLedgerMessage } from '../utils/currencyFormat';
import {
  isOperationalSenior,
  isPurchasingAgent,
  PURCHASING_AGENT_SUPPLIER_COUNTRY,
} from '../utils/permissions';
import { uniqueSupplierCountriesFromOrdersAndProducts } from '../utils/supplierCountries';
import { uniqueSupplierCargosFromOrders } from '../utils/supplierCargo';
import { prefillPayOrderSimpleTotals } from '../utils/orderPayPrefill';
import { getCachedProducts } from '../utils/catalogCache';
import {
  numOrZero,
  plannedSellingSummary,
  plannedSellingUzsSummary,
  plannedSupplierPerUnit,
  plannedSupplierUzsPerUnit,
  plannedSupplierTotal,
  plannedSupplierPaymentTotals,
} from '../utils/orderPlannedPricing';
import './TablePage.css';
import {
  categoryTypeLabel as sharedCategoryTypeLabel,
  productCategoryTypeOptions,
  useProductCategoryTypes,
} from '../utils/productCategoryTypes';
import SortableTh from '../components/SortableTh';
import { usePermissions } from '../hooks/usePermissions';
import ProductCatalogFilterFields from '../components/ProductCatalogFilterFields';
import FormSearchableSelect from '../components/FormSearchableSelect';
import { matchesProductCatalogFilters, getCascadedFilterOptions, getCascadedDateOptions } from '../utils/productFilterUtils';
import CustomerSearchableSelect from '../components/CustomerSearchableSelect';
import { useClientTableSort, compareForSort } from '../utils/tableSort';
import { buildOrderDisplayRows, aggregateGroupOrders, orderLikeForDisplayRow, cargoPoolTotals, cargoUnitCosts } from '../utils/orderGroupDisplay';
import useAppTranslation from '../hooks/useAppTranslation';
import PageTitle from '../components/PageTitle';
import { formatAppDateTime, formatAppNumber } from '../utils/localeFormat';
import AmountInput from '../components/AmountInput';
import AccountSelect from '../components/AccountSelect';
import {
  allocateOrderAdvance, orderLineTotals, lineCostTotals,
} from '../utils/orderAdvanceAllocation';
import orderLineTravelled, { cargoPoolCompanions } from '../utils/cargoLineTravelled';
import {
  ORDER_TERMINAL_STATUSES,
  availableGroupSteps,
  availableOrderSteps,
  showMarkAsOrderedAction,
  showMarkAsReceivedAction,
} from '../utils/orderWorkflowSteps';
import ActionButton from '../components/ActionButton';
import Modal, { WIDE } from '../components/Modal';
import BusyForm, { SubmitButton } from '../components/BusyForm';
import FilterPanel from '../components/FilterPanel';
import TableDownloadButton from '../components/TableDownloadButton';
import { appZoneMonthOf, appZoneYearOf } from '../utils/appTimeZone';

const categoryTypeLabel = (value, t) =>
  sharedCategoryTypeLabel(value, (key, opts) => t(key, { ns: 'orders', ...opts }));

const orderTypeShortLabel = (orderType, t) => {
  if (orderType === 'stock') return t('types.stock_short', { ns: 'orders' });
  if (orderType === 'on_demand') return t('types.on_demand_short', { ns: 'orders' });
  return orderType || '—';
};

function formatOrderStatus(status, tStatus) {
  if (tStatus) return tStatus(status, 'order');
  return String(status ?? '').replace(/_/g, ' ');
}

/** Colour of the "9 / 10" quantity badge, by how the short delivery ended up. */
const SHORTFALL_BADGE_COLORS = {
  pending: '#ff9800',
  refunded: '#4caf50',
  written_off: '#f44336',
};

/**
 * Quantity cell: plain count normally, "received / ordered" plus a badge when a delivery
 * came up short, so an under-delivered line is obvious without opening anything.
 */
function renderQuantityCell(ordered, received, shortfallStatus, t, unit) {
  // `Number`, never `parseInt`: 98.2 of 100.5 kg must not read as 98 of 100.
  const orderedNum = Number(ordered) || 0;
  const receivedNum = received === null || received === undefined ? null : Number(received);
  // A kg/g/m figure says its unit; a piece count reads exactly as it always did.
  const show = (n) => (allowsDecimal(unit) ? formatQuantity(n, unit) : formatQuantity(n));
  if (receivedNum === null || receivedNum === orderedNum) {
    return <>{show(orderedNum)}</>;
  }
  const missing = Number(formatQuantity(subtractQuantities(orderedNum, receivedNum)));
  const color = SHORTFALL_BADGE_COLORS[shortfallStatus] || SHORTFALL_BADGE_COLORS.pending;
  const titleKey = {
    pending: 'batch.shortfallPending',
    refunded: 'batch.shortfallRefunded',
    written_off: 'batch.shortfallWrittenOff',
  }[shortfallStatus] || 'batch.shortfallPending';
  return (
    <span title={t(titleKey, { ns: 'orders', count: missing })}>
      <strong>{show(receivedNum)}</strong>
      <span style={{ color: '#999' }}> / {show(orderedNum)}</span>
      <span
        style={{
          marginLeft: '6px',
          padding: '1px 5px',
          borderRadius: '8px',
          backgroundColor: color,
          color: '#fff',
          fontSize: '0.75em',
          whiteSpace: 'nowrap',
        }}
      >
        {t('batch.shortfallBadge', { ns: 'orders', count: missing })}
      </span>
    </span>
  );
}

/** Open pipeline first; finished rows (inventory / sold / cancelled) sink to the bottom. */
/** Advance paid in both currencies at once. Mirrors `finance_utils.ADVANCE_MIXED`. */
const ADVANCE_MIXED = 'MIXED';

/** True when an order carries a customer advance, in either currency. */
const orderHasAdvance = (o) =>
  (parseFloat(o?.advance_payment_amount) || 0) > 0
  || (parseFloat(o?.advance_payment_amount_uzs) || 0) > 0;

/**
 * An advance as text. A mixed one prints both legs rather than one converted figure: what
 * the customer handed over is two amounts, and a single converted number would move with the
 * rate even though their money did not.
 */
const formatOrderAdvance = (o) => {
  if ((o?.advance_payment_currency || '') === ADVANCE_MIXED) {
    return `${formatDisplayAmount(o.advance_payment_amount, 'USD')} + ${formatDisplayAmount(
      o.advance_payment_amount_uzs, 'UZS',
    )}`;
  }
  return formatDisplayAmount(o?.advance_payment_amount, o?.advance_payment_currency || 'USD');
};

const ORDER_OPEN_STATUS_RANK = {
  order_created: 0,
  ordered: 1,
  order_paid: 2,
  received: 3,
};

function compareActiveOrdersFirst(a, b) {
  const aDone = ORDER_TERMINAL_STATUSES.has(a.status) ? 1 : 0;
  const bDone = ORDER_TERMINAL_STATUSES.has(b.status) ? 1 : 0;
  if (aDone !== bDone) return aDone - bDone;
  if (!aDone) {
    const ra = ORDER_OPEN_STATUS_RANK[a.status] ?? 99;
    const rb = ORDER_OPEN_STATUS_RANK[b.status] ?? 99;
    if (ra !== rb) return ra - rb;
  }
  return 0;
}

function payTotalsMatchPlanned(expUzs, expUsd, uzsCash, uzsCard, usdCash, usdCard) {
  const inUzs = (uzsCash || 0) + (uzsCard || 0);
  const inUsd = (usdCash || 0) + (usdCard || 0);
  const tolUzs = 0.501;
  const tolUsd = 0.015;
  return (
    Math.abs(expUzs - inUzs) <= tolUzs && Math.abs(expUsd - inUsd) <= tolUsd
  );
}

/** Planned cargo amounts on the order (before this payment). */
function plannedCargoPaymentTotals(order) {
  if (!order) return { uzs: 0, usd: 0 };
  const uzs = numOrZero(order.cargo_cost_uzs);
  const usd = numOrZero(order.cargo_cost_usd);
  return { uzs, usd };
}

/**
 * Cargo pay form: single UZS field + single USD field (Option A rolls into *_cash buckets).
 * @returns {false} if user cancels.
 */
function confirmCargoPaymentIfNeeded(order, uzsEntered, usdEntered, t) {
  const uz = Number(uzsEntered) || 0;
  const us = Number(usdEntered) || 0;
  const { uzs: expZ, usd: expD } = plannedCargoPaymentTotals(order);

  if (payTotalsMatchPlanned(expZ, expD, uz, 0, us, 0)) {
    return true;
  }

  if (uz + us === 0) {
    const hadPlannedCargo = expZ + expD > 0;
    const msg = hadPlannedCargo
      ? t('confirm.cargoZeroWithPlanned', {
          uzs: formatDisplayAmount(expZ, 'UZS'),
          usd: formatDisplayAmount(expD, 'USD'),
        })
      : t('confirm.cargoZeroNoPlanned');

    return window.confirm(msg);
  }

  return window.confirm(
    t('confirm.cargoMismatch', {
      plannedUzs: formatDisplayAmount(expZ, 'UZS'),
      plannedUsd: formatDisplayAmount(expD, 'USD'),
      enteredUzs: formatDisplayAmount(uz, 'UZS'),
      enteredUsd: formatDisplayAmount(us, 'USD'),
    }),
  );
}

/**
 * “Pay for the order” / supplier cost: compares form UZS + USD totals to planned supplier legs.
 * @returns {false} if user cancels.
 */
function confirmOrderPayTotalsIfMismatch(order, uzsEntered, usdEntered, t) {
  const uz = Number(uzsEntered) || 0;
  const us = Number(usdEntered) || 0;
  const { uzs: expZ, usd: expD } = plannedSupplierPaymentTotals(order);
  if (payTotalsMatchPlanned(expZ, expD, uz, 0, us, 0)) {
    return true;
  }

  return window.confirm(
    t('confirm.orderPayMismatch', {
      plannedUzs: formatDisplayAmount(expZ, 'UZS'),
      plannedUsd: formatDisplayAmount(expD, 'USD'),
      enteredUzs: formatDisplayAmount(uz, 'UZS'),
      enteredUsd: formatDisplayAmount(us, 'USD'),
    }),
  );
}

function formatOrderPaymentAmounts(uzs, usd) {
  if (uzs <= 0 && usd <= 0) return '$0.00';
  const parts = [];
  if (uzs > 0) parts.push(formatDisplayAmount(uzs, 'UZS'));
  if (usd > 0) parts.push(formatDisplayAmount(usd, 'USD'));
  return parts.length ? parts.join(' + ') : '$0.00';
}

function formatOrderDueAmount(order, t) {
  const { uzs, usd } = plannedSupplierPaymentTotals(order);
  if (uzs <= 0 && usd <= 0) {
    return t('confirm.noPlannedSupplierCost');
  }
  return formatOrderPaymentAmounts(uzs, usd);
}

function orderDueUnitDetail(order, t) {
  const qi = (Number(order?.ordered_quantity) || 0);
  if (qi <= 0) return '';
  const { uzs, usd } = plannedSupplierPaymentTotals(order);
  if (uzs > 0) {
    return t('confirm.unitDetailUzs', {
      perUnit: formatDisplayAmount(uzs / qi, 'UZS'),
      qty: qi,
    });
  }
  if (usd > 0) {
    const pu = parseFloat(order.cost_per_unit);
    if (Number.isFinite(pu) && pu > 0) {
      return t('confirm.unitDetailUsd', {
        perUnit: formatDisplayAmount(pu, 'USD'),
        qty: qi,
      });
    }
  }
  return '';
}

/** Client eShop orders: always confirm before paying (due vs entered). @returns {false} if user cancels. */
function confirmClientOrderPay(order, uzsEntered, usdEntered, t) {
  const uz = Number(uzsEntered) || 0;
  const us = Number(usdEntered) || 0;
  const productLabel = order?.product_detail
    ? productOrderPickerLabel(order.product_detail, t)
    : t('confirm.productFallback', { id: order?.product ?? '?' });
  const customerLine = order?.customer_detail?.name
    ? t('confirm.customerLine', { name: order.customer_detail.name })
    : '';
  const notesRaw = String(order?.client_eshop_notes || '').trim();
  const notesLine = notesRaw
    ? t('confirm.clientNotesLine', {
        notes: notesRaw.length > 120 ? `${notesRaw.slice(0, 120)}…` : notesRaw,
      })
    : '';

  return window.confirm(
    t('confirm.clientPay', {
      id: order?.id ?? '?',
      product: productLabel,
      qty: order?.ordered_quantity ?? '—',
      customer: customerLine,
      notes: notesLine,
      due: formatOrderDueAmount(order, t),
      unitDetail: orderDueUnitDetail(order, t),
      paying: formatOrderPaymentAmounts(uz, us),
    }),
  );
}

function productOrderPickerLabel(p, t) {
  if (!p) return '';
  const bits = [
    p.brand,
    p.model,
    p.size ? t('form.sizeLabel', { size: p.size }) : null,
    p.color,
  ].filter(Boolean);
  return bits.join(' · ');
}

/**
 * Where most orders come from, so it is what a new line starts on.
 *
 * A constant rather than the string typed into `newBatchLine`, because the default has to be a slug
 * the dropdown actually offers. Typed in by hand it would be one edit away from a line that opens
 * showing a value absent from its own option list -- which renders as free text and submits
 * perfectly happily, so nothing would complain.
 */
const DEFAULT_ESHOP_SLUG = 'bozor';

const BUILTIN_ESHOP_SLUGS = new Set([
  DEFAULT_ESHOP_SLUG,
  'zalando',
  'best_secret',
  'adidas',
  'unidays',
  'nike',
  'asos',
  'other',
  'client',
]);

function isClientEshopSlug(eshop) {
  return String(eshop || '').trim().toLowerCase() === 'client';
}

/** Built-in slug → table / display label */
const KNOWN_ESHOP_LABELS = {
  bozor: 'Bozor',
  zalando: 'Zalando',
  best_secret: 'Best Secret',
  adidas: 'Adidas',
  unidays: 'UniDays',
  nike: 'Nike',
  asos: 'ASOS',
  other: 'Other',
  client: 'Client',
};

function formatEshopDisplay(eshop, t) {
  const raw = String(eshop ?? '').trim();
  if (!raw) return '';
  const key = raw.toLowerCase();
  if (KNOWN_ESHOP_LABELS[key]) {
    return t(`eshops.${key}`, { ns: 'orders', defaultValue: KNOWN_ESHOP_LABELS[key] });
  }
  return raw;
}

function orderSellingUsdPerUnitForSort(order) {
  const qi = (Number(order.ordered_quantity) || 0);
  const ud = numOrZero(order.selling_usd_cash) + numOrZero(order.selling_usd_card);
  if (qi > 0 && ud > 0) return ud / qi;
  const legacyPu = parseFloat(order.selling_price);
  const hasLegacy =
    order.selling_price != null &&
    order.selling_price !== '' &&
    !Number.isNaN(legacyPu) &&
    legacyPu > 0;
  return hasLegacy ? legacyPu : 0;
}

function orderCostPerUnitForSort(order) {
  const qi = (Number(order.ordered_quantity) || 1);
  const uzs = numOrZero(order.supplier_cost_uzs_cash) + numOrZero(order.supplier_cost_uzs_card);
  const usdTot = parseFloat(order.cost_total) || 0;
  const usdPu = parseFloat(order.cost_per_unit) || 0;
  if (usdTot > 0 && uzs <= 0 && !Number.isNaN(usdPu)) return usdPu;
  if (uzs > 0 && usdTot <= 0) return uzs / qi;
  return 0;
}

/** Main orders grid — must match `<SortableTh columnId>` values. Actions excluded. */
const ORDER_SORT_ACCESSORS = {
  id: (o) => Number(o.id) || 0,
  status: (o) => String(o.status ?? '').toLowerCase(),
  category_type: (o) => String(o.product_detail?.category_type ?? '').toLowerCase(),
  category: (o) => String(o.product_detail?.category ?? '').toLowerCase(),
  brand: (o) => String(o.product_detail?.brand ?? '').toLowerCase(),
  model: (o) => String(o.product_detail?.model ?? '').toLowerCase(),
  size: (o) => String(o.product_detail?.size ?? '').toLowerCase(),
  color: (o) => String(o.product_detail?.color ?? '').toLowerCase(),
  supplier_country: (o) => String(o.supplier_country ?? '').toLowerCase(),
  supplier_cargo: (o) => String(o.supplier_cargo ?? '').toLowerCase(),
  eshop: (o) => String(o.eshop ?? '').toLowerCase(),
  order_type: (o) => String(o.order_type ?? '').toLowerCase(),
  customer: (o) => String(o.customer_detail?.name ?? '').toLowerCase(),
  qty: (o) => (Number(o.ordered_quantity) || 0),
  weight: (o) => parseFloat(o.weight) || 0,
  selling_price_unit: (o) => orderSellingUsdPerUnitForSort(o),
  selling_price_unit_uzs: (o) => {
    const qi = positiveQuantity(o.ordered_quantity);
    return (numOrZero(o.selling_uzs_cash) + numOrZero(o.selling_uzs_card)) / qi;
  },
  cost_per_unit: (o) => orderCostPerUnitForSort(o),
  cost_per_unit_uzs: (o) => {
    const qi = positiveQuantity(o.ordered_quantity);
    return (numOrZero(o.supplier_cost_uzs_cash) + numOrZero(o.supplier_cost_uzs_card)) / qi;
  },
  total_cost: (o) => parseFloat(o.cost_total) || 0,
  order_uzs: (o) =>
    (parseFloat(o.order_payment_uzs_cash) || 0) + (parseFloat(o.order_payment_uzs_card) || 0),
  order_usd: (o) =>
    (parseFloat(o.order_payment_usd_cash) || 0) + (parseFloat(o.order_payment_usd_card) || 0),
  cargo_uzs: (o) =>
    (parseFloat(o.cargo_payment_uzs_cash) || 0) + (parseFloat(o.cargo_payment_uzs_card) || 0),
  cargo_usd: (o) =>
    (parseFloat(o.cargo_payment_usd_cash) || 0) + (parseFloat(o.cargo_payment_usd_card) || 0),
  created_by: (o) => String(o.created_by_detail?.username ?? '').toLowerCase(),
  ordered_note: (o) =>
    String(`${o.ordered_note_role || ''} ${o.ordered_note || ''}`).toLowerCase(),
  order_date: (o) => new Date(o.order_date || o.created_at).getTime() || 0,
  // **The row's insertion moment, read straight off `created_at`.** Deliberately not through
  // `order_date`: that is a serializer method, and the whole point of this column is that it
  // cannot be redefined to follow the workflow the way `order_date` once was.
  created_at: (o) => new Date(o.created_at).getTime() || 0,
};

function formatOrderedNoteDisplay(order) {
  const note = String(order?.ordered_note || '').trim();
  if (!note) return '';
  const role = String(order?.ordered_note_role || '').trim();
  return role ? `${role} - ${note}` : note;
}
const Orders = () => {
  // The rendered table, so the download button can read exactly what is on the screen —
  // current filters, current sort, current columns. See utils/tableCsv.
  const tableRef = useRef(null);
  const { t, tStatus, monthOptions } = useAppTranslation(['orders', 'common', 'status', 'sales']);
  const uzsLabel = t('currency.uzs', { ns: 'common' });



  const regionChoices = useMemo(
    () =>
      [
        'andijan',
        'bukhara',
        'fergana',
        'jizzakh',
        'kashkadarya',
        'khorezm',
        'namangan',
        'navoi',
        'samarkand',
        'surkhandarya',
        'syrdarya',
        'tashkent_region',
        'karakalpakstan',
        'tashkent_city',
      ].map((value) => ({
        value,
        label: t(`regions.${value}`, { ns: 'sales' }),
      })),
    [t],
  );

  const orderStatusFilterOptions = useMemo(
    () => [
      { value: 'order_created', label: tStatus('order_created', 'order') },
      { value: 'ordered', label: tStatus('ordered', 'order') },
      { value: 'order_paid', label: tStatus('order_paid', 'order') },
      { value: 'received', label: tStatus('received', 'order') },
      { value: 'in_inventory', label: tStatus('in_inventory', 'order') },
      { value: 'cancelled', label: tStatus('cancelled', 'order') },
    ],
    [tStatus],
  );

  const { user, refreshUser, hasPermission, hasAnyPermission } = usePermissions();
  const canCreateOrder = hasPermission('orders.create');
  const canPayOrder = hasPermission('orders.pay_order');
  const canPayCargo = hasPermission('orders.pay_cargo');
  const canMoveInventory = hasPermission('orders.move_to_inventory');
  // Recording that a wired deposit has landed. `transfer.record_payment`, not an order code:
  // this is reading a bank statement, the same act as recording a receipt against a
  // perechisleniye sale, and it belongs to the role that work was built for. The server maps the
  // action to the same code -- this only decides whether the button is offered.
  const canReceiveAdvance = hasPermission('transfer.record_payment');
  const canSellProduct = hasPermission('orders.sell_product');
  const canUpdateStatus = hasPermission('orders.update_status');
  const canMarkAsOrdered = hasPermission('orders.mark_as_ordered');
  const canCancelOrder = hasPermission('orders.cancel');
  const canPostOrderStatus = hasAnyPermission(['orders.update_status', 'orders.move_to_inventory']);
  const canManageStockOrders = canUpdateStatus || isOperationalSenior(user);
  // Purchasing Agent must see stock + on-demand rows to mark Ordered.
  // Sales managers without stock workflow still see on-demand only.
  const canSeeStockOrders = canManageStockOrders || canMarkAsOrdered;
  /**
   * Columns the Purchasing Agent does not see.
   *
   * The role has two powers — look at Yaponiya orders, and confirm one was placed with the
   * supplier. What the shop paid, what it plans to sell for, who ordered it and for whom are
   * none of that job, and sixteen columns of it stood between them and the four that are.
   *
   * **This hides, it does not withhold.** The figures still arrive in the API response, so
   * anyone who opens the browser's network tab can read them. If they must genuinely never be
   * seen, the serializer has to leave them out for this role — say so and I'll do that instead.
   */
  const hiddenOrderColumns = useMemo(
    () => (isPurchasingAgent(user)
      ? new Set([
        'order_type', 'customer', 'qty', 'weight',
        'selling_price_unit', 'selling_price_unit_uzs',
        'cost_per_unit', 'cost_per_unit_uzs', 'total_cost',
        'order_uzs', 'order_usd',
        'cargo_uzs', 'cargo_usd', 'cargo_unit_uzs', 'cargo_unit_usd',
        'created_by',
      ])
      : new Set()),
    [user],
  );
  const showCol = useCallback((key) => !hiddenOrderColumns.has(key), [hiddenOrderColumns]);
  // 31 headers with Buyurtma turi, 30 without — counted from the table itself rather than
  // remembered, because the last two cargo columns were added without this being updated and
  // the empty-table row was two cells short ever since. Both numbers went up by one with
  // **Buyurtma berilgan sana**; so did `orderFooterLabelColSpan` below, because the new column
  // sits inside the span that footer label covers.
  const orderTableColumnCount = useMemo(() => {
    const base = canSeeStockOrders ? 31 : 30;
    let hidden = 0;
    for (const key of hiddenOrderColumns) {
      // Buyurtma turi only counts as removed if it was going to be there in the first place.
      if (key === 'order_type' && !canSeeStockOrders) continue;
      hidden += 1;
    }
    return base - hidden;
  }, [canSeeStockOrders, hiddenOrderColumns]);
  const orderFooterLabelColSpan = canSeeStockOrders ? 16 : 15;
  /** Ledger totals for pay flows and move-to-inventory advance refunds (not bare status updates). */
  const needsLedgerForPayments = canPayOrder || canPayCargo || canMoveInventory;

  useEffect(() => {
    if (user && (!Array.isArray(user.permissions) || user.permissions.length === 0)) {
      refreshUser();
    }
  }, [user, refreshUser]);
  const [orders, setOrders] = useState([]);
  const knownCategoryTypes = useProductCategoryTypes();
  const productCategoryTypes = useMemo(
    () =>
      productCategoryTypeOptions(
        orders,
        (key, opts) => t(key, { ns: 'orders', ...opts }),
        undefined,
        knownCategoryTypes,
      ),
    [orders, t, knownCategoryTypes],
  );
  const [filteredOrders, setFilteredOrders] = useState([]);
  const [balances, setBalances] = useState([]);
  const [balancesLoaded, setBalancesLoaded] = useState(false);
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  // False while the finished orders are still arriving behind the open ones. The footer totals
  // read this: a sum over half the rows is not a smaller number, it is the wrong one, and a
  // figure that climbs while somebody reads it looks like a fault rather than a page loading.
  const [ordersFullyLoaded, setOrdersFullyLoaded] = useState(false);
  const [filters, setFilters] = useState({
    category_type: '',
    category: [],
    brand: [],
    model: [],
    sizes: [],
    color: [],
    order_type: '',
    status: '',
    shortfall: '',
    supplier_cargo: '',
    customer: '',
    year: '',
    month: '',
  });
  const newBatchLine = useCallback(() => ({
    key: `${Date.now()}-${Math.random()}`,
    category_type: '',
    category: '',
    product: '',
    ordered_quantity: '1',
    cost_usd_per_unit: '',
    cost_uzs_per_unit: '',
    selling_usd_per_unit: '',
    selling_uzs_per_unit: '',
    // Prefilled, not blank. Every other eShop is still selectable, including Mijoz; this only
    // saves the pick on the common case. The field stays required, so a line can never be
    // submitted with no eShop at all.
    eshop: DEFAULT_ESHOP_SLUG,
    client_eshop_notes: '',
  }), []);
  const [showBatchForm, setShowBatchForm] = useState(false);
  const [batchCreating, setBatchCreating] = useState(false);
  const [batchShared, setBatchShared] = useState({
    order_type: 'stock',
    supplier_country: '',
    supplier_cargo: '',
    customer: '',
    // **One advance for the whole order**, not one per line. A customer hands over a single sum
    // and the shop works out what it covers; typing it per line asked the cashier to do that
    // division by hand, in their head, at the counter. `allocateOrderAdvance` does it at submit.
    //
    // Two amounts and no currency, as before: the server derives the label from which boxes
    // were used, so an order can never carry a currency its own columns contradict.
    advance_payment_amount: '',
    advance_payment_amount_uzs: '',
    // How the deposit was paid, and -- for a wire -- whether it has arrived yet. Added
    // 2026-11-28 on the owner's ask to allow perechisleniye on oldindan to'lov.
    //
    // `cash` by default, which is what this form has always sent and what the overwhelming
    // majority of deposits are. The arrival question is only asked for a wire: cash that has not
    // arrived is not a deposit, it is an order without one.
    advance_payment_type: 'cash',
    advance_is_received: true,
  });
  const [batchLines, setBatchLines] = useState([]);
  // What the order adds up to, shown under the lines. Quantity and cost in each currency; the
  // per-unit boxes are rates and are deliberately not summed.
  const batchTotals = useMemo(() => orderLineTotals(batchLines), [batchLines]);
  // How the advance would be divided, recomputed as the lines change so the cashier sees the
  // split before pressing anything. The same call is made again at submit -- deriving it twice
  // from the same inputs is cheaper than keeping a copy in state that can fall out of step.
  // Whether a wire is even possible: som in the box and no dollars. The server refuses a
  // dollar deposit agreed as a wire -- a dollar figure settled in som would freeze a rate onto
  // the record with nothing carrying the exposure -- so the option is greyed rather than offered
  // and then refused.
  const advanceIsSomOnly = useMemo(() => {
    const usd = parseFloat(batchShared.advance_payment_amount) || 0;
    const uzs = parseFloat(batchShared.advance_payment_amount_uzs) || 0;
    return uzs > 0 && usd <= 0;
  }, [batchShared.advance_payment_amount, batchShared.advance_payment_amount_uzs]);

  const batchAdvanceSplit = useMemo(
    () => allocateOrderAdvance(batchLines, {
      usd: batchShared.advance_payment_amount,
      uzs: batchShared.advance_payment_amount_uzs,
    }),
    [batchLines, batchShared.advance_payment_amount, batchShared.advance_payment_amount_uzs],
  );

  const [paymentFormData, setPaymentFormData] = useState({
    orderId: null,
    uzs: '',
    usd: '',
    // Phase 2: which account each currency's leg leaves. Blank is the historical route.
    uzs_account: '',
    usd_account: '',
    is_pay_order: false,
    is_received_and_pay: false,
    status_notes: '',
  });
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  
  const [cargoFormData, setCargoFormData] = useState({
    orderId: null,
    uzs: '',
    usd: '',
    uzs_account: '',
    usd_account: '',
    weight: '',
    // Ids of items that came in the same delivery and have not paid their freight. Only used
    // to warn — this form settles the one line it was opened for, whatever else is listed.
    sharedWith: [],
  });
  const [showCargoForm, setShowCargoForm] = useState(false);
  const [markOrderedFormData, setMarkOrderedFormData] = useState({
    orderId: null,
    notes: '',
  });
  const [showMarkOrderedForm, setShowMarkOrderedForm] = useState(false);

  const [showMarkOrderedGroupForm, setShowMarkOrderedGroupForm] = useState(false);
  const [markOrderedGroupData, setMarkOrderedGroupData] = useState({
    groupId: null,
    notes: '',
  });

  const [showCargoGroupForm, setShowCargoGroupForm] = useState(false);
  // One freight bill leaves one account however many lines it covers, so the picker is
  // group-level. **An account is not a quantity** -- there is nothing to apportion, unlike the
  // bill itself, which splits by weight.
  const [cargoGroupData, setCargoGroupData] = useState({
    groupId: null, uzs: '', usd: '', uzs_account: '', usd_account: '', weightTotal: '', lines: [],
  });

  const [showPayOrderGroupForm, setShowPayOrderGroupForm] = useState(false);
  // Same rule for the supplier bill: named once, used by every line. The server already
  // accepted these two keys -- `pay_order_group` spreads them into each line -- and nothing
  // on screen could send them until now.
  const [payOrderGroupData, setPayOrderGroupData] = useState({
    groupId: null, uzs_account: '', usd_account: '', lines: [],
  });

  // Mark-as-received: the physical count happens here, so the quantity is captured per line
  // rather than assumed equal to what was ordered. `groupId` is set for a whole-shipment
  // receipt, otherwise a single line is counted.
  const [showReceiveForm, setShowReceiveForm] = useState(false);
  const [receiveData, setReceiveData] = useState({
    groupId: null,
    lines: [],
    note: '',
  });

  const [showMoveToInventoryForm, setShowMoveToInventoryForm] = useState(false);
  const [moveToInventoryData, setMoveToInventoryData] = useState({
    orderId: null,
    return_advance: false,
    /** Which cash ledger leg to debit when refunding advance (UZS vs USD buckets). */
    return_payment_currency: 'USD',
    /** Editable refund amount when returning advance (defaults to booked advance when opening modal). */
    return_advance_amount: '',
  });
  
  const [customers, setCustomers] = useState([]);
  const [showCustomerForm, setShowCustomerForm] = useState(false);
  const [newCustomerData, setNewCustomerData] = useState({
    name: '',
    telephone: '+998',
    instagram: '',
    region: 'tashkent_city',
    notes: '',
  });
  
  // Notification state
  const [notification, setNotification] = useState({
    show: false,
    message: '',
    type: 'success', // 'success', 'error', 'info'
  });
  
  // Show notification helper
  const showNotification = (message, type = 'success') => {
    setNotification({ show: true, message, type });
    // Auto-hide after 5 seconds
    setTimeout(() => {
      setNotification({ show: false, message: '', type: 'success' });
    }, 5000);
  };
  
  const canViewCash = hasPermission('cash.view');
  const canViewProducts = hasPermission('products.view');
  const canViewCustomers = hasPermission('customers.view');

  useEffect(() => {
    fetchOrders();
    // Purchasing Agent (and similar) may use Orders without products/customers grants.
    // Catalog filters already use nested product_detail / customer_detail on each order.
    if (canViewProducts || canCreateOrder) {
      fetchProducts();
    }
    if (canViewCustomers || canCreateOrder) {
      fetchCustomers();
    }
    if (canViewCash || needsLedgerForPayments) {
      fetchBalances();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  const fetchBalances = async () => {
    try {
      const response = await apiGetAll('/cash-balance/');
      setBalances(response.data.results || response.data);
      setBalancesLoaded(true);
    } catch (error) {
      console.error('Error fetching balances:', error);
      setBalancesLoaded(false);
    }
  };

  /**
   * What is available for a leg of a payment.
   *
   * **The account has to be passed in.** Without it this sums cash and card — the spendable
   * buckets, the bank deliberately absent — so an order the bank could pay for twice over was
   * refused by this page with the money in plain view on Pul balansi, and the user never
   * reached the server's own account check. That was live from the day the Hisob pickers
   * shipped: the pickers were added and the pre-flight beside them was not told about them.
   *
   * It is the same fault slice 7 found in the refund form. The rule is that a page checking
   * affordability must look in the pocket the debit will actually open.
   */
  const getAvailableBalance = (currency, account = '') =>
    cashBalanceTotalByCurrency(balances, currency, account);

  /** Skip client-side ledger check when balances could not be loaded (e.g. no cash.view). */
  const ledgerHasFunds = (currency, required, account = '') => {
    if (!required || required <= 0) return true;
    if (!balancesLoaded) return true;
    return getAvailableBalance(currency, account) >= required;
  };

  const fetchCustomers = async () => {
    try {
      const response = await apiGetAll('/customers/', { params: { lite: 1 } });
      setCustomers(response.data.results || response.data);
    } catch (error) {
      console.error('Error fetching customers:', error);
    }
  };
  
  const handleCreateCustomer = async (e) => {
    e.preventDefault();
    if (!newCustomerData.telephone.trim()) {
      showNotification(t('notifications.telephoneRequired'), 'error');
      return;
    }
    try {
      const response = await api.post('/customers/', { ...newCustomerData });
      await fetchCustomers();
      setBatchShared((prev) => ({ ...prev, customer: response.data.id }));
      setShowCustomerForm(false);
      setNewCustomerData({ name: '', telephone: '+998', instagram: '', region: 'tashkent_city', notes: '' });
    } catch (error) {
      console.error('Error creating customer:', error);
      showNotification(error.response?.data?.error || t('notifications.createCustomerError'), 'error');
    }
  };

  /**
   * Record that the wired deposit has landed, for each line still waiting on it.
   *
   * One deposit is split across an order's lines and each line carries its own flag, so a group
   * takes one press per waiting line. Sequential rather than parallel: each posts money, and a
   * failure half way should stop rather than race the rest in.
   *
   * No account is sent, so the server books the bank -- which is what was promised. A picker here
   * would be the right next step if a customer ever walks in with notes instead; the endpoint
   * already accepts one.
   */
  const receiveAdvances = async (lines) => {
    let done = 0;
    for (const line of lines || []) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await api.post(`/orders/${line.id}/confirm_advance_received/`, {});
        done += 1;
      } catch (error) {
        const d = error.response?.data;
        showNotification(d?.error || t('notifications.advanceReceiveError', { ns: 'orders' }), 'error');
        break;
      }
    }
    if (done > 0) {
      showNotification(t('notifications.advanceReceived', { ns: 'orders', count: done }), 'success');
      fetchOrders();
    }
  };

  const fetchOrders = async () => {
    try {
      // Two passes, in the order the shop cares about. Orders still moving through the supplier
      // pipeline come first, so the rows with a button waiting appear at once; everything already
      // shelved, sold or cancelled follows behind.
      //
      // `lite` throughout: the slim row drops the supplier-cost columns the table never shows,
      // and answers "sold?" and "ever received?" for the whole page at once instead of asking
      // the database twice per order.
      setOrdersFullyLoaded(false);
      const openRes = await apiGetAll('/orders/', { params: { lite: 1, open: 1 } });
      const openOrders = openRes.data.results || openRes.data;
      setOrders(openOrders);
      applyFilters(openOrders);
      setLoading(false);

      const doneRes = await apiGetAll('/orders/', { params: { lite: 1, open: 0 } });
      const doneOrders = doneRes.data.results || doneRes.data;
      const allOrders = [...openOrders, ...doneOrders];
      setOrders(allOrders);
      applyFilters(allOrders);
      setOrdersFullyLoaded(true);
    } catch (error) {
      console.error('Error fetching orders:', error);
      // Whatever arrived is all there is going to be, so let the totals describe it rather than
      // leaving the footer showing "—" for ever.
      setOrdersFullyLoaded(true);
    } finally {
      setLoading(false);
    }
  };



  const eshopOptions = useMemo(() => [
    // First, because it is the default: the value a line opens on should be the one at the top of
    // the list it came from, or the list reads as though something else was expected.
    { value: DEFAULT_ESHOP_SLUG, label: t('eshops.bozor', { ns: 'orders' }) },
    { value: 'zalando', label: t('eshops.zalando', { ns: 'orders' }) },
    { value: 'best_secret', label: t('eshops.best_secret', { ns: 'orders' }) },
    { value: 'adidas', label: t('eshops.adidas', { ns: 'orders' }) },
    { value: 'unidays', label: t('eshops.unidays', { ns: 'orders' }) },
    { value: 'nike', label: t('eshops.nike', { ns: 'orders' }) },
    { value: 'asos', label: t('eshops.asos', { ns: 'orders' }) },
    ...[...new Set(
      orders
        .map((o) => o.eshop)
        .filter((e) => e && !BUILTIN_ESHOP_SLUGS.has(String(e).toLowerCase()))
    )].sort().map((eshop) => ({ value: eshop, label: eshop })),
    { value: 'client', label: t('eshops.client', { ns: 'orders' }) },
    { value: 'other', label: t('eshops.other', { ns: 'orders' }) },
  ], [orders, t]);

  const customerFilterOptions = useMemo(() => {
    const map = new Map();
    for (const c of customers) {
      if (c?.id != null) map.set(c.id, c);
    }
    for (const o of orders) {
      const d = o.customer_detail;
      if (d?.id != null && !map.has(d.id)) map.set(d.id, d);
    }
    return [...map.values()].sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }),
    );
  }, [customers, orders]);

  /**
   * The carriers that actually appear in the orders, rather than a fixed list.
   *
   * It is a free-text field on the order — "Tez Cargo", "Sof Impex", "Abu Sahiy" today — so the
   * only honest set of choices is whatever has been typed. A new carrier shows up in the filter
   * the moment the first order names it.
   */
  const supplierCargoFilterOptions = useMemo(() => {
    const seen = new Set();
    for (const o of orders) {
      const name = String(o.supplier_cargo || '').trim();
      if (name) seen.add(name);
    }
    return [...seen].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [orders]);

  const applyFilters = (ordersList) => {
    let filtered = ordersList;

    // Purchasing Agent: only orders with exact supplier country "Yaponiya".
    if (isPurchasingAgent(user)) {
      filtered = filtered.filter(
        (order) => order.supplier_country === PURCHASING_AGENT_SUPPLIER_COUNTRY,
      );
    }

    if (!canSeeStockOrders) {
      filtered = filtered.filter((order) => order.order_type !== 'stock');
    }
    
    if (filters.category_type) {
      filtered = filtered.filter(
        (order) => order.product_detail?.category_type === filters.category_type,
      );
    }
    filtered = filtered.filter((order) => matchesProductCatalogFilters(order.product_detail, filters));
    if (filters.order_type) {
      filtered = filtered.filter(order => order.order_type === filters.order_type);
    }
    if (filters.status) {
      filtered = filtered.filter(order => order.status === filters.status);
    }
    if (filters.shortfall === 'pending') {
      filtered = filtered.filter((order) => order.shortfall_status === 'pending');
    }
    if (filters.supplier_cargo) {
      filtered = filtered.filter(
        (order) => String(order.supplier_cargo || '').trim() === filters.supplier_cargo,
      );
    }
    if (filters.customer) {
      if (filters.customer === '__none__') {
        filtered = filtered.filter((order) => !order.customer && !order.customer_detail?.id);
      } else {
        const customerId = parseInt(filters.customer, 10);
        filtered = filtered.filter(
          (order) =>
            order.customer === customerId ||
            order.customer_detail?.id === customerId,
        );
      }
    }
    // **The date filters read `created_at`, never `order_date`.** "Show me August's orders"
    // means the ones *placed* in August; `order_date` follows the last thing that happened to
    // the order, so filtering by it would put a July order in September's list because that is
    // when the goods turned up.
    if (filters.year) {
      filtered = filtered.filter(order => {
      // At the shop's clock: a row stamped near midnight belongs to the same month for
      // everybody, rather than to whichever month the reader's own calendar was on.
        const orderYear = appZoneYearOf(order.created_at);
        return orderYear.toString() === filters.year;
      });
    }
    if (filters.month) {
      filtered = filtered.filter(order => {
        const orderMonth = appZoneMonthOf(order.created_at);
        return orderMonth.toString() === filters.month;
      });
    }
    
    setFilteredOrders(filtered);
  };

  useEffect(() => {
    if (orders.length > 0) {
      applyFilters(orders);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, user?.role_code]);

  const orderSort = useClientTableSort(ORDER_SORT_ACCESSORS);

  const [expandedOrderGroups, setExpandedOrderGroups] = useState(() => new Set());
  const toggleOrderGroup = (groupId) => {
    setExpandedOrderGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const orderDisplayRows = useMemo(
    () => buildOrderDisplayRows(filteredOrders, orders),
    [filteredOrders, orders],
  );

  const sortedFilteredOrders = useMemo(() => {
    const rows = orderDisplayRows;
    if (!rows?.length) return rows;
    // An explicit header click sorts the whole table by that column and nothing else.
    // Grouping open orders above finished ones here would pin the pipeline to the top and
    // leave the click only reordering rows *within* each group, which is not what the
    // header promises. That grouping stays the default view below, for no active sort.
    if (orderSort.sortCol && ORDER_SORT_ACCESSORS[orderSort.sortCol]) {
      const get = ORDER_SORT_ACCESSORS[orderSort.sortCol];
      const sign = orderSort.sortDir === 'desc' ? -1 : 1;
      return [...rows].sort((a, b) => {
        const oa = orderLikeForDisplayRow(a);
        const ob = orderLikeForDisplayRow(b);
        const byColumn = compareForSort(get(oa), get(ob)) * sign;
        if (byColumn !== 0) return byColumn;
        // Ties keep a stable, predictable order instead of drifting between renders.
        return (oa.id ?? 0) - (ob.id ?? 0);
      });
    }
    return [...rows].sort((a, b) => {
      const oa = orderLikeForDisplayRow(a);
      const ob = orderLikeForDisplayRow(b);
      const active = compareActiveOrdersFirst(oa, ob);
      if (active !== 0) return active;
      // `created_at`, so the table's own order is stable. Sorting the default view by a date
      // that moves means the rows reshuffle as orders are worked on, under whoever is reading
      // them. Clicking the Sana heading still sorts by the moving date -- that is a choice the
      // reader made, not one made for them.
      const ta = new Date(oa.created_at).getTime() || 0;
      const tb = new Date(ob.created_at).getTime() || 0;
      return tb - ta;
    });
  }, [orderDisplayRows, orderSort]);

  const orderColumnTotals = useMemo(() => {
    const list = filteredOrders;
    if (!list.length) {
      return {
        quantity: 0,
        weight: 0,
        costTotal: 0,
        avgCostPerUnit: 0,
        avgSellingPerUnitOrdered: 0,
        orderUzsCash: 0,
        orderUzsCard: 0,
        orderUsdCash: 0,
        orderUsdCard: 0,
        cargoUzsCash: 0,
        cargoUzsCard: 0,
        cargoUsdCash: 0,
        cargoUsdCard: 0,
        orderUzs: 0,
        orderUsd: 0,
        cargoUzs: 0,
        cargoUsd: 0,
      };
    }
    let quantity = 0;
    let weight = 0;
    let costTotal = 0;
    let orderUzsCash = 0;
    let orderUzsCard = 0;
    let orderUsdCash = 0;
    let orderUsdCard = 0;
    let cargoUzsCash = 0;
    let cargoUzsCard = 0;
    let cargoUsdCash = 0;
    let cargoUsdCard = 0;
    let qtyUsdSelling = 0;
    let sumUsdPlannedSelling = 0;
    for (const o of list) {
      const qi = (Number(o.ordered_quantity) || 0);
      quantity += qi;
      weight += parseFloat(o.weight) || 0;
      costTotal += parseFloat(o.cost_total) || 0;
      const ud = numOrZero(o.selling_usd_cash) + numOrZero(o.selling_usd_card);
      const legacyPu = parseFloat(o.selling_price);
      const hasLegacy = o.selling_price != null && o.selling_price !== '' && !Number.isNaN(legacyPu) && legacyPu > 0;
      if (qi > 0 && ud > 0) {
        sumUsdPlannedSelling += ud;
        qtyUsdSelling += qi;
      } else if (qi > 0 && hasLegacy) {
        sumUsdPlannedSelling += legacyPu * qi;
        qtyUsdSelling += qi;
      }
      orderUzsCash += parseFloat(o.order_payment_uzs_cash) || 0;
      orderUzsCard += parseFloat(o.order_payment_uzs_card) || 0;
      orderUsdCash += parseFloat(o.order_payment_usd_cash) || 0;
      orderUsdCard += parseFloat(o.order_payment_usd_card) || 0;
      cargoUzsCash += parseFloat(o.cargo_payment_uzs_cash) || 0;
      cargoUzsCard += parseFloat(o.cargo_payment_uzs_card) || 0;
      cargoUsdCash += parseFloat(o.cargo_payment_usd_cash) || 0;
      cargoUsdCard += parseFloat(o.cargo_payment_usd_card) || 0;
    }
    return {
      quantity,
      weight,
      costTotal,
      avgCostPerUnit: quantity > 0 ? costTotal / quantity : 0,
      avgSellingPerUnitOrdered:
        qtyUsdSelling > 0 && sumUsdPlannedSelling > 0 ? sumUsdPlannedSelling / qtyUsdSelling : 0,
      orderUzsCash,
      orderUzsCard,
      orderUsdCash,
      orderUsdCard,
      cargoUzsCash,
      cargoUzsCard,
      cargoUsdCash,
      cargoUsdCard,
      orderUzs: orderUzsCash + orderUzsCard,
      orderUsd: orderUsdCash + orderUsdCard,
      cargoUzs: cargoUzsCash + cargoUzsCard,
      cargoUsd: cargoUsdCash + cargoUsdCard,
    };
  }, [filteredOrders]);

  const fetchProducts = async () => {
    try {
      const list = await getCachedProducts(api);
      setProducts(list);
    } catch (error) {
      console.error('Error fetching products:', error);
    }
  };

  const addBatchLine = () => setBatchLines((lines) => [...lines, newBatchLine()]);

  const removeBatchLine = (key) => {
    setBatchLines((lines) => (lines.length <= 1 ? lines : lines.filter((l) => l.key !== key)));
  };

  const updateBatchLine = (key, field, value) => {
    setBatchLines((lines) =>
      lines.map((l) => {
        if (l.key !== key) return l;
        if (field === 'category_type') {
          return { ...l, category_type: value, category: '', product: '' };
        }
        if (field === 'category') {
          return { ...l, category: value, product: '' };
        }
        if (field === 'product') {
          const product = products.find((p) => String(p.id) === String(value));
          const psp = product ? parseFloat(product.selling_price) : NaN;
          return {
            ...l,
            product: value,
            selling_usd_per_unit: psp > 0 && !Number.isNaN(psp) ? psp.toFixed(2) : l.selling_usd_per_unit,
          };
        }
        return { ...l, [field]: value };
      })
    );
  };

  const handleBatchSubmit = async (e) => {
    e.preventDefault();
    if (batchCreating) return;
    const withProduct = batchLines.filter((l) => l.product);
    if (withProduct.length === 0) {
      showNotification(t('notifications.selectProductQty'), 'error');
      return;
    }
    const isOnDemand = batchShared.order_type === 'on_demand';
    if (isOnDemand) {
      const cId = parseInt(batchShared.customer, 10);
      if (!batchShared.customer || Number.isNaN(cId)) {
        showNotification(t('notifications.selectCustomerOnDemand'), 'error');
        return;
      }
    }
    for (const l of withProduct) {
      // In the product's own unit: 100.5 kg is an order, 2.5 pieces is a typing mistake. Refused,
      // never rounded; the server checks the same rule again.
      const unit = products.find((p) => String(p.id) === String(l.product))?.unit;
      const parsedQty = parseQuantity(l.ordered_quantity, unit);
      if (parsedQty.error) {
        showNotification(
          parsedQty.error === QUANTITY_ERRORS.notANumber || parsedQty.error === QUANTITY_ERRORS.zero
            ? t('notifications.selectProductQty')
            : t(parsedQty.error, { ns: 'common' }),
          'error',
        );
        return;
      }
      // Neither price is a commitment at this point. Selling price is a plan — plenty of
      // stock is ordered before anyone decides what it will go for, and the real price is
      // set at the sale. Cost is the same: the supplier's figure is often not settled when
      // the order goes in, and the amount actually handed over is entered per line later at
      // Pay Order, which is what the books use. Requiring a guess here only invited a wrong
      // number that someone then had to remember to correct.
      if (!String(l.eshop || '').trim()) {
        showNotification(t('notifications.selectEshop'), 'error');
        return;
      }
      if (isClientEshopSlug(l.eshop) && !String(l.client_eshop_notes || '').trim()) {
        showNotification(t('notifications.clientNotesRequired'), 'error');
        return;
      }
    }

    // **The advance is checked against the whole order, because that is now what it is.**
    //
    // The per-line checks these replace asked the same questions of one line at a time, which
    // was the right shape while the cashier typed a figure per line and is the wrong shape for
    // one shared sum: an advance that is fine for the order can exceed any single line in it.
    if (isOnDemand) {
      const advanceUsd = parseFloat(batchShared.advance_payment_amount) || 0;
      const advanceUzs = parseFloat(batchShared.advance_payment_amount_uzs) || 0;
      const totals = orderLineTotals(withProduct);
      // Both boxes filled: comparing the two legs against the order needs today's rate, which
      // this page does not hold. A guess could disagree with the server and block a valid
      // order, so the server is the only judge there and its message surfaces here.
      const bothCurrencies = advanceUsd > 0 && advanceUzs > 0;
      if (!bothCurrencies && advanceUsd > 0 && advanceUsd > totals.sellingUsd + 0.01) {
        showNotification(
          t('notifications.advanceExceedsSelling', {
            total: formatDisplayAmount(totals.sellingUsd, 'USD'),
          }),
          'error',
        );
        return;
      }
      if (!bothCurrencies && advanceUzs > 0 && totals.sellingUzs <= 0) {
        // A som advance against a dollar-priced order is allowed -- the server permits it --
        // but the two cannot be compared without a rate, so it is worth a second look.
        const ok = window.confirm(
          t('confirm.advanceUzs', {
            amount: formatDisplayAmount(advanceUzs, 'UZS'),
            selling: formatDisplayAmount(totals.sellingUsd, 'USD'),
          }),
        );
        if (!ok) return;
      }
      if (!bothCurrencies && advanceUzs > 0 && totals.sellingUzs > 0
        && advanceUzs > totals.sellingUzs + 1) {
        showNotification(
          t('notifications.advanceExceedsSelling', {
            total: formatDisplayAmount(totals.sellingUzs, 'UZS'),
          }),
          'error',
        );
        return;
      }
    }
    if (!batchShared.supplier_country.trim()) {
      showNotification(t('notifications.selectCountry'), 'error');
      return;
    }

    // Apportioned over the lines that actually carry a product, in their own order, so the
    // shares line up with `items` below index for index.
    const advanceShares = isOnDemand
      ? allocateOrderAdvance(withProduct, {
        usd: batchShared.advance_payment_amount,
        uzs: batchShared.advance_payment_amount_uzs,
      }).shares
      : [];

    const items = withProduct.map((l, idx) => {
      const qty = (Number(l.ordered_quantity) || 0);
      const sellingUsd = parseFloat(l.selling_usd_per_unit) || 0;
      const sellingUzs = parseFloat(l.selling_uzs_per_unit) || 0;
      const costUsd = parseFloat(l.cost_usd_per_unit) || 0;
      const costUzs = parseFloat(l.cost_uzs_per_unit) || 0;
      // Both legs travel; a line paid partly in each is one order, not two. The model already
      // keeps the four buckets apart, so nothing here has to convert anything.
      return {
        product: parseInt(l.product, 10),
        ordered_quantity: qty,
        eshop: l.eshop || '',
        client_eshop_notes: isClientEshopSlug(l.eshop) ? String(l.client_eshop_notes || '').trim() : '',
        selling_uzs_cash: sellingUzs * qty,
        selling_uzs_card: 0,
        selling_usd_cash: sellingUsd * qty,
        selling_usd_card: 0,
        supplier_cost_uzs_cash: costUzs * qty,
        supplier_cost_uzs_card: 0,
        supplier_cost_usd_cash: costUsd * qty,
        supplier_cost_usd_card: 0,
        ...(isOnDemand ? {
          // This line's share of the order's one advance. No currency is sent:
          // `encode_advance_legs` derives it from the two amounts, so an order can never carry
          // a label its own columns contradict.
          advance_payment_amount: advanceShares[idx]?.usd || 0,
          advance_payment_amount_uzs: advanceShares[idx]?.uzs || 0,
          // Per line **and** on the envelope below. The serializer reads this one when it
          // validates that a wire is som; `apply_advance_arrival` reads the envelope. Sending
          // only one of the two is how the two layers come to disagree about the same deposit.
          advance_payment_type: batchShared.advance_payment_type || 'cash',
        } : {}),
      };
    });

    try {
      setBatchCreating(true);
      const { data } = await api.post('/orders/batch_create/', {
        order_type: batchShared.order_type,
        supplier_country: batchShared.supplier_country || null,
        supplier_cargo: batchShared.supplier_cargo?.trim() || null,
        ...(isOnDemand ? {
          customer: parseInt(batchShared.customer, 10),
          // One deposit for the whole order, so one method and one answer about whether it has
          // arrived -- read from the envelope by `apply_advance_arrival`, which is shared with
          // the single-order path.
          advance_payment_type: batchShared.advance_payment_type || 'cash',
          is_received: batchShared.advance_is_received !== false,
        } : {}),
        items,
      });
      showNotification(data.message || t('batch.created', { ns: 'orders', count: data.count }), 'success');
      setShowBatchForm(false);
      setBatchShared({
        order_type: canManageStockOrders ? 'stock' : 'on_demand',
        supplier_country: '',
        supplier_cargo: '',
        customer: '',
        // Named rather than left to fall out as `undefined`: the next order must not inherit
        // the last one's advance, and that is too important to rest on an omission.
        advance_payment_amount: '',
        advance_payment_amount_uzs: '',
        advance_payment_type: 'cash',
        advance_is_received: true,
      });
      setBatchLines([newBatchLine()]);
      fetchOrders();
    } catch (error) {
      console.error('Error batch-creating orders:', error);
      const d = error.response?.data;
      showNotification(d?.error || t('notifications.createError'), 'error');
    } finally {
      setBatchCreating(false);
    }
  };

  const handleStatusUpdate = async (orderId, newStatus) => {
    try {
      if (!canPostOrderStatus) {
        showNotification(t('notifications.noStatusPermission'), 'error');
        return;
      }
      await api.post(`/orders/${orderId}/update_status/`, {
        status: newStatus,
        notes: '',
      });
      await fetchOrders();
      showNotification(t('notifications.statusUpdated'), 'success');
    } catch (error) {
      console.error('Error updating status:', error);
      showNotification(error.response?.data?.error || error.response?.data?.detail || t('notifications.statusUpdateError'), 'error');
    }
  };

  /**
   * Per-unit supplier cost of an order line, as (usd, uzs).
   *
   * Mirrors the backend's `supplier_unit_cost_from_order`: the amounts actually paid once
   * the order is settled, the planned buckets before that. Divided by the ORDERED quantity,
   * because that is what the money bought.
   */
  const orderSupplierUnitCost = (order) => {
    const ordered = (Number(order.ordered_quantity) || 0);
    if (ordered <= 0) return { usd: 0, uzs: 0 };
    if (order.order_is_paid) {
      return {
        usd: (numOrZero(order.order_payment_usd_cash) + numOrZero(order.order_payment_usd_card)) / ordered,
        uzs: (numOrZero(order.order_payment_uzs_cash) + numOrZero(order.order_payment_uzs_card)) / ordered,
      };
    }
    const plannedUsd = numOrZero(order.supplier_cost_usd_cash) + numOrZero(order.supplier_cost_usd_card);
    const plannedUzs = numOrZero(order.supplier_cost_uzs_cash) + numOrZero(order.supplier_cost_uzs_card);
    return {
      usd: (plannedUsd > 0 ? plannedUsd : numOrZero(order.cost_total)) / ordered,
      uzs: plannedUzs / ordered,
    };
  };

  const round2 = (n) => Math.round(n * 100) / 100;

  /** One editable row of the receive modal, pre-filled with the full ordered quantity. */
  const buildReceiveLine = (order) => ({
    orderId: order.id,
    label: `#${order.id} ${order.product_detail?.brand || ''} ${order.product_detail?.model || ''}`.trim(),
    ordered: (Number(order.ordered_quantity) || 0),
    received: String((Number(order.ordered_quantity) || 0)),
    // Decides whether 98.2 is a valid count and how the box steps.
    unit: order.product_detail?.unit || UNIT_PIECE,
    unitCost: orderSupplierUnitCost(order),
    // Nothing has been handed over yet on an unpaid order, so there is nothing to refund —
    // the missing units simply come off the bill instead.
    orderIsPaid: Boolean(order.order_is_paid),
    refunded: false,
    refundUzs: '',
    refundUsd: '',
    // Once the amount is typed by hand, autofill stops overwriting it.
    refundTouched: false,
  });

  /**
   * Fill the refund with what the missing units cost, matching the backend's own default
   * (`_shortfall_supplier_value`) so the pre-filled figure is the one it would have used
   * anyway. Left alone once the user has edited the amount themselves.
   */
  const withRefundAutofill = (line) => {
    if (line.refundTouched || !line.refunded) return line;
    const { value } = parseQuantity(line.received, line.unit, { allowZero: true });
    const missing = value == null ? 0 : subtractQuantities(line.ordered, Number(value));
    if (missing <= 0) return line;
    const usd = round2((line.unitCost?.usd || 0) * missing);
    const uzs = round2((line.unitCost?.uzs || 0) * missing);
    return {
      ...line,
      refundUsd: usd > 0 ? String(usd) : '',
      refundUzs: uzs > 0 ? String(uzs) : '',
    };
  };

  const openReceiveForm = (ordersToReceive, groupId = null) => {
    if (!canPostOrderStatus) {
      showNotification(t('notifications.noStatusPermission'), 'error');
      return;
    }
    if (!ordersToReceive.length) {
      showNotification(t('notifications.statusUpdateError'), 'error');
      return;
    }
    setReceiveData({ groupId, lines: ordersToReceive.map(buildReceiveLine), note: '' });
    setShowReceiveForm(true);
  };

  /*
   * Closing one of the stage dialogs.
   *
   * Each clears its own draft as well as hiding the dialog, so reopening it for a different order
   * starts blank rather than showing the last one's figures. That mattered less when these were
   * cards on the page — you could see what was in them — and matters more now that a dialog opens
   * over whatever you clicked.
   *
   * Named rather than written inline because each is used twice, by Cancel and by the dialog's
   * own X and Esc, and the two must do the same thing.
   */
  const closePaymentForm = () => {
    setShowPaymentForm(false);
    setPaymentFormData({
      orderId: null, uzs: '', usd: '', uzs_account: '', usd_account: '', is_pay_order: false,
      is_received_and_pay: false, status_notes: '',
    });
  };

  const closeMoveToInventoryForm = () => {
    setShowMoveToInventoryForm(false);
    setMoveToInventoryData({
      orderId: null, return_advance: false,
      return_payment_currency: 'USD', return_advance_amount: '',
    });
  };

  const closeCargoForm = () => {
    setShowCargoForm(false);
    setCargoFormData({
      orderId: null, uzs: '', usd: '', uzs_account: '', usd_account: '',
      weight: '', sharedWith: [],
    });
  };

  const closeMarkOrderedForm = () => {
    setShowMarkOrderedForm(false);
    setMarkOrderedFormData({ orderId: null, notes: '' });
  };

  const closeMarkOrderedGroupForm = () => {
    setShowMarkOrderedGroupForm(false);
    setMarkOrderedGroupData({ groupId: null, notes: '' });
  };

  const closeCargoGroupForm = () => {
    setShowCargoGroupForm(false);
    setCargoGroupData({
      groupId: null, uzs: '', usd: '', uzs_account: '', usd_account: '', weightTotal: '', lines: [],
    });
  };

  const closeReceiveForm = () => {
    setShowReceiveForm(false);
    setReceiveData({ groupId: null, lines: [], note: '' });
  };

  const closePayOrderGroupForm = () => {
    setShowPayOrderGroupForm(false);
    setPayOrderGroupData({ groupId: null, uzs_account: '', usd_account: '', lines: [] });
  };

  const closeCustomerForm = () => {
    setShowCustomerForm(false);
    setNewCustomerData({
      name: '', telephone: '+998', instagram: '', region: 'tashkent_city', notes: '',
    });
  };

  const handleMarkReceived = (orderId) => {
    const order = orders.find((o) => o.id === orderId);
    openReceiveForm(order ? [order] : []);
  };

  /**
   * Apply an edit to one receive line.
   *
   * A hand-typed refund amount marks the line as touched so `withRefundAutofill` backs off.
   * On the **first** such edit the other currency box is blanked as well, because whatever is
   * sitting in it is autofill the user never looked at — leaving it there submits both legs
   * and hands the money back twice.
   *
   * Only on the first edit, though. A supplier can genuinely settle across both currencies
   * ($5 and 60 000 soum against a $10 claim), and the backend nets that correctly, so once
   * the user has taken the fields over neither box is touched again and both stay editable.
   */
  const updateReceiveLine = (orderId, patch) => {
    const editsRefund = patch.refundUzs !== undefined || patch.refundUsd !== undefined;
    setReceiveData((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => {
        if (l.orderId !== orderId) return l;
        let taking = {};
        if (editsRefund) {
          taking = { refundTouched: true };
          if (!l.refundTouched) {
            // First manual edit — drop the untouched autofilled counterpart.
            if (patch.refundUzs !== undefined) taking.refundUsd = '';
            else taking.refundUzs = '';
          }
        }
        return withRefundAutofill({ ...l, ...patch, ...taking });
      }),
    }));
  };

  /** Shortfall fields for one line, or {} when everything arrived. */
  const receiveLinePayload = (line) => {
    // Exact, in the line's unit -- never truncated. The submit check below has refused anything
    // not valid for the unit, so `value` is always set here.
    const received = Number(parseQuantity(line.received, line.unit, { allowZero: true }).value);
    const payload = { received_quantity: received };
    if (received < line.ordered && line.refunded) {
      payload.shortfall_refunded = true;
      payload.shortfall_refund_uzs = line.refundUzs || 0;
      payload.shortfall_refund_usd = line.refundUsd || 0;
    }
    return payload;
  };

  const handleReceiveSubmit = async (e) => {
    e.preventDefault();
    for (const line of receiveData.lines) {
      // In the product's own unit; zero is an answer (nothing arrived); never more than ordered.
      const parsedReceived = parseQuantity(line.received, line.unit, {
        allowZero: true, maximum: line.ordered,
      });
      if (parsedReceived.error) {
        showNotification(
          parsedReceived.error === QUANTITY_ERRORS.notEnough
            ? t('batch.errReceivedQty', { ns: 'orders' })
            : t(parsedReceived.error, { ns: 'common' }),
          'error',
        );
        return;
      }
      const received = Number(parsedReceived.value);
      // A ticked refund box with no amount would silently close the shortfall for nothing.
      if (received < line.ordered && line.refunded) {
        const uzs = parseFloat(line.refundUzs) || 0;
        const usd = parseFloat(line.refundUsd) || 0;
        if (uzs <= 0 && usd <= 0) {
          showNotification(t('batch.errRefundAmount', { ns: 'orders' }), 'error');
          return;
        }
      }
    }

    try {
      const note = String(receiveData.note || '').trim();
      if (receiveData.groupId) {
        const lines = {};
        receiveData.lines.forEach((line) => {
          lines[String(line.orderId)] = { ...receiveLinePayload(line), shortfall_note: note };
        });
        await api.post('/orders/update_status_group/', {
          order_group: receiveData.groupId,
          status: 'received',
          lines,
        });
      } else {
        const line = receiveData.lines[0];
        await api.post(`/orders/${line.orderId}/update_status/`, {
          status: 'received',
          notes: '',
          shortfall_note: note,
          ...receiveLinePayload(line),
        });
      }
      setShowReceiveForm(false);
      setReceiveData({ groupId: null, lines: [], note: '' });
      await fetchOrders();
      showNotification(t('notifications.receivedSuccess'), 'success');
    } catch (error) {
      console.error('Error recording receipt:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.statusUpdateError'),
        'error',
      );
    }
  };

  const handleReceiveRemaining = async (order) => {
    const outstanding = (Number(order.shortfall_quantity) || 0);
    if (!window.confirm(t('confirm.receiveRemaining', { id: order.id, count: outstanding }))) return;
    try {
      await api.post(`/orders/${order.id}/receive_remaining/`, { quantity: outstanding });
      await fetchOrders();
      showNotification(t('notifications.receiveRemainingSuccess'), 'success');
    } catch (error) {
      console.error('Error receiving remaining items:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.shortfallError'),
        'error',
      );
    }
  };

  const handleResolveShortfall = async (order, resolution) => {
    const body = { resolution };
    // Nothing was paid, so neither closure moves money — both simply drop the missing units
    // off the bill. Promising a refund here would be a lie.
    if (!order.order_is_paid) {
      if (!window.confirm(t('confirm.dropFromBill', { id: order.id }))) return;
      try {
        await api.post(`/orders/${order.id}/resolve_shortfall/`, { resolution: 'refunded' });
        await fetchOrders();
        showNotification(t('notifications.shortfallResolved'), 'success');
      } catch (error) {
        console.error('Error resolving shortfall:', error);
        showNotification(
          error.response?.data?.error || error.response?.data?.detail || t('notifications.shortfallError'),
          'error',
        );
      }
      return;
    }
    if (resolution === 'refunded') {
      // Default to what the missing units cost; the backend recomputes if left blank.
      const perUnit = parseFloat(order.cost_per_unit) || 0;
      const amount = (perUnit * ((Number(order.shortfall_quantity) || 0))).toFixed(2);
      if (!window.confirm(t('confirm.markRefunded', { id: order.id, amount: `$${amount}` }))) return;
      body.usd = amount;
    } else if (!window.confirm(t('confirm.writeOff', { id: order.id }))) {
      return;
    }
    try {
      await api.post(`/orders/${order.id}/resolve_shortfall/`, body);
      await fetchOrders();
      showNotification(t('notifications.shortfallResolved'), 'success');
    } catch (error) {
      console.error('Error resolving shortfall:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.shortfallError'),
        'error',
      );
    }
  };

  const handleMarkAsOrdered = (orderId) => {
    if (!canMarkAsOrdered) {
      showNotification(t('notifications.noStatusPermission'), 'error');
      return;
    }
    const order = orders.find((o) => o.id === orderId);
    if (!order || !showMarkAsOrderedAction(order)) {
      showNotification(t('notifications.statusUpdateError'), 'error');
      return;
    }
    setMarkOrderedFormData({
      orderId,
      notes: order.ordered_note || '',
    });
    setShowMarkOrderedForm(true);
  };

  const handleMarkAsOrderedSubmit = async (e) => {
    e.preventDefault();
    const notes = String(markOrderedFormData.notes || '').trim();
    const order = orders.find((o) => o.id === markOrderedFormData.orderId);
    const notesRequired = order?.supplier_country === PURCHASING_AGENT_SUPPLIER_COUNTRY;
    if (notesRequired && !notes) {
      showNotification(t('notifications.orderedNoteRequired'), 'error');
      return;
    }
    try {
      if (!canMarkAsOrdered) {
        showNotification(t('notifications.noStatusPermission'), 'error');
        return;
      }
      await api.post(`/orders/${markOrderedFormData.orderId}/mark_as_ordered/`, {
        notes,
      });
      setShowMarkOrderedForm(false);
      setMarkOrderedFormData({ orderId: null, notes: '' });
      await fetchOrders();
      showNotification(t('notifications.statusUpdated'), 'success');
    } catch (error) {
      console.error('Error marking order as ordered:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.statusUpdateError'),
        'error',
      );
    }
  };

  const handlePayOrder = async (orderOrId) => {
    const orderId = typeof orderOrId === 'object' && orderOrId != null ? orderOrId.id : orderOrId;
    let order =
      (typeof orderOrId === 'object' && orderOrId != null ? orderOrId : null) ||
      orders.find((o) => Number(o.id) === Number(orderId));
    if (!order || ORDER_TERMINAL_STATUSES.has(order.status)) {
      showNotification(t('notifications.orderTerminalReadonly'), 'error');
      return;
    }
    // Refresh from API so prefill uses latest supplier / cost fields (list can be stale).
    try {
      const res = await api.get(`/orders/${orderId}/`);
      if (res?.data) order = res.data;
    } catch (err) {
      console.warn('Pay order: could not refresh order detail, using list row', err);
    }
    const pref = prefillPayOrderSimpleTotals(order);
    setPaymentFormData({
      orderId: order.id,
      uzs: pref.uzs,
      usd: pref.usd,
      is_pay_order: true,
      is_received_and_pay: false,
      status_notes: '',
    });
    setShowPaymentForm(true);
  };

  const handlePayCargo = async (orderId) => {
    const order = orders.find(o => o.id === orderId);
    if (!order || ORDER_TERMINAL_STATUSES.has(order.status)) {
      showNotification(t('notifications.orderTerminalReadonly'), 'error');
      return;
    }
    // Prefill from planned cargo cost (set via mark-as-ordered / edit cargo).
    // Do not gate on cargo_payment_currency — that is only set after a successful pay.
    const uzsNum = Number(order?.cargo_cost_uzs);
    const usdNum = Number(order?.cargo_cost_usd);
    const weightNum = Number(order?.weight);
    setCargoFormData({
      orderId: orderId,
      uzs: Number.isFinite(uzsNum) && uzsNum > 0 ? String(uzsNum) : '',
      usd: Number.isFinite(usdNum) && usdNum > 0 ? String(usdNum) : '',
      weight: Number.isFinite(weightNum) && weightNum > 0 ? String(weightNum) : '',
      // Whether there is a parcel to weigh at all — see utils/cargoLineTravelled, which is
      // the browser's copy of cargo_allocation_utils.line_travelled.
      travelled: orderLineTravelled(order, orders),
      sharedWith: cargoPoolCompanions(order, orders).map((o) => o.id),
    });
    setShowCargoForm(true);
  };

  const handleMarkAsOrderedGroup = (groupOrders) => {
    if (!canMarkAsOrdered) {
      showNotification(t('notifications.noStatusPermission'), 'error');
      return;
    }
    setMarkOrderedGroupData({ groupId: groupOrders[0].order_group, notes: '' });
    setShowMarkOrderedGroupForm(true);
  };

  const handleMarkAsOrderedGroupSubmit = async (e) => {
    e.preventDefault();
    const notes = String(markOrderedGroupData.notes || '').trim();
    const groupOrder = orders.find((o) => o.order_group === markOrderedGroupData.groupId);
    const notesRequired = groupOrder?.supplier_country === PURCHASING_AGENT_SUPPLIER_COUNTRY;
    if (notesRequired && !notes) {
      showNotification(t('notifications.orderedNoteRequired'), 'error');
      return;
    }
    try {
      await api.post('/orders/mark_as_ordered_group/', {
        order_group: markOrderedGroupData.groupId,
        notes,
      });
      setShowMarkOrderedGroupForm(false);
      setMarkOrderedGroupData({ groupId: null, notes: '' });
      await fetchOrders();
      showNotification(t('notifications.statusUpdated'), 'success');
    } catch (error) {
      console.error('Error marking group as ordered:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.statusUpdateError'),
        'error',
      );
    }
  };

  const handleMarkReceivedGroup = (groupId, groupOrders) => {
    openReceiveForm(groupOrders.filter((o) => showMarkAsReceivedAction(o)), groupId);
  };

  const handleSellProductGroup = async (groupId) => {
    if (!window.confirm(t('confirm.sellProductGroup'))) return;
    try {
      const { data } = await api.post('/orders/sell_product_group/', { order_group: groupId });
      await fetchOrders();
      showNotification(
        t('notifications.sellGroupSuccess', { count: data?.sale_ids?.length ?? 0 }),
        'success',
      );
    } catch (error) {
      console.error('Error selling group from order:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.statusUpdateError'),
        'error',
      );
    }
  };

  const handleMoveToInventoryGroupFromOrder = async (groupId) => {
    if (!window.confirm(t('confirm.moveGroupToInventory'))) return;
    try {
      const { data } = await api.post('/orders/move_to_inventory_from_order_group/', {
        order_group: groupId,
      });
      await fetchOrders();
      showNotification(
        t('notifications.moveGroupSuccess', { count: data?.order_ids?.length ?? 0 }),
        'success',
      );
    } catch (error) {
      console.error('Error moving group to inventory:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.statusUpdateError'),
        'error',
      );
    }
  };

  const handleCancelGroup = async (groupId) => {
    if (!canCancelOrder) {
      showNotification(t('notifications.noStatusPermission'), 'error');
      return;
    }
    if (!window.confirm(t('confirm.cancelGroup'))) return;
    try {
      await api.post('/orders/cancel_group/', { order_group: groupId, notes: '' });
      await fetchOrders();
      showNotification(t('notifications.groupCancelled'), 'success');
    } catch (error) {
      console.error('Error cancelling group:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.orderCancelError'),
        'error',
      );
    }
  };

  const handleMoveToInventoryGroup = async (groupId) => {
    try {
      const { data } = await api.post('/orders/update_status_group/', {
        order_group: groupId, status: 'in_inventory',
      });
      await fetchOrders();
      // The server steps over lines nothing arrived on and names them. That has to reach the
      // user: otherwise the count silently comes up short and the skipped line looks ignored
      // rather than deliberately left open for its shortfall to be resolved.
      const skipped = data?.skipped_order_ids?.length ? 'warning' : 'success';
      showNotification(data?.message || t('notifications.statusUpdated'), skipped);
    } catch (error) {
      console.error('Error moving group to inventory:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.statusUpdateError'),
        'error',
      );
    }
  };

  const handlePayCargoGroup = (groupOrders) => {
    // Cancelled lines never shipped, so they neither need a weight nor take a share of the
    // freight bill — showing them here only invites entering a weight for a phantom parcel.
    const shipped = groupOrders.filter((o) => o.status !== 'cancelled');
    if (!shipped.length) {
      showNotification(t('notifications.statusUpdateError'), 'error');
      return;
    }
    const groupId = shipped[0].order_group;
    const uzsNum = shipped.reduce((sum, o) => sum + (Number(o.cargo_cost_uzs) || 0), 0);
    const usdNum = shipped.reduce((sum, o) => sum + (Number(o.cargo_cost_usd) || 0), 0);
    const lines = shipped.map((o) => ({
      orderId: o.id,
      product_detail: o.product_detail,
      ordered_quantity: o.ordered_quantity,
      received_quantity: o.received_quantity,
      shortfall_status: o.shortfall_status,
      // Settled lines still belong to the shipment and still count toward the weight split,
      // but their weight is history now — shown, not editable.
      cargoIsPaid: Boolean(o.cargo_is_paid),
      // Freight is charged per RECEIVED unit, and only for goods that are actually here:
      // a line still at the supplier has never been on the carrier's scales and is not on
      // this parcel's bill. See utils/cargoLineTravelled.
      travelled: orderLineTravelled(o, orders),
      paidUzs:
        (Number(o.cargo_payment_uzs_cash) || 0) + (Number(o.cargo_payment_uzs_card) || 0),
      paidUsd:
        (Number(o.cargo_payment_usd_cash) || 0) + (Number(o.cargo_payment_usd_card) || 0),
      weight: o.weight != null ? String(o.weight) : '',
    }));
    setCargoGroupData({
      groupId,
      uzs: uzsNum > 0 ? String(uzsNum) : '',
      usd: usdNum > 0 ? String(usdNum) : '',
      weightTotal: weightToInputValue(sumLineWeights(lines)),
      lines,
    });
    setShowCargoGroupForm(true);
  };

  /** A line that never arrived weighs nothing here, whatever is still stored on it. */
  const cargoGroupLineWeight = (line) =>
    line?.travelled === false ? 0 : parseFloat(line?.weight) || 0;

  const sumLineWeights = (lines) =>
    lines.reduce((sum, l) => sum + cargoGroupLineWeight(l), 0);

  /** Trailing zeros in a controlled numeric field are noise; keep it short. */
  const weightToInputValue = (n) => (n > 0 ? String(Number(n.toFixed(2))) : '');

  const updateCargoGroupLineWeight = (orderId, value) => {
    setCargoGroupData((prev) => {
      const lines = prev.lines.map((l) => (l.orderId === orderId ? { ...l, weight: value } : l));
      // Editing a line drives the total, so the two can never disagree.
      return { ...prev, lines, weightTotal: weightToInputValue(sumLineWeights(lines)) };
    });
  };

  /**
   * Typing the shipment's total weight spreads it back down over the lines, keeping the
   * total and the per-line figures in agreement whichever end you type at.
   *
   * Lines whose cargo is already settled keep their recorded weight — it is history, and
   * the backend still counts it in the split — so only the remainder is shared out, in
   * proportion to whatever the editable lines already hold (evenly when they are blank).
   * The last editable line absorbs the rounding remainder so the column adds up exactly.
   */
  const updateCargoGroupTotalWeight = (value) => {
    setCargoGroupData((prev) => {
      const total = parseFloat(value);
      if (!Number.isFinite(total) || total <= 0) {
        // Mid-edit (empty or partial input): leave the lines alone rather than wiping
        // weights the user may have typed by hand.
        return { ...prev, weightTotal: value };
      }

      // Lines that never arrived are not weighed at all, so the shipment total is shared
      // out only over the parcels that actually travelled.
      const editable = prev.lines.filter(
        (l) => !cargoGroupLineLocked(l) && l.travelled !== false,
      );
      if (!editable.length) return { ...prev, weightTotal: value };

      const lockedSum = sumLineWeights(prev.lines.filter((l) => cargoGroupLineLocked(l)));
      const available = total - lockedSum;
      if (available <= 0) {
        // Total can't go below what the settled lines already weigh; flag it on submit.
        return { ...prev, weightTotal: value };
      }

      const currentSum = sumLineWeights(editable);
      const round2 = (n) => Math.round(n * 100) / 100;
      const shares = new Map();
      let used = 0;
      editable.forEach((l, i) => {
        const isLast = i === editable.length - 1;
        const share = isLast
          ? round2(available - used)
          : round2(
              currentSum > 0
                ? (available * cargoGroupLineWeight(l)) / currentSum
                : available / editable.length,
            );
        shares.set(l.orderId, share);
        used += share;
      });

      return {
        ...prev,
        weightTotal: value,
        lines: prev.lines.map((l) =>
          shares.has(l.orderId) ? { ...l, weight: weightToInputValue(shares.get(l.orderId)) } : l,
        ),
      };
    });
  };

  /** A settled line's weight is history: shown, not editable (only if it has one to show). */
  const cargoGroupLineLocked = (line) => line.cargoIsPaid && (parseFloat(line.weight) || 0) > 0;

  /**
   * Live preview of how cargo will be divided, mirroring the backend's weight split
   * (cargo_allocation_utils.allocate_cargo_for_pool). Shown before submitting so the
   * per-line landed cost is never a surprise after the money has moved.
   *
   * The divided figure is the whole shipment's freight — what you enter here *plus* what
   * was already paid on individual lines — because the backend re-splits the entire pool
   * by weight. That is why an already-paid line's share can still shift here. The last
   * line absorbs the rounding remainder so the column always adds up to the total exactly.
   */
  const cargoGroupSplit = useMemo(() => {
    const lines = cargoGroupData.lines || [];
    const enteredUzs = parseFloat(cargoGroupData.uzs) || 0;
    const enteredUsd = parseFloat(cargoGroupData.usd) || 0;
    const alreadyPaidUzs = lines.reduce((sum, l) => sum + (l.cargoIsPaid ? l.paidUzs || 0 : 0), 0);
    const alreadyPaidUsd = lines.reduce((sum, l) => sum + (l.cargoIsPaid ? l.paidUsd || 0 : 0), 0);
    const totalUzs = enteredUzs + alreadyPaidUzs;
    const totalUsd = enteredUsd + alreadyPaidUsd;

    const weights = lines.map((l) => cargoGroupLineWeight(l));
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);

    const round2 = (n) => Math.round(n * 100) / 100;
    const perLine = lines.map(() => ({ uzs: 0, usd: 0 }));
    // The rounding remainder goes to the last line that actually weighs something. Handing
    // it to the last line outright would dump the whole bill on a parcel that never arrived
    // whenever such a line happens to sit at the bottom of the list.
    const absorber = weights.reduce((last, w, i) => (w > 0 ? i : last), -1);

    if (totalWeight > 0) {
      let usedUzs = 0;
      let usedUsd = 0;
      lines.forEach((_, i) => {
        const isLast = i === absorber;
        perLine[i] = isLast
          ? { uzs: round2(totalUzs - usedUzs), usd: round2(totalUsd - usedUsd) }
          : {
              uzs: round2((totalUzs * weights[i]) / totalWeight),
              usd: round2((totalUsd * weights[i]) / totalWeight),
            };
        usedUzs += perLine[i].uzs;
        usedUsd += perLine[i].usd;
      });
    }

    return {
      perLine,
      totalWeight,
      totalUzs,
      totalUsd,
      hasAlreadyPaid: alreadyPaidUzs > 0 || alreadyPaidUsd > 0,
    };
  }, [cargoGroupData]);

  /**
   * True while the typed total and the per-line weights disagree. Normally impossible —
   * editing either end syncs the other — but it surfaces the two cases that cannot be
   * reconciled automatically: a half-typed total, and a total lower than what the
   * already-settled lines weigh.
   */
  const cargoGroupWeightMismatch = useMemo(() => {
    if (!showCargoGroupForm) return false;
    const typed = parseFloat(cargoGroupData.weightTotal);
    if (!Number.isFinite(typed)) {
      // A blank total on a shipment nobody has weighed yet is just an empty form; the
      // "weight is required" check covers that. Only complain once weights exist to contradict.
      return cargoGroupSplit.totalWeight > 0;
    }
    return Math.abs(typed - cargoGroupSplit.totalWeight) > 0.005;
  }, [showCargoGroupForm, cargoGroupData, cargoGroupSplit]);

  const handlePayCargoGroupSubmit = async (e) => {
    e.preventDefault();
    // Locked lines already carry a stored weight, so they can never be the missing one.
    const missingWeight = cargoGroupData.lines.some(
      (l) => !cargoGroupLineLocked(l)
        && l.travelled !== false
        && !(l.weight !== '' && l.weight != null && Number(l.weight) > 0),
    );
    if (missingWeight) {
      showNotification(t('batch.errWeightRequiredForCargo', { ns: 'orders' }), 'error');
      return;
    }
    if (cargoGroupWeightMismatch) {
      showNotification(
        t('batch.errWeightTotalMismatch', {
          ns: 'orders',
          sum: formatAppNumber(cargoGroupSplit.totalWeight),
        }),
        'error',
      );
      return;
    }
    try {
      const weights = {};
      for (const l of cargoGroupData.lines) {
        weights[l.orderId] = cargoGroupLineWeight(l);
      }
      await api.post('/orders/pay_cargo_group/', {
        order_group: cargoGroupData.groupId,
        uzs: cargoGroupData.uzs === '' ? 0 : Number(cargoGroupData.uzs) || 0,
        usd: cargoGroupData.usd === '' ? 0 : Number(cargoGroupData.usd) || 0,
        ...(cargoGroupData.uzs_account ? { uzs_account: cargoGroupData.uzs_account } : {}),
        ...(cargoGroupData.usd_account ? { usd_account: cargoGroupData.usd_account } : {}),
        weights,
      });
      setShowCargoGroupForm(false);
      setCargoGroupData({
      groupId: null, uzs: '', usd: '', uzs_account: '', usd_account: '', weightTotal: '', lines: [],
    });
      await fetchOrders();
      showNotification(t('notifications.statusUpdated'), 'success');
    } catch (error) {
      console.error('Error paying group cargo:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.statusUpdateError'),
        'error',
      );
    }
  };

  const handlePayOrderGroup = async (groupOrders) => {
    const groupId = groupOrders[0].order_group;
    const lines = await Promise.all(
      groupOrders.map(async (o) => {
        let order = o;
        try {
          const res = await api.get(`/orders/${o.id}/`);
          if (res?.data) order = res.data;
        } catch (err) {
          console.warn('Pay order group: could not refresh order detail, using list row', err);
        }
        const pref = prefillPayOrderSimpleTotals(order);
        return {
          orderId: order.id,
          product_detail: order.product_detail,
          ordered_quantity: order.ordered_quantity,
          received_quantity: order.received_quantity,
          shortfall_status: order.shortfall_status,
          uzs: pref.uzs,
          usd: pref.usd,
        };
      }),
    );
    setPayOrderGroupData({ groupId, lines });
    setShowPayOrderGroupForm(true);
  };

  const updatePayOrderGroupLine = (orderId, field, value) => {
    setPayOrderGroupData((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => (l.orderId === orderId ? { ...l, [field]: value } : l)),
    }));
  };

  /** What this bill comes to, per currency: the pickers and the ledger check share it. */
  const payOrderGroupTotals = useMemo(() => {
    let uzs = 0;
    let usd = 0;
    for (const l of payOrderGroupData.lines) {
      uzs += parseFloat(l.uzs) || 0;
      usd += parseFloat(l.usd) || 0;
    }
    return { uzs, usd };
  }, [payOrderGroupData.lines]);

  const handlePayOrderGroupSubmit = async (e) => {
    e.preventDefault();
    try {
      await fetchBalances();
      const { uzs: totalUzs, usd: totalUsd } = payOrderGroupTotals;
      const grpUzsAcct = payOrderGroupData.uzs_account || '';
      const grpUsdAcct = payOrderGroupData.usd_account || '';
      if (totalUzs > 0 && !ledgerHasFunds('UZS', totalUzs, grpUzsAcct)) {
        showNotification(formatInsufficientLedgerMessage('UZS', getAvailableBalance('UZS', grpUzsAcct), totalUzs), 'error');
        return;
      }
      if (totalUsd > 0 && !ledgerHasFunds('USD', totalUsd, grpUsdAcct)) {
        showNotification(formatInsufficientLedgerMessage('USD', getAvailableBalance('USD', grpUsdAcct), totalUsd), 'error');
        return;
      }
      await api.post('/orders/pay_order_group/', {
        order_group: payOrderGroupData.groupId,
        // Named once for the whole bill. Left off when blank, so a request nobody touched is
        // byte-identical to what this form sent before the picker existed.
        ...(grpUzsAcct ? { uzs_account: grpUzsAcct } : {}),
        ...(grpUsdAcct ? { usd_account: grpUsdAcct } : {}),
        lines: payOrderGroupData.lines.map((l) => ({
          order_id: l.orderId,
          uzs: parseFloat(l.uzs) || 0,
          usd: parseFloat(l.usd) || 0,
        })),
      });
      setShowPayOrderGroupForm(false);
      setPayOrderGroupData({ groupId: null, uzs_account: '', usd_account: '', lines: [] });
      await fetchOrders();
      showNotification(t('notifications.statusUpdated'), 'success');
    } catch (error) {
      console.error('Error paying group order cost:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.statusUpdateError'),
        'error',
      );
    }
  };

  const handleCancelOrder = async (orderId) => {
    if (!canCancelOrder) {
      showNotification(t('notifications.noCancelPermission'), 'error');
      return;
    }
    if (!window.confirm(t('confirm.cancelOrder', { id: orderId }))) {
      return;
    }
    try {
      await api.post(`/orders/${orderId}/cancel/`, { notes: '' });
      await fetchOrders();
      showNotification(t('notifications.orderCancelled'), 'success');
    } catch (error) {
      console.error('Error cancelling order:', error);
      showNotification(
        error.response?.data?.error || error.response?.data?.detail || t('notifications.orderCancelError'),
        'error',
      );
    }
  };

  const handlePaymentSubmit = async (e) => {
    e.preventDefault();
    if (!paymentFormData.is_pay_order && !String(paymentFormData.status_notes || '').trim()) {
      showNotification(t('notifications.notesRequired'), 'error');
      return;
    }
    try {
      // Check if this is for paying order separately
      if (paymentFormData.is_pay_order) {
        const uzs = parseFloat(paymentFormData.uzs) || 0;
        const usd = parseFloat(paymentFormData.usd) || 0;
        const orderForPay = orders.find((o) => o.id === paymentFormData.orderId);
        const isClientPay = orderForPay && isClientEshopSlug(orderForPay.eshop);
        if (uzs + usd === 0 && !isClientPay) {
          showNotification(t('notifications.paymentAmountRequired'), 'error');
          return;
        }
        await fetchBalances();
        const payUzsAcct = paymentFormData.uzs_account || '';
        const payUsdAcct = paymentFormData.usd_account || '';
        if (uzs > 0 && !ledgerHasFunds('UZS', uzs, payUzsAcct)) {
          showNotification(formatInsufficientLedgerMessage('UZS', getAvailableBalance('UZS', payUzsAcct), uzs), 'error');
          return;
        }
        if (usd > 0 && !ledgerHasFunds('USD', usd, payUsdAcct)) {
          showNotification(formatInsufficientLedgerMessage('USD', getAvailableBalance('USD', payUsdAcct), usd), 'error');
          return;
        }
        if (orderForPay) {
          const confirmed = isClientPay
            ? confirmClientOrderPay(orderForPay, uzs, usd, t)
            : confirmOrderPayTotalsIfMismatch(orderForPay, uzs, usd, t);
          if (!confirmed) {
            return;
          }
        }
        const paidOrderId = paymentFormData.orderId;
        const res = await api.post(`/orders/${paidOrderId}/pay_order/`, {
          uzs, usd,
          uzs_account: paymentFormData.uzs_account || '',
          usd_account: paymentFormData.usd_account || '',
        });
        const paidStatus = res.data?.status || 'order_paid';
        setOrders((prev) => {
          const next = prev.map((o) =>
            o.id === paidOrderId
              ? {
                  ...o,
                  status: paidStatus,
                  order_is_paid: true,
                  has_ever_been_received:
                    o.has_ever_been_received || o.status === 'received',
                }
              : o,
          );
          applyFilters(next);
          return next;
        });
        setShowPaymentForm(false);
        setPaymentFormData({
        orderId: null, uzs: '', usd: '', uzs_account: '', usd_account: '',
        is_pay_order: false, is_received_and_pay: false, status_notes: '',
      });
        await fetchOrders();
        showNotification(t('notifications.orderPaidSuccess'), 'success');
        return;
      }
      
      // Otherwise, handle status update with payment (for "Move to Inventory & Pay")
      const order = orders.find(o => o.id === paymentFormData.orderId);
      const targetStatus = paymentFormData.is_received_and_pay ? 'received' : 'in_inventory';
      
      // Check if order is already paid - if so, don't send payment info again
      const isAlreadyPaid = order?.order_is_paid;

      // Check balances before submitting (only if not already paid)
      if (!isAlreadyPaid) {
        const uzs = parseFloat(paymentFormData.uzs) || 0;
        const usd = parseFloat(paymentFormData.usd) || 0;
        if (uzs + usd === 0) {
          showNotification(t('notifications.paymentAmountRequired'), 'error');
          return;
        }
        await fetchBalances();
        const createUzsAcct = paymentFormData.uzs_account || '';
        const createUsdAcct = paymentFormData.usd_account || '';
        if (uzs > 0 && !ledgerHasFunds('UZS', uzs, createUzsAcct)) {
          showNotification(formatInsufficientLedgerMessage('UZS', getAvailableBalance('UZS', createUzsAcct), uzs), 'error');
          return;
        }
        if (usd > 0 && !ledgerHasFunds('USD', usd, createUsdAcct)) {
          showNotification(formatInsufficientLedgerMessage('USD', getAvailableBalance('USD', createUsdAcct), usd), 'error');
          return;
        }
      }

      // Build update payload
      const updatePayload = {
        status: targetStatus,
        notes: String(paymentFormData.status_notes).trim(),
      };

      // Only send payment info if order is not already paid
      if (!isAlreadyPaid) {
        updatePayload.uzs = parseFloat(paymentFormData.uzs) || 0;
        updatePayload.usd = parseFloat(paymentFormData.usd) || 0;
        updatePayload.order_is_paid = true;
      }

      // Update order status
      await api.post(`/orders/${paymentFormData.orderId}/update_status/`, updatePayload);

      // Refresh orders to get updated status
      await fetchOrders();

      setShowPaymentForm(false);
      setPaymentFormData({
        orderId: null, uzs: '', usd: '', uzs_account: '', usd_account: '',
        is_pay_order: false, is_received_and_pay: false, status_notes: '',
      });
      showNotification(t('notifications.paymentSuccess'), 'success');
    } catch (error) {
      console.error('Error updating order payment:', error);
      showNotification(error.response?.data?.error || error.response?.data?.detail || t('notifications.paymentUpdateError'), 'error');
    }
  };

  const handleCargoPaymentSubmit = async (e) => {
    e.preventDefault();
    try {
      const uzs = parseFloat(cargoFormData.uzs) || 0;
      const usd = parseFloat(cargoFormData.usd) || 0;
      const weight = parseFloat(cargoFormData.weight) || 0;
      if (weight <= 0 && cargoFormData.travelled !== false) {
        showNotification(t('notifications.cargoWeightRequired'), 'error');
        return;
      }

      await fetchBalances();
      const cargoUzsAcct = cargoFormData.uzs_account || '';
      const cargoUsdAcct = cargoFormData.usd_account || '';
      if (uzs > 0 && !ledgerHasFunds('UZS', uzs, cargoUzsAcct)) {
        showNotification(
          formatInsufficientLedgerMessage('UZS', getAvailableBalance('UZS', cargoUzsAcct), uzs, { topUpSuffix: true }),
          'error',
        );
        return;
      }
      if (usd > 0 && !ledgerHasFunds('USD', usd, cargoUsdAcct)) {
        showNotification(
          formatInsufficientLedgerMessage('USD', getAvailableBalance('USD', cargoUsdAcct), usd, { topUpSuffix: true }),
          'error',
        );
        return;
      }

      const cargoOrder = orders.find((o) => o.id === cargoFormData.orderId);
      if (!confirmCargoPaymentIfNeeded(cargoOrder, uzs, usd, t)) {
        return;
      }

      const res = await api.post(`/orders/${cargoFormData.orderId}/pay_cargo/`, {
        uzs, usd, weight,
        uzs_account: cargoFormData.uzs_account || '',
        usd_account: cargoFormData.usd_account || '',
      });
      setShowCargoForm(false);
      setCargoFormData({
      orderId: null, uzs: '', usd: '', uzs_account: '', usd_account: '',
      weight: '', sharedWith: [],
    });
      await fetchOrders();
      showNotification(res.data?.message || t('notifications.cargoPaidSuccess'), 'success');
    } catch (error) {
      console.error('Error paying cargo:', error);
      showNotification(error.response?.data?.error || error.response?.data?.detail || t('notifications.cargoPayError'), 'error');
    }
  };

  /**
   * Creates pending sale from on-demand order (table “Sell the Product” button only).
   * @returns {Promise<boolean>}
   */
  const sellProductFromOrder = async (orderId, { confirm: showConfirm = true } = {}) => {
    const order = orders.find((o) => o.id === orderId);
    if (!order) return false;

    if (!order.order_is_paid) {
      showNotification(t('notifications.payOrderBeforeSell'), 'error');
      return false;
    }
    if (!order.cargo_is_paid) {
      showNotification(t('notifications.payCargoBeforeSell'), 'error');
      return false;
    }

    if (showConfirm) {
      const ok = window.confirm(t('confirm.sellProduct', { id: orderId }));
      if (!ok) return false;
    }

    try {
      const response = await api.post(`/orders/${orderId}/sell_product/`);
      showNotification(
        response.data.message || t('notifications.saleCreated'),
        'success',
      );
      await fetchOrders();
      return true;
    } catch (error) {
      console.error('Error selling product:', error);
      showNotification(error.response?.data?.error || error.response?.data?.detail || t('notifications.sellError'), 'error');
      return false;
    }
  };

  const handleSellProduct = async (orderId) => {
    await sellProductFromOrder(orderId, { confirm: true });
  };

  const handleMoveToInventoryFromOrder = async (orderId) => {
    const order = orders.find(o => o.id === orderId);

    if (!order?.order_is_paid) {
      showNotification(t('notifications.payBeforeInventory'), 'error');
      return;
    }

    if (!order?.cargo_is_paid) {
      showNotification(t('notifications.cargoBeforeInventory'), 'error');
      return;
    }
    
    if (order && order.advance_payment_amount && order.advance_payment_amount > 0) {
      const advCur = order.advance_payment_currency
        ? String(order.advance_payment_currency).toUpperCase()
        : 'USD';
      setMoveToInventoryData({
        orderId: orderId,
        return_advance: true,
        return_payment_currency: advCur === 'UZS' ? 'UZS' : 'USD',
        return_advance_amount:
          order.advance_payment_amount != null && order.advance_payment_amount !== ''
            ? String(Number(order.advance_payment_amount))
            : '',
      });
      setShowMoveToInventoryForm(true);
    } else {
      // No advance payment, just move to inventory
      await moveToInventoryFromOrder(orderId, { return_advance: false });
    }
  };

  const moveToInventoryFromOrder = async (orderId, options = {}) => {
    const returnAdvance = !!options.return_advance;
    try {
      const payload = { return_advance: returnAdvance };
      if (returnAdvance) {
        const ccy = String(options.return_payment_currency || 'USD').toUpperCase();
        payload.return_payment_currency = ccy === 'UZS' ? 'UZS' : 'USD';
        if (options.return_advance_amount != null && Number.isFinite(options.return_advance_amount)) {
          payload.return_advance_amount = options.return_advance_amount;
        }
      }
      await api.post(`/orders/${orderId}/move_to_inventory_from_order/`, payload);
      setShowMoveToInventoryForm(false);
      setMoveToInventoryData({
        orderId: null,
        return_advance: false,
        return_payment_currency: 'USD',
        return_advance_amount: '',
      });
      await fetchOrders();
      showNotification(t('notifications.movedToInventory'), 'success');
    } catch (error) {
      console.error('Error moving to inventory:', error);
      showNotification(error.response?.data?.error || error.response?.data?.detail || t('notifications.moveInventoryError'), 'error');
    }
  };

  const handleMoveToInventorySubmit = async (e) => {
    e.preventDefault();

    const invOrder = orders.find((o) => o.id === moveToInventoryData.orderId);
    if (invOrder && invOrder.advance_payment_amount > 0) {
      const booked = parseFloat(invOrder.advance_payment_amount) || 0;
      const amt = parseFloat(String(moveToInventoryData.return_advance_amount ?? '').trim()) || 0;
      if (!(amt > 0)) {
        showNotification(t('notifications.advanceReturnRequired'), 'error');
        return;
      }
      const ccy = moveToInventoryData.return_payment_currency === 'UZS' ? 'UZS' : 'USD';
      const bookedCur = invOrder.advance_payment_currency
        ? String(invOrder.advance_payment_currency).toUpperCase()
        : 'USD';
      if (ccy === bookedCur && amt > booked) {
        showNotification(t('notifications.advanceReturnExceeds', { booked }), 'error');
        return;
      }
      if (!ledgerHasFunds(ccy, amt)) {
        showNotification(formatInsufficientLedgerMessage(ccy, getAvailableBalance(ccy), amt), 'error');
        return;
      }
      const bookedAdvLabel = formatDisplayAmount(
        booked,
        invOrder.advance_payment_currency ? String(invOrder.advance_payment_currency).toUpperCase() : 'USD',
      );
      const payingLabel = formatDisplayAmount(amt, ccy);
      const ok = window.confirm(
        t('confirm.returnAdvance', {
          id: invOrder.id,
          booked: bookedAdvLabel,
          paying: payingLabel,
        }),
      );
      if (!ok) return;
    }
    await moveToInventoryFromOrder(moveToInventoryData.orderId, {
      return_advance: true,
      return_payment_currency: moveToInventoryData.return_payment_currency,
      return_advance_amount:
        parseFloat(String(moveToInventoryData.return_advance_amount ?? '').trim()) || undefined,
    });
  };

  /**
   * Context strip for the per-line action forms.
   *
   * These forms are opened from a single row, and since every workflow button is now
   * available per line inside an expanded multi-item order, the form alone gave no clue
   * which item you were about to spend money on. Shows what you need to sanity-check the
   * amount before submitting: the item, how much of it actually arrived, what was planned,
   * and what has already been settled.
   */
  const renderOrderContextCard = (orderId, { showCargo = false } = {}) => {
    const order = orders.find((o) => o.id === orderId);
    if (!order) return null;

    const plannedSupplier = plannedSupplierTotal(order);
    const plannedCargoUzs = parseFloat(order.cargo_cost_uzs) || 0;
    const plannedCargoUsd = parseFloat(order.cargo_cost_usd) || 0;
    const weight = parseFloat(order.weight) || 0;

    const badge = (label, ok) => (
      <span
        style={{
          padding: '1px 6px',
          borderRadius: '8px',
          backgroundColor: ok ? '#4caf50' : '#bdbdbd',
          color: '#fff',
          fontSize: '0.78em',
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </span>
    );

    const row = (label, value) => (
      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
        <span style={{ color: '#777' }}>{label}:</span>
        <span>{value}</span>
      </div>
    );

    return (
      <div
        style={{
          border: '1px solid #e0e0e0',
          borderLeft: '4px solid #1976d2',
          borderRadius: '4px',
          padding: '10px 12px',
          marginBottom: '16px',
          backgroundColor: '#fafafa',
          fontSize: '0.9em',
          display: 'flex',
          flexDirection: 'column',
          gap: '4px',
        }}
      >
        <div style={{ fontWeight: 'bold' }}>
          #{order.id} — {productOrderPickerLabel(order.product_detail, t)}
        </div>
        {order.product_detail?.category
          ? row(t('form.category'), order.product_detail.category)
          : null}
        {row(
          t('batch.qty', { ns: 'orders' }),
          renderQuantityCell(
            order.ordered_quantity,
            order.received_quantity,
            order.shortfall_status,
            t,
            order.product_detail?.unit,
          ),
        )}
        {showCargo
          ? row(
              t('context.plannedCargo', { ns: 'orders' }),
              plannedCargoUzs > 0 || plannedCargoUsd > 0 ? (
                [
                  plannedCargoUzs > 0 ? formatDisplayAmount(plannedCargoUzs, 'UZS') : null,
                  plannedCargoUsd > 0 ? formatDisplayAmount(plannedCargoUsd, 'USD') : null,
                ]
                  .filter(Boolean)
                  .join(' + ')
              ) : (
                <span style={{ color: '#999' }}>—</span>
              ),
            )
          : row(
              t('context.plannedCost', { ns: 'orders' }),
              plannedSupplier || <span style={{ color: '#999' }}>—</span>,
            )}
        {showCargo && weight > 0
          ? row(t('batch.weightKgTotal', { ns: 'orders' }), `${formatAppNumber(weight)} kg`)
          : null}
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', marginTop: '2px' }}>
          {badge(
            order.order_is_paid
              ? t('context.orderPaid', { ns: 'orders' })
              : t('context.orderUnpaid', { ns: 'orders' }),
            order.order_is_paid,
          )}
          {badge(
            order.cargo_is_paid
              ? t('context.cargoPaid', { ns: 'orders' })
              : t('context.cargoUnpaid', { ns: 'orders' }),
            order.cargo_is_paid,
          )}
        </div>
      </div>
    );
  };

  // Every workflow button is per-line, including inside an expanded multi-item order: one
  // item can be paid, received short, or cancelled without waiting on its siblings. The
  // group row's buttons are a convenience for doing the same thing to all of them at once.
  const renderOrderRow = (order, rowKey, extraClassName) => {
    const plannedSellingLabel = plannedSellingSummary(order);
    const plannedSellingUzsLabel = plannedSellingUzsSummary(order);
    const plannedSupplierUzsLabel = plannedSupplierUzsPerUnit(order);
    const plannedSupplierTotalLabel = plannedSupplierTotal(order);
    const eshopLabel = formatEshopDisplay(order.eshop, t);
    const cargoPool = cargoPoolTotals(order, orders);
    const cargoUnits = cargoUnitCosts(order);
    const lineCargoUzs = parseFloat(order.allocated_cargo_cost_uzs) || 0;
    const lineCargoUsd = parseFloat(order.allocated_cargo_cost_usd) || 0;
    const steps = availableOrderSteps(order);
    return (
      <tr key={rowKey ?? order.id} className={extraClassName}>
        <td>#{order.id}</td>
        <td>{formatAppDateTime(order.order_date || order.created_at)}</td>
        {/* **Buyurtma berilgan sana: when the row was inserted, and nothing else.**
            `created_at` is `auto_now_add`, so the database writes it once and no later save of
            the order can move it -- not paying it, not receiving it, not a correction.
            Read directly rather than through `order_date`, which is a serializer method and has
            been redefined once already: it used to answer with the latest workflow step, so an
            order placed on 3 August read as 20 September once the goods arrived. This column
            exists so that question has an answer that cannot be changed by anything. */}
        <td>{formatAppDateTime(order.created_at)}</td>
        <td>
          {/* `availableOrderSteps` decides which workflow buttons this row is waiting on —
              one at a time, except receiving and paying the supplier which are offered
              together. Corrections below (edit cargo, short delivery, cancel) are not steps
              and stay independently visible. */}
          {steps.includes('mark_ordered') && canMarkAsOrdered && (
            <button
              className="btn-status"
              onClick={() => handleMarkAsOrdered(order.id)}
              style={{ marginRight: '5px' }}
            >
              {t('actions.markAsOrdered', { ns: 'orders' })}
            </button>
          )}
          {steps.includes('mark_received') && canUpdateStatus && (
            <button
              className="btn-status"
              onClick={() => handleMarkReceived(order.id)}
              style={{ marginRight: '5px' }}
            >
              {t('actions.markReceived', { ns: 'orders' })}
            </button>
          )}
          {steps.includes('pay_order') && canPayOrder && (
            <ActionButton
              className="btn-status"
              onClick={() => handlePayOrder(order)}
              style={{ marginRight: '5px' }}
            >
              {t('actions.payOrder', { ns: 'orders' })}
            </ActionButton>
          )}
          {steps.includes('pay_cargo') && canPayCargo && (
            <ActionButton
              className="btn-status"
              onClick={() => handlePayCargo(order.id)}
              style={{ marginRight: '5px' }}
            >
              {t('actions.payCargo', { ns: 'orders' })}
            </ActionButton>
          )}
          {order.shortfall_status === 'pending' && canUpdateStatus && (
            <ActionButton
              className="btn-status"
              onClick={() => handleReceiveRemaining(order)}
              style={{ marginRight: '5px' }}
            >
              {t('actions.receiveRemaining', { ns: 'orders' })}
            </ActionButton>
          )}
          {/* Unpaid: refund and write-off are the same act — stop billing for what never
              came — so a single neutral button avoids a false choice. */}
          {order.shortfall_status === 'pending' && canPayOrder && !order.order_is_paid && (
            <ActionButton
              className="btn-status"
              onClick={() => handleResolveShortfall(order, 'refunded')}
              style={{ marginRight: '5px' }}
            >
              {t('actions.dropFromBill', { ns: 'orders' })}
            </ActionButton>
          )}
          {order.shortfall_status === 'pending' && canPayOrder && order.order_is_paid && (
            <>
              <ActionButton
                className="btn-status"
                onClick={() => handleResolveShortfall(order, 'refunded')}
                style={{ marginRight: '5px' }}
              >
                {t('actions.markRefunded', { ns: 'orders' })}
              </ActionButton>
              <ActionButton
                className="btn-status"
                onClick={() => handleResolveShortfall(order, 'written_off')}
                style={{ marginRight: '5px', backgroundColor: '#f44336' }}
              >
                {t('actions.writeOff', { ns: 'orders' })}
              </ActionButton>
            </>
          )}
          {/* `has_sale` counts cancelled sales too, on purpose: once an item has been sold
              from the order it belongs to Sales, and whatever happens there — cancel, refusal
              at the door, return — is handled exactly as for a direct sale. Cancelling the
              purchase order would contradict that by unwinding the supplier payment. Without
              this, cancelling the sale reopened the order and the button came back. */}
          {canCancelOrder && !ORDER_TERMINAL_STATUSES.has(order.status) && !order.has_sale && (
            <ActionButton
              className="btn-edit"
              onClick={() => handleCancelOrder(order.id)}
              style={{ marginRight: '5px', backgroundColor: '#f44336', color: 'white' }}
            >
              {t('actions.cancelOrder', { ns: 'orders' })}
            </ActionButton>
          )}
          {steps.includes('finalize') &&
            order.order_type === 'stock' &&
            canMoveInventory && (
            <ActionButton
              className="btn-status"
              onClick={() => handleStatusUpdate(order.id, 'in_inventory')}
              style={{ marginRight: '5px' }}
            >
              {t('actions.moveToInventory', { ns: 'orders' })}
            </ActionButton>
          )}
          {/* Still per-line as well as group-wide: a customer can buy some items from a
              multi-item on_demand order and decline others. */}
          {steps.includes('finalize') &&
            order.order_type === 'on_demand' &&
            !order.has_sale && (
            <>
              {canSellProduct && (
              <ActionButton
                className="btn-status"
                onClick={() => handleSellProduct(order.id)}
                style={{ marginRight: '5px', backgroundColor: '#4caf50', color: 'white' }}
              >
                {t('actions.sellProduct', { ns: 'orders' })}
              </ActionButton>
              )}
              {canMoveInventory && (
              <ActionButton
                className="btn-status"
                onClick={() => handleMoveToInventoryFromOrder(order.id)}
                style={{ backgroundColor: '#2196f3', color: 'white' }}
              >
                {t('actions.moveToInventory', { ns: 'orders' })}
              </ActionButton>
              )}
            </>
          )}
        </td>
        <td>
          <span className={`status-badge ${order.status}`}>
            {formatOrderStatus(order.status, tStatus)}
          </span>
        </td>
        <td>
          {categoryTypeLabel(order.product_detail?.category_type, t) || (
            <span style={{ color: '#999' }}>—</span>
          )}
        </td>
        <td>{order.product_detail?.category || <span style={{ color: '#999' }}>—</span>}</td>
        <td>{order.product_detail?.brand || '-'}</td>
        <td>{order.product_detail?.model || '-'}</td>
        <td><strong>{order.product_detail?.size || '-'}</strong></td>
        <td><strong>{order.product_detail?.color || '-'}</strong></td>
        <td>{order.supplier_country || <span style={{ color: '#999' }}>—</span>}</td>
        <td>{order.supplier_cargo || <span style={{ color: '#999' }}>—</span>}</td>
        <td title={order.client_eshop_notes ? String(order.client_eshop_notes) : eshopLabel || ''}>
          {eshopLabel ? (
            <span>{eshopLabel}</span>
          ) : (
            <span style={{ color: '#bbb' }}>—</span>
          )}
        </td>
        {canSeeStockOrders && showCol('order_type') && (
        <td>
          <span className={`status-badge ${order.order_type === 'stock' ? 'confirmed' : 'pending'}`}>
            {orderTypeShortLabel(order.order_type, t)}
          </span>
        </td>
        )}
        {showCol('customer') && (
        <td>
          {order.order_type === 'on_demand' ? (
            order.customer_detail ? (
              <div>
                <strong>{order.customer_detail.name}</strong>
                {order.customer_detail.telephone && (
                  <div style={{ fontSize: '0.82em', color: '#666' }}>{order.customer_detail.telephone}</div>
                )}
                {orderHasAdvance(order) && (
                  <div style={{ fontSize: '0.82em', color: '#4caf50' }}>
                    {t('table.advance', { ns: 'orders' })} {formatOrderAdvance(order)}
                  </div>
                )}
              </div>
            ) : (
              <span style={{ color: '#f44336', fontSize: '0.85em' }}>{t('table.noCustomer', { ns: 'orders' })}</span>
            )
          ) : (
            <span style={{ color: '#aaa' }}>—</span>
          )}
        </td>
        )}
        {showCol('qty') && (
        <td>
          {renderQuantityCell(
            order.ordered_quantity,
            order.received_quantity,
            order.shortfall_status,
            t,
            order.product_detail?.unit,
          )}
        </td>
        )}
        {showCol('weight') && (
        <td>
          {parseFloat(order.weight) > 0 ? (
            `${formatAppNumber(parseFloat(order.weight))} kg`
          ) : (
            <span style={{ color: '#bbb' }}>—</span>
          )}
        </td>
        )}
        {showCol('selling_price_unit') && (
        <td title={plannedSellingLabel || ''}>
          {plannedSellingLabel ? (
            <span>{plannedSellingLabel}</span>
          ) : (
            <span style={{ color: '#bbb' }}>—</span>
          )}
        </td>
        )}
        {showCol('selling_price_unit_uzs') && (
        <td title={plannedSellingUzsLabel || ''}>
          {plannedSellingUzsLabel ? (
            <span>{plannedSellingUzsLabel}</span>
          ) : (
            <span style={{ color: '#bbb' }}>—</span>
          )}
        </td>
        )}
        {showCol('cost_per_unit') && (
        <td>{plannedSupplierPerUnit(order)}</td>
        )}
        {showCol('cost_per_unit_uzs') && (
        <td>
          {plannedSupplierUzsLabel ? (
            <span>{plannedSupplierUzsLabel}</span>
          ) : (
            <span style={{ color: '#bbb' }}>—</span>
          )}
        </td>
        )}
        {showCol('total_cost') && (
        <td title={plannedSupplierTotalLabel || ''}>
          {plannedSupplierTotalLabel ? (
            <span>{plannedSupplierTotalLabel}</span>
          ) : (
            <span style={{ color: '#bbb' }}>—</span>
          )}
        </td>
        )}
        {showCol('order_uzs') && (
        <td>
          {(() => {
            const v = (parseFloat(order.order_payment_uzs_cash) || 0) + (parseFloat(order.order_payment_uzs_card) || 0);
            return v > 0 ? <span style={{ color: order.order_is_paid ? '#4caf50' : 'inherit' }}>{formatAppNumber(v)} {uzsLabel}</span> : <span style={{ color: '#bbb' }}>—</span>;
          })()}
        </td>
        )}
        {showCol('order_usd') && (
        <td>
          {(() => {
            const v = (parseFloat(order.order_payment_usd_cash) || 0) + (parseFloat(order.order_payment_usd_card) || 0);
            return v > 0 ? <span style={{ color: order.order_is_paid ? '#4caf50' : 'inherit' }}>${v.toFixed(2)}</span> : <span style={{ color: '#bbb' }}>—</span>;
          })()}
        </td>
        )}
        {showCol('cargo_uzs') && (
        <td>
          {lineCargoUzs > 0 ? (
            <span style={{ color: order.cargo_is_paid ? '#4caf50' : 'inherit' }}>
              {formatAppNumber(lineCargoUzs)} {uzsLabel}
              {cargoPool.lineCount > 1 && (
                <div style={{ fontSize: '0.78em', color: '#888', fontWeight: 400 }}>
                  {t('table.cargoPoolTotalLabel', { ns: 'orders' })}: {formatAppNumber(cargoPool.uzs)} {uzsLabel}
                </div>
              )}
            </span>
          ) : (
            <span style={{ color: '#bbb' }}>—</span>
          )}
        </td>
        )}
        {showCol('cargo_usd') && (
        <td>
          {lineCargoUsd > 0 ? (
            <span style={{ color: order.cargo_is_paid ? '#4caf50' : 'inherit' }}>
              ${lineCargoUsd.toFixed(2)}
              {cargoPool.lineCount > 1 && (
                <div style={{ fontSize: '0.78em', color: '#888', fontWeight: 400 }}>
                  {t('table.cargoPoolTotalLabel', { ns: 'orders' })}: ${cargoPool.usd.toFixed(2)}
                </div>
              )}
            </span>
          ) : (
            <span style={{ color: '#bbb' }}>—</span>
          )}
        </td>
        )}
        {showCol('cargo_unit_uzs') && (
        <td>
          {lineCargoUzs > 0 ? (
            <span>
              {formatAppNumber(cargoUnits.unitUzs)} {uzsLabel}/{t('table.perUnitSuffix', { ns: 'orders' })}
              {cargoUnits.kgUzs > 0 && (
                <div style={{ color: '#888' }}>
                  {formatAppNumber(cargoUnits.kgUzs)} {uzsLabel}/kg
                </div>
              )}
            </span>
          ) : (
            <span style={{ color: '#bbb' }}>—</span>
          )}
        </td>
        )}
        {showCol('cargo_unit_usd') && (
        <td>
          {lineCargoUsd > 0 ? (
            <span>
              ${cargoUnits.unitUsd.toFixed(2)}/{t('table.perUnitSuffix', { ns: 'orders' })}
              {cargoUnits.kgUsd > 0 && (
                <div style={{ color: '#888' }}>
                  ${cargoUnits.kgUsd.toFixed(2)}/kg
                </div>
              )}
            </span>
          ) : (
            <span style={{ color: '#bbb' }}>—</span>
          )}
        </td>
        )}
        {showCol('created_by') && (
        <td>{order.created_by_detail?.username || '-'}</td>
        )}
        <td>
          {(() => {
            const label = formatOrderedNoteDisplay(order);
            return label ? (
              <span title={label}>{label}</span>
            ) : (
              <span style={{ color: '#bbb' }}>—</span>
            );
          })()}
        </td>
      </tr>
    );
  };

  if (loading) {
    return <div className="page-container">{t('actions.loading', { ns: 'common' })}</div>;
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <PageTitle ns="orders" />
        {(canManageStockOrders || canCreateOrder) && (
          <button
            className="btn-primary"
            onClick={() => {
              setShowBatchForm(true);
              setBatchShared({
                order_type: canManageStockOrders ? 'stock' : 'on_demand',
                supplier_country: '', supplier_cargo: '', customer: '',
                advance_payment_amount: '',
                advance_payment_amount_uzs: '',
              });
              setBatchLines([newBatchLine()]);
            }}
          >
            {t('batch.newButton', { ns: 'orders' })}
          </button>
        )}
      </div>

      {/* Notification */}
      {notification.show && (
        <div
          style={{
            position: 'fixed',
            top: '80px',
            right: '20px',
            zIndex: 9999,
            padding: '15px 25px',
            borderRadius: '8px',
            backgroundColor: notification.type === 'success' ? '#4caf50' : notification.type === 'error' ? '#f44336' : '#2196f3',
            color: 'white',
            boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
            maxWidth: '400px',
            animation: 'slideIn 0.3s ease-out',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            fontSize: '14px',
            fontWeight: '500',
          }}
        >
          <span style={{ fontSize: '20px' }}>
            {notification.type === 'success' ? '✓' : notification.type === 'error' ? '✕' : 'ℹ'}
          </span>
          <span>{notification.message}</span>
          <button
            onClick={() => setNotification({ show: false, message: '', type: 'success' })}
            style={{
              marginLeft: 'auto',
              background: 'none',
              border: 'none',
              color: 'white',
              fontSize: '18px',
              cursor: 'pointer',
              padding: '0',
              lineHeight: '1',
            }}
          >
            ×
          </button>
        </div>
      )}

      <Modal
        open={showPaymentForm}
        onClose={closePaymentForm}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
        key={`pay-form-${paymentFormData.orderId}-${paymentFormData.is_pay_order}`}
        title={
          paymentFormData.is_pay_order
            ? t('paymentForm.payOrderTitle')
            : paymentFormData.is_received_and_pay
              ? t('paymentForm.receivedAndPayTitle')
              : t('paymentForm.moveAndPayTitle')
        }
      >
          {renderOrderContextCard(paymentFormData.orderId)}
          <p style={{ color: '#666', marginBottom: '16px', fontSize: '0.9em' }}>
            {t('paymentForm.intro')}
          </p>
          <BusyForm onSubmit={handlePaymentSubmit}>
            <div className="form-grid">
              <div className="form-group">
                <label>{uzsLabel}</label>
                <AmountInput wholeOnly currency="UZS" placeholder="0"
                  value={paymentFormData.uzs}
                  onChange={(e) => setPaymentFormData({ ...paymentFormData, uzs: e.target.value })} />
              </div>
              {/* Phase 2: shown only once an amount is typed, so the common cash-only payment
                  looks exactly as it did. One picker per currency, because an account is
                  currency-specific and a supplier bill can carry both legs at once. */}
              {(parseFloat(paymentFormData.uzs) || 0) > 0 && (
                <AccountSelect
                  id="pay-order-uzs-account"
                  currency="UZS"
                  value={paymentFormData.uzs_account}
                  onChange={(v) => setPaymentFormData({ ...paymentFormData, uzs_account: v })}
                />
              )}
              <div className="form-group">
                <label>{t('currency.usd', { ns: 'common' })}</label>
                <AmountInput currency="USD" placeholder="0"
                  value={paymentFormData.usd}
                  onChange={(e) => setPaymentFormData({ ...paymentFormData, usd: e.target.value })} />
              </div>
              {(parseFloat(paymentFormData.usd) || 0) > 0 && (
                <AccountSelect
                  id="pay-order-usd-account"
                  currency="USD"
                  value={paymentFormData.usd_account}
                  onChange={(v) => setPaymentFormData({ ...paymentFormData, usd_account: v })}
                />
              )}
              {!paymentFormData.is_pay_order && (
                <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                  <label>{t('paymentForm.notes')} *</label>
                  <textarea
                    rows={3}
                    value={paymentFormData.status_notes}
                    onChange={(e) => setPaymentFormData({ ...paymentFormData, status_notes: e.target.value })}
                    required
                  />
                </div>
              )}
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {paymentFormData.is_pay_order
                  ? t('actions.payOrder', { ns: 'orders' })
                  : paymentFormData.is_received_and_pay
                    ? t('actions.markReceivedAndPay', { ns: 'orders' })
                    : t('actions.confirmMoveToInventory', { ns: 'orders' })}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={closePaymentForm}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      <Modal
        open={showMoveToInventoryForm}
        onClose={closeMoveToInventoryForm}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
        title={t('moveForm.title', { id: moveToInventoryData.orderId })}
      >
          {renderOrderContextCard(moveToInventoryData.orderId)}
          <BusyForm onSubmit={handleMoveToInventorySubmit}>
            <div className="form-grid">
              {(() => {
                const invOrder = orders.find((o) => o.id === moveToInventoryData.orderId);
                if (invOrder && orderHasAdvance(invOrder)) {
                  const advanceIsMixed =
                    (invOrder.advance_payment_currency || '') === ADVANCE_MIXED;
                  return (
                    <>
                      <p style={{ gridColumn: '1 / -1', color: '#555', margin: 0, fontSize: '0.92em' }}>
                        {t('moveForm.returnAdvance')}{' '}
                        <strong>{formatOrderAdvance(invOrder)}</strong>
                      </p>
                      <div style={{ gridColumn: '1 / -1' }}>
                        {/* A mixed advance goes back in full, in both currencies — there is
                            no single amount/currency to override, and the server refuses one. */}
                        <div
                          style={{
                            display: advanceIsMixed ? 'none' : 'inline-flex',
                            flexWrap: 'wrap',
                            gap: '14px',
                            alignItems: 'flex-end',
                          }}
                        >
                          <div className="form-group" style={{ marginBottom: 0, width: '11rem', maxWidth: '100%' }}>
                            <label htmlFor="move-inv-return-amt">{t('moveForm.amount')}</label>
                            <AmountInput
                              id="move-inv-return-amt"
                              currency={invOrder.advance_payment_currency}
                              style={{ width: '100%', boxSizing: 'border-box', display: 'block', marginTop: '4px' }}
                              value={moveToInventoryData.return_advance_amount}
                              onChange={(e) =>
                                setMoveToInventoryData({ ...moveToInventoryData, return_advance_amount: e.target.value })
                              }
                            />
                          </div>
                          <div className="form-group" style={{ marginBottom: 0, minWidth: '7rem', width: '7.5rem' }}>
                            <label htmlFor="move-inv-return-ccy">{t('moveForm.currency')}</label>
                            <select
                              id="move-inv-return-ccy"
                              value={moveToInventoryData.return_payment_currency}
                              onChange={(e) =>
                                setMoveToInventoryData({
                                  ...moveToInventoryData,
                                  return_payment_currency: e.target.value === 'UZS' ? 'UZS' : 'USD',
                                })
                              }
                              style={{
                                width: '100%',
                                padding: '8px 12px',
                                borderRadius: '4px',
                                border: '1px solid #ccc',
                                boxSizing: 'border-box',
                                marginTop: '4px',
                              }}
                            >
                              <option value="USD">USD</option>
                              <option value="UZS">UZS</option>
                            </select>
                          </div>
                        </div>
                        <p style={{ margin: '8px 0 0', fontSize: '0.82em', color: '#666' }}>
                          {advanceIsMixed ? t('moveForm.advanceHintMixed') : t('moveForm.advanceHint')}
                        </p>
                      </div>
                    </>
                  );
                }
                return null;
              })()}
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('actions.moveToInventory', { ns: 'orders' })}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={closeMoveToInventoryForm}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      <Modal
        open={showCargoForm}
        onClose={closeCargoForm}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
        title={t('cargoForm.title', { id: cargoFormData.orderId })}
      >
          {renderOrderContextCard(cargoFormData.orderId, { showCargo: true })}
          <p style={{ color: '#666', marginBottom: '16px', fontSize: '0.9em' }}>
            {t('cargoForm.intro')}
          </p>
          {/* Inside the card rather than a popup: this is something to read while typing the
              amount, not a box to dismiss before seeing the form. */}
          {cargoFormData.sharedWith?.length > 0 && (
            <div className="cargo-shared-notice">
              {t('cargoForm.sharedDeliveryNotice', {
                ids: cargoFormData.sharedWith.map((id) => `#${id}`).join(', '),
                count: cargoFormData.sharedWith.length,
              })}
            </div>
          )}
          <BusyForm onSubmit={handleCargoPaymentSubmit}>
            <div className="form-grid">
              <div className="form-group">
                <label>{uzsLabel}</label>
                <AmountInput wholeOnly currency="UZS"
                  placeholder="0"
                  value={cargoFormData.uzs}
                  onChange={(e) => setCargoFormData({ ...cargoFormData, uzs: e.target.value })}
                />
              </div>
              {(parseFloat(cargoFormData.uzs) || 0) > 0 && (
                <AccountSelect
                  id="pay-cargo-uzs-account"
                  currency="UZS"
                  value={cargoFormData.uzs_account}
                  onChange={(v) => setCargoFormData({ ...cargoFormData, uzs_account: v })}
                />
              )}
              <div className="form-group">
                <label>{t('currency.usd', { ns: 'common' })}</label>
                <AmountInput currency="USD"
                  placeholder="0"
                  value={cargoFormData.usd}
                  onChange={(e) => setCargoFormData({ ...cargoFormData, usd: e.target.value })}
                />
              </div>
              {(parseFloat(cargoFormData.usd) || 0) > 0 && (
                <AccountSelect
                  id="pay-cargo-usd-account"
                  currency="USD"
                  value={cargoFormData.usd_account}
                  onChange={(v) => setCargoFormData({ ...cargoFormData, usd_account: v })}
                />
              )}
              <div className="form-group">
                <label>
                  {t('batch.weightKgTotal', { ns: 'orders' })}
                  {cargoFormData.travelled !== false && (
                    <span style={{ color: '#e53e3e' }}> *</span>
                  )}
                </label>
                {cargoFormData.travelled === false ? (
                  <p style={{ color: '#999', margin: 0 }}>
                    {t('batch.weightNotArrivedHint', { ns: 'orders' })}
                  </p>
                ) : (
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    placeholder="0.00"
                    value={cargoFormData.weight}
                    onChange={(e) => setCargoFormData({ ...cargoFormData, weight: e.target.value })}
                  />
                )}
              </div>
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('actions.payCargo', { ns: 'orders' })}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={closeCargoForm}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      {(() => {
        const markOrderedOrder = orders.find((o) => o.id === markOrderedFormData.orderId);
        const markOrderedNotesRequired = markOrderedOrder?.supplier_country === PURCHASING_AGENT_SUPPLIER_COUNTRY;
        return (
        <Modal
          open={showMarkOrderedForm && canMarkAsOrdered}
          onClose={closeMarkOrderedForm}
          closeLabel={t('actions.close', { ns: 'common' })}
          closeOnBackdrop={false}
          title={t('markOrderedForm.title', { id: markOrderedFormData.orderId })}
        >
          <p style={{ color: '#666', marginBottom: '16px', fontSize: '0.9em' }}>
            {t('markOrderedForm.intro')}
          </p>
          <BusyForm onSubmit={handleMarkAsOrderedSubmit}>
            <div className="form-grid">
              <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                <label>{t('markOrderedForm.notes')}{markOrderedNotesRequired ? ' *' : ''}</label>
                <textarea
                  rows={3}
                  required={markOrderedNotesRequired}
                  value={markOrderedFormData.notes}
                  onChange={(e) => setMarkOrderedFormData({ ...markOrderedFormData, notes: e.target.value })}
                  placeholder={t('markOrderedForm.notesPlaceholder')}
                />
              </div>
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('actions.markAsOrdered', { ns: 'orders' })}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={closeMarkOrderedForm}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
        </Modal>
        );
      })()}

      {(() => {
        const markOrderedGroupOrder = orders.find((o) => o.order_group === markOrderedGroupData.groupId);
        const markOrderedGroupNotesRequired = markOrderedGroupOrder?.supplier_country === PURCHASING_AGENT_SUPPLIER_COUNTRY;
        return (
        <Modal
          open={showMarkOrderedGroupForm && canMarkAsOrdered}
          onClose={closeMarkOrderedGroupForm}
          closeLabel={t('actions.close', { ns: 'common' })}
          closeOnBackdrop={false}
          title={t('batch.markOrderedGroupTitle', { ns: 'orders' })}
        >
          <p style={{ color: '#666', marginBottom: '16px', fontSize: '0.9em' }}>
            {t('markOrderedForm.intro')}
          </p>
          <BusyForm onSubmit={handleMarkAsOrderedGroupSubmit}>
            <div className="form-grid">
              <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                <label>{t('markOrderedForm.notes')}{markOrderedGroupNotesRequired ? ' *' : ''}</label>
                <textarea
                  rows={3}
                  required={markOrderedGroupNotesRequired}
                  value={markOrderedGroupData.notes}
                  onChange={(e) => setMarkOrderedGroupData({ ...markOrderedGroupData, notes: e.target.value })}
                  placeholder={t('markOrderedForm.notesPlaceholder')}
                />
              </div>
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('actions.markAsOrdered', { ns: 'orders' })}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={closeMarkOrderedGroupForm}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
        </Modal>
        );
      })()}

      <Modal
        open={showCargoGroupForm}
        onClose={closeCargoGroupForm}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
        title={t('batch.payCargoGroupTitle', { ns: 'orders' })}
      >
          <p style={{ color: '#666', marginBottom: '16px', fontSize: '0.9em' }}>
            {t('batch.payCargoGroupIntro', { ns: 'orders' })}
          </p>
          <BusyForm onSubmit={handlePayCargoGroupSubmit}>
            <div className="form-grid">
              <div className="form-group">
                <label>{uzsLabel}</label>
                <AmountInput wholeOnly currency="UZS"
                  placeholder="0"
                  value={cargoGroupData.uzs}
                  onChange={(e) => setCargoGroupData({ ...cargoGroupData, uzs: e.target.value })}
                />
              </div>
              {/* Shown once an amount is typed, like the single cargo form's picker, so a
                  cash freight payment looks exactly as it did. One bill leaves one pocket
                  however many lines it covers — the weights split the bill, not the account. */}
              {(parseFloat(cargoGroupData.uzs) || 0) > 0 && (
                <AccountSelect
                  id="pay-cargo-group-uzs-account"
                  currency="UZS"
                  value={cargoGroupData.uzs_account}
                  onChange={(v) => setCargoGroupData({ ...cargoGroupData, uzs_account: v })}
                />
              )}
              <div className="form-group">
                <label>{t('currency.usd', { ns: 'common' })}</label>
                <AmountInput currency="USD"
                  placeholder="0"
                  value={cargoGroupData.usd}
                  onChange={(e) => setCargoGroupData({ ...cargoGroupData, usd: e.target.value })}
                />
              </div>
              {(parseFloat(cargoGroupData.usd) || 0) > 0 && (
                <AccountSelect
                  id="pay-cargo-group-usd-account"
                  currency="USD"
                  value={cargoGroupData.usd_account}
                  onChange={(v) => setCargoGroupData({ ...cargoGroupData, usd_account: v })}
                />
              )}
            </div>
            <p style={{ color: '#666', margin: '4px 0 8px', fontSize: '0.9em' }}>
              {t('batch.cargoWeightIntro', { ns: 'orders' })}
            </p>
            <p style={{ color: '#666', margin: '0 0 8px', fontSize: '0.9em' }}>
              {t('batch.weightTotalHint', { ns: 'orders' })}
            </p>
            <p style={{ color: '#666', margin: '0 0 8px', fontSize: '0.9em' }}>
              {t('batch.cargoSplitHint', { ns: 'orders' })}
            </p>
            {cargoGroupSplit.hasAlreadyPaid && (
              <p style={{ color: '#b26a00', margin: '0 0 8px', fontSize: '0.9em' }}>
                {t('batch.cargoAlreadyPaidNote', { ns: 'orders' })}
              </p>
            )}
            <div className="batch-sale-lines-wrap batch-sale-lines-wrap--scroll" style={{ marginBottom: 16 }}>
              <table className="batch-sale-lines" role="table">
                <thead>
                  <tr>
                    <th scope="col">{t('batch.product', { ns: 'orders' })}</th>
                    <th scope="col">{t('form.category')}</th>
                    <th className="batch-sale-lines__th--num">{t('batch.qty', { ns: 'orders' })}</th>
                    <th className="batch-sale-lines__th--num">
                      {t('batch.weightKgTotal', { ns: 'orders' })} <span style={{ color: '#e53e3e' }}>*</span>
                    </th>
                    <th className="batch-sale-lines__th--num">
                      {t('batch.cargoShareUzs', { ns: 'orders' })}
                    </th>
                    <th className="batch-sale-lines__th--num">
                      {t('batch.cargoShareUsd', { ns: 'orders' })}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {cargoGroupData.lines.map((line, index) => (
                    <tr key={line.orderId}>
                      <td>
                        #{line.orderId} — {productOrderPickerLabel(line.product_detail, t)}
                      </td>
                      <td>{line.product_detail?.category || <span style={{ color: '#999' }}>—</span>}</td>
                      <td className="batch-sale-lines__td--num">
                        {renderQuantityCell(
                          line.ordered_quantity,
                          line.received_quantity,
                          line.shortfall_status,
                          t,
                          line.product_detail?.unit,
                        )}
                      </td>
                      <td className="batch-sale-lines__td--num">
                        {line.travelled === false ? (
                          <span style={{ color: '#999' }} title={t('batch.weightNotArrivedHint', { ns: 'orders' })}>
                            {t('batch.weightNotArrived', { ns: 'orders' })}
                          </span>
                        ) : cargoGroupLineLocked(line) ? (
                          <span>
                            {formatAppNumber(parseFloat(line.weight) || 0)}
                            <span
                              style={{
                                marginLeft: '6px',
                                padding: '1px 5px',
                                borderRadius: '8px',
                                backgroundColor: '#4caf50',
                                color: '#fff',
                                fontSize: '0.75em',
                                whiteSpace: 'nowrap',
                              }}
                              title={t('batch.cargoAlreadyPaidHint', { ns: 'orders' })}
                            >
                              {t('batch.cargoAlreadyPaid', { ns: 'orders' })}
                            </span>
                          </span>
                        ) : (
                          <input
                            className="batch-sale-lines__control"
                            type="number"
                            step="0.01"
                            min="0.01"
                            required
                            placeholder="0.00"
                            value={line.weight ?? ''}
                            onChange={(e) => updateCargoGroupLineWeight(line.orderId, e.target.value)}
                          />
                        )}
                      </td>
                      <td className="batch-sale-lines__td--num">
                        {formatAppNumber(cargoGroupSplit.perLine[index]?.uzs || 0)}
                      </td>
                      <td className="batch-sale-lines__td--num">
                        {formatAppNumber(cargoGroupSplit.perLine[index]?.usd || 0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr style={{ fontWeight: 'bold', borderTop: '2px solid #ddd' }}>
                    <td colSpan={3}>{t('table.total', { ns: 'orders' })}</td>
                    <td className="batch-sale-lines__td--num">
                      <input
                        className="batch-sale-lines__control"
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="0.00"
                        value={cargoGroupData.weightTotal ?? ''}
                        onChange={(e) => updateCargoGroupTotalWeight(e.target.value)}
                        aria-label={t('batch.weightKgTotal', { ns: 'orders' })}
                      />
                      {cargoGroupWeightMismatch && (
                        <div style={{ color: '#e53e3e', fontSize: '0.8em', marginTop: '2px' }}>
                          {t('batch.errWeightTotalMismatch', {
                            ns: 'orders',
                            sum: formatAppNumber(cargoGroupSplit.totalWeight),
                          })}
                        </div>
                      )}
                    </td>
                    <td className="batch-sale-lines__td--num">
                      {formatAppNumber(cargoGroupSplit.totalUzs)}
                    </td>
                    <td className="batch-sale-lines__td--num">
                      {formatAppNumber(cargoGroupSplit.totalUsd)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('actions.payCargo', { ns: 'orders' })}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={closeCargoGroupForm}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      <Modal
        open={showReceiveForm}
        onClose={closeReceiveForm}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
        width={WIDE}
        title={t('batch.receiveTitle', { ns: 'orders' })}
      >
          <p style={{ color: '#666', marginBottom: '16px', fontSize: '0.9em' }}>
            {t('batch.receiveIntro', { ns: 'orders' })}
          </p>
          <BusyForm onSubmit={handleReceiveSubmit}>
            <div className="batch-sale-lines-wrap batch-sale-lines-wrap--scroll" style={{ marginBottom: 16 }}>
              <table className="batch-sale-lines" role="table">
                <thead>
                  <tr>
                    <th scope="col">{t('batch.product', { ns: 'orders' })}</th>
                    <th className="batch-sale-lines__th--num">{t('batch.orderedQty', { ns: 'orders' })}</th>
                    <th className="batch-sale-lines__th--num">
                      {t('batch.receivedQty', { ns: 'orders' })} <span style={{ color: '#e53e3e' }}>*</span>
                    </th>
                    <th scope="col">{t('batch.refundedCheckbox', { ns: 'orders' })}</th>
                  </tr>
                </thead>
                <tbody>
                  {receiveData.lines.map((line) => {
                    const received = Number(
                      parseQuantity(line.received, line.unit, { allowZero: true }).value,
                    );
                    const isShort = Number.isFinite(received) && received < line.ordered;
                    return (
                      <tr key={line.orderId}>
                        <td>{line.label}</td>
                        <td className="batch-sale-lines__td--num">{line.ordered}</td>
                        <td className="batch-sale-lines__td--num">
                          <input
                            className="batch-sale-lines__control"
                            type="number"
                            step={quantityStep(line.unit)}
                            inputMode={allowsDecimal(line.unit) ? 'decimal' : 'numeric'}
                            min="0"
                            max={line.ordered}
                            required
                            value={line.received}
                            onChange={(e) =>
                              updateReceiveLine(line.orderId, { received: e.target.value })
                            }
                          />
                        </td>
                        <td>
                          {isShort && !line.orderIsPaid ? (
                            <span style={{ color: '#777', fontSize: '0.85em' }}>
                              {t('batch.unpaidShortHint', { ns: 'orders' })}
                            </span>
                          ) : isShort ? (
                            <div>
                              <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <input
                                  type="checkbox"
                                  checked={line.refunded}
                                  onChange={(e) =>
                                    updateReceiveLine(line.orderId, { refunded: e.target.checked })
                                  }
                                />
                                <span>{t('batch.refundedCheckbox', { ns: 'orders' })}</span>
                              </label>
                              {line.refunded ? (
                                <div style={{ display: 'flex', gap: '6px', marginTop: '6px', flexWrap: 'wrap' }}>
                                  <AmountInput wholeOnly currency="UZS"
                                    className="batch-sale-lines__control"
                                    placeholder={t('batch.refundUzs', { ns: 'orders' })}
                                    value={line.refundUzs}
                                    onChange={(e) =>
                                      updateReceiveLine(line.orderId, { refundUzs: e.target.value })
                                    }
                                  />
                                  <AmountInput currency="USD"
                                    className="batch-sale-lines__control"
                                    placeholder={t('batch.refundUsd', { ns: 'orders' })}
                                    value={line.refundUsd}
                                    onChange={(e) =>
                                      updateReceiveLine(line.orderId, { refundUsd: e.target.value })
                                    }
                                  />
                                </div>
                              ) : (
                                <span style={{ color: '#999', fontSize: '0.85em' }}>
                                  {t('batch.refundedHint', { ns: 'orders' })}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span style={{ color: '#bbb' }}>—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="form-group">
              <label>{t('batch.shortfallNote', { ns: 'orders' })}</label>
              <textarea
                rows="2"
                value={receiveData.note}
                onChange={(e) => setReceiveData({ ...receiveData, note: e.target.value })}
              />
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('batch.confirmReceive', { ns: 'orders' })}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={closeReceiveForm}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      <Modal
        open={showPayOrderGroupForm}
        onClose={closePayOrderGroupForm}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
        width={WIDE}
        title={t('batch.payOrderGroupTitle', { ns: 'orders' })}
      >
          <p style={{ color: '#666', marginBottom: '16px', fontSize: '0.9em' }}>
            {t('batch.payOrderGroupIntro', { ns: 'orders' })}
          </p>
          <BusyForm onSubmit={handlePayOrderGroupSubmit}>
            <div className="batch-sale-lines-wrap batch-sale-lines-wrap--scroll" style={{ marginBottom: 16 }}>
              <table className="batch-sale-lines" role="table">
                <thead>
                  <tr>
                    <th scope="col">{t('batch.product', { ns: 'orders' })}</th>
                    <th scope="col">{t('form.category')}</th>
                    <th className="batch-sale-lines__th--num">{t('batch.qty', { ns: 'orders' })}</th>
                    <th className="batch-sale-lines__th--num">{uzsLabel}</th>
                    <th className="batch-sale-lines__th--num">{t('currency.usd', { ns: 'common' })}</th>
                  </tr>
                </thead>
                <tbody>
                  {payOrderGroupData.lines.map((line) => (
                    <tr key={line.orderId}>
                      <td>
                        #{line.orderId} — {productOrderPickerLabel(line.product_detail, t)}
                      </td>
                      <td>{line.product_detail?.category || <span style={{ color: '#999' }}>—</span>}</td>
                      <td className="batch-sale-lines__td--num">
                        {renderQuantityCell(
                          line.ordered_quantity,
                          line.received_quantity,
                          line.shortfall_status,
                          t,
                          line.product_detail?.unit,
                        )}
                      </td>
                      <td className="batch-sale-lines__td--num">
                        <AmountInput wholeOnly currency="UZS"
                          className="batch-sale-lines__control"
                          value={line.uzs ?? ''}
                          onChange={(e) => updatePayOrderGroupLine(line.orderId, 'uzs', e.target.value)}
                        />
                      </td>
                      <td className="batch-sale-lines__td--num">
                        <AmountInput currency="USD"
                          className="batch-sale-lines__control"
                          value={line.usd ?? ''}
                          onChange={(e) => updatePayOrderGroupLine(line.orderId, 'usd', e.target.value)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/*
              Out of which account the whole bill is paid. Under the table rather than in it,
              because **one bill leaves one pocket however many lines it has** -- a picker per
              row would invite five answers to one question, and the server reads one pair of
              keys for the request and carries them down. A currency is only asked about once
              some line has an amount in it.
            */}
            {(payOrderGroupTotals.uzs > 0 || payOrderGroupTotals.usd > 0) && (
              <div className="form-grid" style={{ margin: '0 0 12px', maxWidth: 560 }}>
                {payOrderGroupTotals.uzs > 0 && (
                  <AccountSelect
                    id="pay-order-group-uzs-account"
                    currency="UZS"
                    value={payOrderGroupData.uzs_account}
                    onChange={(v) => setPayOrderGroupData((prev) => ({ ...prev, uzs_account: v }))}
                  />
                )}
                {payOrderGroupTotals.usd > 0 && (
                  <AccountSelect
                    id="pay-order-group-usd-account"
                    currency="USD"
                    value={payOrderGroupData.usd_account}
                    onChange={(v) => setPayOrderGroupData((prev) => ({ ...prev, usd_account: v }))}
                  />
                )}
              </div>
            )}
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('actions.payOrder', { ns: 'orders' })}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={closePayOrderGroupForm}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      <Modal
        open={showBatchForm && (canManageStockOrders || canCreateOrder)}
        onClose={() => setShowBatchForm(false)}
        title={t('batch.title', { ns: 'orders' })}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
        width={WIDE}
      >
          <p style={{ color: '#555', fontSize: '0.9em', marginTop: 0, marginBottom: 16 }}>
            {t('batch.intro', { ns: 'orders' })}
          </p>
          <BusyForm onSubmit={handleBatchSubmit}>
            <div className="orders-batch-header-row">
              {canManageStockOrders && (
              <div className="form-group">
                <label>{t('form.orderType')}</label>
                <select
                  value={batchShared.order_type}
                  onChange={(e) => setBatchShared({ ...batchShared, order_type: e.target.value })}
                >
                  <option value="stock">{t('types.stock', { ns: 'orders' })}</option>
                  <option value="on_demand">{t('types.on_demand', { ns: 'orders' })}</option>
                </select>
              </div>
              )}
              <div className="form-group">
                <label>{t('form.supplierCountry')} <span style={{ color: '#e53e3e' }}>*</span></label>
                <FormSearchableSelect
                  value={batchShared.supplier_country}
                  onChange={(v) => setBatchShared({ ...batchShared, supplier_country: v })}
                  options={uniqueSupplierCountriesFromOrdersAndProducts(orders, products).map((country) => ({
                    value: country,
                    label: country.charAt(0).toUpperCase() + country.slice(1),
                  }))}
                  emptyLabel={t('form.selectCountry')}
                  placeholder={t('form.enterCountry')}
                  allowFreeText
                  freeTextApplyLabel={t('form.addCountry') + ': "{{query}}"'}
                  aria-label={t('form.supplierCountry')}
                />
              </div>
              <div className="form-group">
                <label>{t('form.supplierCargo')} <span style={{ color: '#888', fontWeight: 400, fontSize: '0.85em' }}>({t('form.optional')})</span></label>
                <FormSearchableSelect
                  value={batchShared.supplier_cargo}
                  onChange={(v) => setBatchShared({ ...batchShared, supplier_cargo: v })}
                  options={uniqueSupplierCargosFromOrders(orders).map((cargo) => ({
                    value: cargo,
                    label: cargo.charAt(0).toUpperCase() + cargo.slice(1),
                  }))}
                  emptyLabel={t('form.none')}
                  placeholder={t('form.enterCargo')}
                  allowFreeText
                  freeTextApplyLabel={t('form.addCargo') + ': "{{query}}"'}
                  aria-label={t('form.supplierCargo')}
                />
              </div>
              {batchShared.order_type === 'on_demand' && (
              <div className="form-group">
                <label>{t('form.customer')} <span style={{ color: '#e53e3e' }}>*</span></label>
                <div style={{ display: 'flex', gap: '10px', alignItems: 'stretch' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <CustomerSearchableSelect
                      customers={customers}
                      value={batchShared.customer}
                      onChange={(customerId) => setBatchShared({ ...batchShared, customer: customerId })}
                      placeholder={t('form.selectCustomer')}
                      aria-label={t('form.customer')}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn-edit"
                    onClick={() => setShowCustomerForm(true)}
                    style={{ whiteSpace: 'nowrap', alignSelf: 'center' }}
                  >
                    {t('form.newCustomer')}
                  </button>
                </div>
              </div>
              )}
              {/* **One advance for the order, not one per line.** The customer hands over a
                  single sum; working out what it covers is the system's job, not something to
                  be divided in somebody's head at the counter. Apportioned at submit by
                  `allocateOrderAdvance`, and previewed below as you type. */}
              {batchShared.order_type === 'on_demand' && (
                <>
                  <div className="form-group">
                    <label>{t('batch.advanceUsdLabel', { ns: 'orders' })}</label>
                    <AmountInput
                      currency="USD"
                      placeholder="0.00"
                      value={batchShared.advance_payment_amount}
                      onChange={(e) => setBatchShared({
                        ...batchShared, advance_payment_amount: e.target.value,
                      })}
                      aria-label={t('batch.advanceUsdLabel', { ns: 'orders' })}
                    />
                  </div>
                  <div className="form-group">
                    <label>{t('batch.advanceUzsLabel', { ns: 'orders' })}</label>
                    <AmountInput
                      currency="UZS"
                      /* The som ledger takes no tiyin, and a fractional som advance is refused
                         by the server outright -- see `whole_soum.TYPED_SOUM_KEYS`. */
                      wholeOnly
                      placeholder="0"
                      value={batchShared.advance_payment_amount_uzs}
                      onChange={(e) => setBatchShared({
                        ...batchShared, advance_payment_amount_uzs: e.target.value,
                      })}
                      aria-label={t('batch.advanceUzsLabel', { ns: 'orders' })}
                    />
                  </div>
                  <div className="form-group">
                    <label>{t('batch.advanceMethod', { ns: 'orders' })}</label>
                    <select
                      value={batchShared.advance_payment_type}
                      onChange={(e) => setBatchShared({
                        ...batchShared,
                        advance_payment_type: e.target.value,
                        // Leaving the wire resets the arrival question, so an order can never
                        // carry "not yet received" against notes somebody handed over.
                        advance_is_received: e.target.value === 'transfer'
                          ? batchShared.advance_is_received
                          : true,
                      })}
                      aria-label={t('batch.advanceMethod', { ns: 'orders' })}
                    >
                      <option value="cash">{t('batch.advanceCash', { ns: 'orders' })}</option>
                      <option value="card">{t('batch.advanceCard', { ns: 'orders' })}</option>
                      {/* A wire arrives in som -- one bank account, held in som. Offered only
                          when the deposit is som-only, because the server refuses the rest and a
                          control that produces a refusal is worse than one that is not there. */}
                      <option value="transfer" disabled={!advanceIsSomOnly}>
                        {t('batch.advanceTransfer', { ns: 'orders' })}
                      </option>
                    </select>
                    {!advanceIsSomOnly && (
                      <p className="orders-field-hint" style={{ marginTop: 4 }}>
                        {t('batch.advanceTransferSomOnly', { ns: 'orders' })}
                      </p>
                    )}
                  </div>
                  {batchShared.advance_payment_type === 'transfer' && (
                    <div className="form-group">
                      <label>{t('batch.advanceArrival', { ns: 'orders' })}</label>
                      <select
                        value={batchShared.advance_is_received ? 'yes' : 'no'}
                        onChange={(e) => setBatchShared({
                          ...batchShared,
                          advance_is_received: e.target.value === 'yes',
                        })}
                        aria-label={t('batch.advanceArrival', { ns: 'orders' })}
                      >
                        <option value="yes">{t('batch.advanceArrived', { ns: 'orders' })}</option>
                        <option value="no">{t('batch.advanceExpected', { ns: 'orders' })}</option>
                      </select>
                      <p className="orders-field-hint" style={{ marginTop: 4 }}>
                        {batchShared.advance_is_received
                          ? t('batch.advanceArrivedHint', { ns: 'orders' })
                          : t('batch.advanceExpectedHint', { ns: 'orders' })}
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
            {batchShared.order_type === 'on_demand' && (
              <p className="orders-field-hint" style={{ marginTop: 0 }}>
                {t('batch.advanceSharedHint', { ns: 'orders' })}
              </p>
            )}
            <div className="batch-sale-lines-block">
              <div className="batch-sale-lines-block__label" id="batch-order-lines-label">
                {t('batch.lineItems', { ns: 'orders' })}
              </div>
              <div className="batch-sale-lines-wrap batch-sale-lines-wrap--scroll">
                <table
                  className="batch-sale-lines batch-order-lines"
                  role="table"
                  aria-labelledby="batch-order-lines-label"
                >
                  <colgroup>
                    <col className="batch-col-category" />
                    <col className="batch-col-category" />
                    <col className="batch-col-product" />
                    <col className="batch-col-qty" />
                    <col className="batch-col-price" />
                    <col className="batch-col-price" />
                    {/* Jami tannarx -- read-only, so no room for a caret is needed */}
                    <col className="batch-col-price" />
                    <col className="batch-col-price" />
                    <col className="batch-col-price" />
                    <col className="batch-col-eshop" />
                    <col className="batch-col-row" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">{t('filters.categoryType')}</th>
                      <th scope="col">{t('form.category')}</th>
                      <th scope="col">{t('batch.product', { ns: 'orders' })}</th>
                      <th className="batch-sale-lines__th--num">{t('batch.qty', { ns: 'orders' })}</th>
                      <th className="batch-sale-lines__th--num">{t('batch.costUsd', { ns: 'orders' })}</th>
                      <th className="batch-sale-lines__th--num">{t('batch.costUzs', { ns: 'orders' })}</th>
                      <th className="batch-sale-lines__th--num">{t('batch.lineCostTotal', { ns: 'orders' })}</th>
                      <th className="batch-sale-lines__th--num">{t('batch.sellingUsd', { ns: 'orders' })}</th>
                      <th className="batch-sale-lines__th--num">{t('batch.sellingUzs', { ns: 'orders' })}</th>
                      <th scope="col">{t('form.eshop')} <span style={{ color: '#e53e3e' }}>*</span></th>
                      <th className="batch-sale-lines__th--action" aria-label={t('actions.delete', { ns: 'common' })} />
                    </tr>
                  </thead>
                  <tbody>
                    {batchLines.map((line) => {
                      const lineProducts = products.filter(
                        (p) =>
                          (!line.category_type || p.category_type === line.category_type) &&
                          (!line.category || p.category === line.category),
                      );
                      return (
                        <tr key={line.key}>
                          <td>
                            <FormSearchableSelect
                              value={line.category_type || ''}
                              onChange={(v) => updateBatchLine(line.key, 'category_type', v)}
                              options={productCategoryTypes}
                              emptyLabel={t('form.none')}
                              placeholder={t('form.none')}
                              aria-label={t('filters.categoryType')}
                              triggerClassName="batch-sale-lines__control"
                            />
                          </td>
                          <td>
                            <FormSearchableSelect
                              value={line.category || ''}
                              onChange={(v) => updateBatchLine(line.key, 'category', v)}
                              options={[...new Set(
                                products
                                  .filter((p) => !line.category_type || p.category_type === line.category_type)
                                  .map((p) => p.category)
                                  .filter(Boolean),
                              )].sort()}
                              emptyLabel={t('form.selectCategory')}
                              placeholder={t('form.selectCategory')}
                              aria-label={t('form.category')}
                              triggerClassName="batch-sale-lines__control"
                            />
                          </td>
                          <td>
                            <FormSearchableSelect
                              value={line.product || ''}
                              onChange={(v) => updateBatchLine(line.key, 'product', v)}
                              options={lineProducts.map((p) => ({ value: String(p.id), label: productOrderPickerLabel(p, t) }))}
                              emptyLabel={t('form.selectProduct')}
                              placeholder={t('form.selectProduct')}
                              aria-label={t('batch.product', { ns: 'orders' })}
                              triggerClassName="batch-sale-lines__control"
                            />
                          </td>
                          <td className="batch-sale-lines__td--num">
                            <input
                              className="batch-sale-lines__control"
                              type="number"
                              min={quantityStep(products.find((p) => String(p.id) === String(line.product))?.unit)}
                              step={quantityStep(products.find((p) => String(p.id) === String(line.product))?.unit)}
                              value={line.ordered_quantity ?? ''}
                              onChange={(e) => updateBatchLine(line.key, 'ordered_quantity', e.target.value)}
                              aria-label={t('batch.qty', { ns: 'orders' })}
                            />
                          </td>
                          <td className="batch-sale-lines__td--num">
                            <AmountInput currency="USD"
                              className="batch-sale-lines__control"
                              value={line.cost_usd_per_unit ?? ''}
                              onChange={(e) => updateBatchLine(line.key, 'cost_usd_per_unit', e.target.value)}
                              placeholder="0.00"
                              aria-label={t('batch.costUsd', { ns: 'orders' })}
                            />
                          </td>
                          <td className="batch-sale-lines__td--num">
                            <AmountInput currency="UZS"
                              className="batch-sale-lines__control"
                              step="1"
                              value={line.cost_uzs_per_unit ?? ''}
                              onChange={(e) => updateBatchLine(line.key, 'cost_uzs_per_unit', e.target.value)}
                              placeholder="0"
                              aria-label={t('batch.costUzs', { ns: 'orders' })}
                            />
                          </td>
                          {/* **This line's own cost: quantity times the rate beside it.** Both
                              currencies, because a line really can be paid partly in each and
                              the four buckets exist to keep the legs apart -- folding them into
                              one figure would need a rate this page does not hold. */}
                          <td className="batch-sale-lines__td--num batch-order-lines__total-cell">
                            {(() => {
                              const lineCost = lineCostTotals(line);
                              if (!lineCost.usd && !lineCost.uzs) {
                                return <span className="orders-field-hint">&mdash;</span>;
                              }
                              return (
                                <>
                                  {lineCost.usd ? (
                                    <div>{formatDisplayAmount(lineCost.usd, 'USD')}</div>
                                  ) : null}
                                  {lineCost.uzs ? (
                                    <div>{formatDisplayAmount(lineCost.uzs, 'UZS')}</div>
                                  ) : null}
                                </>
                              );
                            })()}
                          </td>
                          <td className="batch-sale-lines__td--num">
                            <AmountInput currency="USD"
                              className="batch-sale-lines__control"
                              value={line.selling_usd_per_unit ?? ''}
                              onChange={(e) => updateBatchLine(line.key, 'selling_usd_per_unit', e.target.value)}
                              placeholder="0.00"
                              aria-label={t('batch.sellingUsd', { ns: 'orders' })}
                            />
                          </td>
                          <td className="batch-sale-lines__td--num">
                            <AmountInput currency="UZS"
                              className="batch-sale-lines__control"
                              step="1"
                              value={line.selling_uzs_per_unit ?? ''}
                              onChange={(e) => updateBatchLine(line.key, 'selling_uzs_per_unit', e.target.value)}
                              placeholder="0"
                              aria-label={t('batch.sellingUzs', { ns: 'orders' })}
                            />
                          </td>
                          <td>
                            <FormSearchableSelect
                              value={line.eshop || ''}
                              onChange={(v) => updateBatchLine(line.key, 'eshop', v)}
                              options={eshopOptions}
                              emptyLabel={t('form.selectEshop')}
                              placeholder={t('form.enterEshop')}
                              allowFreeText
                              freeTextApplyLabel={t('form.addEshop') + ': "{{query}}"'}
                              aria-label={t('form.eshop')}
                              triggerClassName="batch-sale-lines__control"
                            />
                            {isClientEshopSlug(line.eshop) && (
                              <input
                                className="batch-sale-lines__control"
                                style={{ marginTop: 4 }}
                                type="text"
                                value={line.client_eshop_notes ?? ''}
                                onChange={(e) => updateBatchLine(line.key, 'client_eshop_notes', e.target.value)}
                                placeholder={t('form.clientNotesPlaceholder')}
                                aria-label={t('form.clientNotes')}
                              />
                            )}
                          </td>
                          <td className="batch-sale-lines__td--action">
                            {batchLines.length > 1 ? (
                              <button
                                type="button"
                                className="batch-sale-lines__remove"
                                onClick={() => removeBatchLine(line.key)}
                                title={t('actions.delete', { ns: 'common' })}
                                aria-label={t('actions.delete', { ns: 'common' })}
                              >
                                ×
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  {/* **What the order comes to.** The two per-unit columns stay blank on
                      purpose: a sum of rates ("$12.50 each" plus "$8.00 each") is not a figure
                      that means anything, and showing one would invite it to be read as a
                      total. Quantity and the cost totals are the two real sums. */}
                  <tfoot>
                    <tr className="batch-order-lines__totals">
                      <td colSpan={3}>{t('batch.totals', { ns: 'orders' })}</td>
                      <td className="batch-sale-lines__td--num">{batchTotals.quantity || 0}</td>
                      <td />
                      <td />
                      <td className="batch-sale-lines__td--num batch-order-lines__total-cell">
                        {batchTotals.costUsd ? (
                          <div>{formatDisplayAmount(batchTotals.costUsd, 'USD')}</div>
                        ) : null}
                        {batchTotals.costUzs ? (
                          <div>{formatDisplayAmount(batchTotals.costUzs, 'UZS')}</div>
                        ) : null}
                        {!batchTotals.costUsd && !batchTotals.costUzs ? (
                          <span className="orders-field-hint">&mdash;</span>
                        ) : null}
                      </td>
                      <td />
                      <td />
                      <td />
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
              {/* How the one advance came out per line, shown while it is being typed rather
                  than discovered on the orders list afterwards. */}
              {batchShared.order_type === 'on_demand'
                && (parseFloat(batchShared.advance_payment_amount) > 0
                  || parseFloat(batchShared.advance_payment_amount_uzs) > 0) ? (
                <p className="orders-field-hint batch-order-lines__advance-split">
                  <strong>{t('batch.advanceSplitLabel', { ns: 'orders' })}</strong>{' '}
                  {batchLines.map((line, idx) => {
                    const share = batchAdvanceSplit.shares[idx];
                    if (!share || (!share.usd && !share.uzs)) return null;
                    const parts = [];
                    if (share.usd) parts.push(formatDisplayAmount(share.usd, 'USD'));
                    if (share.uzs) parts.push(formatDisplayAmount(share.uzs, 'UZS'));
                    const product = products.find((p) => String(p.id) === String(line.product));
                    const name = product
                      ? `${product.brand} ${product.model}`
                      : t('batch.lineNumber', { ns: 'orders', number: idx + 1 });
                    return (
                      <span key={line.key} className="batch-order-lines__advance-share">
                        {name}: {parts.join(' + ')}
                      </span>
                    );
                  })}
                </p>
              ) : null}
            </div>
            <div className="form-actions batch-sale-lines-actions">
              <button type="button" className="btn-edit" onClick={addBatchLine}>
                + {t('batch.addLine', { ns: 'orders' })}
              </button>
              <SubmitButton className="btn-primary" disabled={batchCreating}>
                {batchCreating
                  ? t('creating', { ns: 'orders' })
                  : t('batch.createCount', { ns: 'orders', count: batchLines.filter((l) => l.product).length })}
              </SubmitButton>
              <button type="button" className="btn-edit" onClick={() => setShowBatchForm(false)}>
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      <Modal
        open={showCustomerForm}
        onClose={closeCustomerForm}
        closeLabel={t('actions.close', { ns: 'common' })}
        closeOnBackdrop={false}
        title={t('customerForm.title')}
      >
          <BusyForm onSubmit={handleCreateCustomer}>
            <div className="form-grid">
              <div className="form-group">
                <label>{t('name', { ns: 'common' })} *</label>
                <input
                  type="text"
                  value={newCustomerData.name}
                  onChange={(e) => setNewCustomerData({ ...newCustomerData, name: e.target.value })}
                  required
                />
              </div>
              <div className="form-group">
                <label>{t('phone', { ns: 'common' })} *</label>
                <input
                  type="text"
                  value={newCustomerData.telephone}
                  onChange={(e) => setNewCustomerData({ ...newCustomerData, telephone: e.target.value })}
                  required
                />
              </div>
              <div className="form-group">
                <label>{t('customerForm.instagram')}</label>
                <input
                  type="text"
                  value={newCustomerData.instagram}
                  onChange={(e) => setNewCustomerData({ ...newCustomerData, instagram: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>{t('customerForm.region')}</label>
                <select
                  value={newCustomerData.region}
                  onChange={(e) => setNewCustomerData({ ...newCustomerData, region: e.target.value })}
                >
                  {regionChoices.map((region) => (
                    <option key={region.value} value={region.value}>
                      {region.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="form-actions">
              <SubmitButton className="btn-primary">
                {t('customerForm.add')}
              </SubmitButton>
              <button
                type="button"
                className="btn-edit"
                onClick={closeCustomerForm}
              >
                {t('actions.cancel', { ns: 'common' })}
              </button>
            </div>
          </BusyForm>
      </Modal>

      {/* Filters. These used to be hidden whenever a stage form was open, because the form was a
          card on this page and the filters were noise stacked above it. A dialog covers the page
          on its own, so the filters simply stay where they are. */}
      {(
        <FilterPanel title={t('filters.title', { ns: 'orders' })} filters={filters} style={{ marginBottom: '16px' }}>
        <div className="filter-toolbar">
          <div className="filter-field">
            <label>{t('filters.categoryType', { ns: 'orders' })}</label>
            <select
              value={filters.category_type}
              onChange={(e) => setFilters({ ...filters, category_type: e.target.value })}
            >
              <option value="">{t('filters.allCategoryTypes', { ns: 'orders' })}</option>
              {productCategoryTypes.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <ProductCatalogFilterFields
            filters={filters}
            onFiltersChange={setFilters}
            options={getCascadedFilterOptions(orders, filters, (o) => o.product_detail, null, (order, _excl) => {
              if (filters.year) {
                const y = String(appZoneYearOf(order.created_at));
                if (y !== filters.year) return false;
              }
              if (filters.month) {
                const m = String(appZoneMonthOf(order.created_at));
                if (m !== filters.month) return false;
              }
              return true;
            })}
            t={(key, opts) => t(key, { ns: 'orders', ...opts })}
            fieldLabels={{
              category: t('filters.category', { ns: 'orders' }),
              brand: t('filters.brand', { ns: 'orders' }),
              model: t('filters.model', { ns: 'orders' }),
              size: t('filters.size', { ns: 'orders' }),
              color: t('filters.color', { ns: 'orders' }),
            }}
            emptyLabels={{
              category: t('filters.allCategories', { ns: 'orders' }),
              brand: t('filters.allBrands', { ns: 'orders' }),
              model: t('filters.allModels', { ns: 'orders' }),
              size: t('filters.allSizes', { ns: 'orders' }),
              color: t('filters.allColors', { ns: 'orders' }),
            }}
          />
          {canSeeStockOrders && (
          <div className="filter-field">
            <label>{t('filters.orderType', { ns: 'orders' })}</label>
            <select
              value={filters.order_type}
              onChange={(e) => setFilters({ ...filters, order_type: e.target.value })}
            >
              <option value="">{t('filters.allOrderTypes', { ns: 'orders' })}</option>
              <option value="stock">{t('types.stock', { ns: 'orders' })}</option>
              <option value="on_demand">{t('types.on_demand', { ns: 'orders' })}</option>
            </select>
          </div>
          )}
          <div className="filter-field">
            <label>{t('filters.status', { ns: 'orders' })}</label>
            <select
              value={filters.status}
              onChange={(e) => setFilters({ ...filters, status: e.target.value })}
            >
              <option value="">{t('filters.allStatuses', { ns: 'orders' })}</option>
              {orderStatusFilterOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="filter-field">
            <label>{t('filters.shortfall', { ns: 'orders' })}</label>
            <select
              value={filters.shortfall}
              onChange={(e) => setFilters({ ...filters, shortfall: e.target.value })}
            >
              <option value="">{t('filters.allDeliveries', { ns: 'orders' })}</option>
              <option value="pending">{t('filters.shortfallPending', { ns: 'orders' })}</option>
            </select>
          </div>
          <div className="filter-field">
            <label>{t('filters.supplierCargo', { ns: 'orders' })}</label>
            <select
              value={filters.supplier_cargo}
              onChange={(e) => setFilters({ ...filters, supplier_cargo: e.target.value })}
            >
              <option value="">{t('filters.allSupplierCargos', { ns: 'orders' })}</option>
              {supplierCargoFilterOptions.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </div>
          <div className="filter-field">
            <label>{t('filters.customer', { ns: 'orders' })}</label>
            <CustomerSearchableSelect
              variant="filter"
              customers={customerFilterOptions}
              value={filters.customer}
              allowEmpty
              emptyLabel={t('filters.allCustomers', { ns: 'orders' })}
              placeholder={t('filters.allCustomers', { ns: 'orders' })}
              extraOptions={[{ value: '__none__', label: t('filters.noCustomer', { ns: 'orders' }) }]}
              aria-label={t('filters.customer', { ns: 'orders' })}
              onChange={(customerId) => setFilters({ ...filters, customer: customerId })}
            />
          </div>
          {(() => {
            // Same reason as the filters themselves: the options offered must be the years and
            // months orders were *placed* in, or the list disagrees with what filtering does.
            const dateOpts = getCascadedDateOptions(orders, filters, (o) => o.created_at, (o) => o.product_detail);
            return (
              <>
                <div className="filter-field">
                  <label>{t('filters.year', { ns: 'orders' })}</label>
                  <select
                    value={filters.year}
                    onChange={(e) => setFilters({ ...filters, year: e.target.value })}
                  >
                    <option value="">{t('filters.allYears', { ns: 'common' })}</option>
                    {dateOpts.years.map((y) => (
                      <option key={y} value={y}>{y}</option>
                    ))}
                  </select>
                </div>
                <div className="filter-field">
                  <label>{t('filters.month', { ns: 'orders' })}</label>
                  <select
                    value={filters.month}
                    onChange={(e) => setFilters({ ...filters, month: e.target.value })}
                  >
                    <option value="">{monthOptions[0]?.label || t('filters.allMonths', { ns: 'common' })}</option>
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
                  order_type: '',
                  status: '',
                  shortfall: '',
                  customer: '',
                  year: '',
                  month: '',
                })
              }
            >
              {t('actions.clearAll', { ns: 'common' })}
            </button>
          </div>
        </div>
        </FilterPanel>
      )}

      <div className="table-card">
        <div className="table-card__toolbar">
          <TableDownloadButton
            tableRef={tableRef}
            filename="buyurtmalar"
            rowCount={filteredOrders.length}
          />
        </div>
        <div className="data-table-scroll">
        <table className="data-table" ref={tableRef}>
          <thead>
            <tr>
              <SortableTh columnId="id" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.id', { ns: 'common' })}</SortableTh>
              <SortableTh columnId="order_date" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.date', { ns: 'orders' })}</SortableTh>
              <SortableTh columnId="created_at" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.createdDate', { ns: 'orders' })}</SortableTh>
              <th>{t('table.actions', { ns: 'orders' })}</th>
              <SortableTh columnId="status" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.status', { ns: 'orders' })}</SortableTh>
              <SortableTh columnId="category_type" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.categoryType', { ns: 'orders' })}</SortableTh>
              <SortableTh columnId="category" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.category', { ns: 'orders' })}</SortableTh>
              <SortableTh columnId="brand" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.brand', { ns: 'orders' })}</SortableTh>
              <SortableTh columnId="model" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.model', { ns: 'orders' })}</SortableTh>
              <SortableTh columnId="size" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.size', { ns: 'orders' })}</SortableTh>
              <SortableTh columnId="color" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.color', { ns: 'orders' })}</SortableTh>
              <SortableTh columnId="supplier_country" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.supplierCountry', { ns: 'orders' })}</SortableTh>
              <SortableTh columnId="supplier_cargo" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.supplierCargo', { ns: 'orders' })}</SortableTh>
              <SortableTh columnId="eshop" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.eshop', { ns: 'orders' })}</SortableTh>
              {canSeeStockOrders && showCol('order_type') && (
              <SortableTh columnId="order_type" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.orderType', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('customer') && (
              <SortableTh columnId="customer" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.customer', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('qty') && (
              <SortableTh columnId="qty" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.qty', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('weight') && (
              <SortableTh columnId="weight" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.weight', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('selling_price_unit') && (
              <SortableTh columnId="selling_price_unit" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.sellingPerUnit', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('selling_price_unit_uzs') && (
              <SortableTh columnId="selling_price_unit_uzs" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.sellingPerUnitUzs', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('cost_per_unit') && (
              <SortableTh columnId="cost_per_unit" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.costPerUnit', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('cost_per_unit_uzs') && (
              <SortableTh columnId="cost_per_unit_uzs" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.costPerUnitUzs', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('total_cost') && (
              <SortableTh columnId="total_cost" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.totalCost', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('order_uzs') && (
              <SortableTh columnId="order_uzs" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.orderUzs', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('order_usd') && (
              <SortableTh columnId="order_usd" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.orderUsd', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('cargo_uzs') && (
              <SortableTh columnId="cargo_uzs" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.cargoUzs', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('cargo_usd') && (
              <SortableTh columnId="cargo_usd" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.cargoUsd', { ns: 'orders' })}</SortableTh>
              )}
              {showCol('cargo_unit_uzs') && (
              <th>{t('table.cargoUnitUzs', { ns: 'orders' })}</th>
              )}
              {showCol('cargo_unit_usd') && (
              <th>{t('table.cargoUnitUsd', { ns: 'orders' })}</th>
              )}
              {showCol('created_by') && (
              <SortableTh columnId="created_by" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.createdBy', { ns: 'orders' })}</SortableTh>
              )}
              <SortableTh columnId="ordered_note" sortCol={orderSort.sortCol} sortDir={orderSort.sortDir} onSort={orderSort.onHeaderClick}>{t('table.orderedNote', { ns: 'orders' })}</SortableTh>
            </tr>
          </thead>
          <tbody>
            {filteredOrders.length === 0 ? (
              <tr>
                <td colSpan={orderTableColumnCount} style={{ textAlign: 'center' }}>
                  {t('table.noOrders', { ns: 'orders' })}
                </td>
              </tr>
            ) : (
              sortedFilteredOrders.map((row) => {
                if (row.type === 'single') {
                  return renderOrderRow(row.order);
                }

                const agg = aggregateGroupOrders(row.orders);
                const first = agg.first;
                const expanded = expandedOrderGroups.has(row.groupId);
                const groupEshopLabel = formatEshopDisplay(first?.eshop, t);
                const openLine = row.orders.find((o) => !ORDER_TERMINAL_STATUSES.has(o.status));
                // One step for the parcel in hand: the earliest thing any line of it still
                // needs. `orders` as well as `row.orders`, so a cargo pool reaching beyond
                // this group is still judged against all of it.
                const groupSteps = availableGroupSteps(row.orders, orders);

                return (
                  <React.Fragment key={row.key}>
                    <tr
                      className="sale-group-row"
                      style={{ cursor: 'pointer' }}
                      onClick={(e) => {
                        if (e.target.closest('button')) return;
                        toggleOrderGroup(row.groupId);
                      }}
                    >
                      <td>{agg.idsLabel}</td>
                      <td>{formatAppDateTime(first?.order_date || first?.created_at)}</td>
                      {/* Every line of a batch is inserted in the same breath, so the group's
                          placed-date is its first line's. The cell is here above all so the
                          group row keeps the same number of cells as the lines under it. */}
                      <td>{formatAppDateTime(first?.created_at)}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        {groupSteps.includes('mark_ordered') && canMarkAsOrdered && (
                          <button
                            className="btn-status"
                            onClick={() => handleMarkAsOrderedGroup(row.orders)}
                            style={{ marginRight: '5px' }}
                          >
                            {t('actions.markAsOrdered', { ns: 'orders' })}
                          </button>
                        )}
                        {groupSteps.includes('mark_received') && canUpdateStatus && (
                          <button
                            className="btn-status"
                            onClick={() => handleMarkReceivedGroup(row.groupId, row.orders)}
                            style={{ marginRight: '5px' }}
                          >
                            {t('actions.markReceived', { ns: 'orders' })}
                          </button>
                        )}
                        {groupSteps.includes('pay_order') && canPayOrder && (
                          <ActionButton
                            className="btn-status"
                            onClick={() => handlePayOrderGroup(row.orders.filter(
                              (o) => !o.order_is_paid && o.status !== 'order_created' && !ORDER_TERMINAL_STATUSES.has(o.status),
                            ))}
                            style={{ marginRight: '5px' }}
                          >
                            {t('actions.payOrder', { ns: 'orders' })}
                          </ActionButton>
                        )}
                        {groupSteps.includes('pay_cargo') && canPayCargo && (
                          <button
                            className="btn-status"
                            onClick={() => handlePayCargoGroup(row.orders)}
                            style={{ marginRight: '5px' }}
                          >
                            {t('actions.payCargo', { ns: 'orders' })}
                          </button>
                        )}
                        {groupSteps.includes('finalize') && canMoveInventory && row.orders.some(
                          (o) => availableOrderSteps(o).includes('finalize') && o.order_type === 'stock',
                        ) && (
                          <ActionButton
                            className="btn-status"
                            onClick={() => handleMoveToInventoryGroup(row.groupId)}
                            style={{ marginRight: '5px' }}
                          >
                            {t('actions.moveToInventory', { ns: 'orders' })}
                          </ActionButton>
                        )}
                        {/* On-demand fulfillment for the whole order at once. Each line keeps
                            its own button too, since a customer can take some items and
                            decline others. */}
                        {groupSteps.includes('finalize') && canSellProduct && row.orders.some(
                          (o) => o.order_type === 'on_demand'
                            && availableOrderSteps(o).includes('finalize')
                            && !o.has_sale,
                        ) && (
                          <ActionButton
                            className="btn-status"
                            onClick={() => handleSellProductGroup(row.groupId)}
                            style={{ marginRight: '5px' }}
                          >
                            {t('actions.sellProduct', { ns: 'orders' })}
                          </ActionButton>
                        )}
                        {groupSteps.includes('finalize') && canMoveInventory && row.orders.some(
                          (o) => o.order_type === 'on_demand'
                            && availableOrderSteps(o).includes('finalize')
                            && !o.has_sale,
                        ) && (
                          <ActionButton
                            className="btn-status"
                            onClick={() => handleMoveToInventoryGroupFromOrder(row.groupId)}
                            style={{ marginRight: '5px' }}
                          >
                            {t('actions.moveToInventory', { ns: 'orders' })}
                          </ActionButton>
                        )}
                        {/* Cancels every remaining open line; individual lines have their own
                            cancel button inside the expanded group. */}
                        {canCancelOrder && openLine && (
                          <ActionButton
                            className="btn-edit"
                            onClick={() => handleCancelGroup(row.groupId)}
                            style={{ backgroundColor: '#f44336', color: 'white' }}
                          >
                            {t('actions.cancelGroup', { ns: 'orders' })}
                          </ActionButton>
                        )}
                      </td>
                      <td>
                        <span className={`status-badge ${agg.hasMixedStatus ? 'ordered' : (agg.activeStatuses[0] || agg.statuses[0])}`}>
                          {agg.hasMixedStatus
                            ? t('batch.mixedStatus', { ns: 'orders' })
                            : formatOrderStatus(agg.activeStatuses[0] || agg.statuses[0], tStatus)}
                        </span>
                        {/* Cancelled lines don't speak for the group's badge, so say so here —
                            otherwise "Sotildi" would hide that one item was cancelled. */}
                        {agg.cancelledCount > 0 && agg.activeStatuses.length > 0 && (
                          <small style={{ display: 'block', color: '#b45309', marginTop: 2 }}>
                            {t('batch.cancelledCountBadge', {
                              ns: 'orders', count: agg.cancelledCount,
                            })}
                          </small>
                        )}
                      </td>
                      <td><span style={{ color: '#999' }}>—</span></td>
                      <td><span style={{ color: '#999' }}>—</span></td>
                      <td>
                        <strong>{t('batch.multipleItems', { ns: 'orders' })}</strong>
                        <span style={{ color: '#666', fontSize: '0.85em' }}> ({row.orders.length})</span>
                      </td>
                      <td>—</td>
                      <td>—</td>
                      <td>—</td>
                      <td>{first?.supplier_country || <span style={{ color: '#999' }}>—</span>}</td>
                      <td>{first?.supplier_cargo || <span style={{ color: '#999' }}>—</span>}</td>
                      <td title={groupEshopLabel || ''}>
                        {groupEshopLabel ? <span>{groupEshopLabel}</span> : <span style={{ color: '#bbb' }}>—</span>}
                      </td>
                      {canSeeStockOrders && showCol('order_type') && (
                        <td>
                          <span className={`status-badge ${first?.order_type === 'stock' ? 'confirmed' : 'pending'}`}>
                            {orderTypeShortLabel(first?.order_type, t)}
                          </span>
                        </td>
                      )}
                      {showCol('customer') && (
                      <td>
                        {first?.order_type === 'on_demand' ? (
                          first?.customer_detail ? (
                            <div>
                              <strong>{first.customer_detail.name}</strong>
                              {first.customer_detail.telephone && (
                                <div style={{ fontSize: '0.82em', color: '#666' }}>{first.customer_detail.telephone}</div>
                              )}
                              {(agg.advanceUsd > 0 || agg.advanceUzs > 0) && (() => {
                                // Lines whose wired deposit has been agreed and not yet landed.
                                // Per line, because the order's one deposit is split across them
                                // and each carries its own flag.
                                const awaiting = (row.orders || []).filter(
                                  (o) => String(o?.advance_payment_type || '').toLowerCase() === 'transfer'
                                    && o?.advance_is_received === false,
                                );
                                const expected = awaiting.length > 0;
                                return (
                                  <div style={{ fontSize: '0.82em', color: expected ? '#b7791f' : '#4caf50' }}>
                                    {t('table.advance', { ns: 'orders' })}{' '}
                                    {[
                                      agg.advanceUsd > 0 ? formatDisplayAmount(agg.advanceUsd, 'USD') : null,
                                      agg.advanceUzs > 0 ? formatDisplayAmount(agg.advanceUzs, 'UZS') : null,
                                    ].filter(Boolean).join(' + ')}
                                    {/* Said in words, not by colour alone: the figure is on the
                                        row either way, and "the shop has this money" and "the
                                        shop is waiting for it" are different facts. */}
                                    {expected && (
                                      <>
                                        {' '}<em>{t('table.advanceExpected', { ns: 'orders' })}</em>
                                        {canReceiveAdvance && (
                                          <ActionButton
                                            className="btn-small"
                                            style={{ marginLeft: 6 }}
                                            onClick={() => receiveAdvances(awaiting)}
                                          >
                                            {t('table.advanceReceive', { ns: 'orders' })}
                                          </ActionButton>
                                        )}
                                      </>
                                    )}
                                  </div>
                                );
                              })()}
                            </div>
                          ) : (
                            <span style={{ color: '#f44336', fontSize: '0.85em' }}>{t('table.noCustomer', { ns: 'orders' })}</span>
                          )
                        ) : (
                          <span style={{ color: '#aaa' }}>—</span>
                        )}
                      </td>
                      )}
                      {showCol('qty') && (
                      <td>
                        {agg.quantity == null
                          // Units differ across the basket: one total per unit, no shortfall maths.
                          ? agg.quantityLabel
                          : renderQuantityCell(
                            agg.quantity,
                            agg.hasShortfall ? agg.receivedQuantity : null,
                            'pending',
                            t,
                            agg.quantityUnit,
                          )}
                      </td>
                      )}
                      {/* Whole-shipment weight; each line's own weight shows when expanded. */}
                      {showCol('weight') && (
                      <td>
                        {agg.weightTotal > 0 ? (
                          `${formatAppNumber(agg.weightTotal)} kg`
                        ) : (
                          <span style={{ color: '#bbb' }}>—</span>
                        )}
                      </td>
                      )}
                      {showCol('selling_price_unit') && (
                      <td>—</td>
                      )}
                      {showCol('selling_price_unit_uzs') && (
                      <td>—</td>
                      )}
                      {/*
                        Per-unit cost, both currencies. A group's lines each have their own, so
                        the heading row shows nothing and the figures appear when it is opened —
                        the same answer the two cargo-per-unit columns already give.

                        These two cells were missing, and their absence shifted every number
                        after them one heading to the left: the group's `costTotal` was printing
                        under "Tannarx/dona", its order total in som under "Jami xarajat", and
                        `created_by` under "Yuk/dona (USD)". 28 cells against 30 headings.
                      */}
                      {showCol('cost_per_unit') && (
                      <td>—</td>
                      )}
                      {showCol('cost_per_unit_uzs') && (
                      <td>—</td>
                      )}
                      {showCol('total_cost') && (
                      <td>{agg.costTotal > 0 ? `$${agg.costTotal.toFixed(2)}` : '—'}</td>
                      )}
                      {showCol('order_uzs') && (
                      <td>
                        {agg.orderUzs > 0 ? (
                          <span style={{ color: agg.allOrderPaid ? '#4caf50' : 'inherit' }}>{formatAppNumber(agg.orderUzs)} {uzsLabel}</span>
                        ) : (
                          <span style={{ color: '#bbb' }}>—</span>
                        )}
                      </td>
                      )}
                      {showCol('order_usd') && (
                      <td>
                        {agg.orderUsd > 0 ? (
                          <span style={{ color: agg.allOrderPaid ? '#4caf50' : 'inherit' }}>${agg.orderUsd.toFixed(2)}</span>
                        ) : (
                          <span style={{ color: '#bbb' }}>—</span>
                        )}
                      </td>
                      )}
                      {showCol('cargo_uzs') && (
                      <td>
                        {agg.cargoUzs > 0 ? (
                          <span style={{ color: agg.allCargoPaid ? '#4caf50' : 'inherit' }}>
                            {formatAppNumber(agg.cargoUzs)} {uzsLabel}
                          </span>
                        ) : (
                          <span style={{ color: '#bbb' }}>—</span>
                        )}
                      </td>
                      )}
                      {showCol('cargo_usd') && (
                      <td>
                        {agg.cargoUsd > 0 ? (
                          <span style={{ color: agg.allCargoPaid ? '#4caf50' : 'inherit' }}>
                            ${agg.cargoUsd.toFixed(2)}
                          </span>
                        ) : (
                          <span style={{ color: '#bbb' }}>—</span>
                        )}
                      </td>
                      )}
                      {showCol('cargo_unit_uzs') && (
                      <td title={t('table.cargoUnitVariesHint', { ns: 'orders' })}>
                        <span style={{ color: '#999' }}>—</span>
                      </td>
                      )}
                      {showCol('cargo_unit_usd') && (
                      <td title={t('table.cargoUnitVariesHint', { ns: 'orders' })}>
                        <span style={{ color: '#999' }}>—</span>
                      </td>
                      )}
                      {showCol('created_by') && (
                      <td>{first?.created_by_detail?.username || '-'}</td>
                      )}
                      <td>—</td>
                    </tr>
                    {expanded &&
                      row.orders.map((o) => renderOrderRow(o, `${row.key}-item-${o.id}`, 'sale-group-detail-row'))}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
          {/*
            Every figure in the totals row — quantity, weight, average selling, average cost,
            and the four money totals — belongs to a column the Purchasing Agent does not see.
            Keeping the row would print exactly the numbers the columns above it withhold.
          */}
          {showCol('qty') && (
          <tfoot>
            <tr>
              <td colSpan={orderFooterLabelColSpan} style={{ textAlign: 'right' }}>
                {t('table.total', { ns: 'orders' })}
              </td>
              {/*
                Every figure waits for the whole list. While the finished orders are still
                arriving the row shows "—" rather than a running subtotal: a total over half the
                rows is not a smaller number, it is the wrong one.
              */}
              <td style={{ fontWeight: 600 }}>
                {ordersFullyLoaded ? formatAppNumber(orderColumnTotals.quantity) : '—'}
              </td>
              <td style={{ fontWeight: 600 }}>
                {ordersFullyLoaded && orderColumnTotals.weight > 0
                  ? `${formatAppNumber(orderColumnTotals.weight)} kg`
                  : '—'}
              </td>
              <td
                style={{ fontWeight: 600 }}
                title={t('table.avgSellingHint', { ns: 'orders' })}
              >
                {ordersFullyLoaded && orderColumnTotals.avgSellingPerUnitOrdered > 0
                  ? `$${orderColumnTotals.avgSellingPerUnitOrdered.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : '—'}
              </td>
              <td style={{ fontWeight: 600 }}>
                {ordersFullyLoaded && orderColumnTotals.quantity > 0
                  ? `$${orderColumnTotals.avgCostPerUnit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : '—'}
              </td>
              <td style={{ fontWeight: 600 }}>
                {ordersFullyLoaded && orderColumnTotals.costTotal > 0
                  ? `$${orderColumnTotals.costTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : '—'}
              </td>
              <td style={{ fontWeight: 600 }}>
                {ordersFullyLoaded && orderColumnTotals.orderUzs > 0
                  ? `${formatAppNumber(orderColumnTotals.orderUzs)} ${uzsLabel}`
                  : '—'}
              </td>
              <td style={{ fontWeight: 600 }}>
                {ordersFullyLoaded && orderColumnTotals.orderUsd > 0
                  ? `$${orderColumnTotals.orderUsd.toFixed(2)}`
                  : '—'}
              </td>
              <td style={{ fontWeight: 600 }}>
                {ordersFullyLoaded && orderColumnTotals.cargoUzs > 0
                  ? `${formatAppNumber(orderColumnTotals.cargoUzs)} ${uzsLabel}`
                  : '—'}
              </td>
              <td style={{ fontWeight: 600 }}>
                {ordersFullyLoaded && orderColumnTotals.cargoUsd > 0
                  ? `$${orderColumnTotals.cargoUsd.toFixed(2)}`
                  : '—'}
              </td>
              <td colSpan="5">—</td>
            </tr>
          </tfoot>
          )}
        </table>
        </div>
      </div>
    </div>
  );
};

export default Orders;
