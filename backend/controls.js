const { settle, write } = require("./shared/closures");
const { revisionWrite, refreshSales } = require("./shared/shift");
const { planStockLayers } = require("./shared/stock-layers");

function createControlHandlers({
  app,
  applyConsumableCostSnapshot,
  applyFinalCostToSalesForControl,
  asyncHandler,
  buildInventoryMovement,
  collections,
  commitBatch,
  createDocId,
  ensureConsumableControlSnapshot,
  getActiveBucketForFlavor,
  getActiveSauceControlForSauce,
  getActiveToppingControlForTopping,
  getBaldesControl,
  getCompras,
  getFlavorAvailableStock,
  getInventoryMovements,
  getNextConsumableLayer,
  getProductos,
  getSalsas,
  getSauceAvailableStock,
  getSauceControls,
  getSabores,
  getToppingAvailableStock,
  getToppingControls,
  getToppings,
  getVentas,
  hydrateStore,
  repairConsumableControls,
  getCurrentFundSettings,
  getSchedule,
  scheduleCheck
}) {
  const controlConfigs = {
    bucket: {
      collection: collections.baldesControl,
      controlGetter: getBaldesControl,
      entityGetter: getSabores,
      requestIdField: "saborId",
      controlIdField: "saborId",
      controlNameField: "saborNombre",
      responseKey: "balde",
      listPath: "/baldes-control",
      openPath: "/baldes-control/abrir",
      closePath: "/baldes-control/:id/cerrar",
      activeControl: getActiveBucketForFlavor,
      availableStock: getFlavorAvailableStock,
      selectMessage: "Selecciona un sabor para abrir el balde.",
      notFoundMessage: "Sabor no encontrado.",
      linkedRawMaterialMessage: "La materia prima vinculada al sabor no existe.",
      unavailableMessage: (entity, rawMaterial) => `No puedes abrir el balde de ${entity.nombre} porque no hay compra disponible para ese sabor en ${rawMaterial.nombre}.`,
      noLayerMessage: entity => `No hay una unidad de compra disponible para abrir un nuevo balde de ${entity.nombre}.`,
      duplicateMessage: "Ya hay un balde abierto para este sabor.",
      openMessage: "Balde abierto correctamente.",
      alreadyClosedMessage: "El balde ya está cerrado.",
      closeNotFoundMessage: "Balde no encontrado.",
      closeMessage: "Balde cerrado correctamente y costo final aplicado a las ventas asociadas."
    },
    topping: {
      collection: collections.toppingControls,
      controlGetter: getToppingControls,
      entityGetter: getToppings,
      requestIdField: "toppingId",
      controlIdField: "toppingId",
      controlNameField: "toppingNombre",
      responseKey: "control",
      listPath: "/toppings-control",
      openPath: "/toppings-control/abrir",
      closePath: "/toppings-control/:id/cerrar",
      activeControl: getActiveToppingControlForTopping,
      availableStock: getToppingAvailableStock,
      selectMessage: "Selecciona un topping para abrir el control.",
      notFoundMessage: "Topping no encontrado.",
      linkedRawMaterialMessage: "La materia prima vinculada al topping no existe.",
      unavailableMessage: (entity, rawMaterial) => `No puedes abrir ${entity.nombre} porque no hay compra disponible para ese topping en ${rawMaterial.nombre}.`,
      noLayerMessage: entity => `No hay una unidad de compra disponible para abrir ${entity.nombre}.`,
      duplicateMessage: "Ya hay un control abierto para este topping.",
      openMessage: "Control de topping abierto correctamente.",
      alreadyClosedMessage: "El control de topping ya está cerrado.",
      closeNotFoundMessage: "Control de topping no encontrado.",
      closeMessage: "Control de topping cerrado correctamente y costo final aplicado a las ventas asociadas."
    },
    sauce: {
      collection: collections.sauceControls,
      controlGetter: getSauceControls,
      entityGetter: getSalsas,
      requestIdField: "sauceId",
      controlIdField: "sauceId",
      controlNameField: "sauceNombre",
      responseKey: "control",
      listPath: "/salsas-control",
      openPath: "/salsas-control/abrir",
      closePath: "/salsas-control/:id/cerrar",
      activeControl: getActiveSauceControlForSauce,
      availableStock: getSauceAvailableStock,
      selectMessage: "Selecciona una salsa/aderezo para abrir el control.",
      notFoundMessage: "Salsa/aderezo no encontrado.",
      linkedRawMaterialMessage: "La materia prima vinculada a la salsa/aderezo no existe.",
      unavailableMessage: (entity, rawMaterial) => `No puedes abrir ${entity.nombre} porque no hay compra disponible para esa salsa/aderezo en ${rawMaterial.nombre}.`,
      noLayerMessage: entity => `No hay una unidad de compra disponible para abrir ${entity.nombre}.`,
      duplicateMessage: "Ya hay un control abierto para esta salsa/aderezo.",
      openMessage: "Control de salsa/aderezo abierto correctamente.",
      alreadyClosedMessage: "El control de salsa/aderezo ya está cerrado.",
      closeNotFoundMessage: "Control de salsa/aderezo no encontrado.",
      closeMessage: "Control de salsa/aderezo cerrado correctamente y costo final aplicado a las ventas asociadas."
    }
  };

  function createControlRecord(kind, config, entity, fechaApertura, observacion) {
    return {
      id: createDocId(config.collection),
      [config.controlIdField]: entity.id,
      [config.controlNameField]: entity.nombre,
      materiaPrimaId: entity.materiaPrimaId,
      materiaPrimaNombre: entity.materiaPrimaNombre,
      fechaApertura: fechaApertura.toISOString(),
      registradoEn: new Date().toISOString(),
      fechaCierre: null,
      estado: "abierto",
      porcionesVendidas: 0,
      ventasAsociadas: 0,
      observacionApertura: observacion || null,
      observacionCierre: null,
      rendimientoReal: null,
      mermaReal: null,
      costoPorcionFinal: null,
      costoEstado: "provisional"
    };
  }

  function reserveRemainder(kind, config, control) {
    if (getInventoryMovements().some(m => m.tipo === "cierre-control" && m.controlKind === kind && m.controlId === control.id)) {
      return { error: config.alreadyClosedMessage };
    }
    const reserved = Math.max(Number(control.rendimientoTeorico) - Number(control.porcionesVendidas), 0);
    if (!Number.isFinite(reserved)) return { error: "Revisá el rendimiento del envase." };

    const producto = getProductos().find(item => String(item.id) === String(control.materiaPrimaId || ""));
    if (!producto) {
      return {
        movement: null,
        affectedProduct: null,
        error: "La materia prima vinculada al control no existe."
      };
    }

    const previousStock = Number(producto.stock || 0);
    const nextStock = previousStock - reserved;
    if (nextStock < -0.0000001) {
      return {
        movement: null,
        affectedProduct: null,
        error: `No hay stock suficiente para cerrar el envase.`
      };
    }

    const layers = planStockLayers({ products: getProductos(), movements: getInventoryMovements(),
      targets: [...getSabores(), ...getToppings(), ...getSalsas()],
        sales: getVentas(), purchases: getCompras(), collection: collections.inventoryMovements });
    const field = kind === "bucket" ? "flavorId" : config.controlIdField;
    const usage = reserved <= 1e-7 ? { consumedLayers: [] } : layers.take(producto.id, reserved, { field, id: control[config.controlIdField] });
    if (!usage) return { error: "El cierre supera el saldo disponible de este control." };
    producto.stock = Math.max(nextStock, 0);
    const movement = buildInventoryMovement({
      producto,
      tipo: "cierre-control",
      direccion: "salida",
      cantidad: reserved,
      fecha: control.fechaCierre || new Date().toISOString(),
      observacion: "Reserva de cierre",
      referencia: "Cierre de control",
      saldoAnterior: previousStock,
      saldoNuevo: producto.stock,
      extraFields: {
        consumedLayers: usage.consumedLayers,
        controlKind: kind,
        controlId: control.id
      }
    });
    getInventoryMovements().push(movement);

    return { movement, affectedProduct: producto, operations: layers.operations() };
  }

  function registerListRoute(kind, config) {
    app.get(config.listPath, asyncHandler(async (req, res) => {
      await hydrateStore([config.collection], { forceRefresh: true });
      res.json(config.controlGetter().map(control => ensureConsumableControlSnapshot(kind, control)));
    }));
  }

  function registerOpenRoute(kind, config) {
    app.post(config.openPath, asyncHandler(async (req, res) => {
      await refreshSales(hydrateStore, collections);
      await hydrateStore([collections.productos, collections.compras, collections.inventoryMovements,
        collections.sabores, collections.toppings, collections.salsas, collections.closureSchedule,
        collections.baldesControl, collections.toppingControls, collections.sauceControls], { forceRefresh: true });
      const entityId = req.body?.[config.requestIdField] !== undefined && req.body?.[config.requestIdField] !== null
        ? String(req.body[config.requestIdField])
        : "";
      const observacion = String(req.body?.observacion || "").trim();
      const fechaApertura = req.body?.fechaApertura ? new Date(req.body.fechaApertura) : new Date();

      if (!entityId) {
        return res.status(400).json({ error: config.selectMessage });
      }
      if (Number.isNaN(fechaApertura.getTime()) || fechaApertura.getTime() > Date.now() + 60000) {
        return res.status(400).json({ error: "La fecha de apertura no es válida." });
      }

      const entity = config.entityGetter().find(item => String(item.id) === entityId);
      if (!entity) {
        return res.status(404).json({ error: config.notFoundMessage });
      }
      if (config.activeControl(entityId)) {
        return res.status(400).json({ error: config.duplicateMessage });
      }

      const materiaPrima = getProductos().find(producto => String(producto.id) === String(entity.materiaPrimaId));
      if (!materiaPrima) {
        return res.status(400).json({ error: config.linkedRawMaterialMessage });
      }

      const availableStock = config.availableStock(entity.id);
      if (!Number.isFinite(availableStock) || availableStock <= 0) {
        return res.status(400).json({ error: config.unavailableMessage(entity, materiaPrima) });
      }

      const assignedLayer = getNextConsumableLayer(kind, entity.id);
      if (!assignedLayer) {
        return res.status(400).json({ error: config.noLayerMessage(entity) });
      }

      const control = createControlRecord(kind, config, entity, fechaApertura, observacion);
      applyConsumableCostSnapshot(control, assignedLayer);

      config.controlGetter().push(control);
      await commitBatch([revisionWrite(), { type: "create", collection: config.collection, id: control.id, data: control }]);
      res.status(201).json({ message: config.openMessage, [config.responseKey]: control });
    }));
  }

  function registerCloseRoute(kind, config) {
    app.post(config.closePath, asyncHandler(async (req, res) => {
      await refreshSales(hydrateStore, collections);
      await hydrateStore([collections.productos, collections.compras, collections.inventoryMovements,
        collections.sabores, collections.toppings, collections.salsas, collections.closureSchedule,
        collections.baldesControl, collections.toppingControls, collections.sauceControls], { forceRefresh: true });
      const { id } = req.params;
      const current = config.controlGetter().find(item => String(item.id) === String(id));
      const control = current && { ...current };
      if (!control) {
        return res.status(404).json({ error: config.closeNotFoundMessage });
      }
      if (control.estado !== "abierto") {
        return res.status(400).json({ error: config.alreadyClosedMessage });
      }

      const observacion = String(req.body?.observacion || "").trim();
      const fechaCierre = req.authUser.role === "admin" && req.body?.fechaCierre ? new Date(req.body.fechaCierre) : new Date();

      if (Number.isNaN(fechaCierre.getTime())) {
        return res.status(400).json({ error: "La fecha de cierre no es válida." });
      }

      ensureConsumableControlSnapshot(kind, control);
      if (fechaCierre < new Date(control.fechaApertura) || fechaCierre.getTime() > Date.now() + 60000) {
        return res.status(400).json({ error: "Revisá la fecha de cierre y de apertura." });
      }
      const hours = getCurrentFundSettings().closureHours ?? 48;
      control.fechaCierre = fechaCierre.toISOString();
      control.cierreDefinitivoDesde = new Date(fechaCierre.getTime() + hours * 3600000).toISOString();
      control.cerradoPor = req.authUser.id;
      control.observacionCierre = observacion || null;
      const inventoryResult = reserveRemainder(kind, config, control);
      if (inventoryResult.error) {
        return res.status(400).json({ error: inventoryResult.error });
      }

      const costs = settle(kind, control, getInventoryMovements(), collections, applyFinalCostToSalesForControl);
      const task = { id: kind + "-" + control.id, kind, controlId: control.id, due: Date.parse(control.cierreDefinitivoDesde) };
      if (control.estado === "pendiente") costs.push(write(collections.closureSchedule, task));
      await commitBatch([
        revisionWrite(), write(config.collection, control),
        ...(inventoryResult.affectedProduct ? [
          { type: "set", collection: collections.productos, id: inventoryResult.affectedProduct.id, data: inventoryResult.affectedProduct }
        ] : []),
        ...(inventoryResult.operations || []),
        ...costs
      ]);
      if (control.estado === "pendiente") scheduleCheck(Math.min(task.due, ...getSchedule().map(t => t.due)));
      const message = control.estado === "revision" ? "Cierre sin ventas. Revisá la jornada."
        : control.estado === "pendiente" ? "Envase cerrado. El costo se actualizará automáticamente." : config.closeMessage;
      res.json({ message, [config.responseKey]: control });
    }));
  }

  function registerRepairRoute() {
    app.post("/controles/reparar-historico", asyncHandler(async (req, res) => {
      await refreshSales(hydrateStore, collections);
      await hydrateStore([collections.productos, collections.compras, collections.inventoryMovements,
        collections.sabores, collections.toppings, collections.salsas, collections.closureSchedule,
        collections.baldesControl, collections.toppingControls, collections.sauceControls], { forceRefresh: true });

      const bucketSummary = repairConsumableControls("bucket");
      const toppingSummary = repairConsumableControls("topping");
      const sauceSummary = repairConsumableControls("sauce");

      await commitBatch([
        ...getBaldesControl().map(bucket => ({ type: "set", collection: collections.baldesControl, id: bucket.id, data: bucket })),
        ...getToppingControls().map(control => ({ type: "set", collection: collections.toppingControls, id: control.id, data: control })),
        ...getSauceControls().map(control => ({ type: "set", collection: collections.sauceControls, id: control.id, data: control })),
        ...getVentas().map(venta => ({ type: "set", collection: collections.ventas, id: venta.id, data: venta }))
      ]);

      const summary = {
        baldes: bucketSummary,
        toppings: toppingSummary,
        salsas: sauceSummary,
        totals: {
          controles: bucketSummary.repairedControls + toppingSummary.repairedControls + sauceSummary.repairedControls,
          movimientosEliminados: bucketSummary.removedMovements + toppingSummary.removedMovements + sauceSummary.removedMovements,
          ventasActualizadas: bucketSummary.updatedSales + toppingSummary.updatedSales + sauceSummary.updatedSales,
          productosActualizados: bucketSummary.updatedProducts + toppingSummary.updatedProducts + sauceSummary.updatedProducts
        }
      };

      res.json({
        message: "Reparación histórica completada correctamente.",
        summary
      });
    }));
  }

  function registerControlRoutes() {
    Object.entries(controlConfigs).forEach(([kind, config]) => {
      registerListRoute(kind, config);
      registerOpenRoute(kind, config);
      registerCloseRoute(kind, config);
    });
    registerRepairRoute();
  }

  // Materialize expired closures on access, including days without a daily sheet.
  async function settleDue() {
    await hydrateStore([collections.closureSchedule], { forceRefresh: true });
    const now = Date.now();
    const tasks = getSchedule();
    const pending = tasks.filter(t => t.due <= now);
    if (pending.length) {
      await refreshSales(hydrateStore, collections);
      await hydrateStore([...pending.map(t => controlConfigs[t.kind].collection), collections.inventoryMovements], { forceRefresh: true });
      const ops = [revisionWrite()];
      for (const task of pending) {
        const config = controlConfigs[task.kind];
        const control = config.controlGetter().find(c => c.id === task.controlId);
        if (control?.estado === "pendiente") {
          ops.push(...settle(task.kind, control, getInventoryMovements(), collections, applyFinalCostToSalesForControl, now));
          ops.push(write(config.collection, control));
        }
        ops.push({ type: "delete", collection: collections.closureSchedule, id: task.id });
      }
      await commitBatch(ops);
    }
    scheduleCheck(Math.min(...tasks.filter(t => t.due > now).map(t => t.due)));
  }

  return { registerControlRoutes, settleDue };
}

module.exports = { createControlHandlers };
