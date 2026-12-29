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
    name: "venta de producto directo descuenta stock disponible",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Barquilla",
              tipo: "productos",
              stockMin: 2,
              precio: 10,
              modoControl: "directo"
            })
          });
          assert.equal(productResponse.status, 201);
          const productResult = await productResponse.json();
          const productId = productResult.producto.id;

          const initialInventoryResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              productId,
              quantity: 12,
              unitCost: 4
            })
          });
          assert.equal(initialInventoryResponse.status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente prueba",
              fecha: "2026-04-27",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 30,
              items: [
                {
                  id: productId,
                  cantidad: 3,
                  precio: 10
                }
              ]
            })
          });
          assert.equal(saleResponse.status, 201);
          const saleResult = await saleResponse.json();
          assert.equal(saleResult.venta.totalAmount, 30);

          const inventoryResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryResponse.status, 200);
          const inventory = await inventoryResponse.json();
          const product = inventory.productos.find(item => String(item.id) === String(productId));
          assert.equal(product.stock, 9);
          assert.equal(inventory.totalStock, 9);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta de producto directo duplicado valida consumo total",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Paleta duplicada stock",
              tipo: "productos",
              stockMin: 1,
              precio: 10,
              modoControl: "directo"
            })
          });
          assert.equal(productResponse.status, 201);
          const productId = (await productResponse.json()).producto.id;

          const initialResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ productId, quantity: 3, unitCost: 4 })
          });
          assert.equal(initialResponse.status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente duplicado",
              fecha: "2026-05-05",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 50,
              items: [
                { id: productId, cantidad: 2, precio: 10 },
                { id: productId, cantidad: 2, precio: 10 }
              ]
            })
          });
          assert.equal(saleResponse.status, 400);
          const saleResult = await saleResponse.json();
          assert.match(String(saleResult.error || ""), /stock insuficiente/i);

          const inventoryResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryResponse.status, 200);
          const inventory = await inventoryResponse.json();
          assert.equal(inventory.productos.find(item => String(item.id) === String(productId)).stock, 3);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "anular venta directa restaura stock y limpia cobros",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Paleta anulable",
              tipo: "productos",
              stockMin: 1,
              precio: 15,
              modoControl: "directo"
            })
          });
          assert.equal(productResponse.status, 201);
          const productId = (await productResponse.json()).producto.id;

          const initialInventoryResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              productId,
              quantity: 5,
              unitCost: 8
            })
          });
          assert.equal(initialInventoryResponse.status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FV-ANULA-001",
              cliente: "Cliente anulacion",
              fecha: "2026-04-27",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 30,
              items: [{ id: productId, cantidad: 2, precio: 15 }]
            })
          });
          assert.equal(saleResponse.status, 201);
          const sale = (await saleResponse.json()).venta;

          const cancelResponse = await fetch(`${baseUrl}/ventas/${encodeURIComponent(sale.id)}/anular`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ reason: "prueba" })
          });
          assert.equal(cancelResponse.status, 200);
          const cancelledSale = (await cancelResponse.json()).venta;
          assert.equal(cancelledSale.status, "anulada");
          assert.equal(cancelledSale.totalPaid, 0);

          const inventoryResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryResponse.status, 200);
          const inventory = await inventoryResponse.json();
          assert.equal(inventory.productos.find(item => String(item.id) === String(productId)).stock, 5);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta personalizada libre descuenta componentes elegidos",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          async function createProduct(payload) {
            const response = await fetch(`${baseUrl}/productos`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify(payload)
            });
            assert.equal(response.status, 201);
            return (await response.json()).producto;
          }

          const milk = await createProduct({
            nombre: "Leche para batido",
            tipo: "materia prima",
            stockMin: 1,
            medida: "litro",
            rendimientoPorCompra: 1
          });
          const cookie = await createProduct({
            nombre: "Galleta directa",
            tipo: "productos",
            stockMin: 1,
            precio: 8,
            modoControl: "directo"
          });
          const shake = await createProduct({
            nombre: "Batido personalizado",
            tipo: "productos",
            stockMin: 0,
            precio: 80,
            modoControl: "personalizado"
          });

          for (const [productId, quantity] of [[milk.id, 10], [cookie.id, 5]]) {
            const inventoryResponse = await fetch(`${baseUrl}/inventario/inicial`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify({ productId, quantity, unitCost: 1 })
            });
            assert.equal(inventoryResponse.status, 201);
          }

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente personalizado",
              fecha: "2026-04-28",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 200,
              items: [{
                id: shake.id,
                cantidad: 2,
                precio: 80,
                componentes: [
                  { id: milk.id, cantidad: 1.5 },
                  { id: cookie.id, cantidad: 1, precio: 5 }
                ]
              }]
            })
          });
          assert.equal(saleResponse.status, 201);
          const saleResult = await saleResponse.json();
          assert.equal(saleResult.venta.totalAmount, 170);
          assert.equal(saleResult.venta.items[0].componentes.length, 2);
          assert.equal(saleResult.venta.items[0].componentes[0].cantidadTotal, 3);

          const inventoryResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryResponse.status, 200);
          const inventory = await inventoryResponse.json();
          assert.equal(inventory.productos.find(item => item.id === milk.id).stock, 7);
          assert.equal(inventory.productos.find(item => item.id === cookie.id).stock, 3);
          assert.equal(inventory.productos.find(item => item.id === shake.id).stock, 0);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta personalizada libre reconoce productos legados con tipo personalizado",
    async run() {
      const { app, db, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          await db.collection("productos").doc("legacy-custom").set({
            id: "legacy-custom",
            nombre: "Copa libre legacy",
            tipo: "Personalizado libre",
            precio: 60,
            stockMin: 0,
            stock: 0
          });

          const token = await bootstrapAdmin(baseUrl);

          const rawResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Fresa legacy",
              tipo: "materia prima",
              stockMin: 1,
              medida: "unidad",
              rendimientoPorCompra: 1
            })
          });
          assert.equal(rawResponse.status, 201);
          const raw = (await rawResponse.json()).producto;

          const inventoryResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ productId: raw.id, quantity: 6, unitCost: 1 })
          });
          assert.equal(inventoryResponse.status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente legacy",
              fecha: "2026-04-29",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 120,
              items: [{
                id: "legacy-custom",
                cantidad: 2,
                precio: 60,
                componentes: [{ id: raw.id, cantidad: 1 }]
              }]
            })
          });
          assert.equal(saleResponse.status, 201);
          const saleResult = await saleResponse.json();
          assert.equal(saleResult.venta.items[0].modoControl, "personalizado");
          assert.equal(saleResult.venta.items[0].componentes[0].cantidadTotal, 2);

          const inventory = await (await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          })).json();
          assert.equal(inventory.productos.find(item => item.id === raw.id).stock, 4);
          assert.equal(inventory.productos.find(item => item.id === "legacy-custom").stock, 0);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta personalizada libre exige componentes con stock",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const rawResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Banano para batido",
              tipo: "materia prima",
              stockMin: 1,
              medida: "unidad",
              rendimientoPorCompra: 1
            })
          });
          assert.equal(rawResponse.status, 201);
          const raw = (await rawResponse.json()).producto;

          const customResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Especial libre",
              tipo: "productos",
              stockMin: 0,
              precio: 50,
              modoControl: "personalizado"
            })
          });
          assert.equal(customResponse.status, 201);
          const custom = (await customResponse.json()).producto;

          const missingComponentsResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente sin componentes",
              fecha: "2026-04-28",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 50,
              items: [{ id: custom.id, cantidad: 1, precio: 50 }]
            })
          });
          assert.equal(missingComponentsResponse.status, 400);

          const inventoryResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ productId: raw.id, quantity: 1, unitCost: 1 })
          });
          assert.equal(inventoryResponse.status, 201);

          const insufficientStockResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente sin stock",
              fecha: "2026-04-28",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 50,
              items: [{
                id: custom.id,
                cantidad: 1,
                precio: 50,
                componentes: [{ id: raw.id, cantidad: 2 }]
              }]
            })
          });
          assert.equal(insufficientStockResponse.status, 400);

          const repeatedComponentResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente componente repetido",
              fecha: "2026-04-28",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 50,
              items: [{
                id: custom.id,
                cantidad: 1,
                precio: 50,
                componentes: [
                  { id: raw.id, cantidad: 0.75 },
                  { id: raw.id, cantidad: 0.75 }
                ]
              }]
            })
          });
          assert.equal(repeatedComponentResponse.status, 400);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta personalizada valida consumo total entre receta y componente repetido",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const createProduct = async payload => {
            const response = await fetch(`${baseUrl}/productos`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify(payload)
            });
            assert.equal(response.status, 201);
            return (await response.json()).producto;
          };

          const raw = await createProduct({
            nombre: "Base repetida receta componente",
            tipo: "materia prima",
            stockMin: 1,
            medida: "lb",
            rendimientoPorCompra: 1
          });

          const custom = await createProduct({
            nombre: "Copa receta componente repetido",
            tipo: "productos",
            stockMin: 1,
            precio: 40,
            modoControl: "personalizado",
            ingredientes: [{ id: raw.id, nombre: raw.nombre, cantidad: 1 }]
          });

          const initialResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ productId: raw.id, quantity: 1.5, unitCost: 2 })
          });
          assert.equal(initialResponse.status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente receta componente repetido",
              fecha: "2026-05-05",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 40,
              items: [{
                id: custom.id,
                cantidad: 1,
                precio: 40,
                componentes: [{ id: raw.id, cantidad: 1 }]
              }]
            })
          });
          assert.equal(saleResponse.status, 400);
          const saleResult = await saleResponse.json();
          assert.match(String(saleResult.error || ""), /stock insuficiente/i);

          const inventoryResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryResponse.status, 200);
          const inventory = await inventoryResponse.json();
          assert.equal(inventory.productos.find(item => String(item.id) === String(raw.id)).stock, 1.5);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta personalizada libre descuenta receta fija y componentes variables",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          async function createProduct(payload) {
            const response = await fetch(`${baseUrl}/productos`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify(payload)
            });
            assert.equal(response.status, 201);
            return (await response.json()).producto;
          }

          const cup = await createProduct({
            nombre: "Vaso para batido",
            tipo: "materia prima",
            stockMin: 1,
            medida: "unidad",
            rendimientoPorCompra: 1
          });
          const spoon = await createProduct({
            nombre: "Cuchara para batido",
            tipo: "materia prima",
            stockMin: 1,
            medida: "unidad",
            rendimientoPorCompra: 1
          });
          const milk = await createProduct({
            nombre: "Leche variable receta",
            tipo: "materia prima",
            stockMin: 1,
            medida: "litro",
            rendimientoPorCompra: 1
          });
          const shake = await createProduct({
            nombre: "Batido libre con empaque",
            tipo: "productos",
            stockMin: 0,
            precio: 90,
            modoControl: "personalizado",
            ingredientes: [
              { id: cup.id, nombre: cup.nombre, cantidad: 1 },
              { id: spoon.id, nombre: spoon.nombre, cantidad: 1 }
            ]
          });

          for (const [productId, quantity] of [[cup.id, 6], [spoon.id, 6], [milk.id, 10]]) {
            const inventoryResponse = await fetch(`${baseUrl}/inventario/inicial`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify({ productId, quantity, unitCost: 1 })
            });
            assert.equal(inventoryResponse.status, 201);
          }

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente receta personalizada",
              fecha: "2026-04-30",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 200,
              items: [{
                id: shake.id,
                cantidad: 2,
                precio: 90,
                componentes: [{ id: milk.id, cantidad: 1.5 }]
              }]
            })
          });
          assert.equal(saleResponse.status, 201);
          const saleResult = await saleResponse.json();
          assert.equal(saleResult.venta.items[0].ingredientes.length, 2);
          assert.equal(saleResult.venta.items[0].componentes[0].cantidadTotal, 3);

          const inventory = await (await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          })).json();
          assert.equal(inventory.productos.find(item => item.id === cup.id).stock, 4);
          assert.equal(inventory.productos.find(item => item.id === spoon.id).stock, 4);
          assert.equal(inventory.productos.find(item => item.id === milk.id).stock, 7);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta personalizada libre acepta sabores toppings salsas y materia prima como componentes",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          async function createProduct(payload) {
            const response = await fetch(`${baseUrl}/productos`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify(payload)
            });
            assert.equal(response.status, 201);
            return (await response.json()).producto;
          }

          const flavorRaw = await createProduct({
            nombre: "Base vainilla libre",
            tipo: "materia prima",
            stockMin: 1,
            medida: "balde",
            rendimientoPorCompra: 20
          });
          const toppingRaw = await createProduct({
            nombre: "Mani libre",
            tipo: "materia prima",
            stockMin: 1,
            medida: "porcion",
            rendimientoPorCompra: 10
          });
          const sauceRaw = await createProduct({
            nombre: "Caramelo libre",
            tipo: "materia prima",
            stockMin: 1,
            medida: "porcion",
            rendimientoPorCompra: 10
          });
          const directRaw = await createProduct({
            nombre: "Vaso libre",
            tipo: "materia prima",
            stockMin: 1,
            medida: "unidad",
            rendimientoPorCompra: 1
          });
          const custom = await createProduct({
            nombre: "Copa libre total",
            tipo: "productos",
            stockMin: 0,
            precio: 100,
            modoControl: "personalizado"
          });

          const flavorResponse = await fetch(`${baseUrl}/sabores`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ nombre: "Vainilla libre", materiaPrimaId: flavorRaw.id })
          });
          assert.equal(flavorResponse.status, 201);
          const flavor = (await flavorResponse.json()).sabor;

          const toppingResponse = await fetch(`${baseUrl}/toppings`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ nombre: "Mani crocante libre", materiaPrimaId: toppingRaw.id })
          });
          assert.equal(toppingResponse.status, 201);
          const topping = (await toppingResponse.json()).topping;

          const sauceResponse = await fetch(`${baseUrl}/salsas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ nombre: "Caramelo claro libre", materiaPrimaId: sauceRaw.id })
          });
          assert.equal(sauceResponse.status, 201);
          const sauce = (await sauceResponse.json()).sauce;

          const purchaseResponse = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FC-LIBRE-001",
              proveedor: "Proveedor libre",
              fecha: "2026-04-29",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashOut: 80,
              items: [
                { id: flavorRaw.id, cantidad: 1, costo: 20, flavorId: flavor.id },
                { id: toppingRaw.id, cantidad: 1, costo: 20, toppingId: topping.id },
                { id: sauceRaw.id, cantidad: 1, costo: 20, sauceId: sauce.id },
                { id: directRaw.id, cantidad: 6, costo: 1 }
              ]
            })
          });
          assert.equal(purchaseResponse.status, 201);

          assert.equal((await fetch(`${baseUrl}/baldes-control/abrir`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ saborId: flavor.id, fechaApertura: "2026-04-29" })
          })).status, 201);
          assert.equal((await fetch(`${baseUrl}/toppings-control/abrir`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ toppingId: topping.id, fechaApertura: "2026-04-29" })
          })).status, 201);
          assert.equal((await fetch(`${baseUrl}/salsas-control/abrir`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ sauceId: sauce.id, fechaApertura: "2026-04-29" })
          })).status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente componentes catalogo",
              fecha: "2026-04-29",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 140,
              items: [{
                id: custom.id,
                cantidad: 1,
                precio: 100,
                componentes: [
                  { sourceCategory: "sabor", sourceId: flavor.id, nombre: flavor.nombre, cantidad: 2 },
                  { sourceCategory: "topping", sourceId: topping.id, nombre: topping.nombre, cantidad: 1 },
                  { sourceCategory: "salsa", sourceId: sauce.id, nombre: sauce.nombre, cantidad: 1 },
                  { id: directRaw.id, cantidad: 1, precio: 5 }
                ]
              }]
            })
          });
          assert.equal(saleResponse.status, 201);
          const saleResult = await saleResponse.json();
          assert.equal(saleResult.venta.totalAmount, 105);
          assert.equal(saleResult.venta.items[0].componentes[0].sourceCategory, "sabor");
          assert.equal(saleResult.venta.items[0].componentes[1].sourceCategory, "topping");
          assert.equal(saleResult.venta.items[0].componentes[2].sourceCategory, "salsa");

          const inventory = await (await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          })).json();
          assert.equal(inventory.productos.find(item => item.id === flavorRaw.id).stock, 18);
          assert.equal(inventory.productos.find(item => item.id === toppingRaw.id).stock, 9);
          assert.equal(inventory.productos.find(item => item.id === sauceRaw.id).stock, 9);
          assert.equal(inventory.productos.find(item => item.id === directRaw.id).stock, 5);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta de receta descuenta el sabor definido en el ingrediente",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          async function createProduct(payload) {
            const response = await fetch(`${baseUrl}/productos`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify(payload)
            });
            assert.equal(response.status, 201);
            return (await response.json()).producto;
          }

          const raw = await createProduct({
            nombre: "Base receta chocolate",
            tipo: "materia prima",
            stockMin: 1,
            medida: "porcion",
            rendimientoPorCompra: 20
          });

          const flavorResponse = await fetch(`${baseUrl}/sabores`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ nombre: "Chocolate receta", materiaPrimaId: raw.id })
          });
          assert.equal(flavorResponse.status, 201);
          const flavor = (await flavorResponse.json()).sabor;

          const recipeProduct = await createProduct({
            nombre: "Batido receta chocolate",
            tipo: "producto terminado",
            stockMin: 0,
            precio: 80,
            modoControl: "receta",
            ingredientes: [{ id: raw.id, nombre: raw.nombre, cantidad: 3, flavorId: flavor.id }]
          });

          const purchaseResponse = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FC-RECETA-SABOR-001",
              proveedor: "Proveedor receta sabor",
              fecha: "2026-05-04",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashOut: 20,
              items: [{ id: raw.id, cantidad: 1, costo: 20, flavorId: flavor.id }]
            })
          });
          assert.equal(purchaseResponse.status, 201);

          const bucketResponse = await fetch(`${baseUrl}/baldes-control/abrir`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ saborId: flavor.id, fechaApertura: "2026-05-04" })
          });
          assert.equal(bucketResponse.status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente receta sabor",
              fecha: "2026-05-04",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 160,
              items: [{ id: recipeProduct.id, cantidad: 2, precio: 80 }]
            })
          });
          assert.equal(saleResponse.status, 201);
          const saleResult = await saleResponse.json();
          const ingredient = saleResult.venta.items[0].ingredientes[0];
          assert.equal(ingredient.flavorId, flavor.id);
          assert.equal(ingredient.cantidad, 6);

          const inventory = await (await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          })).json();
          assert.equal(inventory.productos.find(item => item.id === raw.id).stock, 14);

          const bucketControls = await (await fetch(`${baseUrl}/baldes-control`, {
            headers: authHeaders(token)
          })).json();
          const bucket = bucketControls.find(item => String(item.saborId) === String(flavor.id));
          assert.equal(bucket.porcionesVendidas, 6);
          assert.equal(bucket.ventasAsociadas, 1);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta de receta rechaza sabor definido sin balde abierto",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          async function createProduct(payload) {
            const response = await fetch(`${baseUrl}/productos`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify(payload)
            });
            assert.equal(response.status, 201);
            return (await response.json()).producto;
          }

          const raw = await createProduct({
            nombre: "Base receta fresa cerrada",
            tipo: "materia prima",
            stockMin: 1,
            medida: "porcion",
            rendimientoPorCompra: 20
          });

          const flavorResponse = await fetch(`${baseUrl}/sabores`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ nombre: "Fresa receta cerrada", materiaPrimaId: raw.id })
          });
          assert.equal(flavorResponse.status, 201);
          const flavor = (await flavorResponse.json()).sabor;

          const recipeProduct = await createProduct({
            nombre: "Batido receta fresa",
            tipo: "producto terminado",
            stockMin: 0,
            precio: 80,
            modoControl: "receta",
            ingredientes: [{ id: raw.id, nombre: raw.nombre, cantidad: 3, flavorId: flavor.id }]
          });

          const purchaseResponse = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FC-RECETA-SABOR-CERRADO-001",
              proveedor: "Proveedor receta sabor cerrado",
              fecha: "2026-05-04",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashOut: 20,
              items: [{ id: raw.id, cantidad: 1, costo: 20, flavorId: flavor.id }]
            })
          });
          assert.equal(purchaseResponse.status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente receta sabor cerrado",
              fecha: "2026-05-04",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 80,
              items: [{ id: recipeProduct.id, cantidad: 1, precio: 80 }]
            })
          });
          assert.equal(saleResponse.status, 400);
          const saleResult = await saleResponse.json();
          assert.match(saleResult.error, /no tiene balde abierto/i);
          assert.match(saleResult.error, /Fresa receta cerrada/);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta de receta rechaza topping definido sin control abierto",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          async function createProduct(payload) {
            const response = await fetch(`${baseUrl}/productos`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify(payload)
            });
            assert.equal(response.status, 201);
            return (await response.json()).producto;
          }

          const raw = await createProduct({
            nombre: "Base receta mani cerrada",
            tipo: "materia prima",
            stockMin: 1,
            medida: "porcion",
            rendimientoPorCompra: 20
          });

          const toppingResponse = await fetch(`${baseUrl}/toppings`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ nombre: "Mani receta cerrado", materiaPrimaId: raw.id })
          });
          assert.equal(toppingResponse.status, 201);
          const topping = (await toppingResponse.json()).topping;

          const recipeProduct = await createProduct({
            nombre: "Copa receta mani",
            tipo: "producto terminado",
            stockMin: 0,
            precio: 80,
            modoControl: "receta",
            ingredientes: [{ id: raw.id, nombre: raw.nombre, cantidad: 3, toppingId: topping.id }]
          });

          const purchaseResponse = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FC-RECETA-TOPPING-CERRADO-001",
              proveedor: "Proveedor receta topping cerrado",
              fecha: "2026-05-04",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashOut: 20,
              items: [{ id: raw.id, cantidad: 1, costo: 20, toppingId: topping.id }]
            })
          });
          assert.equal(purchaseResponse.status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente receta topping cerrado",
              fecha: "2026-05-04",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 80,
              items: [{ id: recipeProduct.id, cantidad: 1, precio: 80 }]
            })
          });
          assert.equal(saleResponse.status, 400);
          const saleResult = await saleResponse.json();
          assert.match(saleResult.error, /no esta abierto/i);
          assert.match(saleResult.error, /Mani receta cerrado/);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "venta con extra de materia prima descuenta el inventario enlazado",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          async function createProduct(payload) {
            const response = await fetch(`${baseUrl}/productos`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify(payload)
            });
            assert.equal(response.status, 201);
            return (await response.json()).producto;
          }

          const cup = await createProduct({
            nombre: "Copa base",
            tipo: "productos",
            stockMin: 1,
            precio: 40,
            modoControl: "directo"
          });
          const toppingRaw = await createProduct({
            nombre: "Topping granola",
            tipo: "materia prima",
            stockMin: 1,
            medida: "porción",
            rendimientoPorCompra: 1
          });

          for (const [productId, quantity] of [[cup.id, 4], [toppingRaw.id, 10]]) {
            const inventoryResponse = await fetch(`${baseUrl}/inventario/inicial`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify({ productId, quantity, unitCost: 1 })
            });
            assert.equal(inventoryResponse.status, 201);
          }

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente extra materia",
              fecha: "2026-04-29",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 50,
              items: [{
                id: cup.id,
                cantidad: 1,
                precio: 40,
                adicionales: [{
                  tipo: "extra",
                  nombre: toppingRaw.nombre,
                  cantidad: 2,
                  precio: 5,
                  materiaPrimaId: toppingRaw.id
                }]
              }]
            })
          });
          assert.equal(saleResponse.status, 201);
          const saleResult = await saleResponse.json();
          assert.equal(saleResult.venta.totalAmount, 50);
          assert.equal(saleResult.venta.items[0].adicionales[0].materiaPrimaId, toppingRaw.id);

          const inventory = await (await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          })).json();
          assert.equal(inventory.productos.find(item => item.id === cup.id).stock, 3);
          assert.equal(inventory.productos.find(item => item.id === toppingRaw.id).stock, 8);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "abono de venta a crédito actualiza saldo tras la extracción",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Paleta",
              tipo: "productos",
              stockMin: 1,
              precio: 15,
              modoControl: "directo"
            })
          });
          assert.equal(productResponse.status, 201);
          const productResult = await productResponse.json();
          const productId = productResult.producto.id;

          const initialInventoryResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              productId,
              quantity: 10,
              unitCost: 6
            })
          });
          assert.equal(initialInventoryResponse.status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente crédito",
              fecha: "2026-04-27",
              dueDate: "2026-05-01",
              paymentType: "credito",
              paymentMethod: "efectivo",
              items: [
                {
                  id: productId,
                  cantidad: 2,
                  precio: 15
                }
              ]
            })
          });
          assert.equal(saleResponse.status, 201);
          const saleResult = await saleResponse.json();
          assert.equal(saleResult.venta.balanceDue, 30);

          const paymentResponse = await fetch(`${baseUrl}/ventas/${encodeURIComponent(saleResult.venta.id)}/pagar`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              operationId: "first",
              amount: 10,
              paymentMethod: "efectivo",
              paidAt: "2026-04-28"
            })
          });
          assert.equal(paymentResponse.status, 200);
          const paymentResult = await paymentResponse.json();
          assert.equal(paymentResult.paymentEntryId, paymentResult.venta.paymentHistory[0].id);
          assert.equal(paymentResult.venta.totalPaid, 10);
          assert.equal(paymentResult.venta.balanceDue, 20);
          assert.equal(paymentResult.venta.status, "abonada");
          const pay = data => fetch(baseUrl + "/ventas/" + saleResult.venta.id + "/pagar", {
            method: "POST", headers: jsonAuthHeaders(token), body: JSON.stringify({
              amount: 10, paymentMethod: "efectivo", paidAt: "2026-04-28", ...data
            })
          });
          assert.equal((await pay({})).status, 400);
          const replay = await (await pay({ operationId: "first" })).json();
          assert.equal(replay.replayed, true);
          assert.equal(replay.venta.totalPaid, 10);
          const simultaneous = await Promise.all([1, 2].map(() => pay({ operationId: "second" }).then(r => r.json())));
          assert.equal(simultaneous.filter(p => p.replayed).length, 1);
          assert.ok(simultaneous.every(p => p.venta.totalPaid === 20));
          const receipts = simultaneous[0].venta.paymentHistory.map(payment => payment.receiptNumber);
          assert.equal(new Set(receipts).size, 2);
          assert.ok(receipts.every(number => number.startsWith("COB-")));
          assert.equal((await pay({ operationId: "second", amount: 1 })).status, 409);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "abono mayor al saldo de venta se rechaza",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);
          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Helado mini",
              tipo: "productos",
              stockMin: 1,
              precio: 10,
              modoControl: "directo"
            })
          });
          assert.equal(productResponse.status, 201);
          const productResult = await productResponse.json();
          const productId = productResult.producto.id;

          const inventoryResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              productId,
              quantity: 5,
              unitCost: 4
            })
          });
          assert.equal(inventoryResponse.status, 201);

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente saldo",
              fecha: "2026-04-28",
              dueDate: "2026-05-02",
              paymentType: "credito",
              paymentMethod: "efectivo",
              items: [{ id: productId, cantidad: 1, precio: 10 }]
            })
          });
          assert.equal(saleResponse.status, 201);
          const saleResult = await saleResponse.json();

          const paymentResponse = await fetch(`${baseUrl}/ventas/${encodeURIComponent(saleResult.venta.id)}/pagar`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              operationId: "first",
              amount: 11,
              paymentMethod: "efectivo",
              paidAt: "2026-04-29"
            })
          });
          assert.equal(paymentResponse.status, 400);
        });
      } finally {
        restore();
      }
    }
  }
];
