const assert = require("node:assert/strict");
const {
  authHeaders,
  bootstrapAdmin,
  createUser,
  jsonAuthHeaders,
  loadApp,
  loginUser,
  withServer
} = require("./helpers/app");

module.exports = [
  {
    name: "una entrada de topping no se comparte con un sabor de la misma materia prima",
    run() {
      const { createConsumableHelpers } = require("../backend/shared/consumables");
      const helper = createConsumableHelpers({ collections: {}, getVentas: () => [], getCompras: () => [],
        getSabores: () => [{ id: "f", materiaPrimaId: "a" }], getToppings: () => [{ id: "t", materiaPrimaId: "a" }],
        getSalsas: () => [], getBaldesControl: () => [], getToppingControls: () => [],
        getProductos: () => [{ id: "a", stock: 20 }],
        getInventoryMovements: () => [{ id: "opening", direccion: "entrada", tipo: "inventario-inicial", productoId: "a", toppingId: "t", cantidad: 20 }] });
      assert.equal(helper.getFlavorAvailableStock("f"), 0);
      assert.equal(helper.getToppingAvailableStock("t"), 20);
    }
  },
  {
    name: "el cierre de balde actualiza costos de adicionales y componentes personalizados",
    run() {
      const { createConsumableHelpers } = require("../backend/shared/consumables");
      const component = { baldeControlId: "b", cantidadTotal: 4 };
      const addon = { baldeControlId: "b", cantidad: 1 };
      const sale = { items: [{ componentes: [component], adicionales: [addon] }] };
      const helper = createConsumableHelpers({ getVentas: () => [sale], getSabores: () => [], getBaldesControl: () => [], collections: {} });
      helper.applyFinalCostToSalesForControl("bucket", { id: "b", costoPorcionFinal: 5 });
      assert.equal(component.costoTotalFinal, 20);
      assert.equal(addon.costoTotalFinal, 5);
    }
  },
  {
    name: "control de balde abre con compra disponible tras la extraccion",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Base chocolate",
              tipo: "materia prima",
              stockMin: 1,
              medida: "balde",
              rendimientoPorCompra: 20
            })
          });
          assert.equal(productResponse.status, 201);
          const productResult = await productResponse.json();
          const productId = productResult.producto.id;

          const flavorResponse = await fetch(`${baseUrl}/sabores`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Chocolate",
              materiaPrimaId: productId
            })
          });
          assert.equal(flavorResponse.status, 201);
          const flavorResult = await flavorResponse.json();
          const flavorId = flavorResult.sabor.id;

          const purchaseResponse = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FC-BALDE-001",
              proveedor: "Proveedor baldes",
              fecha: "2026-04-27",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashOut: 40,
              items: [
                {
                  id: productId,
                  cantidad: 1,
                  costo: 40,
                  flavorId
                }
              ]
            })
          });
          assert.equal(purchaseResponse.status, 201);

          const openResponse = await fetch(`${baseUrl}/baldes-control/abrir`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              saborId: flavorId,
              fechaApertura: "2026-04-28"
            })
          });
          assert.equal(openResponse.status, 201);
          const openResult = await openResponse.json();
          assert.equal(openResult.balde.saborId, flavorId);
          assert.equal(openResult.balde.estado, "abierto");

          const listResponse = await fetch(`${baseUrl}/baldes-control`, {
            headers: authHeaders(token)
          });
          assert.equal(listResponse.status, 200);
          const controls = await listResponse.json();
          assert.equal(controls.length, 1);
          assert.equal(controls[0].saborNombre, "Chocolate");
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "control de balde abre con inventario inicial asignado a sabor",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Helado inicial",
              tipo: "materia prima",
              stockMin: 1,
              medida: "balde",
              rendimientoPorCompra: 20
            })
          });
          assert.equal(productResponse.status, 201);
          const productId = (await productResponse.json()).producto.id;

          const flavorResponse = await fetch(`${baseUrl}/sabores`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Vainilla inicial",
              materiaPrimaId: productId
            })
          });
          assert.equal(flavorResponse.status, 201);
          const flavorId = (await flavorResponse.json()).sabor.id;

          const inventoryResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              productId,
              flavorId,
              quantity: 20,
              unitCost: 2,
              date: "2026-04-27"
            })
          });
          assert.equal(inventoryResponse.status, 201);
          const inventoryResult = await inventoryResponse.json();
          assert.equal(inventoryResult.movement.flavorId, flavorId);

          const openResponse = await fetch(`${baseUrl}/baldes-control/abrir`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              saborId: flavorId,
              fechaApertura: "2026-04-28"
            })
          });
          assert.equal(openResponse.status, 201);
          const openResult = await openResponse.json();
          assert.equal(openResult.balde.saborId, flavorId);
          assert.equal(openResult.balde.estado, "abierto");
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "cierre de salsa descuenta merma fisica sin cambiar costo por rendimiento real",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const rawResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Aderezo prueba",
              tipo: "materia prima",
              stockMin: 1,
              medida: "unidad",
              rendimientoPorCompra: 60
            })
          });
          assert.equal(rawResponse.status, 201);
          const rawProduct = (await rawResponse.json()).producto;

          const cupResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Vaso para aderezo",
              tipo: "productos",
              stockMin: 1,
              precio: 10,
              modoControl: "directo"
            })
          });
          assert.equal(cupResponse.status, 201);
          const cupProduct = (await cupResponse.json()).producto;

          const initialCupResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              productId: cupProduct.id,
              quantity: 5,
              unitCost: 1
            })
          });
          assert.equal(initialCupResponse.status, 201);

          const sauceResponse = await fetch(`${baseUrl}/salsas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Aderezo prueba",
              materiaPrimaId: rawProduct.id
            })
          });
          assert.equal(sauceResponse.status, 201);
          const sauce = (await sauceResponse.json()).sauce;

          const purchaseResponse = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FC-ADEREZO-001",
              proveedor: "Proveedor aderezos",
              fecha: "2026-05-01",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashOut: 3000,
              items: [
                {
                  id: rawProduct.id,
                  cantidad: 20,
                  costo: 150,
                  sauceId: sauce.id
                }
              ]
            })
          });
          assert.equal(purchaseResponse.status, 201);

          const openResponse = await fetch(`${baseUrl}/salsas-control/abrir`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              sauceId: sauce.id,
              fechaApertura: "2026-05-01"
            })
          });
          assert.equal(openResponse.status, 201);
          const openControl = (await openResponse.json()).control;
          assert.equal(openControl.rendimientoTeorico, 60);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente aderezo",
              fecha: "2026-05-01",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 10,
              items: [
                {
                  id: cupProduct.id,
                  cantidad: 1,
                  precio: 10,
                  adicionales: [
                    {
                      id: sauce.id,
                      tipo: "extra",
                      nombre: sauce.nombre,
                      cantidad: 2,
                      precio: 0
                    }
                  ]
                }
              ]
            })
          });
          assert.equal(saleResponse.status, 201);

          const closeResponse = await fetch(`${baseUrl}/salsas-control/${encodeURIComponent(openControl.id)}/cerrar`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              fechaCierre: "2026-05-01",
              rendimientoReal: 2
            })
          });
          assert.equal(closeResponse.status, 200);
          const closedControl = (await closeResponse.json()).control;
          assert.equal(closedControl.rendimientoReal, 2);
          assert.equal(closedControl.mermaReal, 58);
          assert.equal(closedControl.costoPorcionFinal, 75);

          const inventory = await (await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          })).json();
          assert.equal(inventory.productos.find(item => item.id === rawProduct.id).stock, 1140);

          const movements = await (await fetch(`${baseUrl}/inventario/movimientos`, {
            headers: authHeaders(token)
          })).json();
          const closeMovement = movements.find(movement => String(movement.controlId) === String(openControl.id));
          assert.equal(closeMovement.tipo, "cierre-control");
          assert.equal(closeMovement.direccion, "salida");
          assert.equal(closeMovement.cantidad, 58);
          const repair = await fetch(baseUrl + "/controles/reparar-historico", { method: "POST", headers: jsonAuthHeaders(token) });
          assert.equal(repair.status, 200);
          const after = await (await fetch(baseUrl + "/inventario/movimientos?includeCanonical=true", { headers: authHeaders(token) })).json();
          const remaining = after.filter(m => m.productoId === rawProduct.id && m.direccion === "entrada")
            .reduce((sum, m) => sum + (m.remainingQuantity ?? m.cantidad), 0);
          assert.equal(remaining, 1140);
          assert.equal(after.find(m => m.id === closeMovement.id).cantidad, 58);
        });
      } finally {
        restore();
      }
    }
  }
];
