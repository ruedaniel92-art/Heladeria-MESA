const { planStockLayers } = require("./stock-layers");
const { isCancelledRecord } = require("./status");

function createConsumableHelpers({
  collections,
  findProductoByIdOrName,
  getBaldesControl,
  getCompras,
  getInventoryMovements,
  getMateriaPrimaStockIncrement,
  getProductos,
  getSalsas,
  getSauceControls,
  getSabores,
  getToppingControls,
  getToppings,
  getVentas
}) {
  function getActiveBucketForFlavor(flavorId) {
    return getBaldesControl().find(bucket => String(bucket.saborId) === String(flavorId) && bucket.estado === 'abierto');
  }
  
  function getActiveToppingControlForTopping(toppingId) {
    return getToppingControls().find(control => String(control.toppingId) === String(toppingId) && control.estado === 'abierto');
  }
  
  function getActiveSauceControlForSauce(sauceId) {
    return getSauceControls().find(control => String(control.sauceId) === String(sauceId) && control.estado === 'abierto');
  }

  function isCancelled(record) {
    return isCancelledRecord(record);
  }

  function unassignedToSingleTarget(row, rawMaterialId) {
    if (row.flavorId || row.toppingId || row.sauceId) return false;
    return [...getSabores(), ...getToppings(), ...getSalsas()]
      .filter(option => String(option.materiaPrimaId) === String(rawMaterialId)).length === 1;
  }

  function availableLayers(kind, id) {
    const config = getConsumableConfig(kind);
    const entity = getConsumableEntity(kind, id);
    if (!entity) return [];
    const plan = planStockLayers({
      products: getProductos(), movements: getInventoryMovements(), purchases: getCompras(), sales: getVentas(),
      targets: [...getSabores(), ...getToppings(), ...getSalsas()], collection: collections.inventoryMovements
    });
    return plan.balances(entity.materiaPrimaId, { field: config.purchaseLinkField, id: entity.id })
      .filter(layer => layer.remainingQuantity > 1e-7);
  }

  const available = (kind, id) => availableLayers(kind, id).reduce((sum, layer) => sum + layer.remainingQuantity, 0);
  const getFlavorAvailableStock = id => available('bucket', id);
  const getToppingAvailableStock = id => available('topping', id);
  const getSauceAvailableStock = id => available('sauce', id);

  function sortRecordsByDate(records, dateField = 'fecha') {
    return records.slice().sort((left, right) => {
      const leftDate = new Date(left?.[dateField] || left?.createdAt || 0).getTime();
      const rightDate = new Date(right?.[dateField] || right?.createdAt || 0).getTime();
      if (leftDate !== rightDate) {
        return leftDate - rightDate;
      }
      return String(left?.id || '').localeCompare(String(right?.id || ''));
    });
  }
  
  function getConsumableConfig(kind) {
    if (kind === 'bucket') {
      return {
        entityList: getSabores(),
        controlList: getBaldesControl(),
        entityIdField: 'saborId',
        entityNameField: 'saborNombre',
        rawMaterialIdField: 'materiaPrimaId',
        rawMaterialNameField: 'materiaPrimaNombre',
        purchaseLinkField: 'flavorId',
        purchaseLinkNameField: 'flavorName',
        controlLinkField: 'baldeControlId',
        controlCollection: collections.baldesControl,
        label: 'balde'
      };
    }
  
    if (kind === 'topping') {
      return {
        entityList: getToppings(),
        controlList: getToppingControls(),
        entityIdField: 'toppingId',
        entityNameField: 'toppingNombre',
        rawMaterialIdField: 'materiaPrimaId',
        rawMaterialNameField: 'materiaPrimaNombre',
        purchaseLinkField: 'toppingId',
        purchaseLinkNameField: 'toppingName',
        controlLinkField: 'toppingControlId',
        controlCollection: collections.toppingControls,
        label: 'topping'
      };
    }
  
    if (kind === 'sauce') {
      return {
        entityList: getSalsas(),
        controlList: getSauceControls(),
        entityIdField: 'sauceId',
        entityNameField: 'sauceNombre',
        rawMaterialIdField: 'materiaPrimaId',
        rawMaterialNameField: 'materiaPrimaNombre',
        purchaseLinkField: 'sauceId',
        purchaseLinkNameField: 'sauceName',
        controlLinkField: 'sauceControlId',
        controlCollection: collections.sauceControls,
        label: 'salsa/aderezo'
      };
    }
  
    return null;
  }
  
  function getConsumableEntity(kind, entityId) {
    const config = getConsumableConfig(kind);
    if (!config) return null;
    return config.entityList.find(item => String(item.id) === String(entityId)) || null;
  }
  
  function buildConsumablePurchaseUnitLayers(kind, entityId) {
    const config = getConsumableConfig(kind);
    const entity = getConsumableEntity(kind, entityId);
    if (!config || !entity) {
      return [];
    }
  
    const rawMaterial = getProductos().find(producto => String(producto.id) === String(entity[config.rawMaterialIdField]));
    if (!rawMaterial) {
      return [];
    }
  
    const theoreticalYieldPerUnit = getMateriaPrimaStockIncrement(rawMaterial, 1);
    if (!Number.isFinite(theoreticalYieldPerUnit) || theoreticalYieldPerUnit <= 0) {
      return [];
    }
  
    // Only assigned units and the next one are ever queried for this entity.
    const needed = 1 + config.controlList.filter(c => String(c[config.entityIdField]) === String(entity.id)).length;
    const layers = [];
    sortRecordsByDate(getCompras()).filter(compra => !isCancelled(compra)).forEach(compra => {
      const items = Array.isArray(compra.items) ? compra.items : [];
      items.forEach((item, itemIndex) => {
        if (String(item.id || '') !== String(rawMaterial.id)) {
          return;
        }
  
        const linkedId = String(item[config.purchaseLinkField] || '').trim();
        const matchesEntity = linkedId === String(entity.id) || unassignedToSingleTarget(item, rawMaterial.id);
        if (!matchesEntity) {
          return;
        }
  
        let remainingUnits = Number(item.cantidad || 0);
        const unitCost = Number(item.costo || 0);
        let sequence = 1;
        while (Number.isFinite(remainingUnits) && remainingUnits > 0.0000001 && sequence <= needed) {
          const consumedUnits = remainingUnits >= 1 ? 1 : remainingUnits;
          const totalCost = unitCost * consumedUnits;
          const theoreticalYield = theoreticalYieldPerUnit * consumedUnits;
          layers.push({
            key: `${String(compra.id || 'purchase')}:${itemIndex}:${sequence}`,
            compraId: compra.id,
            documentoCompra: compra.documento || '',
            fechaCompra: compra.fecha || null,
            entidadId: entity.id,
            entidadNombre: entity.nombre || '',
            purchasedUnits: consumedUnits,
            costoTotal: totalCost,
            costoUnitarioTeorico: theoreticalYield > 0 ? totalCost / theoreticalYield : 0,
            rendimientoTeorico: theoreticalYield
          });
          remainingUnits -= consumedUnits;
          sequence += 1;
        }
      });
    });

    sortRecordsByDate(getInventoryMovements()).forEach((movement, movementIndex) => {
      if (String(movement.tipo || '').trim().toLowerCase() !== 'inventario-inicial') {
        return;
      }
      if (String(movement.productoId || '') !== String(rawMaterial.id)) {
        return;
      }

      const linkedId = String(movement[config.purchaseLinkField] || '').trim();
      const matchesEntity = linkedId === String(entity.id) || unassignedToSingleTarget(movement, rawMaterial.id);
      if (!matchesEntity) {
        return;
      }

      let remainingYield = Number(movement.cantidad || 0);
      const unitCost = Number(movement.costoUnitario || 0);
      let sequence = 1;
      while (Number.isFinite(remainingYield) && remainingYield > 0.0000001 && sequence <= needed) {
        const theoreticalYield = remainingYield >= theoreticalYieldPerUnit ? theoreticalYieldPerUnit : remainingYield;
        const purchasedUnits = theoreticalYield / theoreticalYieldPerUnit;
        const totalCost = unitCost * theoreticalYield;
        layers.push({
          key: `${String(movement.id || 'initial')}:${movementIndex}:${sequence}`,
          compraId: null,
          documentoCompra: movement.referencia || 'Inventario inicial',
          fechaCompra: movement.fecha || movement.createdAt || null,
          entidadId: entity.id,
          entidadNombre: entity.nombre || '',
          purchasedUnits,
          costoTotal: totalCost,
          costoUnitarioTeorico: theoreticalYield > 0 ? totalCost / theoreticalYield : 0,
          rendimientoTeorico: theoreticalYield
        });
        remainingYield -= theoreticalYield;
        sequence += 1;
      }
    });
  
    return sortRecordsByDate(layers, 'fechaCompra');
  }
  
  function getAssignedConsumableLayer(kind, control) {
    const config = getConsumableConfig(kind);
    if (!config || !control) {
      return null;
    }
  
    const controlsForEntity = sortRecordsByDate(
      config.controlList.filter(item => String(item[config.entityIdField] || '') === String(control[config.entityIdField] || '')),
      'fechaApertura'
    );
    const controlIndex = controlsForEntity.findIndex(item => String(item.id) === String(control.id));
    if (controlIndex < 0) {
      return null;
    }
  
    const layers = buildConsumablePurchaseUnitLayers(kind, control[config.entityIdField]);
    return layers[controlIndex] || null;
  }
  
  function getNextConsumableLayer(kind, entityId) {
    const entity = getConsumableEntity(kind, entityId);
    const layer = availableLayers(kind, entityId)[0];
    if (!layer || !entity) return null;
    const raw = getProductos().find(p => String(p.id) === String(entity.materiaPrimaId));
    const unitSize = getMateriaPrimaStockIncrement(raw, 1);
    if (!Number.isFinite(unitSize) || unitSize <= 0) return null;
    const partial = layer.remainingQuantity % unitSize;
    const quantity = Math.min(layer.remainingQuantity, partial > 1e-7 ? partial : unitSize);
    const purchase = getCompras().find(p => String(p.id) === String(layer.sourceId));
    return {
      key: layer.layerKey + ":" + layer.remainingQuantity,
      compraId: purchase?.id || null,
      documentoCompra: purchase?.documento || "Inventario inicial",
      fechaCompra: layer.date,
      purchasedUnits: quantity / unitSize,
      costoTotal: layer.unitCost * quantity,
      costoUnitarioTeorico: layer.unitCost,
      rendimientoTeorico: quantity
    };
  }

  function applyConsumableCostSnapshot(control, layer) {
    if (!control || !layer) {
      return control;
    }
  
    control.capaCostoKey = layer.key;
    control.compraId = layer.compraId || null;
    control.documentoCompra = layer.documentoCompra || null;
    control.fechaCompra = layer.fechaCompra || null;
    control.unidadesApertura = Number(layer.purchasedUnits || 0);
    control.rendimientoTeorico = Number(layer.rendimientoTeorico || 0);
    control.costoAperturaTotal = Number(layer.costoTotal || 0);
    control.costoPorcionProvisional = Number(layer.costoUnitarioTeorico || 0);
    control.costoPorcionFinal = control.costoPorcionFinal === null || control.costoPorcionFinal === undefined
      ? null
      : Number(control.costoPorcionFinal || 0);
    control.rendimientoReal = control.rendimientoReal === null || control.rendimientoReal === undefined
      ? null
      : Number(control.rendimientoReal || 0);
    control.mermaReal = control.mermaReal === null || control.mermaReal === undefined
      ? null
      : Number(control.mermaReal || 0);
    control.costoEstado = control.costoPorcionFinal !== null ? 'final' : 'provisional';
    return control;
  }
  
  function ensureConsumableControlSnapshot(kind, control) {
    if (!control) {
      return null;
    }
    if (control.capaCostoKey && control.costoAperturaTotal !== undefined && control.costoAperturaTotal !== null) {
      return control;
    }
    const assignedLayer = getAssignedConsumableLayer(kind, control);
    if (!assignedLayer) {
      return control;
    }
    return applyConsumableCostSnapshot(control, assignedLayer);
  }
  
  function getControlCostValues(control, finalCost = false) {
    const finalUnitCost = Number(control?.costoPorcionFinal);
    const provisionalUnitCost = Number(control?.costoPorcionProvisional);
    const unitCost = finalCost && Number.isFinite(finalUnitCost) && finalUnitCost >= 0
      ? finalUnitCost
      : Number.isFinite(provisionalUnitCost) && provisionalUnitCost >= 0
        ? provisionalUnitCost
        : 0;
    return {
      unitCost,
      totalForQuantity(quantity) {
        return unitCost * Number(quantity || 0);
      }
    };
  }
  
  function applyFinalCostToSalesForControl(kind, control) {
    const config = getConsumableConfig(kind);
    if (!config || !control) {
      return [];
    }
  
    const affectedSales = [];
    const final = getControlCostValues(control, true);
    const provisional = getControlCostValues(control, false);
    for (const sale of getVentas()) {
      if (isCancelled(sale)) continue;
      let touched = false;
      function apply(entry, quantity) {
        if (String(entry[config.controlLinkField] || '') !== String(control.id)) return;
        entry.costoUnitarioFinal = final.unitCost;
        entry.costoTotalFinal = final.totalForQuantity(quantity);
        if (entry.costoUnitarioProvisional == null) {
          entry.costoUnitarioProvisional = provisional.unitCost;
          entry.costoTotalProvisional = provisional.totalForQuantity(quantity);
        }
        entry.costoEstado = 'final';
        touched = true;
      }
      for (const item of sale.items || []) {
        for (const f of item.sabores || []) apply(f, f.porciones);
        for (const i of item.ingredientes || []) apply(i, i.cantidad);
        for (const a of item.adicionales || []) apply(a, a.cantidad);
        for (const c of item.componentes || []) apply(c, c.cantidadTotal ?? c.cantidad * item.cantidad);
      }
      if (touched) affectedSales.push(sale);
    }
    return affectedSales;
  }
  
  function findExistingConsumableCloseMovements(kind, control) {
    const config = getConsumableConfig(kind);
    if (!config || !control) {
      return [];
    }
  
    const closeDate = control.fechaCierre ? new Date(control.fechaCierre) : null;
    const closeTime = closeDate && !Number.isNaN(closeDate.getTime()) ? closeDate.getTime() : null;
    const expectedObservation = `Merma por cierre de ${config.label} ${control[config.entityNameField] || ''}`.trim();
  
    return getInventoryMovements().filter(movement => {
      if (String(movement.tipo || '') !== 'cierre-control' || String(movement.direccion || '') !== 'salida') {
        return false;
      }
      if (String(movement.controlKind || '') === String(kind) && String(movement.controlId || '') === String(control.id)) {
        return true;
      }
      if (String(movement.productoId || '') !== String(control[config.rawMaterialIdField] || '')) {
        return false;
      }
      if (String(movement.observacion || '').trim() !== expectedObservation) {
        return false;
      }
      if (Number(movement.cantidad || 0) !== Number(control.mermaReal || 0)) {
        return false;
      }
      if (closeTime === null) {
        return true;
      }
      const movementTime = movement.fecha ? new Date(movement.fecha).getTime() : null;
      return movementTime === closeTime;
    });
  }
  
  function repairConsumableControls(kind) {
    const config = getConsumableConfig(kind);
    if (!config) {
      return { repairedControls: 0, createdMovements: 0, updatedSales: 0, updatedProducts: 0 };
    }
  
    let repairedControls = 0;
    const affectedSaleIds = new Set();
    // A cost repair must preserve physical waste, its lot allocations and the measured yield.
    for (const control of config.controlList) {
      ensureConsumableControlSnapshot(kind, control);
      if (control.estado !== 'cerrado' || control.cierreDefinitivoDesde) continue;
      const waste = findExistingConsumableCloseMovements(kind, control)
        .reduce((sum, m) => sum + Number(m.cantidad || 0), 0);
      control.mermaReal = waste;
      const measured = Number(control.rendimientoReal);
      const quantity = measured > 0 ? measured
        : Math.max(Number(control.porcionesVendidas || 0), Number(control.rendimientoTeorico || 0) - waste);
      control.rendimientoReal = quantity;
      control.costoPorcionFinal = quantity > 0 ? Number(control.costoAperturaTotal || 0) / quantity : 0;
      control.costoEstado = 'final';
      repairedControls += 1;
      for (const sale of applyFinalCostToSalesForControl(kind, control)) affectedSaleIds.add(sale.id);
    }
    return { repairedControls, removedMovements: 0, removedMovementIds: [],
      updatedSales: affectedSaleIds.size, updatedProducts: 0 };
  }

  return {
    applyConsumableCostSnapshot,
    applyFinalCostToSalesForControl,
    ensureConsumableControlSnapshot,
    getActiveBucketForFlavor,
    getActiveSauceControlForSauce,
    getActiveToppingControlForTopping,
    getControlCostValues,
    getFlavorAvailableStock,
    getNextConsumableLayer,
    getSauceAvailableStock,
    getToppingAvailableStock,
    repairConsumableControls
  };
}

module.exports = {
  createConsumableHelpers
};
