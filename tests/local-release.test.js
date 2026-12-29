const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { scenario } = require("./helpers/scenario");
const { createUser, loginUser } = require("./helpers/app");
const { createFirestoreStore } = require("../backend/shared/store");

async function frontend(name) {
  const read = file => fs.readFileSync(path.join(__dirname, "../assets/js", file), "utf8");
  const url = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  const data = read("modules/" + name + ".js").replace("../core/business-date.js", url(read("core/business-date.js")));
  return import(url(data.replace("../core/sales-calculations.js", url(read("core/sales-calculations.js")))));
}

module.exports = [
  scenario("compra rechaza partidas vacias, pago incompleto y duplicado sin tocar stock", async ({ request, product }) => {
    const id = await product({ nombre: "Base", tipo: "materia prima", medida: "bolsa", rendimientoPorCompra: 10 });
    const body = { documento: "FC-2", proveedor: "Prueba", fecha: "2026-04-27", paymentType: "contado",
      paymentMethod: "efectivo", cashOut: 10, items: [{ id, cantidad: 1, costo: 10 }] };
    await request("/compras", { ...body, items: [null] }, { status: 400 });
    await request("/compras", { ...body, cashOut: 1 }, { status: 400 });
    await request("/compras", body, { status: 201 });
    await request("/compras", body, { status: 409 });
    assert.equal((await request("/inventario")).totalStock, 10);
    assert.equal((await request("/compras")).length, 1);
    await request("/ventas", { cliente: "Prueba", fecha: body.fecha, paymentType: "contado",
      paymentMethod: "efectivo", cashReceived: 10, items: [{ id, cantidad: 1, precio: 10 }] }, { status: 400 });
    assert.equal((await request("/inventario")).totalStock, 10);
  }),

  scenario("una compra reembolsada no se anula ni pierde su pago", async ({ request, product }) => {
    const id = await product({ nombre: "Base", tipo: "materia prima", medida: "bolsa", rendimientoPorCompra: 10 });
    const { compra } = await request("/compras", { documento: "FC-3", proveedor: "Prueba", fecha: "2026-04-27",
      paymentType: "contado", paymentMethod: "tarjeta", paymentReference: "prueba", cashOut: 10,
      items: [{ id, cantidad: 1, costo: 10 }] });
    const payment = (await request("/pagos"))[0];
    await request("/pagos/" + payment.id + "/reembolsar", { reimbursementReference: "prueba" });
    await request("/compras/" + compra.id + "/anular", { reason: "prueba" }, { status: 409 });
    assert.equal((await request("/pagos"))[0].status, "reembolsado");
    assert.equal((await request("/inventario")).totalStock, 10);
    assert.equal((await request("/compras"))[0].status, "pagada");
  }),

  scenario("inventario rechaza cantidades y costos no finitos y venta directa con sabores", async ({ request, product }) => {
    const id = await product({ nombre: "Cono", tipo: "productos", precio: 10, modoControl: "directo" });
    for (const bad of [{ quantity: "Infinity" }, { unitCost: "Infinity" }, { quantity: 1e300, unitCost: 1e300 }]) {
      await request("/inventario/inicial", { productId: id, quantity: 1, unitCost: 1, ...bad }, { status: 400 });
    }
    await request("/inventario/inicial", { productId: id, quantity: 1, unitCost: 4 });
    await request("/ventas", { cliente: "Prueba", fecha: "2026-05-01", paymentType: "contado",
      paymentMethod: "efectivo", cashReceived: 10, items: [
        { id, cantidad: 1, precio: 10, sabores: [{ id: "otro", porciones: 1 }] }
      ] }, { status: 400 });
    assert.equal((await request("/inventario")).totalStock, 1);
    assert.equal((await request("/ventas")).length, 0);
  }),

  scenario("compras e inventario cargan sus selectores sin acceso a facturas ni edicion", async ({ base, admin, product, request }) => {
    const id = await product({ nombre: "Cono", tipo: "productos", precio: 10, modoControl: "directo", stockMin: 3 });
    await request("/inventario/inicial", { productId: id, quantity: 4, unitCost: 2 });
    await request("/inventario/ajustes", { productId: id, adjustmentType: "salida", quantity: 1, note: "Merma" });
    for (const [module, tab] of [["compras", "new"], ["inventario", "initial"]]) {
      await createUser(base, admin, { username: module, permissions: { [module]: true }, tabPermissions: { [module]: { [tab]: true } } });
      const token = await loginUser(base, module);
      await request("/inventario/movimientos", undefined, { token, status: 403 });
      if (module === "inventario") {
        const initial = await request("/inventario/inicial", undefined, { token });
        assert.deepEqual(initial.map(record => record.tipo), ["inventario-inicial"]);
      } else await request("/inventario/inicial", undefined, { token, status: 403 });
      const catalog = await request("/" + module + "/catalogo", undefined, { token });
      assert.equal(catalog.productos[0].id, id);
      assert.equal(catalog.productos[0].stockMin, 3);
      assert.doesNotMatch(JSON.stringify(catalog), /precio|costo|ventas|compras/i);
      for (const route of ["/productos", "/ventas", "/compras", "/ventas/catalogo",
        module === "compras" ? "/inventario/catalogo" : "/compras/catalogo"]) {
        await request(route, undefined, { token, status: 403 });
      }
      await request("/productos", {}, { token, status: 403 });
    }
  }),

  scenario("cuentas pendientes y pagos limitados no exponen el registro general", async ({ base, admin, product, request }) => {
    const id = await product({ nombre: "Cono", tipo: "productos", precio: 10, modoControl: "directo" });
    const credit = { fecha: "2026-05-01", dueDate: "2026-05-15", paymentType: "credito", paymentMethod: "efectivo" };
    await request("/compras", { ...credit, proveedor: "Prueba", documento: "FC-1", items: [{ id, cantidad: 3, costo: 4 }] });
    await request("/ventas", { ...credit, cliente: "Prueba", documento: "FV-1", items: [{ id, cantidad: 1, precio: 10 }] });
    await request("/ventas", { fecha: credit.fecha, cliente: "Contado", paymentType: "contado", paymentMethod: "efectivo",
      cashReceived: 10, documento: "FV-2", items: [{ id, cantidad: 1, precio: 10 }] });
    await request("/pagos-categorias", { nombre: "General" });
    for (const [module, tab, route, balance] of [["compras", "payables", "por-pagar", 12], ["ventas", "receivables", "por-cobrar", 10],
      ["pagos", "pending", "pendientes", 0], ["pagos", "new", "opciones", 0]]) {
      const username = module + tab;
      await createUser(base, admin, { username, permissions: { [module]: true }, tabPermissions: { [module]: { [tab]: true } } });
      const token = await loginUser(base, username);
      const records = await request("/" + module + "/" + route, undefined, { token });
      if (balance) {
        assert.deepEqual(records.map(row => row.balanceDue), [balance]);
        assert.equal(records[0].items, undefined);
        assert.equal(records[0].paymentOperations, undefined);
      } else if (tab === "new") assert.equal(records[0].nombre, "General");
      else assert.deepEqual(records, []);
      await request("/" + module, undefined, { token, status: 403 });
      await request(module === "ventas" ? "/compras/por-pagar" : "/ventas/por-cobrar", undefined, { token, status: 403 });
    }
  }),

  scenario("caja puede vender sin consultar costos, historiales ni administrar controles", async ({ base, admin, product, request }) => {
    const id = await product({ nombre: "Cono", tipo: "productos", precio: 10, modoControl: "directo" });
    await request("/inventario/inicial", { productId: id, quantity: 2, unitCost: 4 });
    await createUser(base, admin, { username: "caja", permissions: { ventas: true }, tabPermissions: { ventas: { new: true } } });
    const token = await loginUser(base, "caja");
    for (const route of ["/productos", "/ventas", "/compras", "/inventario/movimientos"]) {
      await request(route, undefined, { token, status: 403 });
    }
    for (const type of ["baldes", "toppings", "salsas"]) {
      await request("/" + type + "-control/abrir", {}, { token, status: 403 });
    }
    const catalog = () => request("/ventas/catalogo", undefined, { token });
    const first = await catalog();
    assert.equal(first.productos[0].stock, 2);
    const sale = { documento: first.nextDocument, cliente: "Prueba privada", fecha: "2026-05-01",
      paymentType: "contado", paymentMethod: "efectivo", cashReceived: 10, items: [{ id, cantidad: 1, precio: 10 }] };
    const { venta } = await request("/ventas", sale, { token, status: 201 });
    await request("/ventas", sale, { token, status: 409 });
    const next = await catalog();
    assert.equal(next.productos[0].stock, 1);
    assert.notEqual(next.nextDocument, first.nextDocument);
    assert.doesNotMatch(JSON.stringify(next), /Prueba privada|costo|unitCost|ventas|compras/i);
    await request("/ventas/" + venta.id + "/anular", { reason: "Prueba" });
    assert.equal((await catalog()).productos[0].stock, 2);
    assert.equal((await request("/inventario/movimientos"))[0].remainingQuantity, 2);
    await createUser(base, admin, { username: "consulta", permissions: { ventas: true }, tabPermissions: { ventas: { registro: true } } });
    await request("/ventas/catalogo", undefined, { token: await loginUser(base, "consulta"), status: 403 });
  }),

  scenario("produccion usa costo por porcion PEPS y devuelve las capas al editar o eliminar", async ({ product, request }) => {
    const id = await product({ nombre: "Mezcla", tipo: "materia prima", medida: "bolsa", rendimientoPorCompra: 10 });
    const targetProductId = await product({ nombre: "Preparado", tipo: "productos", precio: 30, modoControl: "preparacion-interna" });
    const buy = async (documento, costo, fecha) => (await request("/compras", {
      documento, proveedor: "Prueba", fecha, paymentType: "contado", paymentMethod: "efectivo",
      cashOut: costo, items: [{ id, cantidad: 1, costo }]
    })).compra;
    const first = await buy("F-01", 100, "2026-06-01");
    const recipe = quantity => ({ targetProductId, date: "2026-06-03", producedQuantity: 1, ingredients: [{ productId: id, quantity }] });
    const { production } = await request("/produccion", recipe(2));
    assert.equal(production.totalCost, 20);
    await buy("F-02", 200, "2026-06-02");
    const cancel = "/compras/" + first.id + "/anular";
    await request(cancel, { reason: "Prueba" }, { status: 409 });
    const route = "/produccion/" + production.id;
    const { production: edited } = await request(route, recipe(12), { method: "PATCH" });
    assert.equal(edited.totalCost, 140);
    const balances = async () => (await request("/inventario/movimientos?includeCanonical=true"))
      .filter(m => m.isCanonical).map(m => m.remainingQuantity).sort((a, b) => a - b);
    assert.deepEqual(await balances(), [0, 8]);
    await request(route, undefined, { method: "DELETE" });
    assert.deepEqual(await balances(), [10, 10]);
    await request(cancel, { reason: "Prueba" });
  }),

  scenario("dos instancias no pisan el saldo ni dejan facturas parciales", async ({ db }) => {
    const catalog = db.collection("productos");
    await catalog.doc("a").set({ id: "a", stock: 1 });
    const instance = () => createFirestoreStore({ db, collections: { productos: "productos", ventas: "ventas" }, assignCollectionData() {} });
    const a = instance(), b = instance();
    await Promise.all([a.hydrateStore(), b.hydrateStore()]);
    const sale = id => ({ collection: "ventas", type: "set", id, data: { id } });
    const stock = { collection: "productos", type: "set", id: "a", data: { stock: 0 } };
    await a.commitBatch([sale("1"), stock]);
    await assert.rejects(b.commitBatch([sale("2"), stock]), { status: 409 });
    assert.equal((await db.collection("ventas").get()).docs.length, 1);
    assert.equal((await catalog.get()).docs[0].data().stock, 0);
    await assert.rejects(b.commitBatch([sale("1")]), { status: 409 });
  }),

  { name: "tres unidades de diez centavos se pueden cobrar en efectivo y mixto", async run() {
    const { createSalesComposerModule } = await frontend("sales-composer");
    const method = { value: "efectivo" };
    const { resolveSaleCashPayload } = createSalesComposerModule({ saleCashMethodInput: method,
      requiresPaymentReference: () => false, formatCurrency: String, saleCashReceivedInput: { value: "0.30" },
      saleCashMixedCashInput: { value: "0.1" }, saleCashMixedCardInput: { value: "0.2" },
      saleCashMixedCardReferenceInput: { value: "prueba" } });
    for (const value of ["efectivo", "mixto"]) {
      method.value = value;
      const payload = resolveSaleCashPayload(3 * 0.1, { forSubmit: true });
      assert.equal(payload.ok, true);
      assert.equal(payload.cashChange, 0);
      assert.equal(payload.cashReceived, 0.3);
    }
  } },

  { name: "compras y ventas incluyen el ultimo dia del filtro completo", async run() {
    const { createSalesModule } = await frontend("sales");
    const { createPurchasesModule } = await frontend("purchases");
    const rows = [{ fecha: new Date(2026, 4, 10, 23, 59, 59, 999) }, { fecha: new Date(2026, 4, 11) }];
    const context = { state: { sales: rows, purchases: rows } };
    for (const prefix of ["filter", "saleFilter"]) {
      for (const [field, value] of Object.entries({ Document: "", Supplier: "", Customer: "", Product: "",
        Method: "all", DateMode: "range", DateStart: "2026-05-10", DateEnd: "2026-05-10" })) {
        context[prefix + field + "Input"] = { value };
      }
    }
    assert.deepEqual(createSalesModule(context).getFilteredSales(), [rows[0]]);
    assert.deepEqual(createPurchasesModule(context).getFilteredPurchases(), [rows[0]]);
  } },

  { name: "el saldo mensual de mayo excluye movimientos posteriores", async run() {
    const { createDashboardModule } = await frontend("dashboard");
    const dashboard = createDashboardModule({ getNormalizedFundSettings: () => ({}), formatCurrency: String,
      buildFundMovements: () => [
        { account: "efectivo", direction: "entrada", date: "2026-05-01", amount: 100, runningBalance: 100 },
        { account: "efectivo", direction: "salida", date: "2026-06-01", amount: 30, runningBalance: 70 }
      ] });
    const [cash] = dashboard.buildDashboardCashFlowSnapshot(new Date(2026, 4, 1), { mode: "month" });
    assert.equal(cash.previousBalance, 0);
    assert.equal(cash.balance, 100);
  } },

  { name: "flujo de caja conserva la categoria de cada pago externo", async run() {
    const { createDashboardModule } = await frontend("dashboard");
    const payment = { account: "efectivo", direction: "salida", date: "2026-05-02", module: "deudas-externas" };
    const dashboard = createDashboardModule({ getNormalizedFundSettings: () => ({}), formatCurrency: String,
      getFundMovementModuleLabel: String, buildFundMovements: () => [
        { ...payment, categoryName: "Alquiler", category: "gasto", amount: 30 },
        { ...payment, category: "Servicios", amount: 20 }
      ] });
    const [cash, , combined] = dashboard.buildDashboardCashFlowSnapshot(new Date(2026, 4, 1), { mode: "month" });
    for (const account of [cash, combined]) {
      assert.deepEqual(account.exitGroups.map(group => group.label), ["Alquiler", "Servicios"]);
    }
  } },

  { name: "resumen y resultados descuentan el mismo gasto externo del mes", async run() {
    const { createDashboardModule } = await frontend("dashboard");
    const state = { productos: [], payments: [], sales: [], externalDebts: [
      { fecha: "2026-05-01", type: "por-pagar", category: "gasto", amount: 100 }
    ] };
    const dashboard = createDashboardModule({ state, getExternalDebtOriginalAmount: d => d.amount });
    const date = new Date(2026, 4, 1);
    assert.equal(dashboard.buildDashboardFinancialSnapshot(date).monthExpensePayments, 100);
    assert.equal(dashboard.buildDashboardIncomeStatementMonth(date).utilidadNeta, -100);
    state.paymentCategories = [{ id: "renta", descripcion: "Gasto", nombre: "Alquiler" }, { id: "equipo", descripcion: "Activo" }];
    state.externalDebts.push({ fecha: "2026-05-01", type: "por-pagar", categoria: "renta", amount: 25 },
      { fecha: "2026-05-01", type: "por-pagar", categoria: "equipo", amount: 80 });
    assert.equal(dashboard.buildDashboardFinancialSnapshot(date).monthExpensePayments, 125);
    assert.equal(dashboard.buildDashboardIncomeStatementMonth(date).utilidadNeta, -125);
  } },

  { name: "el resumen respeta el primer dia del mes y excluye anuladas", async run() {
    const { createDashboardModule } = await frontend("dashboard");
    const state = { productos: [], payments: [], externalDebts: [], sales: [
      { fecha: "2026-05-01T00:00:00.000Z", total: 10 },
      { fecha: "2026-05-05", total: 90, status: "anulada" },
      { fecha: "2026-06-01", total: 75 }
    ] };
    const dashboard = createDashboardModule({ state, calculateSaleInvoiceTotal: s => s.total });
    const month = dashboard.buildDashboardIncomeStatementMonth(new Date(2026, 4, 1));
    assert.equal(month.ingresos, 10);
    assert.equal(month.salesCount, 1);
  } },

  { name: "el kardex respeta la hora cuando se registra en compras y ventas", async run() {
    const { createInventoryModule } = await frontend("inventory");
    const p = { id:"a", nombre:"Cono", stock:1, modoControl:"directo" };
    const state = { inventoryMovements:[], purchases:["09","15"].map(hour => ({
      fecha:"2026-04-11T"+hour+":00:00-06:00", items:[{id:p.id,cantidad:1,costo:8}]
    })), sales:[{fecha:"2026-04-11T10:00:00-06:00",items:[{id:p.id,cantidad:1}]}] };
    const inventory = createInventoryModule({ state, findProductById:()=>p, findProductByIdOrName:()=>p,
      getInventoryStockIncrement:()=>1, getInventoryUnitCostFromPurchaseItem:()=>8, productUsesRecipe:()=>false,
      renderInventoryModeLabel:()=>"", consumeInventoryLayersPeps:()=>({totalCost:8}) });
    assert.deepEqual(inventory.buildInventoryKardexMovements(p.id).map(m=>m.balance),[1,0,1]);
  } },

  { name: "el kardex aplica la entrada antes de la venta del mismo dia", async run() {
    const { createInventoryModule } = await frontend("inventory");
    const product = { id: "a", nombre: "Cono", stock: 0, modoControl: "directo" };
    const state = { purchases: [], inventoryMovements: [
      { productoId: "a", tipo: "inventario-inicial", fecha: new Date(2026, 4, 1, 19).toISOString(), cantidad: 1, costoTotal: 4 }
    ], sales: [{ fecha: "2026-05-01T00:00:00.000Z", items: [{ id: "a", cantidad: 1 }] }] };
    const inventory = createInventoryModule({ state, findProductById: () => product, findProductByIdOrName: () => product, productUsesRecipe: () => false, renderInventoryModeLabel: () => "",
      consumeInventoryLayersPeps: layers => ({ totalCost: layers[0]?.value || 0 }) });
    const rows = inventory.buildInventoryKardexMovements("a");
    assert.deepEqual(rows.map(r => r.type), ["Inventario inicial", "Venta"]);
    assert.equal(rows[0].unitCost, 4);
    assert.equal(rows[1].totalCost, 4);
    assert.equal(rows[1].balanceValue, 0);
  } },

  { name: "el kardex conserva la receta original y no vuelve a multiplicar cantidades", async run() {
    const { createInventoryModule } = await frontend("inventory");
    const raw = { id: "a", nombre: "Base", stock: 0, tipo: "materia prima" };
    const product = { id: "b", nombre: "Vaso", modoControl: "receta", ingredientes: [{ id: "a", cantidad: 9 }] };
    const find = id => id === "a" ? raw : product;
    const state = { purchases: [], inventoryMovements: [], sales: [{ fecha: "2026-05-09", items: [
      { id: "b", cantidad: 2, ingredientes: [{ id: "a", cantidad: 6 }] }
    ] }] };
    const inventory = createInventoryModule({ state, findProductById: find, findProductByIdOrName: find, renderInventoryModeLabel: () => "", consumeInventoryLayersPeps: () => ({ totalCost: 0 }) });
    const rows = inventory.buildInventoryKardexMovements("a");
    assert.equal(rows.find(r => r.type === "Venta receta").output, 6);
  } }
];
