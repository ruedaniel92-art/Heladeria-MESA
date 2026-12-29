const assert = require("node:assert/strict");
const { scenario } = require("./helpers/scenario");
const { createUser, loginUser } = require("./helpers/app");
const date = "2026-04-30";
const route = "/ventas/diaria";
const read = route + "?fecha=" + date;
const setup = async (request, product) => {
  const id = await product({ nombre: "Barquilla", tipo: "productos", modoControl: "directo", precio: 10 });
  await request("/inventario/inicial", { productId: id, quantity: 30, unitCost: 4, date: "2026-04-01" });
  return id;
};
const sale = (id, cantidad, other = {}) => ({
  cliente: "Mostrador", fecha: date, paymentType: "contado", paymentMethod: "efectivo",
  cashReceived: cantidad * 10, items: [{ id, cantidad, precio: 10 }], ...other
});
const sheet = (id, total, version) => ({ date, version, products: [{ id, total }], card: 0, transfer: 0 });
const settings = { openingCashBalance: 0, openingBankBalance: 0, minimumCashReserve: 0, cardRate: 2.5 };

module.exports = [
  scenario("traslados y saldos de apertura rechazan montos no finitos", async ({ request }) => {
    await request("/efectivo/traslados", { fromAccount: "banco", toAccount: "efectivo", amount: "Infinity" }, { status: 400 });
    for (const amount of [0.001, 1.999, true, [4], "0.004"]) {
      await request("/efectivo/traslados", { fromAccount: "banco", toAccount: "efectivo", amount }, { status: 400 });
      await request("/efectivo/configuracion", { ...settings, minimumCashReserve: amount }, { status: 400 });
    }
    assert.deepEqual(await request("/efectivo/traslados"), []);
    await request("/efectivo/configuracion", { ...settings, openingBankBalance: "Infinity" }, { status: 400 });
    assert.equal((await request("/efectivo/configuracion")).openingBankBalance, 0);
  }),
  scenario("no se descuenta inventario ingresado después de la hoja", async ({ request, product }) => {
    const id = await setup(request, product);
    const previous = "2026-03-31";
    const version = (await request(route + "?fecha=" + previous)).version;
    const result = await request(route, { ...sheet(id, 3, version), date: previous }, { status: 409 });
    assert.match(result.error, /Kardex/);
    assert.equal((await request("/inventario")).totalStock, 30);
    assert.equal((await request("/ventas")).length, 0);
  }),
  scenario("cambio de versión en Firestore revierte el lote completo", async ({ request, product, db }) => {
    const id = await setup(request, product);
    await request("/ventas", sale(id, 1));
    const first = await request(read);
    const batch = db.batch.bind(db);
    db.batch = () => {
      const next = batch();
      const commit = next.commit.bind(next);
      next.commit = async () => {
        db.collection("salesRevision").doc("main").set({ id: "main", nonce: "otra-caja" });
        return commit();
      };
      return next;
    };
    try {
      await request(route, sheet(id, 10, first.version), { status: 409 });
    } finally {
      db.batch = batch;
    }
    assert.equal((await request("/inventario")).totalStock, 29);
    assert.equal((await request("/ventas")).length, 1);
    assert.equal((await request(read)).report.total, 10);
  }),
  scenario("la hoja respeta ventas al crédito, precios de catálogo y cantidades completas", async ({ request, product }) => {
    const id = await setup(request, product);
    await request("/ventas", sale(id, 2, { paymentType: "credito", dueDate: "2026-05-30" }));
    const { report, version } = await request(read);
    assert.equal(report.payments.credito, 20);
    const payload = sheet(id, 4, version);
    await request(route, { ...payload, products: [...payload.products, ...payload.products] }, { status: 400 });
    await request(route, sheet(id, 4.5, version), { status: 400 });
    await request(route, sheet(id, 40, version), { status: 400 });
    payload.products[0].price = 1;
    const { venta } = await request(route, payload);
    assert.equal(venta.totalAmount, 20);
    assert.equal((await request(read)).report.payments.efectivo, 20);
  }),
  scenario("hoja 12 menos 7, excluye anuladas y otra fecha, no duplica y permite revertir", async ({ request, product }) => {
    const id = await setup(request, product);
    await request("/ventas", sale(id, 7));
    await request("/ventas", sale(id, 2, { fecha: "2026-04-29" }));
    const cancelled = (await request("/ventas", sale(id, 3))).venta;
    await request("/ventas/" + cancelled.id + "/anular", {});
    const first = await request(read);
    assert.equal(first.report.products[id], 7);
    const body = sheet(id, 12, first.version);
    await request(route, sheet(id, 6, first.version), { status: 400 });
    const { venta } = await request(route, body);
    assert.equal(venta.items[0].cantidad, 5);
    assert.equal(venta.totalAmount, 50);
    assert.equal(venta.daily.products[0].pending, 5);
    await request(route, body, { status: 409 });
    const second = await request(read);
    assert.equal(second.report.products[id], 12);
    assert.equal(second.report.consolidated, 1);
    await request(route, sheet(id, 12, second.version), { status: 409 });
    assert.equal((await request("/inventario")).totalStock, 16);
    await request("/ventas/" + venta.id + "/anular", {});
    assert.equal((await request(read)).report.total, 70);
    assert.equal((await request("/inventario")).totalStock, 21);
  }),
  scenario("cierre simultáneo y otra venta posterior a la consulta", async ({ request, product }) => {
    const id = await setup(request, product);
    const first = await request(read);
    await request("/ventas", sale(id, 1));
    await request(route, sheet(id, 2, first.version), { status: 409 });
    const body = sheet(id, 2, (await request(read)).version);
    const pair = await Promise.allSettled([request(route, body), request(route, body)]);
    assert.equal(pair.filter(r => r.status === "fulfilled").length, 1);
    assert.equal((await request(read)).report.total, 20);
    assert.equal((await request("/inventario")).totalStock, 28);
  }),
  scenario("mixto descuenta vuelto y pagos previos, congela tasa y revierte comisión", async ({ request, product }) => {
    const id = await setup(request, product);
    const path = "/efectivo/configuracion";
    await request(path, { ...settings, cardRate: -1 }, { status: 400 });
    await request(path, settings);
    const mixed = sale(id, 5, { paymentMethod: "mixto", cashReceived: 60, paymentReference: "POS",
      paymentBreakdown: { efectivo: 20, tarjeta: 30, transferencia: 10 } });
    await request("/ventas", { ...mixed, cashReceived: 65 }, { status: 400 });
    const { venta } = await request("/ventas", mixed);
    assert.equal(venta.paymentBreakdown.efectivo, 10);
    assert.equal(venta.cardFee, 0.75);
    const first = await request(read);
    const body = { ...sheet(id, 10, first.version), card: 50, transfer: 20, reference: "Lote" };
    await request(route, { ...body, card: 10 }, { status: 400 });
    await request(route, { ...body, card: 80 }, { status: 400 });
    const second = (await request(route, body)).venta;
    assert.deepEqual(second.paymentBreakdown, { efectivo: 20, tarjeta: 20, transferencia: 10 });
    await request(path, { ...settings, cardRate: 3 });
    const { report } = await request(read);
    assert.equal(report.fees, 1.25);
    assert.equal(report.netCard, 48.75);
    assert.equal(report.payments.efectivo, 30);
    await request("/ventas/" + second.id + "/anular", {});
    assert.equal((await request(read)).report.fees, 0.75);
  }),
  scenario("diaria exige acceso a registro y nueva venta, rechaza fechas imposibles", async ({ request, base, admin }) => {
    for (const tab of ["new", "registro"]) {
      await createUser(base, admin, { username: "usuario" + tab, permissions: { ventas: true }, tabPermissions: { ventas: { [tab]: true } } });
      const token = await loginUser(base, "usuario" + tab);
      await request(read, undefined, { token, status: 403 });
      await request(route, {}, { token, status: 403 });
    }
    await request(route + "?fecha=2026-02-30", undefined, { status: 400 });
    await request(route + "?fecha=2999-01-01", undefined, { status: 400 });
  }),
  scenario("sabores, topping y aderezo se consumen por diferencia y no contra controles posteriores", async ({ request, product }) => {
    const options = [];
    for (const [kind, path, field, control, openField] of [
      ["sabor", "sabores", "flavorId", "baldes", "saborId"],
      ["topping", "toppings", "toppingId", "toppings", "toppingId"],
      ["salsa", "salsas", "sauceId", "salsas", "sauceId"]
    ]) {
      const raw = await product({ tipo: "materia prima", nombre: "Base " + kind, medida: "balde", rendimientoPorCompra: 20 });
      const option = (await request("/" + path, { nombre: "Opcion " + kind, materiaPrimaId: raw }))[kind === "salsa" ? "sauce" : kind];
      await request("/inventario/inicial", { productId: raw, quantity: 20, unitCost: 1, [field]: option.id, date: "2026-04-01" });
      await request("/" + control + "-control/abrir", { [openField]: option.id, fechaApertura: date });
      options.push({ key: kind + ":" + option.id, total: kind === "sabor" ? 6 : 2, price: kind === "topping" ? 2 : 0 });
    }
    const id = await product({ tipo: "productos", nombre: "Doble", precio: 20, modoControl: "helado-sabores", pelotasPorUnidad: 2 });
    const prev = "2026-04-29";
    await request(route, { ...sheet(id, 3, (await request(route + "?fecha=" + prev)).version), date: prev, options }, { status: 409 });
    const body = sheet(id, 3, (await request(read)).version);
    await request(route, body, { status: 400 });
    const { venta } = await request(route, { ...body, options });
    assert.equal(venta.totalAmount, 64);
    const second = await request(read);
    for (const opt of options) assert.equal(second.report.options[opt.key], opt.total);
    const more = options.map(o => ({ ...o, total: o.total + (o.key.startsWith("sabor") ? 2 : 1) }));
    const another = await request(route, { ...sheet(id, 4, second.version), options: more });
    assert.equal(another.venta.totalAmount, 22);
    assert.equal(another.venta.items[0].sabores[0].porciones, 2);
    assert.equal((await request("/inventario")).totalStock, 46);
    const opts = more.map(o => o.key.startsWith("topping") ? { ...o, total: o.total + 2 } : o);
    const only = (await request(route, { ...sheet(id, 4, (await request(read)).version), options: opts })).venta;
    assert.equal(only.totalAmount, 4);
    assert.equal(only.items[0].cantidad, 0);
    assert.deepEqual((await request(read)).report.products, { [id]: 4 });
    assert.equal((await request("/inventario")).totalStock, 44);
    await request("/ventas/" + only.id + "/anular", {});
    assert.equal((await request("/inventario")).totalStock, 46);
    const free = opts.map(o => ({ ...o, price: 0 }));
    const included = await request(route, { ...sheet(id, 4, (await request(read)).version), options: free });
    assert.equal(included.venta.totalAmount, 0);
    assert.equal((await request("/inventario")).totalStock, 44);
  })
];
