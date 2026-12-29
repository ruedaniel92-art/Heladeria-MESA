const crypto = require("node:crypto");
const { isCancelledRecord } = require("./status");
const { calculateSaleInvoiceTotal } = require("./financial");

const methods = ["efectivo", "tarjeta", "transferencia"];
const localDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Managua", year: "numeric", month: "2-digit", day: "2-digit"
});
function dayOf(value) {
  if (typeof value === "string" && /^\d{4}-\d\d-\d\d(?:T00:00:00(?:\.000)?Z)?$/.test(value)) return value.slice(0, 10);
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? localDate.format(date) : "";
}
function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status, publicMessage: message });
}
function checkDay(date) {
  check(typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date && date <= localDate.format(new Date()), "Revisa la fecha de la jornada.");
}
function cents(value) {
  check(typeof value === "number" && value >= 0, "Revisa los montos de la venta.");
  const amount = Math.round(value * 100);
  check(Number.isSafeInteger(amount) && Math.abs(value - amount / 100) < 1e-7,
    "Usa montos válidos con hasta dos decimales.");
  return amount;
}

function paymentDetails(method, total, received, submitted, percent) {
  const amount = cents(total);
  const paid = cents(received);
  const result = { efectivo: 0, tarjeta: 0, transferencia: 0 };
  if (method === "mixto") {
    check(submitted && typeof submitted === "object", "Falta el desglose del pago mixto.");
    const cash = cents(submitted.efectivo ?? 0);
    const bank = cents(submitted.transferencia ?? 0);
    const card = cents(submitted.tarjeta ?? 0);
    check(cash + bank + card === paid && paid >= amount && bank + card <= amount, "El desglose no cuadra. El vuelto solo puede salir del efectivo recibido.");
    result.efectivo = (amount - bank - card) / 100;
    result.tarjeta = card / 100;
    result.transferencia = bank / 100;
  } else {
    check(methods.includes(method) && paid >= amount && (method === "efectivo" || paid === amount), "Revisa el importe cobrado.");
    result[method] = amount / 100;
  }
  const rate = Number(percent ?? 0);
  check(Number.isFinite(rate) && rate >= 0 && rate <= 100, "Revisa la comisión del POS.");
  const cardFee = Math.round(cents(result.tarjeta) * Math.round(rate * 100) / 10000) / 100;
  return { paymentBreakdown: result, cardRate: result.tarjeta ? rate : 0, cardFee };
}

// A small revision document joins the atomic batch. Read it before refreshing
// invoices so two tills cannot commit from the same stale daily snapshot.
async function refreshSales(hydrateStore, collections) {
  await hydrateStore(["salesRevision"], { forceRefresh: true });
  await hydrateStore([collections.ventas, collections.fundSettings], { forceRefresh: true });
}
function revisionWrite() {
  return { type: "set", collection: "salesRevision", id: "main", data: { nonce: crypto.randomUUID() } };
}
function amounts(sale) {
  if (sale.paymentType === "credito") return { credito: sale.totalAmount ?? calculateSaleInvoiceTotal(sale) };
  if (sale.paymentBreakdown) return sale.paymentBreakdown;
  const method = methods.includes(sale.paymentMethod) ? sale.paymentMethod : "sinDesglose";
  return { [method]: sale.totalAmount ?? calculateSaleInvoiceTotal(sale) };
}
function summarize(date, sales) {
  checkDay(date);
  const active = sales.filter(s => !isCancelledRecord(s) && dayOf(s.fecha) === date);
  const totals = new Map();
  const options = new Map();
  const payments = { efectivo: 0, tarjeta: 0, transferencia: 0, credito: 0, sinDesglose: 0 };
  let fees = 0;
  function add(kind, id, qty) {
    if (!id) return;
    const key = kind + ":" + id;
    options.set(key, (options.get(key) || 0) + Number(qty || 0));
  }
  for (const sale of active) {
    for (const [method, value] of Object.entries(amounts(sale))) {
      if (Object.hasOwn(payments, method)) payments[method] += Math.round(Number(value) * 100);
    }
    fees += Math.round(Number(sale.cardFee || 0) * 100);
    for (const item of sale.items || []) {
      const id = String(item.id);
      if (item.modoControl !== "adicionales") totals.set(id, (totals.get(id) || 0) + Number(item.cantidad));
      for (const flavor of item.sabores || []) add("sabor", flavor.id, flavor.porciones);
      for (const extra of item.adicionales || []) {
        if (extra.sauceId || extra.addonCategory === "sauce") add("salsa", extra.sauceId || extra.id, extra.cantidad);
        else if (extra.toppingId || extra.addonCategory === "topping" || extra.tipo?.startsWith("topping")) add("topping", extra.toppingId || extra.id, extra.cantidad);
        else if (extra.flavorId) add("extra", extra.flavorId, extra.cantidad);
      }
    }
  }
  const total = Object.values(payments).reduce((a,b) => a + b, 0);
  return { date, products: Object.fromEntries(totals), options: Object.fromEntries(options),
    payments: Object.fromEntries(Object.entries(payments).map(([key, n]) => [key, n / 100])),
    total: total / 100, fees: fees / 100, netCard: (payments.tarjeta - fees) / 100,
    individual: active.filter(s => !s.daily).length, consolidated: active.filter(s => s.daily).length };
}

module.exports = { checkDay, dayOf, check, cents, paymentDetails, refreshSales, revisionWrite, summarize };
