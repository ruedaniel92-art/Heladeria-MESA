const assert = require("node:assert/strict");
const {
  authHeaders,
  bootstrapAdmin,
  jsonAuthHeaders,
  loadApp,
  withServer
} = require("./helpers/app");

module.exports = [
  {
    name: "produccion permite crear editar y eliminar ajustando inventario",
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

          const fresa = await createProduct({
            nombre: "Fresa produccion test",
            tipo: "materia prima",
            stockMin: 1,
            medida: "lb",
            rendimientoPorCompra: 1
          });

          const azucar = await createProduct({
            nombre: "Azucar produccion test",
            tipo: "materia prima",
            stockMin: 1,
            medida: "lb",
            rendimientoPorCompra: 1
          });

          const pure = await createProduct({
            nombre: "Pure de fresa test",
            tipo: "productos",
            stockMin: 1,
            precio: 20,
            modoControl: "preparacion-interna"
          });

          const registerInitial = async (productId, quantity, unitCost) => {
            const response = await fetch(`${baseUrl}/inventario/inicial`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify({ productId, quantity, unitCost })
            });
            assert.equal(response.status, 201);
          };

          await registerInitial(fresa.id, 10, 2);
          await registerInitial(azucar.id, 5, 1);

          const createProductionResponse = await fetch(`${baseUrl}/produccion`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              targetProductId: pure.id,
              date: "2026-05-04",
              producedQuantity: 6,
              wasteQuantity: 0,
              note: "Primera tanda",
              ingredients: [
                { productId: fresa.id, quantity: 5, totalCost: 9999, unitCost: 9999 },
                { productId: azucar.id, quantity: 1, totalCost: 9999, unitCost: 9999 }
              ]
            })
          });
          assert.equal(createProductionResponse.status, 201);
          const createdProduction = (await createProductionResponse.json()).production;
          assert.equal(createdProduction.totalCost, 11);
          assert.equal(createdProduction.unitCost, 11 / 6);

          const producedFresa = createdProduction.ingredients.find(item => String(item.productId) === String(fresa.id));
          const producedAzucar = createdProduction.ingredients.find(item => String(item.productId) === String(azucar.id));
          assert.equal(producedFresa.unitCost, 2);
          assert.equal(producedFresa.totalCost, 10);
          assert.equal(producedAzucar.unitCost, 1);
          assert.equal(producedAzucar.totalCost, 1);

          const inventoryAfterCreateResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryAfterCreateResponse.status, 200);
          const inventoryAfterCreate = await inventoryAfterCreateResponse.json();
          assert.equal(inventoryAfterCreate.productos.find(item => String(item.id) === String(fresa.id)).stock, 5);
          assert.equal(inventoryAfterCreate.productos.find(item => String(item.id) === String(azucar.id)).stock, 4);
          assert.equal(inventoryAfterCreate.productos.find(item => String(item.id) === String(pure.id)).stock, 6);

          const editProductionResponse = await fetch(`${baseUrl}/produccion/${encodeURIComponent(createdProduction.id)}`, {
            method: "PATCH",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              targetProductId: pure.id,
              date: "2026-05-04",
              producedQuantity: 8,
              wasteQuantity: 0.5,
              note: "Tanda corregida",
              ingredients: [
                { productId: fresa.id, quantity: 4, totalCost: 1, unitCost: 1 },
                { productId: azucar.id, quantity: 2, totalCost: 1, unitCost: 1 }
              ]
            })
          });
          assert.equal(editProductionResponse.status, 200);

          const inventoryAfterEditResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryAfterEditResponse.status, 200);
          const inventoryAfterEdit = await inventoryAfterEditResponse.json();
          assert.equal(inventoryAfterEdit.productos.find(item => String(item.id) === String(fresa.id)).stock, 6);
          assert.equal(inventoryAfterEdit.productos.find(item => String(item.id) === String(azucar.id)).stock, 3);
          assert.equal(inventoryAfterEdit.productos.find(item => String(item.id) === String(pure.id)).stock, 8);

          const deleteProductionResponse = await fetch(`${baseUrl}/produccion/${encodeURIComponent(createdProduction.id)}`, {
            method: "DELETE",
            headers: authHeaders(token)
          });
          assert.equal(deleteProductionResponse.status, 200);

          const inventoryAfterDeleteResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryAfterDeleteResponse.status, 200);
          const inventoryAfterDelete = await inventoryAfterDeleteResponse.json();
          assert.equal(inventoryAfterDelete.productos.find(item => String(item.id) === String(fresa.id)).stock, 10);
          assert.equal(inventoryAfterDelete.productos.find(item => String(item.id) === String(azucar.id)).stock, 5);
          assert.equal(inventoryAfterDelete.productos.find(item => String(item.id) === String(pure.id)).stock, 0);

          const productionsResponse = await fetch(`${baseUrl}/produccion`, {
            headers: authHeaders(token)
          });
          assert.equal(productionsResponse.status, 200);
          const productions = await productionsResponse.json();
          assert.equal(Array.isArray(productions), true);
          assert.equal(productions.length, 0);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "produccion rechaza autoreferencia y no elimina si el resultado ya fue consumido",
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

          const fresa = await createProduct({
            nombre: "Fresa produccion consumo test",
            tipo: "materia prima",
            stockMin: 1,
            medida: "lb",
            rendimientoPorCompra: 1
          });

          const pure = await createProduct({
            nombre: "Pure consumo produccion test",
            tipo: "productos",
            stockMin: 1,
            precio: 25,
            modoControl: "preparacion-interna"
          });

          const initialResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ productId: fresa.id, quantity: 10, unitCost: 2 })
          });
          assert.equal(initialResponse.status, 201);

          const selfReferenceResponse = await fetch(`${baseUrl}/produccion`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              targetProductId: pure.id,
              date: "2026-05-04",
              producedQuantity: 3,
              ingredients: [{ productId: pure.id, quantity: 1 }]
            })
          });
          assert.equal(selfReferenceResponse.status, 400);
          assert.match(String((await selfReferenceResponse.json()).error || ""), /producto final/i);

          const productionResponse = await fetch(`${baseUrl}/produccion`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              targetProductId: pure.id,
              date: "2026-05-04",
              producedQuantity: 4,
              ingredients: [{ productId: fresa.id, quantity: 4 }]
            })
          });
          assert.equal(productionResponse.status, 201);
          const production = (await productionResponse.json()).production;

          const saleResponse = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              cliente: "Cliente pure producido",
              fecha: "2026-05-04",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashReceived: 25,
              items: [{ id: pure.id, cantidad: 1, precio: 25 }]
            })
          });
          assert.equal(saleResponse.status, 201);

          const deleteResponse = await fetch(`${baseUrl}/produccion/${encodeURIComponent(production.id)}`, {
            method: "DELETE",
            headers: authHeaders(token)
          });
          assert.equal(deleteResponse.status, 400);
          assert.match(String((await deleteResponse.json()).error || ""), /ya se consumio/i);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "produccion rechaza cuando no hay stock suficiente de ingrediente",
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

          const leche = await createProduct({
            nombre: "Leche produccion stock test",
            tipo: "materia prima",
            stockMin: 1,
            medida: "lt",
            rendimientoPorCompra: 1
          });

          const base = await createProduct({
            nombre: "Base produccion stock test",
            tipo: "productos",
            stockMin: 1,
            precio: 30,
            modoControl: "directo"
          });

          const registerInitial = async (productId, quantity, unitCost) => {
            const response = await fetch(`${baseUrl}/inventario/inicial`, {
              method: "POST",
              headers: jsonAuthHeaders(token),
              body: JSON.stringify({ productId, quantity, unitCost })
            });
            assert.equal(response.status, 201);
          };

          await registerInitial(leche.id, 2, 1.5);

          const createProductionResponse = await fetch(`${baseUrl}/produccion`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              targetProductId: base.id,
              date: "2026-05-04",
              producedQuantity: 1,
              ingredients: [
                { productId: leche.id, quantity: 3 }
              ]
            })
          });

          assert.equal(createProductionResponse.status, 400);
          const errorPayload = await createProductionResponse.json();
          assert.match(String(errorPayload.error || ""), /stock insuficiente/i);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "produccion rechaza ingrediente duplicado que supera stock total",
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

          const leche = await createProduct({
            nombre: "Leche produccion duplicada",
            tipo: "materia prima",
            stockMin: 1,
            medida: "lt",
            rendimientoPorCompra: 1
          });

          const base = await createProduct({
            nombre: "Base produccion duplicada",
            tipo: "productos",
            stockMin: 1,
            precio: 30,
            modoControl: "directo"
          });

          const initialResponse = await fetch(`${baseUrl}/inventario/inicial`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ productId: leche.id, quantity: 3, unitCost: 2 })
          });
          assert.equal(initialResponse.status, 201);

          const createProductionResponse = await fetch(`${baseUrl}/produccion`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              targetProductId: base.id,
              date: "2026-05-05",
              producedQuantity: 1,
              ingredients: [
                { productId: leche.id, quantity: 2 },
                { productId: leche.id, quantity: 2 }
              ]
            })
          });

          assert.equal(createProductionResponse.status, 400);
          const errorPayload = await createProductionResponse.json();
          assert.match(String(errorPayload.error || ""), /stock insuficiente/i);

          const inventoryResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryResponse.status, 200);
          const inventory = await inventoryResponse.json();
          assert.equal(inventory.productos.find(item => String(item.id) === String(leche.id)).stock, 3);
        });
      } finally {
        restore();
      }
    }
  }
];
