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
    name: "compra de contado incrementa stock tras la extraccion",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Base vainilla",
              tipo: "materia prima",
              stockMin: 1,
              medida: "balde",
              rendimientoPorCompra: 10
            })
          });
          assert.equal(productResponse.status, 201);
          const productResult = await productResponse.json();
          const productId = productResult.producto.id;

          const purchaseResponse = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FC-001",
              proveedor: "Proveedor prueba",
              fecha: "2026-04-27",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashOut: 50,
              items: [
                {
                  id: productId,
                  cantidad: 2,
                  costo: 25
                }
              ]
            })
          });
          assert.equal(purchaseResponse.status, 201);
          const purchaseResult = await purchaseResponse.json();
          assert.equal(purchaseResult.compra.totalAmount, 50);
          assert.equal(purchaseResult.compra.status, "pagada");

          const inventoryResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryResponse.status, 200);
          const inventory = await inventoryResponse.json();
          const product = inventory.productos.find(item => String(item.id) === String(productId));
          assert.equal(product.stock, 20);

          const hiddenMovementsResponse = await fetch(`${baseUrl}/inventario/movimientos`, {
            headers: authHeaders(token)
          });
          assert.equal(hiddenMovementsResponse.status, 200);
          const hiddenMovements = await hiddenMovementsResponse.json();
          assert.equal(hiddenMovements.some(movement => movement.isCanonical === true && movement.sourceType === "compra"), false);

          const canonicalMovementsResponse = await fetch(`${baseUrl}/inventario/movimientos?includeCanonical=1`, {
            headers: authHeaders(token)
          });
          assert.equal(canonicalMovementsResponse.status, 200);
          const canonicalMovements = await canonicalMovementsResponse.json();
          const canonicalMovement = canonicalMovements.find(movement => movement.isCanonical === true && movement.sourceId === purchaseResult.compra.id);
          assert.ok(canonicalMovement);
          assert.equal(canonicalMovement.tipo, "compra-canonica");
          assert.equal(canonicalMovement.direccion, "entrada");
          assert.equal(canonicalMovement.status, "activo");
          assert.equal(canonicalMovement.originalQuantity, 20);
          assert.equal(canonicalMovement.remainingQuantity, 20);
          assert.equal(canonicalMovement.originalValue, 50);
          assert.equal(canonicalMovement.remainingValue, 50);
          assert.equal(canonicalMovement.costoUnitario, 2.5);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "anular compra revierte stock y limpia pagos",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Base fresa anulada",
              tipo: "materia prima",
              stockMin: 1,
              medida: "balde",
              rendimientoPorCompra: 10
            })
          });
          assert.equal(productResponse.status, 201);
          const productResult = await productResponse.json();
          const productId = productResult.producto.id;

          const purchaseResponse = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FC-ANULA-001",
              proveedor: "Proveedor anulacion",
              fecha: "2026-04-27",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashOut: 50,
              items: [{ id: productId, cantidad: 2, costo: 25 }]
            })
          });
          assert.equal(purchaseResponse.status, 201);
          const purchaseResult = await purchaseResponse.json();

          const cancelResponse = await fetch(`${baseUrl}/compras/${encodeURIComponent(purchaseResult.compra.id)}/anular`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ reason: "prueba" })
          });
          assert.equal(cancelResponse.status, 200);
          const cancelResult = await cancelResponse.json();
          assert.equal(cancelResult.compra.status, "anulada");
          assert.equal(cancelResult.compra.totalPaid, 0);

          const inventoryResponse = await fetch(`${baseUrl}/inventario`, {
            headers: authHeaders(token)
          });
          assert.equal(inventoryResponse.status, 200);
          const inventory = await inventoryResponse.json();
          const product = inventory.productos.find(item => String(item.id) === String(productId));
          assert.equal(product.stock, 0);

          const canonicalMovementsResponse = await fetch(`${baseUrl}/inventario/movimientos?includeCanonical=1`, {
            headers: authHeaders(token)
          });
          assert.equal(canonicalMovementsResponse.status, 200);
          const canonicalMovements = await canonicalMovementsResponse.json();
          const canonicalMovement = canonicalMovements.find(movement => movement.isCanonical === true && movement.sourceId === purchaseResult.compra.id);
          assert.ok(canonicalMovement);
          assert.equal(canonicalMovement.status, "anulada");
          assert.equal(canonicalMovement.originalQuantity, 20);
          assert.equal(canonicalMovement.originalValue, 50);
          assert.equal(canonicalMovement.remainingQuantity, 0);
          assert.equal(canonicalMovement.remainingValue, 0);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "anular compra con capa canonica consumida se bloquea",
    async run() {
      const { app, db, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Base consumida",
              tipo: "materia prima",
              stockMin: 1,
              medida: "balde",
              rendimientoPorCompra: 10
            })
          });
          assert.equal(productResponse.status, 201);
          const productId = (await productResponse.json()).producto.id;

          const purchaseResponse = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FC-CONSUMIDA-001",
              proveedor: "Proveedor consumido",
              fecha: "2026-04-27",
              paymentType: "contado",
              paymentMethod: "efectivo",
              cashOut: 50,
              items: [{ id: productId, cantidad: 2, costo: 25 }]
            })
          });
          assert.equal(purchaseResponse.status, 201);
          const purchaseResult = await purchaseResponse.json();

          const canonicalMovementsResponse = await fetch(`${baseUrl}/inventario/movimientos?includeCanonical=1`, {
            headers: authHeaders(token)
          });
          assert.equal(canonicalMovementsResponse.status, 200);
          const canonicalMovements = await canonicalMovementsResponse.json();
          const canonicalMovement = canonicalMovements.find(movement => movement.isCanonical === true && movement.sourceId === purchaseResult.compra.id);
          assert.ok(canonicalMovement);

          await db.collection("inventoryMovements").doc(canonicalMovement.id).set({
            ...canonicalMovement,
            remainingQuantity: canonicalMovement.originalQuantity - 1,
            remainingValue: canonicalMovement.originalValue - 2.5
          });
          const consumedMovementsResponse = await fetch(`${baseUrl}/inventario/movimientos?includeCanonical=1`, {
            headers: authHeaders(token)
          });
          assert.equal(consumedMovementsResponse.status, 200);

          const cancelResponse = await fetch(`${baseUrl}/compras/${encodeURIComponent(purchaseResult.compra.id)}/anular`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({ reason: "debe bloquearse" })
          });
          assert.equal(cancelResponse.status, 409);
          const cancelResult = await cancelResponse.json();
          assert.match(String(cancelResult.error || ""), /capas PEPS ya fueron consumidas/i);

          const purchasesResponse = await fetch(`${baseUrl}/compras`, {
            headers: authHeaders(token)
          });
          assert.equal(purchasesResponse.status, 200);
          const purchases = await purchasesResponse.json();
          const purchase = purchases.find(item => String(item.id) === String(purchaseResult.compra.id));
          assert.equal(purchase.status, "pagada");

          const movementsAfterResponse = await fetch(`${baseUrl}/inventario/movimientos?includeCanonical=1`, {
            headers: authHeaders(token)
          });
          assert.equal(movementsAfterResponse.status, 200);
          const movementsAfter = await movementsAfterResponse.json();
          const movementAfter = movementsAfter.find(movement => String(movement.id) === String(canonicalMovement.id));
          assert.equal(movementAfter.status, "activo");
          assert.equal(movementAfter.remainingQuantity, 19);
          assert.equal(movementAfter.remainingValue, 47.5);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "abono de compra a credito actualiza saldo tras la extraccion",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);

          const productResponse = await fetch(`${baseUrl}/productos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              nombre: "Azucar",
              tipo: "materia prima",
              stockMin: 1,
              medida: "libra",
              rendimientoPorCompra: 1
            })
          });
          assert.equal(productResponse.status, 201);
          const productResult = await productResponse.json();
          const productId = productResult.producto.id;

          const purchaseResponse = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              documento: "FC-002",
              proveedor: "Proveedor credito",
              fecha: "2026-04-27",
              dueDate: "2026-05-01",
              paymentType: "credito",
              paymentMethod: "efectivo",
              items: [
                {
                  id: productId,
                  cantidad: 4,
                  costo: 12
                }
              ]
            })
          });
          assert.equal(purchaseResponse.status, 201);
          const purchaseResult = await purchaseResponse.json();
          assert.equal(purchaseResult.compra.totalAmount, 48);
          assert.equal(purchaseResult.compra.balanceDue, 48);

          const paymentResponse = await fetch(`${baseUrl}/compras/${encodeURIComponent(purchaseResult.compra.id)}/pagar`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              operationId: "first",
              amount: 18,
              paymentMethod: "efectivo",
              paidAt: "2026-04-28"
            })
          });
          assert.equal(paymentResponse.status, 200);
          const paymentResult = await paymentResponse.json();
          assert.equal(paymentResult.paymentEntryId, paymentResult.compra.paymentHistory[0].id);
          assert.equal(paymentResult.compra.totalPaid, 18);
          assert.equal(paymentResult.compra.balanceDue, 30);
          assert.equal(paymentResult.compra.status, "abonada");
          const pay = data => fetch(baseUrl + "/compras/" + purchaseResult.compra.id + "/pagar", {
            method: "POST", headers: jsonAuthHeaders(token), body: JSON.stringify({
              amount: 18, paymentMethod: "efectivo", paidAt: "2026-04-28", ...data
            })
          });
          assert.equal((await pay({})).status, 400);
          const replay = await (await pay({ operationId: "first" })).json();
          assert.equal(replay.replayed, true);
          assert.equal(replay.compra.totalPaid, 18);
          const simultaneous = await Promise.all([1, 2].map(() => pay({ operationId: "second" }).then(r => r.json())));
          assert.equal(simultaneous.filter(p => p.replayed).length, 1);
          assert.ok(simultaneous.every(p => p.compra.totalPaid === 36));
          assert.equal((await pay({ operationId: "second", amount: 1 })).status, 409);
        });
      } finally {
        restore();
      }
    }
  }
];
