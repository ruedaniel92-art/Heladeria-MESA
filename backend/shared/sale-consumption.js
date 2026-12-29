// Quantities on saved recipe ingredients and addons are already extended.
function saleConsumption(items) {
  const rows = [];
  function add(id, quantity, entry = {}) {
    if (!id || !(quantity > 0)) return;
    const flavorId = entry.flavorId || (entry.sourceCategory === "sabor" && entry.sourceId);
    const toppingId = entry.toppingId || (entry.sourceCategory === "topping" && entry.sourceId)
      || (entry.addonCategory === "topping" && entry.id);
    const sauceId = entry.sauceId || (entry.sourceCategory === "salsa" && entry.sourceId)
      || (entry.addonCategory === "sauce" && entry.id);
    const link = flavorId ? { field: "flavorId", id: flavorId }
      : toppingId ? { field: "toppingId", id: toppingId }
        : sauceId ? { field: "sauceId", id: sauceId } : null;
    rows.push({ productId: String(id), quantity: Number(quantity), link, entry });
  }
  for (const item of items || []) {
    if (["directo", "preparacion-interna"].includes(item.modoControl)) add(item.id, item.cantidad);
    for (const i of item.ingredientes || []) add(i.id, i.cantidad, i);
    for (const c of item.componentes || []) add(c.id, c.cantidadTotal ?? c.cantidad * item.cantidad, c);
    for (const f of item.sabores || []) add(f.materiaPrimaId, f.porciones, { ...f, flavorId: f.id });
    for (const a of item.adicionales || []) add(a.materiaPrimaId, a.cantidad, a);
  }
  return rows;
}

module.exports = { saleConsumption };
