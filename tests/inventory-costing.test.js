const assert = require("node:assert/strict");
const {
  buildPepsLayers,
  consumePepsLayers
} = require("../backend/shared/inventory-costing");

function assertNearlyEqual(actual, expected, tolerance = 0.0000001) {
  assert.ok(Math.abs(Number(actual) - Number(expected)) <= tolerance, `Expected ${actual} to be near ${expected}`);
}

module.exports = [
  {
    name: "PEPS conserva el costo total en entradas sucesivas sin precio unitario",
    run() {
      const { applyPepsMovements } = require("../backend/shared/inventory-costing");
      const result = applyPepsMovements([
        { id: "a", direccion: "entrada", cantidad: 5, costoTotal: 100 },
        { id: "b", direccion: "entrada", cantidad: 1, costoTotal: 18 },
        { direccion: "salida", cantidad: 1 }
      ]);
      assert.equal(result.results[2].consumption.totalCost, 20);
      assert.equal(result.layers[0].remainingValue, 80);
    }
  },
  {
    name: "la conciliacion historica respeta el sabor aunque su pedido sea posterior",
    run() {
      const { planStockLayers } = require("../backend/shared/stock-layers");
      const plan = planStockLayers({ products: [{ id: "a", stock: 18 }], purchases: [], collection: "inventoryMovements",
        sales: [{ items: [{ sabores: [{ id: "limon", materiaPrimaId: "a", porciones: 2 }] }] }],
        movements: ["fresa", "limon"].map(id => ({ id, flavorId: id, productoId: "a", direccion: "entrada", cantidad: 10, costoTotal: 100 })) });
      plan.take("a", 1, { field: "flavorId", id: "fresa" });
      assert.deepEqual(plan.operations().map(op => [op.id, op.data.remainingQuantity]), [["limon", 8], ["fresa", 9]]);
    }
  },
  {
    name: "la conciliacion persiste capas agotadas antes del consumo actual",
    run() {
      const { planStockLayers } = require("../backend/shared/stock-layers");
      const plan = planStockLayers({ products: [{ id: "a", stock: 10 }], purchases: [], collection: "inventoryMovements",
        movements: ["a1", "a2"].map(id => ({ id, productoId: "a", direccion: "entrada", cantidad: 10, costoTotal: 100 })) });
      plan.take("a", 2);
      assert.deepEqual(plan.operations().map(op => op.data.remainingQuantity), [0, 8]);
    }
  },
  {
    name: "PEPS distingue sabores de compras anteriores a las capas canonicas",
    run() {
      const { planStockLayers } = require("../backend/shared/stock-layers");
      const data = {
        products: [{ id: "base", rendimientoPorCompra: 10, stock: 20 }],
        purchases: [{ id: "old", fecha: "2026-01-02", items: [
          { id: "base", flavorId: "fresa", cantidad: 1, costo: 100 },
          { id: "base", flavorId: "limon", cantidad: 1, costo: 200 }
        ] }],
        movements: [], collection: "inventoryMovements"
      };
      const plan = planStockLayers(data);
      const link = { field: "flavorId", id: "limon" };
      assert.equal(plan.take("base", 2, link).totalCost, 40);
      data.movements = plan.operations().map(op => op.data);
      assert.equal(data.movements[0].flavorId, "limon");
      data.products[0].stock = 18;
      const next = planStockLayers(data);
      assert.equal(next.take("base", 9, link), null);
      assert.equal(next.take("base", 10, { field: "flavorId", id: "fresa" }).totalCost, 100);
    }
  },
  {
    name: "PEPS consume primero la capa mas antigua",
    run() {
      const layers = buildPepsLayers([
        { id: "entrada-reciente", date: "2026-05-02", quantity: 5, unitCost: 3 },
        { id: "entrada-antigua", date: "2026-05-01", quantity: 5, unitCost: 2 }
      ]);

      const result = consumePepsLayers(layers, 3);

      assert.equal(result.ok, true);
      assert.equal(result.consumedLayers.length, 1);
      assert.equal(result.consumedLayers[0].layerKey, "entrada-antigua");
      assert.equal(result.consumedLayers[0].quantity, 3);
      assert.equal(result.consumedLayers[0].totalCost, 6);
    }
  },
  {
    name: "PEPS consume varias capas cuando una no alcanza",
    run() {
      const layers = buildPepsLayers([
        { id: "entrada-1", date: "2026-05-01", quantity: 4, unitCost: 2 },
        { id: "entrada-2", date: "2026-05-02", quantity: 6, unitCost: 3 }
      ]);

      const result = consumePepsLayers(layers, 7);

      assert.equal(result.ok, true);
      assert.deepEqual(result.consumedLayers.map(layer => layer.layerKey), ["entrada-1", "entrada-2"]);
      assert.equal(result.consumedLayers[0].quantity, 4);
      assert.equal(result.consumedLayers[1].quantity, 3);
      assert.equal(result.totalCost, 17);
    }
  },
  {
    name: "PEPS rechaza salida sin stock suficiente",
    run() {
      const layers = buildPepsLayers([
        { id: "entrada-1", date: "2026-05-01", quantity: 2, unitCost: 5 }
      ]);

      const result = consumePepsLayers(layers, 3);

      assert.equal(result.ok, false);
      assert.match(result.error, /stock insuficiente/i);
      assert.equal(result.requiredQuantity, 3);
      assert.equal(result.availableQuantity, 2);
      assert.equal(result.layers[0].remainingQuantity, 2);
      assert.equal(result.layers[0].remainingValue, 10);
    }
  },
  {
    name: "PEPS conserva remainingQuantity y remainingValue correctamente",
    run() {
      const layers = buildPepsLayers([
        { id: "entrada-1", date: "2026-05-01", quantity: 5, unitCost: 2 },
        { id: "entrada-2", date: "2026-05-02", quantity: 5, unitCost: 4 }
      ]);

      const result = consumePepsLayers(layers, 6);

      assert.equal(result.ok, true);
      assert.equal(result.layers[0].remainingQuantity, 0);
      assert.equal(result.layers[0].remainingValue, 0);
      assert.equal(result.layers[1].remainingQuantity, 4);
      assert.equal(result.layers[1].remainingValue, 16);
      assert.equal(result.totalCost, 14);
    }
  },
  {
    name: "PEPS maneja costos decimales",
    run() {
      const layers = buildPepsLayers([
        { id: "entrada-1", date: "2026-05-01", quantity: 1.5, unitCost: 1.25 },
        { id: "entrada-2", date: "2026-05-02", quantity: 2, unitCost: 2.333 }
      ]);

      const result = consumePepsLayers(layers, 2);

      assert.equal(result.ok, true);
      assertNearlyEqual(result.consumedLayers[0].quantity, 1.5);
      assertNearlyEqual(result.consumedLayers[0].totalCost, 1.875);
      assertNearlyEqual(result.consumedLayers[1].quantity, 0.5);
      assertNearlyEqual(result.consumedLayers[1].totalCost, 1.1665);
      assertNearlyEqual(result.totalCost, 3.0415);
      assertNearlyEqual(result.layers[1].remainingQuantity, 1.5);
      assertNearlyEqual(result.layers[1].remainingValue, 3.4995);
    }
  },
  {
    name: "PEPS no muta las capas originales",
    run() {
      const layers = buildPepsLayers([
        { id: "entrada-1", date: "2026-05-01", quantity: 5, unitCost: 2 },
        { id: "entrada-2", date: "2026-05-02", quantity: 5, unitCost: 3 }
      ]);
      const snapshot = JSON.parse(JSON.stringify(layers));

      const result = consumePepsLayers(layers, 6);

      assert.equal(result.ok, true);
      assert.deepEqual(layers, snapshot);
      assert.notDeepEqual(result.layers, snapshot);
      assert.equal(result.layers[0].remainingQuantity, 0);
      assert.equal(result.layers[1].remainingQuantity, 4);
    }
  }
];
