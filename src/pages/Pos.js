import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import api from '../utils/api';
import apiGetAll from '../utils/fetchAllPages';
import AmountInput from '../components/AmountInput';
import CustomerQuickAddModal from '../components/CustomerQuickAddModal';
import CustomerSearchableSelect from '../components/CustomerSearchableSelect';
import FormSearchableSelect from '../components/FormSearchableSelect';
import LanguageToggle from '../components/LanguageToggle';
import ProductSearchableSelect from '../components/ProductSearchableSelect';
import SaleCompletePayForm from '../components/SaleCompletePayForm';
import { buildReceiptHtml } from '../components/receiptPrint';
import printHtmlDocument from '../utils/printHtml';
import { useSettings } from '../contexts/SettingsContext';
import {
  addQuantities,
  allowsDecimal,
  formatQuantity,
  formatQuantityTotals,
  lineTotal,
  normalizeUnit,
  quantityStep,
  unitShort,
} from '../utils/quantity';
import { resolveShopName, readCachedShopSettings } from '../utils/shopIdentity';
import useAppTranslation from '../hooks/useAppTranslation';
import useBarcodeScanner from '../hooks/useBarcodeScanner';
import { usePermissions } from '../hooks/usePermissions';
import { normalizeScan, looksLikeLayerCode } from '../utils/layerBarcode';
import { beepError, beepOk, primeScanBeep } from '../utils/scanBeep';
import {
  applyScanToBatchLines,
  batchItemFromLine,
  batchLineTotals,
  convertLinesToCurrency,
  currencyForFirstLine,
  currencyForLayer,
  emptyBatchLine,
  linesPricedAboveCatalogue,
  productForLayer,
  repriceBatchLine,
} from './batchSaleLines';
import { checkBatchLines, layerAvailableQty } from './batchSaleChecks';
import { layerSalePickerLabel } from '../utils/productCost';
import { buildCombinedSaleForGroup } from '../utils/saleGroupDisplay';
import { formatDisplayAmount } from '../utils/currencyFormat';
import { getCachedProducts } from '../utils/catalogCache';
import './Pos.css';

/**
 * Kassa — the till.
 *
 * One screen for a counter sale: scan, and the basket fills; press To'lash, and the payment window
 * opens over it; the chek prints and the screen clears for the next customer. It exists because the
 * same sale on the Sotuvlar page costs two modals and a hunt through a table in between, which is
 * fine for reviewing a sale and hopeless with somebody waiting.
 *
 * **It writes no money code of its own, and that is the point.** The basket is assembled here, but
 * the sale is created by `batch_create` and paid for by `SaleCompletePayForm` — the same two calls
 * the Sotuvlar page makes, in the same order. Every guard those carry comes along: the overpayment
 * check, the shortfall classification that opens a nasiya or records a discount, the change legs,
 * the receivable settlement. Every money bug traced in this system lived in completion logic, and a
 * till with its own copy of that would be a second surface for all of them.
 *
 * **Full screen, no sidebar.** Chosen deliberately: fewer places to misclick with a queue, and more
 * room for the basket. Leaving is an explicit act.
 */
export default function Pos() {
  const { t } = useAppTranslation(['sales', 'common']);
  const tr = useCallback((key, opts) => t(key, { ns: 'sales', ...opts }), [t]);
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const canPay = hasPermission('sales.complete_pay');
  const { settings, refreshSettings } = useSettings();

  const [lines, setLines] = useState([emptyBatchLine()]);
  const [customer, setCustomer] = useState('');
  const [customers, setCustomers] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [products, setProducts] = useState([]);
  const [cbuRate, setCbuRate] = useState(null);
  const [packages, setPackages] = useState([]);
  const [currencyOverride, setCurrencyOverride] = useState('');
  const [showAddCustomer, setShowAddCustomer] = useState(false);
  const [paySale, setPaySale] = useState(null);
  // The sales `batch_create` just made, held only until they are paid for or thrown away. The
  // till creates its rows before the payment window opens — that is what lets the window be
  // handed the real sales instead of guessing at them — so backing out of that window leaves
  // them behind, and this is what names them to the discard route.
  const [unpaidIds, setUnpaidIds] = useState([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const seqRef = useRef(0);

  const say = useCallback((kind, text) => {
    seqRef.current += 1;
    setFeedback({ kind, text, seq: seqRef.current });
    if (kind === 'ok') beepOk();
    else beepError();
  }, []);

  useEffect(() => {
    if (!feedback) return undefined;
    const timer = setTimeout(() => setFeedback(null), 2500);
    return () => clearTimeout(timer);
  }, [feedback]);

  const loadShelf = useCallback(async () => {
    const [inv, cust, prods, pkgs] = await Promise.all([
      apiGetAll('/inventory/layers/', { params: { lite: 1 } }),
      apiGetAll('/customers/'),
      getCachedProducts(api),
      // Packaging is optional stock: a shop that does not box anything has none, and the till
      // must not refuse to open over it.
      apiGetAll('/packages/').catch(() => ({ data: [] })),
    ]);
    setInventory(inv.data.results || inv.data || []);
    setCustomers(cust.data.results || cust.data || []);
    setProducts(prods || []);
    setPackages(pkgs.data?.results || pkgs.data || []);
  }, []);

  useEffect(() => {
    primeScanBeep();
    loadShelf().catch(() => say('error', tr('pos.errLoad')));
    // Baskets a crash, a refresh or a closed laptop left behind — the ones the payment window's
    // own close handler never got to clear. The server decides what is stale and only ever looks
    // at this user's own untouched till rows, so a basket open on another screen is safe.
    api.post('/sales/discard_unpaid/', {}).catch(() => { /* housekeeping, never in the way */ });
    api.get('/exchange-rate/')
      .then((r) => setCbuRate(r.data?.rate ?? null))
      .catch(() => { /* a same-currency basket never needs it */ });
    // The full settings row, for `pos_customer_required`.
    //
    // `SettingsProvider` boots on `/settings/public/`, which carries the shop's name and nothing
    // else — it runs before anyone has signed in, so it cannot ask for more. The rest of the row
    // only arrives when something asks, and until now only the Sozlamalar page ever did. Without
    // this the till would read an absent flag on every visit, fall to the strict default and go
    // on demanding a customer however the Admin had set it.
    //
    // Failure is deliberately silent: the flag then stays unknown, which reads as "required" —
    // the behaviour the till has always had. A settings request must never stop a shop trading.
    refreshSettings();
  }, [loadShelf, say, tr, refreshSettings]);

  /**
   * Whether the till insists on a name before it will ring anything up.
   *
   * `!== false` and not a truthiness test, because the three states are different: `true` is the
   * Admin saying yes, `false` is the Admin saying no, and **`undefined` is not knowing yet** —
   * the row has not arrived, or the request failed. Not knowing has to read as "required", which
   * is both what the till has always done and the safer error: a customer asked for unnecessarily
   * costs one tap, while a customer never asked for is a fact nobody can reconstruct later.
   */
  const customerRequired = settings?.pos_customer_required !== false;

  /**
   * The currency the basket is being rung up in — the first item's, once there is one.
   *
   * `null` until then, and that null is the thing to be careful with: `resolveLayerListPrice`
   * compares the layer's own currency against it, finds no match, and converts. A $100 item
   * priced against a null currency came out as **0.01** — divided by the som rate as though it
   * were som. So nothing is ever priced against this directly; see `currencyForItem`.
   */
  const basketCurrency = useMemo(
    () => currencyForFirstLine(lines, inventory, products),
    [lines, inventory, products],
  );
  /**
   * What the basket is being rung up in.
   *
   * The first item's own currency by default, so nothing has to be chosen for the ordinary sale —
   * and an explicit choice wins, for the customer who wants a som-priced item in dollars. Choosing
   * one converts every line already in the basket; see `flipCurrency`.
   */
  const saleCurrency = currencyOverride || basketCurrency || 'USD';

  /**
   * The currency to price an incoming item against.
   *
   * The basket's, once it has one — a second item has to be quoted in the currency the first
   * established, or the total would add som to dollars. For the *first* item there is nothing to
   * follow, so it sets the currency itself, and pricing it in its own terms is both correct and
   * the only way to avoid the conversion that produced 0.01.
   */
  const currencyForItem = useCallback(
    (item) => currencyOverride
      || basketCurrency
      || currencyForLayer(item.value, inventory, products)
      || 'USD',
    [currencyOverride, basketCurrency, inventory, products],
  );

  /**
   * Ring the basket up in the other currency.
   *
   * Every line already in it is converted at the CBU rate, because a basket half in som and half
   * in dollars has no total. Refused without a rate rather than done badly — the alternative is
   * silently leaving the old figures under a new currency symbol.
   */
  const flipCurrency = (next) => {
    if (next === saleCurrency) return;
    if (lines.some((l) => l.layer) && !cbuRate) {
      say('error', tr('pos.errNoRate'));
      return;
    }
    setCurrencyOverride(next);
    setLines((prev) => convertLinesToCurrency(prev, next, cbuRate));
  };

  // `amount` is already what the customer pays: `selling_price` on a line is the per-unit price
  // *after* its discount, so `discount` beside it is what they were let off, not something still
  // to come away. Subtracting it here took it off twice — the same double-discount the payload
  // builder had, in the other direction.
  const totals = useMemo(() => batchLineTotals(lines, saleCurrency), [lines, saleCurrency]);

  /**
   * Everything on the shelf, in the one shape the picker and the scan reducer both read.
   *
   * `{ value, label, product, layer }` — the same items the Sotuvlar batch modal builds, so a
   * scan and a pick land on identical code and cannot diverge in what they add to the basket.
   */
  const pickerItems = useMemo(
    () => (inventory || [])
      .filter((layer) => Number(layer.quantity) > 0)
      .map((layer) => {
        const product = productForLayer(layer, products);
        if (!product) return null;
        return {
          value: String(layer.batch_id),
          label: layerSalePickerLabel(product, layer),
          product,
          layer,
        };
      })
      .filter(Boolean),
    [inventory, products],
  );

  /**
   * Put one item in the basket and say what happened — the single way anything gets added.
   *
   * Scanning and picking used to do this separately, and only the scanner ever spoke: the picker
   * dropped the result on the floor, so choosing a held item quietly did nothing at all and read
   * as a broken dropdown. One function now, because "two screens doing the same thing two ways"
   * is the bug this basket has already produced twice.
   *
   * The two refusals are worded apart on purpose. Sold out means go and look at the shelf; held
   * means go and finish the sale named in the message — the goods are physically right there,
   * which makes "there is no more in stock" not merely unhelpful but visibly untrue.
   */
  const addItem = useCallback((item) => {
    setLines((prev) => {
      const { lines: next, result } = applyScanToBatchLines(prev, item, {
        inventory, products, saleCurrency: currencyForItem(item), cbuRate,
      });
      if (result.kind === 'at-hold-cap') {
        say('error', tr('pos.atHoldCap', { name: result.label, sales: result.sales }));
      } else if (result.kind === 'at-stock-cap') {
        say('error', tr('pos.atStockCap', { name: result.label }));
      } else {
        say('ok', tr('pos.scanAdded', { name: result.label }));
      }
      return next;
    });
  }, [inventory, products, currencyForItem, cbuRate, say, tr]);

  const handleScan = useCallback((raw) => {
    const code = normalizeScan(raw);
    if (!code) return;
    const item = pickerItems.find((i) => normalizeScan(i.layer?.barcode) === code);
    if (!item) {
      // Silence for anything that is not recognisably one of ours — the hook fires on any fast
      // burst, and beeping at a fast typist teaches them to ignore the beep.
      if (looksLikeLayerCode(code)) say('error', tr('pos.scanUnknown', { code }));
      return;
    }
    addItem(item);
  }, [pickerItems, addItem, say, tr]);

  useBarcodeScanner({ enabled: !paySale, onScan: handleScan });

  const setLine = (key, patch) => setLines(
    (prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)),
  );
  /**
   * The price and discount boxes, edited through the same rule the Sotuvlar form uses.
   *
   * They are not two independent numbers. `batchItemFromLine` sends the **list** price whenever a
   * discount is present and lets the server subtract, so a till that stored a discount without
   * lowering the price it displays would show 109 and charge 89.
   */
  const repriceLine = (key, field, value) => setLines(
    (prev) => prev.map((l) => (l.key === key ? repriceBatchLine(l, field, value, saleCurrency) : l)),
  );
  const dropLine = (key) => setLines((prev) => {
    const next = prev.filter((l) => l.key !== key);
    return next.length ? next : [emptyBatchLine()];
  });
  const bumpQty = (line, by) => {
    const item = pickerItems.find((i) => i.value === String(line.layer));
    const cap = item ? layerAvailableQty(item.layer) : Infinity;
    // One piece at a time, or a tenth of a kg, g or m -- the precision the unit allows.
    const step = Number(quantityStep(line.unit));
    const next = Math.max(step, Math.min(cap, addQuantities(Number(line.quantity) || 0, by * step)));
    // One box per unit: a line for three pairs needs three boxes, and leaving the packaging at
    // its old count is how a basket passes the stock check and short-changes the store room.
    // **Pieces only.** A kg/g/m line is one bag however much is in it (the owner's decision of
    // 2026-12-01), so weighing out more sugar must not ask for more boxes.
    const pkg = line.packageLines?.[0];
    const isPiece = !allowsDecimal(line.unit);
    setLine(line.key, {
      quantity: String(next),
      ...(pkg && isPiece ? { packageLines: [{ ...pkg, quantity: next }] } : {}),
    });
  };

  const filled = lines.filter((l) => l.layer);

  /** Every category with something on the shelf — the filter above the picker. */
  const categories = useMemo(
    () => [...new Set(pickerItems.map((i) => i.product?.category).filter(Boolean))].sort(),
    [pickerItems],
  );
  const [category, setCategory] = useState('');
  const visibleItems = useMemo(
    () => (category ? pickerItems.filter((i) => i.product?.category === category) : pickerItems),
    [pickerItems, category],
  );

  /**
   * Ring the basket up, then hand it to the payment window.
   *
   * Two calls, both existing: `batch_create` makes the sales exactly as the Sotuvlar page does,
   * and its response carries the created rows, so they go straight into the payment form without
   * a second fetch or a guess about which sales were just made.
   */
  const startPayment = async () => {
    if (customerRequired && !customer) { say('error', tr('pos.errCustomer')); return; }
    setBusy(true);
    try {
      // The shelf as it stands *now*, not as it was when the till was opened. Somebody else may
      // have sold the last pair while this basket was being built, and finding out from the
      // server after the customer is at the counter is the worst moment to find out.
      let shelf = inventory;
      try {
        const fresh = await apiGetAll('/inventory/layers/', { params: { lite: 1 } });
        shelf = fresh.data.results || fresh.data || [];
        setInventory(shelf);
      } catch { /* keep what we have and let the server be the backstop */ }

      const problem = checkBatchLines(lines, { inventory: shelf, packages });
      if (problem) { say('error', tr(`pos.check.${problem.code}`, problem.params)); return; }

      // Selling above the shelf price is allowed; typing an extra zero is not something the shop
      // should find out about a week later. Asked once, here — afterwards a ten-times price reads
      // as an ordinary sale, with nothing short and nothing failing to balance.
      const above = linesPricedAboveCatalogue(filled);
      if (above.length) {
        const detail = above
          .map((r) => tr('batch.abovePriceLine', {
            asked: formatDisplayAmount(r.asked, saleCurrency),
            shelf: formatDisplayAmount(r.shelf, saleCurrency),
          }))
          .join('\n');
        const message = `${tr('batch.abovePriceConfirm', { count: above.length })}\n\n${detail}`;
        // eslint-disable-next-line no-alert
        if (!window.confirm(message)) return;
      }

      const { data } = await api.post('/sales/batch_create/', {
        // `null`, not an absent key and not `NaN`: the server tells a till basket with no
        // customer apart from a malformed one, and only lets the first through.
        customer: customer ? parseInt(customer, 10) : null,
        // The Sotuvlar batch form posts an identical body to this endpoint, so the till has to
        // name itself: only a basket rung up here may later be discarded unpaid.
        source: 'pos',
        defaults: { sale_type: 'bought_from_shop', sale_currency: saleCurrency, status: 'pending' },
        // Built by the same function the Sotuvlar modal uses — see `batchItemFromLine` for why
        // the price sent is the list price whenever a discount is present.
        items: filled.map((l) => batchItemFromLine(l, saleCurrency)),
      });
      const created = data.created || [];
      if (!created.length) { say('error', tr('pos.errCreate')); return; }
      setUnpaidIds(created.map((s) => s.id));
      setPaySale(buildCombinedSaleForGroup(created));
    } catch (err) {
      const d = err?.response?.data;
      say('error', d?.error || d?.detail || tr('pos.errCreate'));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Back out of the payment window: throw the rows away rather than leave them lying about.
   *
   * Pressing To'lash creates the sales, so changing your mind at the payment window used to leave
   * pending rows in Sotuvlar describing a purchase that never happened. Nothing has moved at this
   * point — no stock, no money — so they are deleted outright rather than cancelled; a
   * «Bekor qilindi» row for every mis-press teaches the shop to ignore cancelled sales.
   *
   * **The basket on screen is deliberately kept.** Backing out is usually "wait, wrong price" or
   * "wrong customer", and the next thing wanted is the same basket with one thing changed, not an
   * empty counter. Pressing To'lash again simply creates fresh rows.
   *
   * A failure here is swallowed: the shop is not blocked from serving the next customer because
   * some tidying-up did not go through, and the till's own sweep clears the row next time it opens.
   */
  const discardUnpaid = useCallback(async (ids) => {
    if (!ids?.length) return;
    try {
      await api.post('/sales/discard_unpaid/', { sales: ids });
    } catch { /* the sweep on the next till open is the backstop */ }
  }, []);

  const abandonPayment = async () => {
    const ids = unpaidIds;
    setUnpaidIds([]);
    setPaySale(null);
    await discardUnpaid(ids);
    if (ids.length) say('ok', tr('pos.discarded'));
  };

  /** Print the chek and clear the counter for the next customer. */
  const finishSale = async (saleId) => {
    try {
      const res = await api.get(`/sales/${saleId}/receipt/`);
      const html = buildReceiptHtml(res.data, {
        // The shop names itself; see the same call in Sales.js. The locale string stays as the last
        // fallback rung so a failed settings fetch still prints a named chek.
        shopName: resolveShopName(settings, readCachedShopSettings(), tr('receipt.shopName')),
        subtotal: tr('receipt.subtotal'),
        discount: tr('receipt.discount'), total: tr('receipt.total'),
        creditTitle: tr('receipt.creditTitle'), creditDue: tr('receipt.creditDue'),
        giveaway: tr('receipt.giveaway'), thanks: tr('receipt.thanks'),
        returned: tr('receipt.returned'),
        returnedPartial: tr('receipt.returnedPartial'),
        refundPending: tr('receipt.refundPending'),
        refundedTotal: tr('receipt.refundedTotal'),
        netTotal: tr('receipt.netTotal'),
        paidWith: tr('receipt.paidWith'),
        changeGiven: tr('receipt.changeGiven'),
        // Som the bank still owes prints in its own block, so it needs its own wording and
        // not a method name -- see `transferExpectedMarkup`.
        transferExpectedTitle: tr('receipt.transferExpectedTitle'),
        transferExpectedHint: tr('receipt.transferExpectedHint'),
        methods: {
          cash: tr('receipt.methodCash'),
          transfer: tr('receipt.methodTransfer'),
          click: tr('receipt.methodClick'),
          payme: tr('receipt.methodPayme'),
          card: tr('receipt.methodCard'),
        },
      });
      if (html) printHtmlDocument(html);
    } catch {
      // The sale is already complete and the money is in the till; a chek that failed to print is
      // an annoyance, not a reason to alarm somebody mid-queue. It can be reprinted from Sotuvlar.
      say('error', tr('receipt.failed'));
    }
    setLines([emptyBatchLine()]);
    setCustomer('');
    setUnpaidIds([]);
    setPaySale(null);
    loadShelf().catch(() => {});
    say('ok', tr('pos.done'));
  };

  const money = (v) => formatDisplayAmount(v, saleCurrency);
  // The currency named in the column headings and beside every price box, so a figure is never a
  // bare number: it matches the selector above, which is what the seller changed to get here.
  const unitName = saleCurrency;

  return (
    <div className="pos">
      <header className="pos__bar">
        <h1>{tr('pos.title')}</h1>
        <div
          className={`pos__feedback pos__feedback--${feedback?.kind || 'idle'}`}
          role="status"
          aria-live="polite"
        >
          {feedback?.text || ''}
        </div>
        <LanguageToggle />
        <button type="button" className="btn-edit" onClick={() => navigate('/sales')}>
          {tr('pos.exit')}
        </button>
      </header>

      <div className="pos__body">
        <section className="pos__basket">
          <div className="pos__tools">
            <label className="pos__tool pos__tool--currency">
              <span className="pos__tool-label">{tr('pos.currency')}</span>
              <select
                value={saleCurrency}
                onChange={(e) => flipCurrency(e.target.value)}
                className={`pos__currency pos__currency--${saleCurrency.toLowerCase()}`}
              >
                <option value="USD">{tr('pos.currencyUsd')}</option>
                <option value="UZS">{tr('pos.currencyUzs')}</option>
              </select>
            </label>
            <label className="pos__tool pos__tool--grow">
              <span className="pos__tool-label">{tr('pos.category')}</span>
              {/* The same control the new-sale form uses for this field: a select to look at, a
                  search box the moment it opens. With 150 categories, typing is the only way. */}
              <FormSearchableSelect
                value={category}
                onChange={setCategory}
                options={categories}
                emptyLabel={tr('pos.allCategories')}
                placeholder={tr('pos.allCategories')}
                aria-label={tr('pos.category')}
                triggerClassName="pos__control"
              />
            </label>
            <label className="pos__tool pos__tool--search">
              <span className="pos__tool-label">{tr('pos.addItem')}</span>
              <ProductSearchableSelect
                pickerItems={visibleItems}
                products={products}
                inventoryRows={inventory}
                value=""
                onChange={(layerId) => {
                  const item = pickerItems.find((i) => i.value === String(layerId));
                  if (!item) return;
                  // Same path as a scan, so a refusal is spoken rather than swallowed.
                  addItem(item);
                }}
                placeholder={tr('pos.search')}
                aria-label={tr('pos.addItem')}
              />
            </label>
          </div>
          <p className="pos__hint">{tr('pos.scanHint')}</p>

          {filled.length === 0 ? (
            <div className="pos__empty">
              <div className="pos__empty-mark" aria-hidden="true">🛒</div>
              <p className="pos__empty-title">{tr('pos.empty')}</p>
              <p className="pos__empty-hint">{tr('pos.emptyHint')}</p>
            </div>
          ) : (
            <div className="pos__table">
              {/* Column headings, because a bare 109 beside a bare 0 tells the seller nothing about
                  which is the price, which is the discount, and whether either is per unit. */}
              <div className="pos__head" role="row">
                <span>{tr('pos.colItem')}</span>
                <span className="pos__head--mid">{tr('pos.colQty')}</span>
                <span className="pos__head--num">{tr('pos.colPrice', { currency: unitName })}</span>
                <span className="pos__head--num">{tr('pos.colDiscount', { currency: unitName })}</span>
                <span className="pos__head--pkg">{tr('pos.colPackage')}</span>
                <span className="pos__head--sum">{tr('pos.colLineTotal')}</span>
                <span />
              </div>
              <ul className="pos__lines">
                {filled.map((line) => {
                  const p = products.find((x) => String(x.id) === String(line.product));
                  const name = p ? `${p.brand} ${p.model}` : `#${line.layer}`;
                  // Size, colour, then what kind of thing it is. `category` is free text on the
                  // product and never a translation key, so it prints exactly as the shop typed
                  // it — unlike `category_type`, which has a lookup table behind it.
                  //
                  // Last of the three on purpose: size and colour are what tell two otherwise
                  // identical rows apart, and that is what the seller scans the basket for.
                  const specs = p
                    ? [
                        p.size && tr('pos.specSize', { value: p.size }),
                        p.color,
                        p.category,
                      ].filter(Boolean)
                    : [];
                  // `Number`, never `parseInt`: 2.5 kg is 2.5, and `parseInt` would sell it
                  // as 2 on screen while the server charged for 2.5.
                  const qty = Number(line.quantity) || 0;
                  const weighed = allowsDecimal(line.unit);
                  const unit = Number(line.selling_price) || 0;
                  const off = Number(line.discount_price) || 0;
                  const item = pickerItems.find((i) => i.value === String(line.layer));
                  // What is free to sell. A unit promised to an unfinished sale is on the shelf
                  // but not for this customer, so counting it here would offer goods the till
                  // will refuse a moment later.
                  const inStock = item ? layerAvailableQty(item.layer) : 0;
                  const pkg = line.packageLines?.[0]?.package_type || '';
                  return (
                    <li className="pos__line" key={line.key}>
                      <div className="pos__line-item">
                        <div className="pos__line-name">{name}</div>
                        <div className="pos__line-sub">
                          {specs.map((s) => (
                            <span className="pos__chip" key={s}>{s}</span>
                          ))}
                          <span className="pos__line-stock">
                            {tr('pos.inStock', { qty: formatQuantity(inStock, normalizeUnit(line.unit)) })}
                          </span>
                        </div>
                      </div>

                      <div className="pos__line-qty">
                        <button
                          type="button"
                          onClick={() => bumpQty(line, -1)}
                          aria-label={tr('pos.qtyLess')}
                          title={tr('pos.qtyLess')}
                        >
                          −
                        </button>
                        {/* A kg, g or m line is typed, not just stepped: 2.5 kg is not reachable
                            by pressing "+" from 1 in any reasonable number of presses. */}
                        {weighed ? (
                          <input
                            className="pos__line-qty-input"
                            type="number"
                            inputMode="decimal"
                            min={quantityStep(line.unit)}
                            step={quantityStep(line.unit)}
                            value={line.quantity}
                            onChange={(e) => setLine(line.key, { quantity: e.target.value })}
                            aria-label={`${tr('pos.colQty')} (${unitShort(line.unit)})`}
                            style={{ width: '5.5em', textAlign: 'center' }}
                          />
                        ) : (
                          <strong>{formatQuantity(qty)}</strong>
                        )}
                        {weighed ? <small>{unitShort(line.unit)}</small> : null}
                        <button
                          type="button"
                          onClick={() => bumpQty(line, +1)}
                          aria-label={tr('pos.qtyMore')}
                          title={tr('pos.qtyMore')}
                          disabled={inStock > 0 && qty >= inStock}
                        >
                          +
                        </button>
                      </div>

                      {/* No currency badge inside the box: the column heading above names it, and
                          a badge would push the digits out of line with their own heading. */}
                      {/* Grouped digits: 150000 reads as 150 000. A som price runs to six digits
                          and an ungrouped one is genuinely hard to check at a counter with somebody
                          waiting. `AmountInput` hands back the raw value, so the basket still stores
                          "150000" and nothing downstream knows the difference.
                          `wide={false}` because `.amount-input--wide` would put a 10ch floor under
                          these boxes and push the till's grid out of line. */}
                      <AmountInput
                        className="pos__line-price pos__line-price--unit"
                        wide={false}
                        currency={saleCurrency}
                        wholeOnly={saleCurrency === 'UZS'}
                        value={line.selling_price}
                        onChange={(e) => repriceLine(line.key, 'selling_price', e.target.value)}
                        aria-label={tr('pos.colPrice', { currency: unitName })}
                      />

                      {/* The modifier is not decoration: on a phone the line is re-laid out into
                          four rows and the two boxes land in different cells, which CSS cannot do
                          while they are indistinguishable. */}
                      <AmountInput
                        className="pos__line-price pos__line-price--off"
                        wide={false}
                        currency={saleCurrency}
                        wholeOnly={saleCurrency === 'UZS'}
                        placeholder="0"
                        value={line.discount_price || ''}
                        onChange={(e) => repriceLine(line.key, 'discount_price', e.target.value)}
                        aria-label={tr('pos.colDiscount', { currency: unitName })}
                      />

                      <select
                        className={`pos__line-pkg${pkg ? '' : ' pos__line-pkg--none'}`}
                        value={pkg}
                        onChange={(e) => setLine(line.key, {
                          packageLines: e.target.value
                            ? [{ package_type: e.target.value, quantity: qty || 1 }]
                            : [],
                        })}
                        aria-label={tr('pos.colPackage')}
                      >
                        <option value="">{tr('pos.noPackage')}</option>
                        {packages.map((pk) => (
                          <option key={pk.package_type} value={pk.package_type}>
                            {tr('pos.packageOption', { type: pk.package_type, qty: pk.quantity })}
                          </option>
                        ))}
                      </select>

                      <div className="pos__line-total">
                        <strong>{money(lineTotal(qty, unit, saleCurrency))}</strong>
                        {/* What was let off, stated once per line. The discount box shows the
                            per-unit figure; on three pairs the two are not the same number. */}
                        {off > 0 && (
                          <span className="pos__line-off">
                            {tr('pos.lineSaved', { amount: money(lineTotal(qty, off, saleCurrency)) })}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        className="pos__line-drop"
                        onClick={() => dropLine(line.key)}
                        aria-label={tr('pos.remove')}
                        title={tr('pos.remove')}
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>

        <aside className="pos__pay">
          <label className="pos__customer">
            <span className="pos__tool-label">
              {tr('pos.customer')}{' '}
              {/* Say which it is. A field marked neither way is one the cashier has to find out
                  about by pressing the button and being refused. */}
              {customerRequired ? (
                <em className="pos__required">{tr('pos.required')}</em>
              ) : (
                <em className="pos__optional">{tr('pos.optional')}</em>
              )}
            </span>
            <div className="pos__customer-row">
              <CustomerSearchableSelect
                customers={customers}
                value={customer}
                onChange={setCustomer}
                placeholder={tr('pos.customerPick')}
                aria-label={tr('pos.customer')}
              />
              <button
                type="button"
                className="btn-edit"
                onClick={() => setShowAddCustomer(true)}
                title={tr('pos.addCustomer')}
              >
                +
              </button>
            </div>
          </label>

          <div className="pos__totals">
            <div><span>{tr('pos.items')}</span><strong>{filled.length}</strong></div>
            {/* Pieces alone stay the bare count; once something is weighed each unit shows apart. */}
            <div><span>{tr('pos.units')}</span><strong>{formatQuantityTotals(totals.quantitiesByUnit)}</strong></div>
            {totals.discount > 0 && (
              <>
                <div>
                  <span>{tr('pos.subtotal')}</span>
                  <strong>{money(totals.amount + totals.discount)}</strong>
                </div>
                <div className="pos__saved">
                  <span>{tr('pos.discount')}</span>
                  <strong>−{money(totals.discount)}</strong>
                </div>
              </>
            )}
            <div className="pos__grand">
              <span>{tr('pos.total')}</span>
              <strong>{money(totals.amount)}</strong>
            </div>
          </div>

          <button
            type="button"
            className="pos__checkout"
            onClick={startPayment}
            disabled={busy || !filled.length || (customerRequired && !customer) || !canPay}
          >
            {busy ? tr('pos.checkoutBusy') : tr('pos.checkout')}
            {!busy && filled.length > 0 && (
              <span className="pos__checkout-sum">{money(totals.amount)}</span>
            )}
          </button>
          {/* Why the button is grey. Otherwise a disabled TO'LASH with a full basket is a puzzle. */}
          {canPay && !busy && (!filled.length || (customerRequired && !customer)) && (
            <p className="pos__hint pos__hint--block">
              {!filled.length ? tr('pos.needItems') : tr('pos.needCustomer')}
            </p>
          )}
          {!canPay && <p className="pos__hint">{tr('pos.noPayPermission')}</p>}
        </aside>
      </div>

      <CustomerQuickAddModal
        open={showAddCustomer}
        onClose={() => setShowAddCustomer(false)}
        onCreated={(created) => {
          setCustomers((prev) => [created, ...prev]);
          setCustomer(String(created.id));
          setShowAddCustomer(false);
        }}
        showNotification={(text, kind) => say(kind === 'error' ? 'error' : 'ok', text)}
      />

      {/* The existing payment window, unchanged. Every guard it carries — the overpayment check,
          the nasiya and discount classification, the change legs — comes with it. */}
      {paySale && (
        <SaleCompletePayForm
          sale={paySale}
          onClose={abandonPayment}
          onSuccess={() => finishSale(paySale.id)}
          showNotification={(text, kind) => say(kind === 'error' ? 'error' : 'ok', text)}
        />
      )}
    </div>
  );
}
