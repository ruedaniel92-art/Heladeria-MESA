function createProductHandlers({
  app,
  asyncHandler,
  collections,
  createDocId,
  findProductoByIdOrName,
  getCompras,
  getInventoryMovements,
  getProductos,
  getSalsas,
  getSabores,
  getToppings,
  getVentas,
  hydrateStore,
  normalizeInventoryMode,
  normalizeNonNegativeNumber,
  normalizeProductType,
  productIdentityKey,
  commitBatch,
  setProductos
}) {
  function registerProductRoutes() {
    const revision = () => ({ type: "set", collection: "catalogRevision", id: "main", data: { nonce: require("node:crypto").randomUUID() } });
    app.post("/productos", asyncHandler(async (req, res) => {
      await hydrateStore(["catalogRevision"], { forceRefresh: true });
      await hydrateStore([collections.productos, collections.sabores, collections.toppings, collections.salsas], { forceRefresh: true });
      await hydrateStore();
      const productos = getProductos();
      const { nombre, precio, tipo, type, stockMin, medida, ingredientes, stock, originalId, originalName, controlSabores, rendimientoPorCompra, pelotasPorUnidad, modoControl, inventoryMode } = req.body;
      const rawType = typeof (tipo || type) === "string" ? (tipo || type).trim() : "";
      const normalizedType = normalizeProductType(rawType);
      let normalizedMode = normalizeInventoryMode(modoControl || inventoryMode);
      const number = value => typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
      const computedStockMin = number(stockMin ?? stock);
      const computedPrecio = normalizedType === "materia prima" ? undefined : number(precio);
      if (normalizedType === "materia prima") {
        normalizedMode = "materia-prima";
      }
      const hasRecipeIngredients = Array.isArray(ingredientes) && ingredientes.length > 0;
      const shouldUseRecipe = normalizedMode === "receta" || normalizedMode === "mixto" || (normalizedMode === "personalizado" && hasRecipeIngredients);
      const shouldControlFlavors = normalizedMode === "helado-sabores" || normalizedMode === "mixto" || Boolean(controlSabores);
      const computedYield = normalizedType === "materia prima" ? normalizeNonNegativeNumber(rendimientoPorCompra) : 0;
      const computedScoops = shouldControlFlavors ? Number(pelotasPorUnidad) : 0;
      if (typeof nombre !== "string" || !nombre.trim() || !normalizedType || !Number.isFinite(computedStockMin) || computedStockMin < 0) {
        return res.status(400).json({ error: "Revisá el nombre, el tipo y el stock mínimo del producto." });
      }
      if (normalizedType !== "materia prima" && (!Number.isFinite(computedPrecio) || computedPrecio < 0)) {
        return res.status(400).json({ error: "Indicá un precio de venta válido, mayor o igual a cero." });
      }

      if (normalizedType !== "materia prima" && !normalizedMode) {
        return res.status(400).json({ error: "Selecciona el modo de control del producto." });
      }

      if ((normalizedMode === "directo" || normalizedMode === "preparacion-interna") && normalizedType !== "productos") {
        return res.status(400).json({ error: "Los productos de control directo o preparacion interna deben registrarse como productos." });
      }

      if ((normalizedMode === "receta" || normalizedMode === "mixto") && normalizedType !== "producto terminado") {
        return res.status(400).json({ error: "Los productos con receta o mixtos deben registrarse como producto terminado." });
      }

      if (normalizedMode === "helado-sabores" && normalizedType !== "productos") {
        return res.status(400).json({ error: "Los productos de helado por sabores deben registrarse como productos." });
      }

      if (normalizedMode === "personalizado" && normalizedType !== "productos") {
        return res.status(400).json({ error: "Los productos personalizados libres deben registrarse como productos." });
      }

      if (normalizedType === "materia prima" && (!medida || typeof medida !== "string")) {
        return res.status(400).json({ error: "Materia prima necesita una mediciÃ³n." });
      }

      if (normalizedType === "materia prima" && (!Number.isFinite(computedYield) || computedYield <= 0)) {
        return res.status(400).json({ error: "La materia prima debe indicar cuÃ¡ntas porciones rinde cada unidad comprada." });
      }

      if (shouldControlFlavors && (!Number.isInteger(computedScoops) || computedScoops <= 0)) {
        return res.status(400).json({ error: "El producto con sabores debe indicar cuÃ¡ntas porciones o pelotas lleva por unidad." });
      }

      if (shouldUseRecipe) {
        if ((normalizedMode === "receta" || normalizedMode === "mixto") && !hasRecipeIngredients) {
          return res.status(400).json({ error: "Producto terminado necesita ingredientes." });
        }
        const invalidIngredient = ingredientes.some(ing => !ing || typeof ing.nombre !== "string" || !ing.nombre.trim()
          || !Number.isFinite(Number(ing.cantidad)) || Number(ing.cantidad) <= 0);
        if (invalidIngredient) {
          return res.status(400).json({ error: "Cada ingrediente debe tener nombre y cantidad válidos." });
        }
        const invalidIngredientSource = ingredientes.find(ing => {
          const sourceProduct = (ing.id !== undefined && ing.id !== null)
            ? productos.find(p => String(p.id) === String(ing.id))
            : productos.find(p => p.nombre.toLowerCase() === ing.nombre.trim().toLowerCase());
          const sourceType = String(sourceProduct?.tipo || sourceProduct?.type || "").trim().toLowerCase();
          const sourceMode = String(sourceProduct?.modoControl || sourceProduct?.inventoryMode || "").trim().toLowerCase();
          const isRawMaterial = sourceType === "materia prima";
          const isDirectInternal = !isRawMaterial && (sourceMode === "directo" || sourceMode === "preparacion-interna" || (!sourceMode && sourceType === "productos"));
          return !sourceProduct || (!isRawMaterial && !isDirectInternal);
        });
        if (invalidIngredientSource) {
          return res.status(400).json({ error: `El ingrediente ${invalidIngredientSource.nombre} debe ser materia prima o una preparacion interna de control directo.` });
        }
      }

      const normalizedIngredientes = shouldUseRecipe
        ? ingredientes.map(ing => {
            const materia = (ing.id !== undefined && ing.id !== null)
              ? productos.find(p => String(p.id) === String(ing.id))
              : productos.find(p => p.nombre.toLowerCase() === ing.nombre.trim().toLowerCase());
            const linkedFlavors = getSabores().filter(flavor => String(flavor.materiaPrimaId || "") === String(materia?.id || ""));
            const linkedToppings = getToppings().filter(topping => String(topping.materiaPrimaId || "") === String(materia?.id || ""));
            const linkedSauces = getSalsas().filter(sauce => String(sauce.materiaPrimaId || "") === String(materia?.id || ""));
            const linkedType = ing.linkedType !== undefined && ing.linkedType !== null ? String(ing.linkedType).trim() : "";
            const linkedId = ing.linkedId !== undefined && ing.linkedId !== null ? String(ing.linkedId).trim() : "";
            const flavorId = ing.flavorId !== undefined && ing.flavorId !== null ? String(ing.flavorId).trim() : linkedType === "flavor" ? linkedId : "";
            const toppingId = ing.toppingId !== undefined && ing.toppingId !== null ? String(ing.toppingId).trim() : linkedType === "topping" ? linkedId : "";
            const sauceId = ing.sauceId !== undefined && ing.sauceId !== null ? String(ing.sauceId).trim() : linkedType === "sauce" ? linkedId : "";
            const selectedLinksCount = [flavorId, toppingId, sauceId].filter(Boolean).length;
            const flavor = flavorId ? linkedFlavors.find(item => String(item.id) === flavorId) : null;
            const topping = toppingId ? linkedToppings.find(item => String(item.id) === toppingId) : null;
            const sauce = sauceId ? linkedSauces.find(item => String(item.id) === sauceId) : null;
            if ((linkedFlavors.length > 0 || linkedToppings.length > 0 || linkedSauces.length > 0)
              && (selectedLinksCount !== 1 || (!flavor && !topping && !sauce))) {
              return null;
            }
            const normalizedLink = flavor
              ? { type: "flavor", id: flavor.id, name: flavor.nombre }
              : topping
                ? { type: "topping", id: topping.id, name: topping.nombre }
                : sauce
                  ? { type: "sauce", id: sauce.id, name: sauce.nombre }
                  : null;
            return {
              id: materia.id,
              nombre: materia.nombre,
              cantidad: Number(ing.cantidad),
              linkedType: normalizedLink ? normalizedLink.type : undefined,
              linkedId: normalizedLink ? normalizedLink.id : undefined,
              linkedName: normalizedLink ? normalizedLink.name : undefined,
              flavorId: flavor ? flavor.id : undefined,
              flavorName: flavor ? flavor.nombre : undefined,
              toppingId: topping ? topping.id : undefined,
              toppingName: topping ? topping.nombre : undefined,
              sauceId: sauce ? sauce.id : undefined,
              sauceName: sauce ? sauce.nombre : undefined
            };
          })
        : undefined;
      if (Array.isArray(normalizedIngredientes) && normalizedIngredientes.some(ing => ing === null)) {
        return res.status(400).json({ error: "Selecciona el vinculo que aplica para cada materia prima vinculada a sabores, toppings o salsas." });
      }

      const newProductData = {
        id: null,
        nombre: nombre.trim(),
        precio: normalizedType === "materia prima" ? undefined : computedPrecio,
        tipo: normalizedType,
        modoControl: normalizedMode,
        stockMin: computedStockMin,
        medida: normalizedType === "materia prima" ? medida : undefined,
        ingredientes: normalizedIngredientes,
        controlSabores: shouldControlFlavors,
        rendimientoPorCompra: normalizedType === "materia prima" ? computedYield : undefined,
        pelotasPorUnidad: shouldControlFlavors ? computedScoops : undefined,
        stock: 0
      };

      const newProductKey = productIdentityKey(newProductData);
      const exactDuplicate = productos.find(p => productIdentityKey(p) === newProductKey);
      const editingProduct = findProductoByIdOrName({ id: originalId, nombre: originalName });

      // Keep leading zeros. A revision guard prevents simultaneous assignments on two tills.
      const rawCode = req.body.barcode === undefined ? editingProduct?.barcode ?? "" : req.body.barcode;
      if (typeof rawCode !== "string" || !/^[A-Za-z0-9./+%$ -]{0,64}$/.test(rawCode.trim())) {
        return res.status(400).json({ error: "Código inválido. Usá hasta 64 caracteres de código de barras." });
      }
      const barcode = rawCode.trim().toUpperCase();
      // UPC-A may be read as EAN-13 by a phone.
      const canonical = value => String(value || "").replace(/^0(?=\d{12}$)/, "");
      if (barcode && productos.some(p => p !== editingProduct && canonical(p.barcode) === canonical(barcode))) {
        return res.status(409).json({ error: "Este código ya pertenece a otro producto." });
      }
      const persist = data => commitBatch([
        revision(),
        { type: editingProduct ? "set" : "create", collection: collections.productos, id: data.id, data: { ...data, barcode } }
      ]);
      if (editingProduct) {
        const sameId = value => String(value) === String(editingProduct.id);
        if (normalizedIngredientes?.some(ing => sameId(ing.id))) {
          return res.status(400).json({ error: "Un producto no puede ser ingrediente de su propia receta." });
        }
        if (!["materia-prima", "directo", "preparacion-interna"].includes(normalizedMode)
          && productos.some(p => Array.isArray(p.ingredientes) && p.ingredientes.some(i => i && sameId(i.id)))) {
          return res.status(400).json({ error: "Quitá este ingrediente de las recetas antes de cambiar su modo de control." });
        }
        if (normalizedType !== "materia prima" && [...getSabores(), ...getToppings(), ...getSalsas()].some(o => sameId(o.materiaPrimaId))) {
          return res.status(400).json({ error: "No podés cambiar el tipo de una materia prima vinculada." });
        }
        if (exactDuplicate && String(exactDuplicate.id) !== String(editingProduct.id)) {
          return res.status(400).json({ error: "Ya existe un producto idÃ©ntico con las mismas caracterÃ­sticas." });
        }
        editingProduct.nombre = newProductData.nombre;
        editingProduct.precio = newProductData.precio;
        editingProduct.tipo = newProductData.tipo;
        editingProduct.modoControl = newProductData.modoControl;
        editingProduct.stockMin = newProductData.stockMin;
        editingProduct.medida = newProductData.medida;
        editingProduct.ingredientes = newProductData.ingredientes;
        editingProduct.controlSabores = newProductData.controlSabores;
        editingProduct.rendimientoPorCompra = newProductData.rendimientoPorCompra;
        editingProduct.pelotasPorUnidad = newProductData.pelotasPorUnidad;
        editingProduct.barcode = barcode;
        await persist(editingProduct);
        return res.status(200).json({ message: "Producto actualizado.", producto: editingProduct });
      }

      if (exactDuplicate) {
        return res.status(400).json({ error: "Ya existe un producto idÃ©ntico con las mismas caracterÃ­sticas." });
      }

      const producto = {
        ...newProductData, barcode,
        id: createDocId(collections.productos)
      };
      productos.push(producto);
      await persist(producto);
      res.status(201).json({ message: "Producto creado.", producto });
    }));

    app.get("/productos", asyncHandler(async (req, res) => {
      await hydrateStore([collections.productos], { forceRefresh: true });
      res.json(getProductos());
    }));

    app.delete("/productos/:id", asyncHandler(async (req, res) => {
      await hydrateStore(["catalogRevision"], { forceRefresh: true });
      await hydrateStore(null, { forceRefresh: true });
      const { id } = req.params;
      const productos = getProductos();
      const producto = productos.find(p => String(p.id) === String(id));
      if (!producto) {
        return res.status(404).json({ error: "Producto no encontrado." });
      }

      const usedInRecipe = productos.some(p => p !== producto && Array.isArray(p.ingredientes)
        && p.ingredientes.some(i => i && (i.id != null ? String(i.id) === String(id)
          : String(i.nombre || "").trim().toLowerCase() === producto.nombre.trim().toLowerCase())));
      if (usedInRecipe) return res.status(400).json({ error: "Quitá el ingrediente de las recetas antes de eliminarlo." });
      const hasPurchase = getCompras().some(compra => Array.isArray(compra.items) && compra.items.some(item => String(item.id) === String(id)));
      const hasSale = getVentas().some(venta => Array.isArray(venta.items) && venta.items.some(item => String(item.id) === String(id) || (Array.isArray(item.ingredientes) && item.ingredientes.some(ingredient => String(ingredient.id) === String(id))) || (Array.isArray(item.componentes) && item.componentes.some(component => String(component.id) === String(id))) || (Array.isArray(item.sabores) && item.sabores.some(flavor => String(flavor.materiaPrimaId) === String(id))) || (Array.isArray(item.adicionales) && item.adicionales.some(adicional => String(adicional.materiaPrimaId) === String(id)))));
      const hasInventoryMovement = getInventoryMovements().some(movement => String(movement.productoId) === String(id));
      const linkedFlavor = getSabores().some(flavor => String(flavor.materiaPrimaId) === String(id));
      const linkedTopping = getToppings().some(topping => String(topping.materiaPrimaId) === String(id));
      const linkedSauce = getSalsas().some(sauce => String(sauce.materiaPrimaId) === String(id));
      if (hasPurchase || hasSale || hasInventoryMovement || linkedFlavor || linkedTopping || linkedSauce) {
        return res.status(400).json({ error: "No se puede eliminar un producto con movimientos vinculados." });
      }

      await commitBatch([revision(), { type: "delete", collection: collections.productos, id }]);
      setProductos(productos.filter(p => String(p.id) !== String(id)));
      res.json({ message: "Producto eliminado con Ã©xito." });
    }));
  }

  return { registerProductRoutes };
}

module.exports = { createProductHandlers };
