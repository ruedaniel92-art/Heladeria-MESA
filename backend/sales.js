const { saleControls, specs, settle } = require("./shared/closures");
const { dailySheet, prepareDaily } = require("./shared/daily-sales");
const { dayOf, refreshSales, revisionWrite, paymentDetails } = require("./shared/shift");
const { invoicePayment } = require("./shared/invoice-payment");
const { saleConsumption } = require("./shared/sale-consumption");
const { planStockLayers } = require("./shared/stock-layers");
const crypto = require("crypto");
const { isCancelledRecord } = require("./shared/status");

function createSalesHandlers({
  app,
  asyncHandler,
  buildNextDocumentNumber,
  calculateSaleInvoiceTotal,
  collections,
  commitBatch,
  applyFinalCostToSalesForControl,
  createDocId,
  creditPaymentMethods,
  ensureConsumableControlSnapshot,
  ensureSaleFinancialState,
  getAccountFromPaymentMethod,
  getActiveBucketForFlavor,
  getFlavorAvailableStock,
  getActiveSauceControlForSauce,
  getActiveToppingControlForTopping,
  getBaldesControl,
  getControlCostValues,
  getProductInventoryMode,
  getProductos,
  getSalsas,
  getSauceAvailableStock,
  getSauceControls,
  getSabores,
  getToppingAvailableStock,
  getToppingControls,
  getToppings,
  getVentas,
  getCompras,
  getInventoryMovements,
  hydrateStore,
  normalizeFlavorName,
  getCurrentFundSettings,
  requirePermission
}) {
  function isCancelledSale(venta) {
    return isCancelledRecord(venta);
  }

  function addStock(productos, productId, quantity, affectedProducts) {
    const producto = productos.find(entry => String(entry.id) === String(productId));
    const amount = Number(quantity || 0);
    if (!producto || amount <= 0) {
      return;
    }
    producto.stock = Number(producto.stock || 0) + amount;
    affectedProducts.set(String(producto.id), producto);
  }

  function addConsumption(consumptionByProductId, productId, quantity) {
    const normalizedProductId = String(productId || "");
    const amount = Number(quantity || 0);
    if (!normalizedProductId || amount <= 0) {
      return;
    }
    consumptionByProductId.set(normalizedProductId, (consumptionByProductId.get(normalizedProductId) || 0) + amount);
  }

  function validateAggregatedStockConsumption(productos, items) {
    const consumptionByProductId = new Map();

    for (const row of saleConsumption(items)) {
      addConsumption(consumptionByProductId, row.productId, row.quantity);
    }

    const invalidEntry = Array.from(consumptionByProductId.entries()).find(([productId, totalQuantity]) => {
      const producto = productos.find(entry => String(entry.id) === String(productId));
      return !producto || Number(producto.stock || 0) - Number(totalQuantity || 0) < -0.0001;
    });

    if (!invalidEntry) {
      return null;
    }

    const [productId, totalQuantity] = invalidEntry;
    const producto = productos.find(entry => String(entry.id) === String(productId));
    return {
      productName: producto?.nombre || "producto",
      availableStock: Number(producto?.stock || 0),
      requiredStock: Number(totalQuantity || 0)
    };
  }

  function decrementControlMetric(collection, controlId, metric, amount, affectedControls) {
    const id = String(controlId || "");
    const quantity = Number(amount || 0);
    if (!id || quantity <= 0) {
      return;
    }
    const control = collection.find(entry => String(entry.id) === id);
    if (!control) {
      return;
    }
    control[metric] = Math.max(Number(control[metric] || 0) - quantity, 0);
    affectedControls.set(String(control.id), control);
  }

  function registerSalesRoutes() {
    app.get("/ventas/catalogo", asyncHandler(async (req, res) => {
      const { productos, compras, ventas, sabores, toppings, salsas, baldesControl, toppingControls, sauceControls, inventoryMovements } = collections;
      await hydrateStore([productos, compras, ventas, sabores, toppings, salsas, baldesControl, toppingControls, sauceControls, inventoryMovements], { forceRefresh: true });
      // Only fields needed by the sale composer. Never include invoices, costs or customers.
      const pick = (record, fields) => Object.fromEntries(fields.split(" ").map(key => [key, record[key]]));
      const options = (list, available) => list.map(item => ({
        ...pick(item, "id nombre materiaPrimaId materiaPrimaNombre precio"),
        availableStock: available(item.id)
      }));
      const open = (list, key) => list.filter(c => c.estado === "abierto" || c.cierreDefinitivoDesde && c.rendimientoTeorico > c.porcionesVendidas).map(c => pick(c, "id estado fechaApertura fechaCierre cierreDefinitivoDesde porcionesVendidas rendimientoTeorico " + key));
      res.json({
        productos: getProductos().map(item => ({
          ...pick(item, "id nombre barcode precio tipo modoControl stock medida controlSabores rendimientoPorCompra pelotasPorUnidad"),
          ingredientes: (item.ingredientes || []).map(i => pick(i, "id nombre cantidad linkedType linkedId linkedName flavorId flavorName toppingId toppingName sauceId sauceName"))
        })),
        sabores: options(getSabores(), getFlavorAvailableStock),
        toppings: options(getToppings(), getToppingAvailableStock),
        sauces: options(getSalsas(), getSauceAvailableStock),
        bucketControls: open(getBaldesControl(), "saborId"),
        toppingControls: open(getToppingControls(), "toppingId"),
        sauceControls: open(getSauceControls(), "sauceId"),
        nextDocument: buildNextDocumentNumber(getVentas(), "FV")
      });
    }));

    const dailyPermissions = [requirePermission("ventas", "new"), requirePermission("ventas", "registro")];
    const dailyCatalog = [collections.productos, collections.sabores, collections.toppings, collections.salsas];
    function sheet(date) {
      return dailySheet(date, getVentas(), getProductos(), {
        sabor: getSabores(), topping: getToppings(), salsa: getSalsas()
      }, getCurrentFundSettings().cardRate);
    }
    app.get("/ventas/diaria", ...dailyPermissions, asyncHandler(async (req, res) => {
      await hydrateStore([...dailyCatalog, collections.ventas, collections.fundSettings], { forceRefresh: true });
      res.set("Cache-Control", "no-store").json(sheet(req.query.fecha));
    }));
    app.post("/ventas/diaria", ...dailyPermissions, asyncHandler((req, res) => registerSale(req, res, true)));
    app.post("/ventas", asyncHandler((req, res) => registerSale(req, res, false)));

    async function registerSale(req, res, daily) {
      await refreshSales(hydrateStore, collections);
      await hydrateStore([...dailyCatalog, collections.baldesControl, collections.toppingControls,
        collections.sauceControls, collections.inventoryMovements, collections.compras], { forceRefresh: true });
      const payload = daily ? prepareDaily(req.body, sheet(req.body?.date)) : req.body || {};
      await hydrateStore();
      const ventas = getVentas();
      const sabores = getSabores();
      const toppings = getToppings();
      const salsas = getSalsas();
      const baldesControl = getBaldesControl();
      const toppingControls = getToppingControls();
      const sauceControls = getSauceControls();

      const { documento, cliente, fecha, items, id, nombre, cantidad, precio, paymentType, paymentMethod, dueDate, cashReceived, cashChange, paymentReference } = payload;
      const invoiceItems = Array.isArray(items)
        ? items
        : (id || nombre || cantidad !== undefined || precio !== undefined)
          ? [{ id, nombre, cantidad, precio }]
          : [];

      if (!cliente || !fecha || !invoiceItems.length) {
        return res.status(400).json({ error: "Campos inválidos. Cliente, fecha e items son obligatorios." });
      }

      const normalizedDocument = String(documento || "").trim() || buildNextDocumentNumber(ventas, "FV");

      if (ventas.some(v => String(v.documento || "").trim().toUpperCase() === normalizedDocument.toUpperCase())) {
        return res.status(409).json({ error: "La factura ya existe. Actualiza el registro antes de volver a cobrar." });
      }

      const parsedDate = new Date(fecha);
      if (Number.isNaN(parsedDate.getTime())) {
        return res.status(400).json({ error: "La fecha de la venta no es válida." });
      }

      const normalizedPaymentType = String(paymentType || "").trim().toLowerCase();
      const normalizedPaymentMethod = String(paymentMethod || "").trim().toLowerCase();
      const normalizedPaymentReference = String(paymentReference || "").trim();

      if (normalizedPaymentType === "contado" && ![...creditPaymentMethods, "mixto"].includes(normalizedPaymentMethod)) {
        return res.status(400).json({ error: "Metodo de pago invalido." });
      }
      if (!normalizedPaymentType || !normalizedPaymentMethod) {
        return res.status(400).json({ error: "Tipo de pago y método de pago son obligatorios." });
      }

      if (!["credito", "contado"].includes(normalizedPaymentType)) {
        return res.status(400).json({ error: "El tipo de pago debe ser credito o contado." });
      }

      if (normalizedPaymentType === "credito" && !dueDate) {
        return res.status(400).json({ error: "Fecha de vencimiento obligatoria para ventas a crédito." });
      }

      if (normalizedPaymentType === "contado" && ["transferencia", "tarjeta"].includes(normalizedPaymentMethod) && !normalizedPaymentReference) {
        return res.status(400).json({ error: "La referencia es obligatoria para tarjeta o transferencia." });
      }

      const parsedDueDate = dueDate ? new Date(dueDate) : null;
      if (dueDate && Number.isNaN(parsedDueDate.getTime())) {
        return res.status(400).json({ error: "La fecha de vencimiento no es válida." });
      }

      const normalizedCashReceived = cashReceived === null || cashReceived === undefined || cashReceived === "" ? null : Number(cashReceived);

      if (normalizedPaymentType === "contado" && (normalizedCashReceived === null || !Number.isFinite(normalizedCashReceived) || normalizedCashReceived < 0)) {
        return res.status(400).json({ error: "Monto recibido inválido para ventas de contado." });
      }

      const controls = saleControls({
        groups: { bucket: baldesControl, topping: toppingControls, sauce: sauceControls },
        date: dayOf(fecha), daily, user: req.authUser, reason: req.body?.closureReason,
        products: getProductos(), movements: getInventoryMovements(), collections, applyCosts: applyFinalCostToSalesForControl
      });
      const productos = controls.stock;
      const available = {
        bucket: id => getFlavorAvailableStock(id) + controls.extra("bucket", id),
        topping: id => getToppingAvailableStock(id) + controls.extra("topping", id),
        sauce: id => getSauceAvailableStock(id) + controls.extra("sauce", id)
      };
      const linkedInputs = new Set([...sabores, ...toppings, ...salsas].map(o => String(o.materiaPrimaId)));
      let saleValidationError = "";
      const validatedItems = invoiceItems.map(item => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return null;
        const itemId = item.id !== undefined && item.id !== null ? String(item.id) : "";
        const itemNombre = String(item.nombre || "").trim();
        const itemCantidad = Number(item.cantidad);
        const itemPrecio = Number(item.precio);
        if ([item.sabores, item.adicionales, item.componentes].some(rows => rows != null
          && (!Array.isArray(rows) || rows.some(row => !row || typeof row !== "object" || Array.isArray(row))))) return null;
        const itemSabores = Array.isArray(item.sabores) ? item.sabores : [];
        const itemAdicionales = Array.isArray(item.adicionales) ? item.adicionales : [];
        const itemComponentes = Array.isArray(item.componentes) ? item.componentes : [];

        const onlyAddons = daily && item.dailyAddons === true;
        if (!onlyAddons && ((!itemId && !itemNombre) || !Number.isFinite(itemCantidad) || itemCantidad <= 0 || !Number.isFinite(itemPrecio) || itemPrecio < 0)) {
          return null;
        }

        const producto = onlyAddons ? { id: "diaria/adicionales", nombre: "Adicionales del día" } : itemId
          ? productos.find(p => String(p.id) === itemId)
          : productos.find(p => p.nombre.toLowerCase() === itemNombre.toLowerCase());

        if (!producto) {
          return null;
        }

        const inventoryMode = onlyAddons ? "adicionales" : getProductInventoryMode(producto);
        if (!onlyAddons && !["directo", "preparacion-interna", "helado-sabores", "mixto", "personalizado", "receta"].includes(inventoryMode)) {
          saleValidationError = "Selecciona un producto de venta. Las materias primas solo se usan como ingredientes o extras.";
          return null;
        }
        const requiresFlavorControl = inventoryMode === "helado-sabores" || inventoryMode === "mixto";
        const requiresRecipeControl = inventoryMode === "receta" || inventoryMode === "mixto" || (inventoryMode === "personalizado" && Array.isArray(producto.ingredientes) && producto.ingredientes.length > 0);
        const requiresFreeComponents = inventoryMode === "personalizado";
        const pelotasPorUnidad = requiresFlavorControl ? Number(producto.pelotasPorUnidad || 0) : 0;
        const totalPelotasRequeridas = requiresFlavorControl ? itemCantidad * pelotasPorUnidad : 0;

        if (!requiresFlavorControl && itemSabores.length) {
          saleValidationError = "Solo un producto con control de sabores admite porciones de helado.";
          return null;
        }
        const normalizedSabores = itemSabores.map(sabor => {
          const saborId = sabor?.id !== undefined && sabor?.id !== null ? String(sabor.id) : "";
          const saborNombre = normalizeFlavorName(sabor?.nombre);
          const porciones = Number(sabor?.porciones);
          const registeredFlavor = saborId
            ? sabores.find(entry => String(entry.id) === saborId)
            : sabores.find(entry => entry.nombre.toLowerCase() === saborNombre.toLowerCase());

          if (!registeredFlavor || !Number.isInteger(porciones) || porciones <= 0) {
            return null;
          }

          return {
            id: registeredFlavor.id,
            nombre: registeredFlavor.nombre,
            porciones,
            materiaPrimaId: registeredFlavor.materiaPrimaId,
            materiaPrimaNombre: registeredFlavor.materiaPrimaNombre
          };
        }).filter(Boolean);

        const groupedSabores = normalizedSabores.reduce((accumulator, flavor) => {
          const existingFlavor = accumulator.find(entry => String(entry.id) === String(flavor.id));
          if (existingFlavor) {
            existingFlavor.porciones += flavor.porciones;
          } else {
            accumulator.push({ ...flavor });
          }
          return accumulator;
        }, []);

        if (requiresFlavorControl && !groupedSabores.length) {
          return null;
        }

        if (requiresFlavorControl && (!Number.isInteger(pelotasPorUnidad) || pelotasPorUnidad <= 0)) {
          return null;
        }

        const totalPorcionesAsignadas = groupedSabores.reduce((sum, flavor) => sum + Number(flavor.porciones || 0), 0);
        if (requiresFlavorControl && totalPorcionesAsignadas !== totalPelotasRequeridas) {
          return null;
        }

        if (["directo", "preparacion-interna"].includes(inventoryMode) && Number(producto.stock || 0) < itemCantidad) {
          return null;
        }

        const normalizedComponentes = itemComponentes.map(component => {
          const componentId = component?.id !== undefined && component?.id !== null ? String(component.id) : "";
          const componentName = String(component?.nombre || component?.name || "").trim();
          const sourceCategory = String(component?.sourceCategory || "").trim().toLowerCase();
          const sourceId = component?.sourceId !== undefined && component?.sourceId !== null ? String(component.sourceId) : "";
          let componentProduct = componentId
            ? productos.find(entry => String(entry.id) === componentId)
            : productos.find(entry => String(entry.nombre || "").trim().toLowerCase() === componentName.toLowerCase());
          let normalizedSourceCategory = sourceCategory === "sabor" || sourceCategory === "flavor"
            ? "sabor"
            : sourceCategory === "topping"
              ? "topping"
              : sourceCategory === "salsa" || sourceCategory === "sauce"
                ? "salsa"
                : "producto";
          let normalizedSourceId = sourceId;
          let baldeControlId = null;
          let toppingControlId = null;
          let sauceControlId = null;

          if (normalizedSourceCategory === "sabor") {
            const registeredFlavor = sourceId
              ? sabores.find(entry => String(entry.id) === sourceId)
              : sabores.find(entry => entry.nombre.toLowerCase() === componentName.toLowerCase());
            const activeBucket = registeredFlavor ? controls.find("bucket", registeredFlavor.id) : null;
            componentProduct = registeredFlavor
              ? productos.find(entry => String(entry.id) === String(registeredFlavor.materiaPrimaId))
              : null;
            normalizedSourceId = registeredFlavor ? registeredFlavor.id : "";
            baldeControlId = activeBucket ? activeBucket.id : null;
          }

          if (normalizedSourceCategory === "topping") {
            const registeredTopping = sourceId
              ? toppings.find(entry => String(entry.id) === sourceId)
              : toppings.find(entry => entry.nombre.toLowerCase() === componentName.toLowerCase());
            const activeToppingControl = registeredTopping ? controls.find("topping", registeredTopping.id) : null;
            componentProduct = registeredTopping
              ? productos.find(entry => String(entry.id) === String(registeredTopping.materiaPrimaId))
              : null;
            normalizedSourceId = registeredTopping ? registeredTopping.id : "";
            toppingControlId = activeToppingControl ? activeToppingControl.id : null;
          }

          if (normalizedSourceCategory === "salsa") {
            const registeredSauce = sourceId
              ? salsas.find(entry => String(entry.id) === sourceId)
              : salsas.find(entry => entry.nombre.toLowerCase() === componentName.toLowerCase());
            const activeSauceControl = registeredSauce ? controls.find("sauce", registeredSauce.id) : null;
            componentProduct = registeredSauce
              ? productos.find(entry => String(entry.id) === String(registeredSauce.materiaPrimaId))
              : null;
            normalizedSourceId = registeredSauce ? registeredSauce.id : "";
            sauceControlId = activeSauceControl ? activeSauceControl.id : null;
          }

          const componentMode = getProductInventoryMode(componentProduct);
          const cantidad = Number(component?.cantidad);
          const precio = component?.precio === undefined || component?.precio === null || component?.precio === "" ? 0 : Number(component.precio);

          if (!componentProduct || !["materia-prima", "directo", "preparacion-interna"].includes(componentMode) || !Number.isFinite(cantidad) || cantidad <= 0 || !Number.isFinite(precio) || precio < 0) {
            return null;
          }

          if (normalizedSourceCategory === "producto" && linkedInputs.has(String(componentProduct.id))) {
            saleValidationError = "Elegí el sabor, topping o salsa vinculado a la materia prima.";
            return null;
          }
          if ((normalizedSourceCategory === "sabor" && !baldeControlId)
            || (normalizedSourceCategory === "topping" && !toppingControlId)
            || (normalizedSourceCategory === "salsa" && !sauceControlId)) {
            return null;
          }

          const cantidadTotal = cantidad * itemCantidad;
          if (Number(componentProduct.stock || 0) < cantidadTotal) {
            return null;
          }

          return {
            id: componentProduct.id,
            nombre: componentName || componentProduct.nombre,
            tipo: componentMode,
            cantidad,
            cantidadTotal,
            precio,
            stockDisponible: Number(componentProduct.stock || 0),
            sourceCategory: normalizedSourceCategory,
            sourceId: normalizedSourceId || componentProduct.id,
            sourceNombre: componentName || componentProduct.nombre,
            materiaPrimaId: componentProduct.id,
            materiaPrimaNombre: componentProduct.nombre,
            baldeControlId,
            toppingControlId,
            sauceControlId
          };
        });

        if (requiresFreeComponents && (!normalizedComponentes.length || normalizedComponentes.some(component => component === null))) {
          return null;
        }

        if (!requiresFreeComponents && normalizedComponentes.some(component => component === null)) {
          return null;
        }

        let normalizedIngredientes = [];
        if (requiresRecipeControl) {
          const ingredientesProducto = Array.isArray(producto.ingredientes) ? producto.ingredientes : [];
          if (!ingredientesProducto.length) {
            return null;
          }
          normalizedIngredientes = ingredientesProducto.map(ingredient => {
            const materiaPrima = ingredient.id
              ? productos.find(entry => String(entry.id) === String(ingredient.id))
              : productos.find(entry => entry.nombre.toLowerCase() === String(ingredient.nombre || "").trim().toLowerCase());
            const consumoUnitario = Number(ingredient.cantidad || 0);
            const linkedType = ingredient.linkedType !== undefined && ingredient.linkedType !== null ? String(ingredient.linkedType).trim() : "";
            const linkedId = ingredient.linkedId !== undefined && ingredient.linkedId !== null ? String(ingredient.linkedId).trim() : "";
            const flavorId = ingredient.flavorId !== undefined && ingredient.flavorId !== null ? String(ingredient.flavorId).trim() : linkedType === "flavor" ? linkedId : "";
            const toppingId = ingredient.toppingId !== undefined && ingredient.toppingId !== null ? String(ingredient.toppingId).trim() : linkedType === "topping" ? linkedId : "";
            const sauceId = ingredient.sauceId !== undefined && ingredient.sauceId !== null ? String(ingredient.sauceId).trim() : linkedType === "sauce" ? linkedId : "";
            if (!materiaPrima || !Number.isFinite(consumoUnitario) || consumoUnitario <= 0) {
              return null;
            }
            const linkedFlavor = flavorId
              ? sabores.find(flavor => String(flavor.id) === flavorId && String(flavor.materiaPrimaId || "") === String(materiaPrima.id))
              : null;
            const linkedTopping = toppingId
              ? toppings.find(topping => String(topping.id) === toppingId && String(topping.materiaPrimaId || "") === String(materiaPrima.id))
              : null;
            const linkedSauce = sauceId
              ? salsas.find(sauce => String(sauce.id) === sauceId && String(sauce.materiaPrimaId || "") === String(materiaPrima.id))
              : null;
            if ((flavorId && !linkedFlavor) || (toppingId && !linkedTopping) || (sauceId && !linkedSauce)) {
              return null;
            }
            if (linkedInputs.has(String(materiaPrima.id)) && [linkedFlavor, linkedTopping, linkedSauce].filter(Boolean).length !== 1) {
              saleValidationError = "Revisá el sabor, topping o salsa de la receta antes de vender.";
              return null;
            }
            const cantidad = consumoUnitario * itemCantidad;
            const activeBucket = linkedFlavor ? controls.find("bucket", linkedFlavor.id) : null;
            if (linkedFlavor && !activeBucket) {
              saleValidationError = `No se puede vender ${producto.nombre}: el sabor ${linkedFlavor.nombre} de la receta no tiene balde abierto.`;
              return null;
            }
            const activeToppingControl = linkedTopping ? controls.find("topping", linkedTopping.id) : null;
            if (linkedTopping && !activeToppingControl) {
              saleValidationError = `No se puede vender ${producto.nombre}: el topping ${linkedTopping.nombre} de la receta no esta abierto.`;
              return null;
            }
            const activeSauceControl = linkedSauce ? controls.find("sauce", linkedSauce.id) : null;
            if (linkedSauce && !activeSauceControl) {
              saleValidationError = `No se puede vender ${producto.nombre}: la salsa ${linkedSauce.nombre} de la receta no esta abierta.`;
              return null;
            }
            if (linkedFlavor && available.bucket(linkedFlavor.id) < cantidad) {
              saleValidationError = `No hay stock suficiente del sabor ${linkedFlavor.nombre} para vender ${producto.nombre}.`;
              return null;
            }
            if (linkedTopping && available.topping(linkedTopping.id) < cantidad) {
              saleValidationError = `No hay stock suficiente del topping ${linkedTopping.nombre} para vender ${producto.nombre}.`;
              return null;
            }
            if (linkedSauce && available.sauce(linkedSauce.id) < cantidad) {
              saleValidationError = `No hay stock suficiente de la salsa ${linkedSauce.nombre} para vender ${producto.nombre}.`;
              return null;
            }
            const bucketControl = activeBucket ? ensureConsumableControlSnapshot("bucket", activeBucket) : null;
            const toppingControl = activeToppingControl ? ensureConsumableControlSnapshot("topping", activeToppingControl) : null;
            const sauceControl = activeSauceControl ? ensureConsumableControlSnapshot("sauce", activeSauceControl) : null;
            const provisionalControl = bucketControl || toppingControl || sauceControl;
            const provisionalCosts = provisionalControl ? getControlCostValues(provisionalControl, false) : null;
            const normalizedLink = linkedFlavor
              ? { type: "flavor", id: linkedFlavor.id, name: linkedFlavor.nombre }
              : linkedTopping
                ? { type: "topping", id: linkedTopping.id, name: linkedTopping.nombre }
                : linkedSauce
                  ? { type: "sauce", id: linkedSauce.id, name: linkedSauce.nombre }
                  : null;
            return {
              id: materiaPrima.id,
              nombre: materiaPrima.nombre,
              cantidad,
              linkedType: normalizedLink ? normalizedLink.type : null,
              linkedId: normalizedLink ? normalizedLink.id : null,
              linkedName: normalizedLink ? normalizedLink.name : null,
              flavorId: linkedFlavor ? linkedFlavor.id : null,
              flavorName: linkedFlavor ? linkedFlavor.nombre : null,
              toppingId: linkedTopping ? linkedTopping.id : null,
              toppingName: linkedTopping ? linkedTopping.nombre : null,
              sauceId: linkedSauce ? linkedSauce.id : null,
              sauceName: linkedSauce ? linkedSauce.nombre : null,
              baldeControlId: activeBucket ? activeBucket.id : null,
              toppingControlId: activeToppingControl ? activeToppingControl.id : null,
              sauceControlId: activeSauceControl ? activeSauceControl.id : null,
              costoUnitarioProvisional: provisionalCosts ? provisionalCosts.unitCost : null,
              costoTotalProvisional: provisionalCosts ? provisionalCosts.totalForQuantity(cantidad) : null,
              costoUnitarioFinal: null,
              costoTotalFinal: null,
              costoEstado: normalizedLink ? "provisional" : null
            };
          });

          if (normalizedIngredientes.some(ingredient => ingredient === null)) {
            return null;
          }

          const insufficientIngredient = normalizedIngredientes.find(ingredient => {
            const materiaPrima = productos.find(entry => String(entry.id) === String(ingredient.id));
            return !materiaPrima || Number(materiaPrima.stock || 0) < Number(ingredient.cantidad || 0);
          });
          if (insufficientIngredient) {
            return null;
          }
        }

        if (requiresFlavorControl) {
          const missingActiveBucket = groupedSabores.find(flavor => !controls.find("bucket", flavor.id));
          if (missingActiveBucket) {
            return null;
          }

          const insufficientFlavorStock = groupedSabores.find(flavor => {
            const materiaPrimaFlavor = productos.find(entry => String(entry.id) === String(flavor.materiaPrimaId));
            return !materiaPrimaFlavor || Number(materiaPrimaFlavor.stock || 0) < Number(flavor.porciones || 0);
          });

          if (insufficientFlavorStock) {
            return null;
          }
        }

        const normalizedAdicionales = itemAdicionales.map(adicional => {
          const tipoRaw = String(adicional?.tipo || "").trim().toLowerCase();
          const tipo = tipoRaw === "topping-incluido" ? "topping-incluido" : tipoRaw === "topping" ? "topping" : tipoRaw === "extra" ? "extra" : "";
          const adicionalId = adicional?.id !== undefined && adicional?.id !== null ? String(adicional.id) : "";
          const toppingRegistrado = tipo === "topping" || tipo === "topping-incluido" || tipo === "extra"
            ? (adicionalId
              ? toppings.find(entry => String(entry.id) === adicionalId)
              : toppings.find(entry => entry.nombre.toLowerCase() === String(adicional?.nombre || "").trim().toLowerCase()))
            : null;
          const sauceRegistrada = tipo === "extra"
            ? (adicionalId
              ? salsas.find(entry => String(entry.id) === adicionalId)
              : salsas.find(entry => entry.nombre.toLowerCase() === String(adicional?.nombre || "").trim().toLowerCase()))
            : null;
          const nombre = toppingRegistrado ? toppingRegistrado.nombre : sauceRegistrada ? sauceRegistrada.nombre : String(adicional?.nombre || "").trim();
          const cantidad = Number(adicional?.cantidad);
          const precio = tipo === "topping-incluido" ? 0 : Number(adicional?.precio);

          if (!tipo || !nombre || !Number.isInteger(cantidad) || cantidad <= 0 || !Number.isFinite(precio) || precio < 0) {
            return null;
          }

          if ((tipo === "topping" || tipo === "topping-incluido") && !toppingRegistrado) {
            return null;
          }

          if (toppingRegistrado) {
            const activeToppingControl = controls.find("topping", toppingRegistrado.id);
            if (!activeToppingControl) {
              return null;
            }

            if (available.topping(toppingRegistrado.id) < cantidad) {
              return null;
            }

            ensureConsumableControlSnapshot("topping", activeToppingControl);
            const provisionalCosts = getControlCostValues(activeToppingControl, false);
            return {
              id: toppingRegistrado.id,
              tipo,
              nombre,
              cantidad,
              precio,
              materiaPrimaId: toppingRegistrado.materiaPrimaId,
              materiaPrimaNombre: toppingRegistrado.materiaPrimaNombre,
              toppingControlId: activeToppingControl.id,
              sauceControlId: null,
              addonCategory: "topping",
              costoUnitarioProvisional: provisionalCosts.unitCost,
              costoTotalProvisional: provisionalCosts.totalForQuantity(cantidad),
              costoUnitarioFinal: null,
              costoTotalFinal: null,
              costoEstado: "provisional"
            };
          }

          if (sauceRegistrada) {
            const activeSauceControl = controls.find("sauce", sauceRegistrada.id);
            if (!activeSauceControl) {
              return null;
            }

            if (available.sauce(sauceRegistrada.id) < cantidad) {
              return null;
            }

            ensureConsumableControlSnapshot("sauce", activeSauceControl);
            const provisionalCosts = getControlCostValues(activeSauceControl, false);
            return {
              id: sauceRegistrada.id,
              tipo,
              nombre,
              cantidad,
              precio,
              materiaPrimaId: sauceRegistrada.materiaPrimaId,
              materiaPrimaNombre: sauceRegistrada.materiaPrimaNombre,
              toppingControlId: null,
              sauceControlId: activeSauceControl.id,
              addonCategory: "sauce",
              costoUnitarioProvisional: provisionalCosts.unitCost,
              costoTotalProvisional: provisionalCosts.totalForQuantity(cantidad),
              costoUnitarioFinal: null,
              costoTotalFinal: null,
              costoEstado: "provisional"
            };
          }

          const materiaPrimaExtraId = adicional?.materiaPrimaId !== undefined && adicional?.materiaPrimaId !== null ? String(adicional.materiaPrimaId) : "";
          const materiaPrimaExtra = materiaPrimaExtraId
            ? productos.find(entry => String(entry.id) === materiaPrimaExtraId)
            : null;
          if (!materiaPrimaExtra) {
            return null;
          }

          const materiaPrimaMode = getProductInventoryMode(materiaPrimaExtra);
          if (materiaPrimaMode !== "materia-prima" || Number(materiaPrimaExtra.stock || 0) < cantidad) {
            return null;
          }

          const linkedFlavors = sabores.filter(flavor => String(flavor.materiaPrimaId || "") === String(materiaPrimaExtra.id));
          const linkedToppings = toppings.filter(topping => String(topping.materiaPrimaId || "") === String(materiaPrimaExtra.id));
          const linkedSauces = salsas.filter(sauce => String(sauce.materiaPrimaId || "") === String(materiaPrimaExtra.id));
          const selectedFlavorId = adicional?.flavorId !== undefined && adicional?.flavorId !== null ? String(adicional.flavorId).trim() : "";
          const selectedToppingId = adicional?.toppingId !== undefined && adicional?.toppingId !== null ? String(adicional.toppingId).trim() : "";
          const selectedSauceId = adicional?.sauceId !== undefined && adicional?.sauceId !== null ? String(adicional.sauceId).trim() : "";
          const requiresLink = linkedFlavors.length || linkedToppings.length || linkedSauces.length;
          const selectedLinksCount = [selectedFlavorId, selectedToppingId, selectedSauceId].filter(Boolean).length;

          if (requiresLink && selectedLinksCount !== 1) {
            return null;
          }

          const selectedFlavor = selectedFlavorId
            ? linkedFlavors.find(flavor => String(flavor.id) === selectedFlavorId) || null
            : null;
          const selectedTopping = selectedToppingId
            ? linkedToppings.find(topping => String(topping.id) === selectedToppingId) || null
            : null;
          const selectedSauce = selectedSauceId
            ? linkedSauces.find(sauce => String(sauce.id) === selectedSauceId) || null
            : null;

          if ((selectedFlavorId && !selectedFlavor)
            || (selectedToppingId && !selectedTopping)
            || (selectedSauceId && !selectedSauce)) {
            return null;
          }

          const activeBucket = selectedFlavor ? controls.find("bucket", selectedFlavor.id) : null;
          if (selectedFlavor && (!activeBucket || available.bucket(selectedFlavor.id) < cantidad)) {
            return null;
          }

          const activeToppingControl = selectedTopping ? controls.find("topping", selectedTopping.id) : null;
          if (selectedTopping && (!activeToppingControl || available.topping(selectedTopping.id) < cantidad)) {
            return null;
          }

          const activeSauceControl = selectedSauce ? controls.find("sauce", selectedSauce.id) : null;
          if (selectedSauce && (!activeSauceControl || available.sauce(selectedSauce.id) < cantidad)) {
            return null;
          }

          if (activeToppingControl) {
            ensureConsumableControlSnapshot("topping", activeToppingControl);
          }
          if (activeSauceControl) {
            ensureConsumableControlSnapshot("sauce", activeSauceControl);
          }

          const linkedType = selectedFlavor ? "flavor" : selectedTopping ? "topping" : selectedSauce ? "sauce" : null;
          const linkedId = selectedFlavor ? selectedFlavor.id : selectedTopping ? selectedTopping.id : selectedSauce ? selectedSauce.id : null;
          const linkedName = selectedFlavor ? selectedFlavor.nombre : selectedTopping ? selectedTopping.nombre : selectedSauce ? selectedSauce.nombre : null;
          const toppingCosts = activeToppingControl ? getControlCostValues(activeToppingControl, false) : null;
          const sauceCosts = activeSauceControl ? getControlCostValues(activeSauceControl, false) : null;

          return {
            id: selectedTopping ? selectedTopping.id : selectedSauce ? selectedSauce.id : null,
            tipo,
            nombre,
            cantidad,
            precio,
            materiaPrimaId: materiaPrimaExtra.id,
            materiaPrimaNombre: materiaPrimaExtra.nombre,
            flavorId: selectedFlavor ? selectedFlavor.id : null,
            flavorName: selectedFlavor ? selectedFlavor.nombre : null,
            toppingId: selectedTopping ? selectedTopping.id : null,
            toppingName: selectedTopping ? selectedTopping.nombre : null,
            sauceId: selectedSauce ? selectedSauce.id : null,
            sauceName: selectedSauce ? selectedSauce.nombre : null,
            linkedType,
            linkedId,
            linkedName,
            baldeControlId: activeBucket ? activeBucket.id : null,
            toppingControlId: activeToppingControl ? activeToppingControl.id : null,
            sauceControlId: activeSauceControl ? activeSauceControl.id : null,
            addonCategory: selectedFlavor ? "flavor" : selectedTopping ? "topping" : selectedSauce ? "sauce" : "materia-prima",
            costoUnitarioProvisional: toppingCosts ? toppingCosts.unitCost : sauceCosts ? sauceCosts.unitCost : null,
            costoTotalProvisional: toppingCosts
              ? toppingCosts.totalForQuantity(cantidad)
              : sauceCosts
                ? sauceCosts.totalForQuantity(cantidad)
                : null,
            costoUnitarioFinal: null,
            costoTotalFinal: null,
            costoEstado: toppingCosts || sauceCosts ? "provisional" : "pendiente"
          };
        });

        if (normalizedAdicionales.some(adicional => adicional === null)) {
          return null;
        }

        return {
          id: producto.id,
          nombre: producto.nombre,
          modoControl: inventoryMode,
          cantidad: itemCantidad,
          precio: itemPrecio,
          componentes: requiresFreeComponents ? normalizedComponentes : [],
          ingredientes: normalizedIngredientes,
          pelotasPorUnidad: requiresFlavorControl ? pelotasPorUnidad : null,
          adicionales: normalizedAdicionales,
          sabores: groupedSabores.map(flavor => {
            const activeBucket = controls.find("bucket", flavor.id);
            const bucketControl = activeBucket ? ensureConsumableControlSnapshot("bucket", activeBucket) : null;
            const provisionalCosts = getControlCostValues(bucketControl, false);
            return {
              ...flavor,
              baldeControlId: activeBucket ? activeBucket.id : null,
              costoUnitarioProvisional: activeBucket ? provisionalCosts.unitCost : null,
              costoTotalProvisional: activeBucket ? provisionalCosts.totalForQuantity(flavor.porciones) : null,
              costoUnitarioFinal: null,
              costoTotalFinal: null,
              costoEstado: activeBucket ? "provisional" : "pendiente"
            };
          })
        };
      });

      if (validatedItems.some(item => item === null)) {
        return res.status(400).json({ error: saleValidationError || "Cada item debe tener producto válido, stock suficiente, cantidad y precio." });
      }

      const invalidAggregatedStock = validateAggregatedStockConsumption(productos, validatedItems);
      if (invalidAggregatedStock) {
        return res.status(400).json({
          error: `Stock insuficiente para ${invalidAggregatedStock.productName}. Disponible: ${invalidAggregatedStock.availableStock}, requerido: ${invalidAggregatedStock.requiredStock}.`
        });
      }

      const componentConsumptionById = new Map();
      validatedItems.forEach(item => {
        (item.componentes || []).forEach(component => {
          const key = String(component.id || "");
          componentConsumptionById.set(key, (componentConsumptionById.get(key) || 0) + Number(component.cantidadTotal || 0));
        });
      });
      const invalidComponentStock = Array.from(componentConsumptionById.entries()).some(([componentId, totalQuantity]) => {
        const componentProduct = productos.find(entry => String(entry.id) === componentId);
        return !componentProduct || Number(componentProduct.stock || 0) < totalQuantity;
      });
      if (invalidComponentStock) {
        return res.status(400).json({ error: "Uno o más componentes personalizados no tienen stock suficiente." });
      }

      const totalFactura = validatedItems.reduce((sum, item) => {
        const addonsTotal = Array.isArray(item.adicionales)
          ? item.adicionales.reduce((addonsSum, adicional) => addonsSum + Number(adicional.cantidad || 0) * Number(adicional.precio || 0), 0)
          : 0;
        const componentsTotal = Array.isArray(item.componentes)
          ? item.componentes.reduce((componentSum, component) => componentSum + Number(component.cantidad || 0) * Number(component.precio || 0) * Number(item.cantidad || 0), 0)
          : 0;
        return sum + item.cantidad * item.precio + addonsTotal + componentsTotal;
      }, 0);
      if (!Number.isFinite(totalFactura)) return res.status(400).json({ error: "Total de venta fuera de rango." });
      if (normalizedPaymentType === "contado" && normalizedCashReceived + 1e-7 < totalFactura) {
        return res.status(400).json({ error: "El monto recibido debe cubrir el total de la factura." });
      }

      const settlement = normalizedPaymentType === "contado"
        ? paymentDetails(normalizedPaymentMethod, totalFactura, normalizedCashReceived, payload.paymentBreakdown, getCurrentFundSettings().cardRate)
        : {};
      controls.split(validatedItems);
      const layers = planStockLayers({ products: getProductos(), movements: getInventoryMovements(),
        targets: [...getSabores(), ...getToppings(), ...getSalsas()],
        sales: getVentas(), purchases: getCompras(), collection: collections.inventoryMovements });
      const consumedLayers = [];
      // Validation included the reserved portions. Only fresh consumption changes stock.
      const persisted = getProductos();
      productos.forEach((p, index) => { p.stock = persisted[index].stock; });
      const groups = { bucket: baldesControl, sauce: sauceControls, topping: toppingControls };
      for (const item of validatedItems) {
        const counted = new Set();
        for (const { productId, quantity, link, entry } of saleConsumption([item])) {
          const kind = Object.keys(specs).find(k => entry[specs[k][1]]);
          const id = kind && entry[specs[kind][1]];
          const reserved = controls.reserve(entry, quantity);
          const parts = reserved || layers.take(productId, quantity, link)?.consumedLayers;
          if (!parts) return res.status(409).json({ error: "El saldo no coincide con las entradas de inventario. Revisá el Kardex." });
          if (daily && parts.some(part => part.date && dayOf(part.date) > fecha)) {
            return res.status(409).json({ error: "Las existencias disponibles ingresaron después de la fecha seleccionada. Revisa el Kardex." });
          }
          if (!reserved) {
            const p = productos.find(p => String(p.id) === productId);
            if (p.stock < quantity - 1e-7) return res.status(400).json({ error: "Stock insuficiente para la venta." });
            p.stock = Math.max(p.stock - quantity, 0);
          }
          if (kind) {
            const control = groups[kind].find(c => c.id === id);
            control.porcionesVendidas += quantity;
            if (!counted.has(control)) control.ventasAsociadas += 1;
            counted.add(control);
          }
          consumedLayers.push(...parts.map(p => kind ? { ...p, controlKind: kind, controlId: id } : p));
        }
      }

      const venta = {
        id: "fv-" + crypto.createHash("sha256").update(normalizedDocument.toUpperCase()).digest("hex"),
        consumedLayers,
        ...(controls.audit.length ? { ajustesCierre: controls.audit } : {}),
        ...settlement,
        ...(daily ? { daily: payload.daily } : {}),
        createdBy: req.authUser.id,
        documento: normalizedDocument,
        cliente: String(cliente).trim(),
        fecha: parsedDate.toISOString(),
        paymentType: normalizedPaymentType,
        originalPaymentType: normalizedPaymentType,
        paymentMethod: normalizedPaymentMethod,
        paymentReference: normalizedPaymentType === "contado" ? (normalizedPaymentReference || null) : null,
        dueDate: normalizedPaymentType === "credito" && parsedDueDate ? parsedDueDate.toISOString() : null,
        cashReceived: normalizedPaymentType === "contado" ? normalizedCashReceived : null,
        cashChange: normalizedPaymentType === "contado" ? Math.max(0, normalizedCashReceived - totalFactura) : null,
        paidAt: normalizedPaymentType === "contado" ? parsedDate.toISOString() : null,
        paymentHistory: normalizedPaymentType === "contado"
          ? [{
            id: crypto.randomUUID(),
            amount: totalFactura,
            date: parsedDate.toISOString(),
            paymentMethod: normalizedPaymentMethod,
            paymentReference: normalizedPaymentReference || null,
            note: "Pago inicial de venta",
            account: getAccountFromPaymentMethod(normalizedPaymentMethod),
            createdAt: parsedDate.toISOString()
          }]
          : [],
        totalAmount: totalFactura,
        totalPaid: normalizedPaymentType === "contado" ? totalFactura : 0,
        balanceDue: normalizedPaymentType === "credito" ? totalFactura : 0,
        status: normalizedPaymentType === "credito" ? "pendiente" : "pagada",
        items: validatedItems
      };
      ensureSaleFinancialState(venta);
      ventas.push(venta);
      await commitBatch([
        ...controls.finish(),
        revisionWrite(),
        ...layers.operations(),
        ...productos.map(producto => ({ type: "set", collection: collections.productos, id: producto.id, data: producto })),
        ...baldesControl.map(bucket => ({ type: "set", collection: collections.baldesControl, id: bucket.id, data: bucket })),
        ...toppingControls.map(control => ({ type: "set", collection: collections.toppingControls, id: control.id, data: control })),
        ...sauceControls.map(control => ({ type: "set", collection: collections.sauceControls, id: control.id, data: control })),
        { type: "create", collection: collections.ventas, id: venta.id, data: venta }
      ]);
      res.status(201).json({ message: "Venta registrada.", venta });
    }

    app.get("/ventas", asyncHandler(async (req, res) => {
      await hydrateStore([collections.ventas], { forceRefresh: true });
      res.json(getVentas().map(venta => ensureSaleFinancialState(venta)));
    }));

    app.post("/ventas/:id/pagar", asyncHandler(async (req, res) => {
      await refreshSales(hydrateStore, collections);
      await hydrateStore();
      const { id } = req.params;
      if (!id || typeof id !== "string" || !id.trim()) {
        return res.status(400).json({ error: "ID inválido" });
      }
      const venta = getVentas().find(item => String(item.id) === String(id));

      if (!venta) {
        return res.status(404).json({ error: "Venta no encontrada." });
      }
      if (isCancelledSale(venta)) {
        return res.status(400).json({ error: "No se puede aplicar pago a una venta anulada." });
      }

      if (venta.daily || venta.paymentMethod === "mixto") {
        return res.status(409).json({ error: "Para corregir un desglose, anula el registro y vuelve a ingresarlo." });
      }
      const currentPaymentType = String(venta.paymentType || "").toLowerCase();
      const originalPaymentType = String(venta.originalPaymentType || venta.paymentType || "").toLowerCase();
      const isCreditSale = currentPaymentType === "credito" || originalPaymentType === "credito";
      const isCashSale = currentPaymentType === "contado" || originalPaymentType === "contado";

      if (!isCreditSale && !isCashSale) {
        return res.status(400).json({ error: "Solo se pueden aplicar o editar pagos de ventas registradas a crédito o contado." });
      }

      const paymentMethod = String(req.body?.paymentMethod || "").trim().toLowerCase();
      const paymentReference = String(req.body?.paymentReference || "").trim();
      const paidAt = req.body?.paidAt ? new Date(req.body.paidAt) : new Date();

      if (!paymentMethod) {
        return res.status(400).json({ error: "El método de pago es obligatorio." });
      }
      if (!creditPaymentMethods.includes(paymentMethod)) {
        return res.status(400).json({ error: "Método de pago inválido" });
      }

      if (Number.isNaN(paidAt.getTime())) {
        return res.status(400).json({ error: "La fecha de pago no es válida." });
      }

      if (["transferencia", "tarjeta"].includes(paymentMethod) && !paymentReference) {
        return res.status(400).json({ error: "La referencia es obligatoria para tarjeta o transferencia." });
      }

      ensureSaleFinancialState(venta);
      const totalAmount = Number(venta.totalAmount || calculateSaleInvoiceTotal(venta));
      const existingPaymentHistory = Array.isArray(venta.paymentHistory) ? venta.paymentHistory : [];
      const requestedPaymentEntryId = String(req.body?.paymentEntryId || "").trim();
      const existingPayment = isCreditSale && requestedPaymentEntryId
        ? existingPaymentHistory.find(entry => String(entry.id) === requestedPaymentEntryId) || null
        : null;
      const paymentAmount = isCreditSale
        ? Number(req.body?.amount)
        : totalAmount;

      const operation = invoicePayment(req, venta, "venta", paymentAmount, paymentMethod, paymentReference, paidAt, requestedPaymentEntryId);
      if (operation.status) return res.status(operation.status).json(operation.body);

      if (requestedPaymentEntryId && isCreditSale && !existingPayment) {
        return res.status(404).json({ error: "No se encontró el abono seleccionado para esta venta." });
      }

      if (isCreditSale) {
        if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
          return res.status(400).json({ error: "El monto del abono debe ser mayor a cero." });
        }
        const maxAllowedAmount = existingPayment
          ? Number(venta.balanceDue || 0) + Number(existingPayment.amount || 0)
          : Number(venta.balanceDue || 0);
        if (paymentAmount - maxAllowedAmount > 0.0001) {
          return res.status(400).json({ error: "El abono no puede ser mayor que el saldo pendiente." });
        }
      }

      const currentCashReceived = Number(venta.cashReceived);
      const currentCashChange = Number(venta.cashChange);
      operation.record();
      // Collections have their own sequence within the unique sales invoice.
      const paymentIndex = existingPayment ? existingPaymentHistory.indexOf(existingPayment)
        : isCashSale ? 0 : existingPaymentHistory.length;
      const receiptNumber = paymentMethod === "efectivo"
        ? (existingPaymentHistory[paymentIndex]?.receiptNumber || "COB-" + venta.documento + "-" + String(paymentIndex + 1).padStart(3, "0"))
        : null;
      const resolvedPaymentReference = paymentMethod === "efectivo"
        ? receiptNumber
        : (paymentReference || null);

      venta.originalPaymentType = originalPaymentType || (isCashSale ? "contado" : "credito");
      venta.paymentType = isCashSale ? "contado" : "credito";
      venta.cashReceived = Number.isFinite(currentCashReceived) && currentCashReceived >= 0 ? currentCashReceived : totalAmount;
      venta.cashChange = Number.isFinite(currentCashChange) && currentCashChange >= 0 ? currentCashChange : 0;
      venta.paymentHistory = isCashSale
        ? [{
          id: crypto.randomUUID(),
          amount: totalAmount,
          date: paidAt.toISOString(),
          paymentMethod,
          paymentReference: resolvedPaymentReference,
          receiptNumber,
          note: "Pago actualizado de venta de contado",
          account: getAccountFromPaymentMethod(paymentMethod),
          createdAt: new Date().toISOString()
        }]
        : existingPayment
          ? existingPaymentHistory.map(entry => String(entry.id) === String(existingPayment.id)
            ? {
              id: existingPayment.id || crypto.randomUUID(),
              amount: paymentAmount,
              date: paidAt.toISOString(),
              paymentMethod,
              paymentReference: resolvedPaymentReference,
              receiptNumber,
              note: existingPayment.note || "Abono a venta a crédito",
              account: getAccountFromPaymentMethod(paymentMethod),
              createdAt: existingPayment.createdAt || new Date().toISOString(),
              updatedAt: new Date().toISOString()
            }
            : entry)
          : [
            ...(Array.isArray(venta.paymentHistory) ? venta.paymentHistory : []),
            {
              id: crypto.randomUUID(),
              amount: paymentAmount,
              date: paidAt.toISOString(),
              paymentMethod,
              paymentReference: resolvedPaymentReference,
              receiptNumber,
              note: "Abono a venta a crédito",
              account: getAccountFromPaymentMethod(paymentMethod),
              createdAt: new Date().toISOString()
            }
          ];

      const paymentEntryId = isCashSale ? venta.paymentHistory[0].id
        : existingPayment?.id || venta.paymentHistory.at(-1).id;
      ensureSaleFinancialState(venta);

      if (isCashSale) {
        Object.assign(venta, paymentDetails(paymentMethod, totalAmount, totalAmount, null, venta.paymentBreakdown?.tarjeta
          ? venta.cardRate : getCurrentFundSettings().cardRate));
      }
      await commitBatch([revisionWrite(), { type: "set", collection: collections.ventas, id: venta.id, data: venta }]);
      res.json({
        paymentEntryId,
        message: isCashSale
          ? "Pago actualizado correctamente."
          : existingPayment
            ? venta.balanceDue <= 0
              ? "Abono actualizado y cuenta saldada correctamente."
              : "Abono actualizado correctamente."
            : venta.balanceDue <= 0
              ? "Abono aplicado y cuenta saldada correctamente."
              : "Abono aplicado correctamente.",
        venta
      });
    }));

    app.post("/ventas/:id/anular", asyncHandler(async (req, res) => {
      await refreshSales(hydrateStore, collections);
      await hydrateStore([collections.productos, collections.baldesControl, collections.toppingControls,
        collections.sauceControls, collections.inventoryMovements, collections.compras], { forceRefresh: true });
      const { id } = req.params;
      if (!id || typeof id !== "string" || !id.trim()) {
        return res.status(400).json({ error: "ID inválido" });
      }

      const productos = getProductos();
      const baldesControl = getBaldesControl();
      const toppingControls = getToppingControls();
      const sauceControls = getSauceControls();
      const venta = getVentas().find(item => String(item.id) === String(id));

      if (!venta) {
        return res.status(404).json({ error: "Venta no encontrada." });
      }
      if (isCancelledSale(venta)) {
        return res.status(400).json({ error: "La venta ya fue anulada." });
      }

      const affectedProducts = new Map();
      const affectedBuckets = new Map();
      const affectedToppingControls = new Map();
      const affectedSauceControls = new Map();

      const groups = { bucket: baldesControl, topping: toppingControls, sauce: sauceControls };
      const affected = { bucket: affectedBuckets, topping: affectedToppingControls, sauce: affectedSauceControls };
      for (const item of Array.isArray(venta.items) ? venta.items : []) {
        const producto = productos.find(entry => String(entry.id) === String(item.id));
        const modoControl = item.modoControl || getProductInventoryMode(producto);
        const counted = new Set();
        for (const { productId, quantity, entry } of saleConsumption([{ ...item, modoControl }])) {
          addStock(productos, productId, quantity, affectedProducts);
          const kind = Object.keys(specs).find(k => entry[specs[k][1]]);
          if (!kind) continue;
          const id = entry[specs[kind][1]];
          decrementControlMetric(groups[kind], id, "porcionesVendidas", quantity, affected[kind]);
          const key = kind + ":" + id;
          if (counted.has(key)) continue;
          decrementControlMetric(groups[kind], id, "ventasAsociadas", 1, affected[kind]);
          counted.add(key);
        }
      }

      const layers = planStockLayers({ products: productos, movements: getInventoryMovements(),
        sales: getVentas(), purchases: getCompras(), collection: collections.inventoryMovements });
      const closureOps = [];
      const restoreRefs = [];
      const changes = new Map();
      for (const part of venta.consumedLayers || []) {
        const c = groups[part.controlKind]?.find(c => c.id === part.controlId);
        if (!c?.cierreDefinitivoDesde) {
          restoreRefs.push(part);
          continue;
        }
        // A voided sale from an empty container goes back to its closure, never to a new container.
        const movement = getInventoryMovements().find(m => m.controlKind === part.controlKind && m.controlId === c.id);
        if (!movement) return res.status(409).json({ error: "Revisá el movimiento de cierre antes de anular." });
        const p = productos.find(p => String(p.id) === String(part.productId));
        p.stock -= part.quantity;
        movement.consumedLayers.push(part);
        movement.cantidad += part.quantity;
        movement.saldoAnterior = movement.saldoNuevo + movement.cantidad;
        changes.set(c, part.controlKind);
      }
      layers.restore(restoreRefs);
      venta.cancelledBy = req.authUser.id;
      venta.status = "anulada";
      venta.cancelledAt = new Date().toISOString();
      venta.cancelledReason = String(req.body?.reason || "").trim() || "Anulada desde la app";
      venta.paymentHistory = [];
      venta.totalPaid = 0;
      venta.balanceDue = 0;
      venta.paidAt = null;
      venta.paymentReference = null;
      ensureSaleFinancialState(venta);
      for (const [c, kind] of changes) {
        closureOps.push(...settle(kind, c, getInventoryMovements(), collections, applyFinalCostToSalesForControl));
      }

      await commitBatch([
        revisionWrite(), ...closureOps,
        ...layers.operations(),
        ...Array.from(affectedProducts.values()).map(producto => ({ type: "set", collection: collections.productos, id: producto.id, data: producto })),
        ...Array.from(affectedBuckets.values()).map(bucket => ({ type: "set", collection: collections.baldesControl, id: bucket.id, data: bucket })),
        ...Array.from(affectedToppingControls.values()).map(control => ({ type: "set", collection: collections.toppingControls, id: control.id, data: control })),
        ...Array.from(affectedSauceControls.values()).map(control => ({ type: "set", collection: collections.sauceControls, id: control.id, data: control })),
        { type: "set", collection: collections.ventas, id: venta.id, data: venta }
      ]);
      res.json({ message: "Venta anulada y stock restaurado correctamente.", venta });
    }));
  }

  return {
    registerSalesRoutes
  };
}

module.exports = {
  createSalesHandlers
};
