const { planStockLayers } = require("./shared/stock-layers");

function createProductionHandlers({
  app,
  asyncHandler,
  buildInventoryMovement,
  collections,
  commitBatch,
  createDocId,
  getCompras,
  getVentas,
  getInventoryMovements,
  getProductos,
  getProductions,
  hydrateStore,
  setProductions
}) {
  function buildStockOverridesForEdit(production) {
    const overrides = new Map();
    if (!production) {
      return overrides;
    }

    (Array.isArray(production.ingredients) ? production.ingredients : []).forEach(ingredient => {
      const ingredientProduct = findProductByIdOrName(getProductos(), { id: ingredient?.productId, nombre: ingredient?.productName });
      if (!ingredientProduct) {
        return;
      }
      const currentStock = overrides.has(String(ingredientProduct.id))
        ? Number(overrides.get(String(ingredientProduct.id)) || 0)
        : Number(ingredientProduct.stock || 0);
      overrides.set(String(ingredientProduct.id), currentStock + Number(ingredient?.quantity || 0));
    });

    const target = getProductos().find(p => String(p.id) === String(production.targetProductId));
    if (target) overrides.set(String(target.id), Number(target.stock) - Number(production.producedQuantity));
    return overrides;
  }

  function getProductInventoryMode(producto) {
    const rawMode = String(producto?.modoControl || producto?.inventoryMode || '').trim().toLowerCase();
    if (rawMode) {
      if (rawMode === 'directo') return 'directo';
      if (['preparacion-interna', 'preparacion', 'preparacion interna'].includes(rawMode)) return 'preparacion-interna';
      if (rawMode === 'receta') return 'receta';
      if (rawMode === 'helado-sabores') return 'helado-sabores';
      if (rawMode === 'mixto') return 'mixto';
      if (rawMode === 'personalizado') return 'personalizado';
      if (rawMode === 'materia-prima') return 'materia-prima';
    }

    const tipo = String(producto?.tipo || producto?.type || '').trim().toLowerCase();
    if (tipo === 'materia prima') return 'materia-prima';
    return 'directo';
  }

  function isValidProductionTarget(producto) {
    if (!producto) {
      return false;
    }
    const productType = String(producto?.tipo || producto?.type || '').trim().toLowerCase();
    if (productType === 'materia prima') {
      return false;
    }
    return ['directo', 'preparacion-interna'].includes(getProductInventoryMode(producto));
  }

  function findProductByIdOrName(productos, { id, nombre }) {
    if (id !== undefined && id !== null && String(id).trim()) {
      const byId = productos.find(producto => String(producto.id) === String(id).trim());
      if (byId) {
        return byId;
      }
    }

    const normalizedName = String(nombre || "").trim().toLowerCase();
    if (!normalizedName) {
      return null;
    }

    return productos.find(producto => String(producto.nombre || "").trim().toLowerCase() === normalizedName) || null;
  }

  function buildNextProductionDocumentNumber(productions, prefix = "PRD") {
    const normalizedPrefix = String(prefix || "PRD").trim().toUpperCase();
    const maxSequence = productions.reduce((maxValue, production) => {
      const document = String(production?.documento || "").trim().toUpperCase();
      const matches = document.match(new RegExp(`^${normalizedPrefix}-(\\d+)$`));
      if (!matches) {
        return maxValue;
      }
      const parsed = Number(matches[1]);
      if (!Number.isInteger(parsed)) {
        return maxValue;
      }
      return Math.max(maxValue, parsed);
    }, 0);

    return `${normalizedPrefix}-${String(maxSequence + 1).padStart(6, "0")}`;
  }

  function parseProductionPayload(body, productos, options = {}) {
    const { stockOverrides = null } = options;
    const targetProductId = body?.targetProductId !== undefined && body?.targetProductId !== null
      ? String(body.targetProductId).trim()
      : "";
    const targetProductName = String(body?.targetProductName || "").trim();
    const producedQuantity = Number(body?.producedQuantity);
    const wasteQuantity = body?.wasteQuantity === undefined || body?.wasteQuantity === null || body?.wasteQuantity === ""
      ? 0
      : Number(body.wasteQuantity);
    const note = String(body?.note || "").trim();
    const document = String(body?.document || "").trim();
    const productionDate = body?.date ? new Date(body.date) : new Date();

    if (!targetProductId && !targetProductName) {
      return { error: "Selecciona el producto final de la producción." };
    }

    if (!Number.isFinite(producedQuantity) || producedQuantity <= 0) {
      return { error: "La cantidad producida debe ser mayor a cero." };
    }

    if (!Number.isFinite(wasteQuantity) || wasteQuantity < 0) {
      return { error: "La merma no es válida." };
    }

    if (Number.isNaN(productionDate.getTime())) {
      return { error: "La fecha de producción no es válida." };
    }

    const targetProduct = findProductByIdOrName(productos, {
      id: targetProductId,
      nombre: targetProductName
    });

    if (!targetProduct) {
      return { error: "Producto final no encontrado." };
    }

    if (!isValidProductionTarget(targetProduct)) {
      return { error: "El producto final debe ser directo o preparacion interna (no materia prima ni receta/sabores)." };
    }

    const rawIngredients = Array.isArray(body?.ingredients) ? body.ingredients : [];
    if (!rawIngredients.length) {
      return { error: "Debes agregar al menos una materia prima consumida." };
    }

    const normalizedIngredients = [];
    for (const item of rawIngredients) {
      const ingredientProduct = findProductByIdOrName(productos, {
        id: item?.productId,
        nombre: item?.productName
      });
      const quantity = Number(item?.quantity);

      if (!ingredientProduct || !Number.isFinite(quantity) || quantity <= 0) {
        return { error: "Cada ingrediente debe tener producto válido y cantidad mayor a cero." };
      }

      if (String(ingredientProduct.id) === String(targetProduct.id)) {
        return { error: "El producto final no puede usarse como ingrediente de la misma produccion." };
      }

      const effectiveStock = stockOverrides && stockOverrides.has(String(ingredientProduct.id))
        ? Number(stockOverrides.get(String(ingredientProduct.id)) || 0)
        : Number(ingredientProduct.stock || 0);

      if (effectiveStock < quantity) {
        return { error: `Stock insuficiente para ${ingredientProduct.nombre}. Disponible: ${effectiveStock}, requerido: ${quantity}.` };
      }

      normalizedIngredients.push({ productId: ingredientProduct.id, productName: ingredientProduct.nombre, quantity });
    }

    const aggregatedConsumption = normalizedIngredients.reduce((accumulator, ingredient) => {
      const key = String(ingredient.productId);
      accumulator.set(key, (accumulator.get(key) || 0) + Number(ingredient.quantity || 0));
      return accumulator;
    }, new Map());
    const invalidAggregatedConsumption = Array.from(aggregatedConsumption.entries()).find(([productId, totalQuantity]) => {
      const ingredientProduct = findProductByIdOrName(productos, { id: productId });
      const effectiveStock = stockOverrides && stockOverrides.has(String(productId))
        ? Number(stockOverrides.get(String(productId)) || 0)
        : Number(ingredientProduct?.stock || 0);
      return !ingredientProduct || effectiveStock - Number(totalQuantity || 0) < -0.0001;
    });
    if (invalidAggregatedConsumption) {
      const [productId, totalQuantity] = invalidAggregatedConsumption;
      const ingredientProduct = findProductByIdOrName(productos, { id: productId });
      const effectiveStock = stockOverrides && stockOverrides.has(String(productId))
        ? Number(stockOverrides.get(String(productId)) || 0)
        : Number(ingredientProduct?.stock || 0);
      return { error: `Stock insuficiente para ${ingredientProduct?.nombre || "ingrediente"}. Disponible: ${effectiveStock}, requerido: ${Number(totalQuantity || 0)}.` };
    }

    const groupedIngredients = normalizedIngredients.reduce((accumulator, ingredient) => {
      const key = String(ingredient.productId);
      const existingIngredient = accumulator.get(key);
      if (!existingIngredient) {
        accumulator.set(key, { ...ingredient });
        return accumulator;
      }

      existingIngredient.quantity += ingredient.quantity;
      return accumulator;
    }, new Map());

    const ingredients = Array.from(groupedIngredients.values());
    const layers = planStockLayers({
      products: productos, movements: getInventoryMovements(), sales: getVentas(), purchases: getCompras(),
      collection: collections.inventoryMovements, exclude: options.previous?.id
    });
    for (const previous of options.previous?.ingredients || []) layers.restore(previous.consumedLayers);
    for (const ingredient of ingredients) {
      const result = layers.take(ingredient.productId, ingredient.quantity);
      if (!result) return { error: "No se puede determinar el costo disponible de " + ingredient.productName + ". Revisa sus entradas." };
      ingredient.unitCost = result.unitCost;
      ingredient.totalCost = result.totalCost;
      ingredient.consumedLayers = result.consumedLayers;
    }
    const totalCost = ingredients.reduce((sum, ingredient) => sum + Number(ingredient.totalCost || 0), 0);
    const unitCost = totalCost / producedQuantity;
    const targetBalance = stockOverrides?.get(String(targetProduct.id)) ?? Number(targetProduct.stock || 0);
    if (!Number.isFinite(totalCost) || !Number.isFinite(unitCost) || !Number.isFinite(targetBalance + producedQuantity)
      || ingredients.some(i => !Number.isFinite(i.unitCost) || !Number.isFinite(i.totalCost))) {
      return { error: "Costo o saldo de produccion fuera de rango." };
    }

    return {
      layers,
      payload: {
        targetProduct,
        producedQuantity,
        wasteQuantity,
        note,
        document,
        productionDate: productionDate.toISOString(),
        ingredients,
        totalCost,
        unitCost
      }
    };
  }

  function revertProductionStock({ production, productosMap }) {
    if (!production) {
      return;
    }

    const targetProduct = productosMap.get(String(production.targetProductId || ""));
    if (targetProduct) {
      targetProduct.stock = Number(targetProduct.stock || 0) - Number(production.producedQuantity || 0);
    }

    (Array.isArray(production.ingredients) ? production.ingredients : []).forEach(ingredient => {
      const ingredientProduct = productosMap.get(String(ingredient.productId || ""));
      if (!ingredientProduct) {
        return;
      }
      ingredientProduct.stock = Number(ingredientProduct.stock || 0) + Number(ingredient.quantity || 0);
    });
  }

  function applyProductionStock({ productionPayload, productosMap }) {
    const { targetProduct, producedQuantity, ingredients } = productionPayload;

    ingredients.forEach(ingredient => {
      const ingredientProduct = productosMap.get(String(ingredient.productId));
      if (!ingredientProduct) {
        return;
      }
      ingredientProduct.stock = Number(ingredientProduct.stock || 0) - Number(ingredient.quantity || 0);
    });

    const finalProduct = productosMap.get(String(targetProduct.id));
    if (finalProduct) {
      finalProduct.stock = Number(finalProduct.stock || 0) + Number(producedQuantity || 0);
    }
  }

  function canRevertProductionStock({ production, productosMap }) {
    const targetProduct = productosMap.get(String(production?.targetProductId || ""));
    if (!targetProduct || production.ingredients.some(i => !productosMap.has(String(i.productId)))) {
      return { ok: false, error: "Faltan productos del historial de produccion." };
    }
    const currentStock = Number(targetProduct.stock || 0);
    const producedQuantity = Number(production.producedQuantity || 0);
    const history = planStockLayers({ products: getProductos(), sales: getVentas(), purchases: getCompras(),
      movements: getInventoryMovements(), collection: collections.inventoryMovements });
    const output = history.balances(targetProduct.id).find(layer => layer.layerKey === String(production.outputMovementId));
    if (!output || currentStock < producedQuantity || output.remainingQuantity < producedQuantity - 1e-7) {
      return {
        ok: false,
        error: `No se puede modificar o eliminar esta produccion porque ya se consumio parte de ${targetProduct.nombre}. Stock actual: ${currentStock}, requerido para revertir: ${producedQuantity}.`
      };
    }
    return { ok: true };
  }

  function registerProductionRoutes() {
    app.get("/produccion", asyncHandler(async (req, res) => {
      await hydrateStore([collections.productions], { forceRefresh: true });
      const productions = getProductions()
        .slice()
        .sort((left, right) => new Date(right.fecha || right.createdAt || 0) - new Date(left.fecha || left.createdAt || 0));
      res.json(productions);
    }));

    app.post("/produccion", asyncHandler(async (req, res) => {
      await hydrateStore();
      const productos = getProductos();
      const productions = getProductions();
      const parseResult = parseProductionPayload(req.body, productos);
      if (parseResult.error) {
        return res.status(400).json({ error: parseResult.error });
      }

      const productionPayload = parseResult.payload;
      const productsMap = new Map(productos.map(producto => [String(producto.id), producto]));
      const movementDate = productionPayload.productionDate;
      const productionId = createDocId(collections.productions);
      const productionDocument = productionPayload.document || buildNextProductionDocumentNumber(productions);
      const inventoryMovements = getInventoryMovements();
      const movementOperations = [];

      const ingredientEntries = productionPayload.ingredients.map(ingredient => {
        const ingredientProduct = productsMap.get(String(ingredient.productId));
        const previousStock = Number(ingredientProduct?.stock || 0);
        const nextStock = previousStock - Number(ingredient.quantity || 0);
        const movement = buildInventoryMovement({
          producto: ingredientProduct,
          tipo: "produccion-salida",
          direccion: "salida",
          cantidad: Number(ingredient.quantity || 0),
          fecha: movementDate,
          observacion: `Consumo por producción ${productionDocument}`,
          referencia: productionDocument,
          saldoAnterior: previousStock,
          saldoNuevo: nextStock,
          costoUnitario: ingredient.unitCost,
          costoTotal: ingredient.totalCost,
          extraFields: {
            productionId,
            productionDocument,
            movementGroup: "produccion",
            stage: "consumo"
          }
        });
        movementOperations.push({ type: "set", collection: collections.inventoryMovements, id: movement.id, data: movement });
        inventoryMovements.push(movement);

        return {
          ...ingredient,
          movementId: movement.id
        };
      });

      const finalProduct = productsMap.get(String(productionPayload.targetProduct.id));
      const finalPreviousStock = Number(finalProduct?.stock || 0);
      const finalNextStock = finalPreviousStock + Number(productionPayload.producedQuantity || 0);
      const outputMovement = buildInventoryMovement({
        producto: finalProduct,
        tipo: "produccion-entrada",
        direccion: "entrada",
        cantidad: Number(productionPayload.producedQuantity || 0),
        fecha: movementDate,
        observacion: `Entrada por producción ${productionDocument}`,
        referencia: productionDocument,
        saldoAnterior: finalPreviousStock,
        saldoNuevo: finalNextStock,
        costoUnitario: productionPayload.unitCost,
        costoTotal: productionPayload.totalCost,
        extraFields: {
          productionId,
          productionDocument,
          movementGroup: "produccion",
          stage: "resultado"
        }
      });
      movementOperations.push({ type: "set", collection: collections.inventoryMovements, id: outputMovement.id, data: outputMovement });
      inventoryMovements.push(outputMovement);

      applyProductionStock({ productionPayload, productosMap: productsMap });

      const productionRecord = {
        id: productionId,
        documento: productionDocument,
        fecha: movementDate,
        targetProductId: productionPayload.targetProduct.id,
        targetProductName: productionPayload.targetProduct.nombre,
        producedQuantity: Number(productionPayload.producedQuantity || 0),
        wasteQuantity: Number(productionPayload.wasteQuantity || 0),
        note: productionPayload.note || null,
        ingredients: ingredientEntries,
        totalCost: Number(productionPayload.totalCost || 0),
        unitCost: Number(productionPayload.unitCost || 0),
        outputMovementId: outputMovement.id,
        ingredientMovementIds: ingredientEntries.map(ingredient => ingredient.movementId),
        createdBy: req.authUser?.id || null,
        updatedBy: req.authUser?.id || null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      productions.push(productionRecord);

      await commitBatch([
        ...Array.from(productsMap.values()).map(producto => ({ type: "set", collection: collections.productos, id: producto.id, data: producto })),
        ...parseResult.layers.operations(),
        ...movementOperations,
        { type: "set", collection: collections.productions, id: productionRecord.id, data: productionRecord }
      ]);

      res.status(201).json({ message: "Producción registrada.", production: productionRecord });
    }));

    app.patch("/produccion/:id", asyncHandler(async (req, res) => {
      await hydrateStore();
      const productions = getProductions();
      const production = productions.find(item => String(item.id) === String(req.params.id || ""));
      if (!production) {
        return res.status(404).json({ error: "Producción no encontrada." });
      }

      const productos = getProductos();
      const stockOverrides = buildStockOverridesForEdit(production);
      const parseResult = parseProductionPayload(req.body, productos, { stockOverrides, previous: production });
      if (parseResult.error) {
        return res.status(400).json({ error: parseResult.error });
      }

      const nextPayload = parseResult.payload;
      const productsMap = new Map(productos.map(producto => [String(producto.id), producto]));
      const revertCheck = canRevertProductionStock({ production, productosMap: productsMap });
      if (!revertCheck.ok) {
        return res.status(400).json({ error: revertCheck.error });
      }
      const inventoryMovements = getInventoryMovements();
      const previousMovementIds = new Set([
        ...(Array.isArray(production.ingredientMovementIds) ? production.ingredientMovementIds : []),
        production.outputMovementId
      ].filter(Boolean).map(value => String(value)));

      revertProductionStock({ production, productosMap: productsMap });
      applyProductionStock({ productionPayload: nextPayload, productosMap: productsMap });

      const movementDate = nextPayload.productionDate;
      const movementOperations = [];
      const nextIngredientEntries = nextPayload.ingredients.map(ingredient => {
        const ingredientProduct = productsMap.get(String(ingredient.productId));
        const previousStock = Number(ingredientProduct?.stock || 0) + Number(ingredient.quantity || 0);
        const nextStock = Number(ingredientProduct?.stock || 0);
        const movement = buildInventoryMovement({
          producto: ingredientProduct,
          tipo: "produccion-salida",
          direccion: "salida",
          cantidad: Number(ingredient.quantity || 0),
          fecha: movementDate,
          observacion: `Consumo por producción ${production.documento}`,
          referencia: production.documento,
          saldoAnterior: previousStock,
          saldoNuevo: nextStock,
          costoUnitario: ingredient.unitCost,
          costoTotal: ingredient.totalCost,
          extraFields: {
            productionId: production.id,
            productionDocument: production.documento,
            movementGroup: "produccion",
            stage: "consumo"
          }
        });

        movementOperations.push({ type: "set", collection: collections.inventoryMovements, id: movement.id, data: movement });
        inventoryMovements.push(movement);

        return {
          ...ingredient,
          movementId: movement.id
        };
      });

      const outputProduct = productsMap.get(String(nextPayload.targetProduct.id));
      const outputPreviousStock = Number(outputProduct?.stock || 0) - Number(nextPayload.producedQuantity || 0);
      const outputNextStock = Number(outputProduct?.stock || 0);
      const outputMovement = buildInventoryMovement({
        producto: outputProduct,
        tipo: "produccion-entrada",
        direccion: "entrada",
        cantidad: Number(nextPayload.producedQuantity || 0),
        fecha: movementDate,
        observacion: `Entrada por producción ${production.documento}`,
        referencia: production.documento,
        saldoAnterior: outputPreviousStock,
        saldoNuevo: outputNextStock,
        costoUnitario: nextPayload.unitCost,
        costoTotal: nextPayload.totalCost,
        extraFields: {
          productionId: production.id,
          productionDocument: production.documento,
          movementGroup: "produccion",
          stage: "resultado"
        }
      });
      movementOperations.push({ type: "set", collection: collections.inventoryMovements, id: outputMovement.id, data: outputMovement });
      inventoryMovements.push(outputMovement);

      const prunedMovements = inventoryMovements.filter(movement => !previousMovementIds.has(String(movement.id || "")));
      inventoryMovements.length = 0;
      inventoryMovements.push(...prunedMovements);

      previousMovementIds.forEach(movementId => {
        movementOperations.push({ type: "delete", collection: collections.inventoryMovements, id: movementId });
      });

      production.fecha = movementDate;
      production.targetProductId = nextPayload.targetProduct.id;
      production.targetProductName = nextPayload.targetProduct.nombre;
      production.producedQuantity = Number(nextPayload.producedQuantity || 0);
      production.wasteQuantity = Number(nextPayload.wasteQuantity || 0);
      production.note = nextPayload.note || null;
      production.ingredients = nextIngredientEntries;
      production.totalCost = Number(nextPayload.totalCost || 0);
      production.unitCost = Number(nextPayload.unitCost || 0);
      production.outputMovementId = outputMovement.id;
      production.ingredientMovementIds = nextIngredientEntries.map(ingredient => ingredient.movementId);
      production.updatedBy = req.authUser?.id || null;
      production.updatedAt = new Date().toISOString();

      await commitBatch([
        ...Array.from(productsMap.values()).map(producto => ({ type: "set", collection: collections.productos, id: producto.id, data: producto })),
        ...parseResult.layers.operations(),
        ...movementOperations,
        { type: "set", collection: collections.productions, id: production.id, data: production }
      ]);

      res.json({ message: "Producción actualizada.", production });
    }));

    app.delete("/produccion/:id", asyncHandler(async (req, res) => {
      await hydrateStore();
      const productions = getProductions();
      const productionIndex = productions.findIndex(item => String(item.id) === String(req.params.id || ""));
      if (productionIndex < 0) {
        return res.status(404).json({ error: "Producción no encontrada." });
      }

      const production = productions[productionIndex];
      const productos = getProductos();
      const productsMap = new Map(productos.map(producto => [String(producto.id), producto]));
      const revertCheck = canRevertProductionStock({ production, productosMap: productsMap });
      if (!revertCheck.ok) {
        return res.status(400).json({ error: revertCheck.error });
      }
      const inventoryMovements = getInventoryMovements();
      const movementIdsToDelete = new Set([
        ...(Array.isArray(production.ingredientMovementIds) ? production.ingredientMovementIds : []),
        production.outputMovementId
      ].filter(Boolean).map(value => String(value)));

      const layers = planStockLayers({ products: productos, movements: inventoryMovements,
        sales: getVentas(), purchases: getCompras(), collection: collections.inventoryMovements, exclude: production.id });
      for (const ingredient of production.ingredients) layers.restore(ingredient.consumedLayers);
      revertProductionStock({ production, productosMap: productsMap });

      const keptMovements = inventoryMovements.filter(movement => !movementIdsToDelete.has(String(movement.id || "")));
      inventoryMovements.length = 0;
      inventoryMovements.push(...keptMovements);

      const nextProductions = productions.filter(item => String(item.id) !== String(production.id));
      setProductions(nextProductions);

      await commitBatch([
        ...Array.from(productsMap.values()).map(producto => ({ type: "set", collection: collections.productos, id: producto.id, data: producto })),
        ...layers.operations(),
        ...Array.from(movementIdsToDelete).map(movementId => ({ type: "delete", collection: collections.inventoryMovements, id: movementId })),
        { type: "delete", collection: collections.productions, id: production.id }
      ]);

      res.json({ message: "Producción eliminada.", productionId: production.id });
    }));
  }

  return { registerProductionRoutes };
}

module.exports = { createProductionHandlers };
