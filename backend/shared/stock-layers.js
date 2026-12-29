const { saleConsumption } = require("./sale-consumption");
const { buildPepsLayers, consumePepsLayers } = require("./inventory-costing");
const { getMateriaPrimaStockIncrement } = require("./products");
const { isCancelledRecord } = require("./status");

// Build a private working copy. The caller persists changes together with stock.
function planStockLayers({ products, movements, purchases, collection, exclude = null, sales = [], targets = [] }) {
  const entries = new Map();
  const changed = new Map();
  const groups = new Map();
  const known = new Set();
  const byId = new Map(products.map(p => [String(p.id), p]));

  function add(row) {
    const id = String(row.productoId);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  for (const m of movements) {
    if (m.direccion !== "entrada" || isCancelledRecord(m) || (exclude && m.productionId === exclude)) continue;
    if (m.isCanonical) known.add(m.sourceId + ":" + m.sourceItemIndex);
    entries.set(String(m.id), m);
    add(m);
  }
  // A purchase made before canonical movements existed must be counted once.
  for (const p of purchases) {
    if (isCancelledRecord(p)) continue;
    (p.items || []).forEach((item, i) => {
      const product = byId.get(String(item.id));
      if (!product || known.has(p.id + ":" + i)) return;
      const quantity = getMateriaPrimaStockIncrement(product, item.cantidad);
      const value = Number(item.costo) * Number(item.cantidad);
      const row = {
        id: "legacy:" + p.id + ":" + i, productoId: product.id, fecha: p.fecha,
        sourceId: p.id, sourceType: "compra", sourceItemIndex: i, isCanonical: true,
        direccion: "entrada", tipo: "compra-canonica", cantidad: quantity, costoTotal: value,
        originalQuantity: quantity, originalValue: value, flavorId: item.flavorId || null,
        toppingId: item.toppingId || null, sauceId: item.sauceId || null
      };
      entries.set(row.id, row);
      add(row);
    });
  }

  const layersByProduct = new Map();
  function load(id) {
    if (layersByProduct.has(id)) return layersByProduct.get(id);
    const rows = (groups.get(id) || []).slice().sort((a, b) =>
      String(a.createdAt || "").localeCompare(String(b.createdAt || "")) ||
      Number(a.sourceItemIndex || 0) - Number(b.sourceItemIndex || 0) ||
      String(a.id).localeCompare(String(b.id)));
    let layers = buildPepsLayers(rows);
    // Reconcile older issues without a lot reference against the actual balance.
    const stock = Number(byId.get(id)?.stock || 0);
    let difference = layers.reduce((sum, l) => sum + l.remainingQuantity, 0) - stock;
    if (difference > 1e-7) {
      const consumeHistory = (candidates, amount) => {
        const result = consumePepsLayers(candidates, amount);
        if (!result.ok) return;
        difference -= amount;
        for (const part of result.consumedLayers) {
          const layer = layers.find(l => l.layerKey === part.layerKey);
          layer.remainingQuantity -= part.quantity;
          layer.remainingValue -= part.totalCost;
          mark(layer);
        }
      };
      const targets = new Map();
      for (const sale of sales) {
        if (isCancelledRecord(sale)) continue;
        for (const row of saleConsumption(sale.items)) {
          if (row.productId !== id || !row.link) continue;
          const key = row.link.field + ":" + row.link.id;
          const sold = (targets.get(key)?.sold || 0) + row.quantity;
          targets.set(key, { ...row.link, sold });
        }
      }
      for (const target of targets.values()) {
        const matching = layers.filter(l => String(entries.get(l.layerKey)[target.field]) === String(target.id));
        const used = matching.reduce((sum, l) => sum + l.originalQuantity - l.remainingQuantity, 0);
        const missing = Math.min(target.sold - used, difference);
        if (missing > 1e-7) consumeHistory(matching, missing);
      }
      if (difference > 1e-7) {
        const links = new Set(rows.map(m => JSON.stringify([m.flavorId, m.toppingId, m.sauceId])));
        if (links.size > 1) {
          throw Object.assign(new Error("Ambiguous historical inventory"), { status: 409,
            publicMessage: "Revisa los saldos historicos por sabor, topping o salsa antes de continuar." });
        }
        consumeHistory(layers, difference);
      }
    }
    layersByProduct.set(id, layers);
    return layers;
  }

  function mark(layer) {
    const row = entries.get(layer.layerKey);
    if (!row) return;
    changed.set(row.id, { ...row, remainingQuantity: layer.remainingQuantity, remainingValue: layer.remainingValue });
  }

  function restore(refs) {
    for (const ref of refs || []) {
      const layer = load(String(ref.productId)).find(l => l.layerKey === ref.layerKey);
      if (!layer) continue; // History without a persisted movement.
      layer.remainingQuantity = Math.min(layer.originalQuantity, layer.remainingQuantity + ref.quantity);
      layer.remainingValue = layer.remainingQuantity * layer.unitCost;
      mark(layer);
    }
  }

  function balances(productId, link = null) {
    const id = String(productId);
    const all = load(id);
    return link ? all.filter(l => {
      const m = entries.get(l.layerKey);
      return m && (String(m[link.field]) === String(link.id) || (!(m.flavorId || m.toppingId || m.sauceId)
        && targets.filter(t => String(t.materiaPrimaId) === id).length === 1));
    }) : all;
  }

  function take(productId, quantity, link = null) {
    const all = balances(productId, link);
    const id = String(productId);
    const result = consumePepsLayers(all, quantity);
    if (!result.ok) return null;
    for (const part of result.consumedLayers) {
      const layer = all.find(l => l.layerKey === part.layerKey);
      layer.remainingQuantity = Math.max(0, layer.remainingQuantity - part.quantity);
      layer.remainingValue = Math.max(0, layer.remainingValue - part.totalCost);
      mark(layer);
      part.productId = id;
    }
    return result;
  }

  function operations() {
    return Array.from(changed.values(), data => {
      if (!movements.some(m => String(m.id) === String(data.id))) movements.push(data);
      Object.assign(entries.get(String(data.id)), data);
      return { type: "set", collection, id: data.id, data };
    });
  }
  return { take, restore, operations, balances };
}

module.exports = { planStockLayers };
