function createFlavorCatalogHandlers({
  app,
  asyncHandler,
  collections,
  createDocId,
  commitBatch,
  getBaldesControl,
  getCompras,
  getInventoryMovements,
  getProductos,
  getSalsas,
  getSauceControls,
  getSabores,
  getToppingControls,
  getToppings,
  getVentas,
  hydrateStore,
  normalizeFlavorName,
  normalizeProductType,
  setSalsas,
  setSabores,
  setToppings
}) {
  async function refreshCatalog() {
    await hydrateStore(["catalogRevision"], { forceRefresh: true });
    await hydrateStore(null, { forceRefresh: true });
  }
  function hasDependencies(kind, id) {
    const linked = row => row && String(row[kind + "Id"] || "") === String(id);
    if (getInventoryMovements().some(linked) || getCompras().some(c => Array.isArray(c.items) && c.items.some(linked))) return true;
    if (kind === "flavor" && getBaldesControl().some(c => String(c.saborId) === String(id))) return true;
    if (kind === "topping" && getToppingControls().some(linked)) return true;
    if (kind === "sauce" && getSauceControls().some(linked)) return true;
    return getProductos().some(p => Array.isArray(p.ingredientes) && p.ingredientes.some(i => i &&
      (String(i[kind + "Id"] ?? "") === String(id) || (i.linkedType === kind && String(i.linkedId) === String(id)))));
  }
  function persist(collection, id, data) {
    return commitBatch([
      { type: "set", collection: "catalogRevision", id: "main", data: { nonce: require("node:crypto").randomUUID() } },
      data ? { type: "set", collection, id, data } : { type: "delete", collection, id }
    ]);
  }
  function findMateriaPrima(materiaPrimaId) {
    return getProductos().find(producto => (
      String(producto.id) === String(materiaPrimaId)
      && normalizeProductType(producto.tipo || producto.type) === "materia prima"
    ));
  }

  function withBarcodes(list) {
    const codes = new Map(getProductos().map(p => [String(p.id), p.barcode]));
    return list.map(o => ({ ...o, barcode: codes.get(String(o.materiaPrimaId)) }));
  }
  function registerFlavorCatalogRoutes() {
    app.get("/sabores", asyncHandler(async (req, res) => {
      await hydrateStore([collections.productos, collections.sabores], { forceRefresh: true });
      res.json(withBarcodes(getSabores()));
    }));

    app.get("/toppings", asyncHandler(async (req, res) => {
      await hydrateStore([collections.productos, collections.toppings], { forceRefresh: true });
      res.json(withBarcodes(getToppings()));
    }));

    app.get("/salsas", asyncHandler(async (req, res) => {
      await hydrateStore([collections.productos, collections.salsas], { forceRefresh: true });
      res.json(withBarcodes(getSalsas()));
    }));

    app.post("/sabores", asyncHandler(async (req, res) => {
      await refreshCatalog();
      const sabores = getSabores();
      const normalizedName = normalizeFlavorName(req.body?.nombre);
      const originalId = req.body?.originalId !== undefined && req.body?.originalId !== null ? String(req.body.originalId) : "";
      const materiaPrimaId = req.body?.materiaPrimaId !== undefined && req.body?.materiaPrimaId !== null ? String(req.body.materiaPrimaId) : "";

      if (!normalizedName) {
        return res.status(400).json({ error: "El nombre del sabor es obligatorio." });
      }

      const materiaPrima = findMateriaPrima(materiaPrimaId);
      if (!materiaPrima) {
        return res.status(400).json({ error: "Selecciona la materia prima del balde para este sabor." });
      }

      const duplicateFlavor = sabores.find(sabor => sabor.nombre.toLowerCase() === normalizedName.toLowerCase());
      const editingFlavor = sabores.find(sabor => String(sabor.id) === originalId);

      if (editingFlavor) {
        if (duplicateFlavor && String(duplicateFlavor.id) !== String(editingFlavor.id)) {
          return res.status(400).json({ error: "Ya existe un sabor con ese nombre." });
        }
        if (String(editingFlavor.materiaPrimaId) !== materiaPrimaId && hasDependencies("flavor", originalId)) {
          return res.status(400).json({ error: "Revisá las recetas y movimientos vinculados antes de cambiar la materia prima." });
        }
        editingFlavor.nombre = normalizedName;
        editingFlavor.materiaPrimaId = materiaPrima.id;
        editingFlavor.materiaPrimaNombre = materiaPrima.nombre;
        await persist(collections.sabores, editingFlavor.id, editingFlavor);
        return res.status(200).json({ message: "Sabor actualizado.", sabor: editingFlavor });
      }

      if (duplicateFlavor) {
        return res.status(400).json({ error: "Ya existe un sabor con ese nombre." });
      }

      const sabor = {
        id: createDocId(collections.sabores),
        nombre: normalizedName,
        materiaPrimaId: materiaPrima.id,
        materiaPrimaNombre: materiaPrima.nombre
      };

      sabores.push(sabor);
      await persist(collections.sabores, sabor.id, sabor);
      res.status(201).json({ message: "Sabor creado.", sabor });
    }));

    app.post("/toppings", asyncHandler(async (req, res) => {
      await refreshCatalog();
      const toppings = getToppings();
      const normalizedName = normalizeFlavorName(req.body?.nombre);
      const originalId = req.body?.originalId !== undefined && req.body?.originalId !== null ? String(req.body.originalId) : "";
      const materiaPrimaId = req.body?.materiaPrimaId !== undefined && req.body?.materiaPrimaId !== null ? String(req.body.materiaPrimaId) : "";

      if (!normalizedName) {
        return res.status(400).json({ error: "El nombre del topping es obligatorio." });
      }

      const materiaPrima = findMateriaPrima(materiaPrimaId);
      if (!materiaPrima) {
        return res.status(400).json({ error: "Selecciona la materia prima del topping." });
      }

      const duplicateTopping = toppings.find(topping => topping.nombre.toLowerCase() === normalizedName.toLowerCase());
      const editingTopping = toppings.find(topping => String(topping.id) === originalId);

      if (editingTopping) {
        if (duplicateTopping && String(duplicateTopping.id) !== String(editingTopping.id)) {
          return res.status(400).json({ error: "Ya existe un topping con ese nombre." });
        }
        if (String(editingTopping.materiaPrimaId) !== materiaPrimaId && hasDependencies("topping", originalId)) {
          return res.status(400).json({ error: "Revisá las recetas y movimientos vinculados antes de cambiar la materia prima." });
        }
        editingTopping.nombre = normalizedName;
        editingTopping.materiaPrimaId = materiaPrima.id;
        editingTopping.materiaPrimaNombre = materiaPrima.nombre;
        await persist(collections.toppings, editingTopping.id, editingTopping);
        return res.status(200).json({ message: "Topping actualizado.", topping: editingTopping });
      }

      if (duplicateTopping) {
        return res.status(400).json({ error: "Ya existe un topping con ese nombre." });
      }

      const topping = {
        id: createDocId(collections.toppings),
        nombre: normalizedName,
        materiaPrimaId: materiaPrima.id,
        materiaPrimaNombre: materiaPrima.nombre
      };

      toppings.push(topping);
      await persist(collections.toppings, topping.id, topping);
      res.status(201).json({ message: "Topping creado.", topping });
    }));

    app.post("/salsas", asyncHandler(async (req, res) => {
      await refreshCatalog();
      const salsas = getSalsas();
      const normalizedName = normalizeFlavorName(req.body?.nombre);
      const originalId = req.body?.originalId !== undefined && req.body?.originalId !== null ? String(req.body.originalId) : "";
      const materiaPrimaId = req.body?.materiaPrimaId !== undefined && req.body?.materiaPrimaId !== null ? String(req.body.materiaPrimaId) : "";

      if (!normalizedName) {
        return res.status(400).json({ error: "El nombre de la salsa/aderezo es obligatorio." });
      }

      const materiaPrima = findMateriaPrima(materiaPrimaId);
      if (!materiaPrima) {
        return res.status(400).json({ error: "Selecciona la materia prima de la salsa/aderezo." });
      }

      const duplicateSauce = salsas.find(sauce => sauce.nombre.toLowerCase() === normalizedName.toLowerCase());
      const editingSauce = salsas.find(sauce => String(sauce.id) === originalId);

      if (editingSauce) {
        if (duplicateSauce && String(duplicateSauce.id) !== String(editingSauce.id)) {
          return res.status(400).json({ error: "Ya existe una salsa/aderezo con ese nombre." });
        }
        if (String(editingSauce.materiaPrimaId) !== materiaPrimaId && hasDependencies("sauce", originalId)) {
          return res.status(400).json({ error: "Revisá las recetas y movimientos vinculados antes de cambiar la materia prima." });
        }
        editingSauce.nombre = normalizedName;
        editingSauce.materiaPrimaId = materiaPrima.id;
        editingSauce.materiaPrimaNombre = materiaPrima.nombre;
        await persist(collections.salsas, editingSauce.id, editingSauce);
        return res.status(200).json({ message: "Salsa/aderezo actualizado.", sauce: editingSauce });
      }

      if (duplicateSauce) {
        return res.status(400).json({ error: "Ya existe una salsa/aderezo con ese nombre." });
      }

      const sauce = {
        id: createDocId(collections.salsas),
        nombre: normalizedName,
        materiaPrimaId: materiaPrima.id,
        materiaPrimaNombre: materiaPrima.nombre
      };

      salsas.push(sauce);
      await persist(collections.salsas, sauce.id, sauce);
      res.status(201).json({ message: "Salsa/aderezo creado.", sauce });
    }));

    app.delete("/sabores/:id", asyncHandler(async (req, res) => {
      await refreshCatalog();
      const { id } = req.params;
      const sabores = getSabores();
      const sabor = sabores.find(item => String(item.id) === String(id));
      if (!sabor) {
        return res.status(404).json({ error: "Sabor no encontrado." });
      }

      const hasSales = getVentas().some(venta => Array.isArray(venta.items) && venta.items.some(item => (Array.isArray(item.sabores) && item.sabores.some(flavor => String(flavor.id) === String(id))) || (Array.isArray(item.ingredientes) && item.ingredientes.some(ingredient => String(ingredient.flavorId) === String(id)))));
      const hasBucketControl = getBaldesControl().some(bucket => String(bucket.saborId) === String(id));
      if (hasDependencies("flavor", id)) {
        return res.status(400).json({ error: "Esta opción tiene recetas o movimientos vinculados." });
      }
      if (hasSales || hasBucketControl) {
        return res.status(400).json({ error: "No se puede eliminar un sabor usado en ventas." });
      }

      await persist(collections.sabores, id);
      setSabores(sabores.filter(item => String(item.id) !== String(id)));
      res.json({ message: "Sabor eliminado con éxito." });
    }));

    app.delete("/toppings/:id", asyncHandler(async (req, res) => {
      await refreshCatalog();
      const { id } = req.params;
      const toppings = getToppings();
      const topping = toppings.find(item => String(item.id) === String(id));
      if (!topping) {
        return res.status(404).json({ error: "Topping no encontrado." });
      }

      const hasSales = getVentas().some(venta => Array.isArray(venta.items) && venta.items.some(item => (Array.isArray(item.adicionales) && item.adicionales.some(adicional => String(adicional.id) === String(id))) || (Array.isArray(item.ingredientes) && item.ingredientes.some(ingredient => String(ingredient.toppingId) === String(id)))));
      const hasToppingControl = getToppingControls().some(control => String(control.toppingId) === String(id));
      if (hasDependencies("topping", id)) {
        return res.status(400).json({ error: "Esta opción tiene recetas o movimientos vinculados." });
      }
      if (hasSales || hasToppingControl) {
        return res.status(400).json({ error: "No se puede eliminar un topping usado en ventas." });
      }

      await persist(collections.toppings, id);
      setToppings(toppings.filter(item => String(item.id) !== String(id)));
      res.json({ message: "Topping eliminado con éxito." });
    }));

    app.delete("/salsas/:id", asyncHandler(async (req, res) => {
      await refreshCatalog();
      const { id } = req.params;
      const salsas = getSalsas();
      const sauce = salsas.find(item => String(item.id) === String(id));
      if (!sauce) {
        return res.status(404).json({ error: "Salsa/aderezo no encontrado." });
      }

      const hasSales = getVentas().some(venta => Array.isArray(venta.items) && venta.items.some(item => (Array.isArray(item.adicionales) && item.adicionales.some(adicional => String(adicional.id) === String(id))) || (Array.isArray(item.ingredientes) && item.ingredientes.some(ingredient => String(ingredient.sauceId) === String(id)))));
      const hasSauceControl = getSauceControls().some(control => String(control.sauceId) === String(id));
      if (hasDependencies("sauce", id)) {
        return res.status(400).json({ error: "Esta opción tiene recetas o movimientos vinculados." });
      }
      if (hasSales || hasSauceControl) {
        return res.status(400).json({ error: "No se puede eliminar una salsa/aderezo usado en ventas." });
      }

      await persist(collections.salsas, id);
      setSalsas(salsas.filter(item => String(item.id) !== String(id)));
      res.json({ message: "Salsa/aderezo eliminado con éxito." });
    }));
  }

  return {
    registerFlavorCatalogRoutes
  };
}

module.exports = {
  createFlavorCatalogHandlers
};
