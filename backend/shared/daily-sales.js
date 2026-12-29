const crypto = require("node:crypto");
const { check, cents, summarize } = require("./shift");
const { getProductInventoryMode } = require("./products");

function dailySheet(date, sales, products, groups, cardRate) {
  const report = summarize(date, sales);
  const catalog = products.filter(p => ["productos", "producto terminado"].includes(p.tipo)).map(p => {
    const mode = getProductInventoryMode(p);
    return {
      id: String(p.id), name: p.nombre, price: Number(p.precio || 0),
      portions: ["helado-sabores", "mixto"].includes(mode) ? Number(p.pelotasPorUnidad) : 0,
      custom: mode === "personalizado", recorded: report.products[p.id] || 0
    };
  });
  const choices = [];
  for (const [kind, entries] of Object.entries(groups)) {
    for (const entry of entries) {
      const key = kind + ":" + entry.id;
      choices.push({ key, kind, id: entry.id, name: entry.nombre, recorded: report.options[key] || 0 });
    }
  }
  const sheet = { report, catalog, choices, cardRate };
  sheet.version = crypto.createHash("sha256").update(JSON.stringify(sheet)).digest("hex");
  return sheet;
}

function differences(rows, catalog, field) {
  check(Array.isArray(rows), "Revisa las cantidades de la hoja.");
  const available = new Map(catalog.map(entry => [entry[field], entry]));
  const pending = [];
  for (const row of rows) {
    const entry = available.get(row?.[field]);
    check(entry, "Hay datos repetidos o desconocidos. Revisa la hoja.");
    available.delete(entry[field]);
    check(Number.isSafeInteger(row.total) && row.total >= entry.recorded,
      "Revisa " + entry.name + ". El total debe ser entero y cubrir lo ya registrado.");
    const count = row.total - entry.recorded;
    if (count) pending.push({ entry, count, total: row.total, price: row.price ?? 0 });
  }
  return pending;
}

function prepareDaily(body, sheet) {
  const { report } = sheet;
  check(body.version === sheet.version, "La jornada o el catálogo cambiaron. Actualiza y revisa los pendientes.", 409);
  check(!report.payments.sinDesglose, "Hay pagos anteriores sin desglose. Revisa el registro antes de consolidar.");
  const products = differences(body.products, sheet.catalog, "id");
  const addons = [];
  let amount = 0;
  let required = 0;
  const items = products.map(({ entry, count }) => {
    check(!entry.custom, "Registra " + entry.name + " individualmente con sus componentes.");
    check(entry.price > 0, "Falta el precio de " + entry.name + ".");
    amount += cents(entry.price) * count;
    required += entry.portions * count;
    return { id: entry.id, cantidad: count, precio: entry.price, sabores: [], adicionales: [] };
  });
  const options = differences(body.options ?? [], sheet.choices, "key");
  const flavors = [];
  let portions = 0;
  for (const { entry, count, price } of options) {
    if (entry.kind === "sabor") {
      flavors.push({ id: entry.id, remaining: count });
      portions += count;
    } else {
      amount += cents(price) * count;
      // The regular invoice engine consumes these once for the whole sheet.
      addons.push({ id: entry.id, nombre: entry.name, cantidad: count, precio: price,
        tipo: entry.kind === "topping" ? "topping" : "extra" });
    }
  }
  check(required === portions, "Distribuye las " + required + " porciones pendientes entre los sabores.");
  // Allocate aggregate portions for stock control only. This is not an order history.
  let next = 0;
  for (const [index, { entry, count }] of products.entries()) {
    let needed = entry.portions * count;
    while (needed > 0) {
      const flavor = flavors[next];
      const used = Math.min(needed, flavor.remaining);
      items[index].sabores.push({ id: flavor.id, porciones: used });
      needed -= used;
      flavor.remaining -= used;
      if (!flavor.remaining) next++;
    }
  }
  // Keep extras separate from any particular ice cream. No sale units are
  // fabricated when the product itself was already entered at the till.
  if (addons.length) items.push({ dailyAddons: true, cantidad: 0, precio: 0, adicionales: addons });
  check(items.length, "No hay productos ni adicionales pendientes para esa fecha.", 409);
  const card = cents(body.card) - cents(report.payments.tarjeta);
  const bank = cents(body.transfer) - cents(report.payments.transferencia);
  check(Number.isSafeInteger(amount) && card >= 0 && bank >= 0 && card + bank <= amount,
    "El total de tarjeta y transferencia debe cubrir lo registrado sin exceder la venta.");
  const reference = typeof body.reference === "string" ? body.reference.trim() : "";
  check(!(card || bank) || (reference && reference.length <= 120), "Indica la referencia o lote del día.");
  const paymentBreakdown = { efectivo: (amount - card - bank) / 100, tarjeta: card / 100, transferencia: bank / 100 };
  const methods = Object.keys(paymentBreakdown).filter(k => paymentBreakdown[k] > 0);
  return {
    fecha: report.date, cliente: "Consolidado diario " + report.date, items,
    paymentType: "contado", paymentMethod: methods.length > 1 ? "mixto" : methods[0] || "efectivo",
    paymentBreakdown, paymentReference: reference, cashReceived: amount / 100,
    daily: { date: report.date, enteredAt: new Date().toISOString(), version: sheet.version,
      products: products.map(({ entry, total, count }) => ({ id: entry.id, total, pending: count })),
      options: options.map(({ entry, total, count }) => ({ key: entry.key, total, pending: count })),
      card: body.card, transfer: body.transfer }
  };
}

module.exports = { dailySheet, prepareDaily };
