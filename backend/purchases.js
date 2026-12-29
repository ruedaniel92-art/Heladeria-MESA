const { invoicePayment } = require("./shared/invoice-payment");
const crypto = require("crypto");
const { isCancelledRecord } = require("./shared/status");

function createPurchaseHandlers({
  app,
  asyncHandler,
  buildNextOutgoingReceiptNumber,
  calculatePurchaseInvoiceTotal,
  collections,
  commitBatch,
  createDocId,
  creditPaymentMethods,
  ensurePurchaseFinancialState,
  getAccountFromPaymentMethod,
  getCompras,
  hasReimbursement,
  getInventoryMovements = () => [],
  getMateriaPrimaStockIncrement,
  getProductos,
  getSalsas,
  getSabores,
  getToppings,
  hydrateStore,
  isPurchasableProduct,
  syncPurchaseCardPendingPaymentOperations
}) {
  function isCancelledPurchase(compra) {
    return isCancelledRecord(compra);
  }

  function removeLinkedPurchasePaymentOperations(compra, operations) {
    (Array.isArray(compra?.paymentHistory) ? compra.paymentHistory : []).forEach(paymentEntry => {
      syncPurchaseCardPendingPaymentOperations(compra, {
        ...paymentEntry,
        paymentMethod: null
      }, operations);
    });
  }

  function isCanonicalPurchaseMovement(movement, compraId = null) {
    if (!movement || movement.isCanonical !== true || String(movement.sourceType || "").trim().toLowerCase() !== "compra") {
      return false;
    }
    if (compraId === null || compraId === undefined) {
      return true;
    }
    return String(movement.sourceId || "") === String(compraId);
  }

  function getMovementOriginalQuantity(movement) {
    return Number(movement.originalQuantity ?? movement.cantidad ?? 0);
  }

  function getMovementOriginalValue(movement) {
    return Number(movement.originalValue ?? movement.costoTotal ?? 0);
  }

  function hasConsumedCanonicalMovement(movement) {
    const originalQuantity = getMovementOriginalQuantity(movement);
    const remainingQuantity = Number(movement.remainingQuantity ?? originalQuantity);
    return remainingQuantity < originalQuantity - 0.0001;
  }

  function buildCanonicalPurchaseMovement({ compra, item, producto, itemIndex }) {
    const originalQuantity = getMateriaPrimaStockIncrement(producto, item.cantidad);
    const originalValue = Number(item.costo || 0) * Number(item.cantidad || 0);
    const unitCost = originalQuantity > 0 ? originalValue / originalQuantity : 0;
    const linkedName = item.flavorName || item.toppingName || item.sauceName || null;

    return {
      id: createDocId(collections.inventoryMovements),
      productoId: String(producto.id),
      productoNombre: String(producto.nombre || "").trim(),
      productoTipo: producto.modoControl || producto.tipo || producto.type || null,
      tipo: "compra-canonica",
      direccion: "entrada",
      cantidad: originalQuantity,
      fecha: compra.fecha,
      observacion: linkedName ? `Compra ${compra.documento} - ${linkedName}` : `Compra ${compra.documento}`,
      referencia: compra.documento,
      costoUnitario: unitCost,
      costoTotal: originalValue,
      originalQuantity,
      originalValue,
      remainingQuantity: originalQuantity,
      remainingValue: originalValue,
      sourceType: "compra",
      sourceId: compra.id,
      sourceDocument: compra.documento,
      sourceItemIndex: itemIndex,
      sourceItemId: `${compra.id}:${itemIndex}`,
      costMethod: "PEPS",
      costStatus: "final",
      isCanonical: true,
      status: "activo",
      flavorId: item.flavorId || null,
      flavorName: item.flavorName || null,
      toppingId: item.toppingId || null,
      toppingName: item.toppingName || null,
      sauceId: item.sauceId || null,
      sauceName: item.sauceName || null,
      linkedName,
      createdAt: new Date().toISOString()
    };
  }

  function cancelCanonicalPurchaseMovement(movement, reason) {
    movement.status = "anulada";
    movement.cancelledAt = new Date().toISOString();
    movement.cancelledReason = reason;
    movement.remainingQuantity = 0;
    movement.remainingValue = 0;
    movement.updatedAt = new Date().toISOString();
    return movement;
  }

  function registerPurchaseRoutes() {
    app.post("/compras", asyncHandler(async (req, res) => {
      await hydrateStore();
      const productos = getProductos();
      const compras = getCompras();
      const sabores = getSabores();
      const toppings = getToppings();
      const salsas = getSalsas();

      const { documento, proveedor, fecha, items, id, nombre, cantidad, costo, paymentType, paymentMethod, dueDate, cashOut, cashReceived, paymentReference } = req.body || {};
      const invoiceItems = Array.isArray(items)
        ? items
        : (id || nombre || cantidad !== undefined || costo !== undefined)
          ? [{ id, nombre, cantidad, costo }]
          : [];

      if (!String(documento || "").trim() || !String(proveedor || "").trim() || !fecha || !invoiceItems.length) {
        return res.status(400).json({ error: "Campos invÃ¡lidos. Documento, proveedor, fecha e items son obligatorios." });
      }

      const parsedDate = new Date(fecha);
      if (Number.isNaN(parsedDate.getTime())) {
        return res.status(400).json({ error: "La fecha de la compra no es vÃ¡lida." });
      }

      const invoiceKey = (supplier, document, date) => JSON.stringify([
        String(supplier).trim().toUpperCase(), String(document).trim().toUpperCase(), String(date).slice(0, 10)
      ]);
      const key = invoiceKey(proveedor, documento, parsedDate.toISOString());
      if (compras.some(c => invoiceKey(c.proveedor, c.documento, c.fecha) === key)) {
        return res.status(409).json({ error: "Ya se registro ese documento de compra para el proveedor y fecha." });
      }

      const normalizedPaymentType = String(paymentType || "").trim().toLowerCase();
      const normalizedPaymentMethod = String(paymentMethod || "").trim().toLowerCase();

      if (normalizedPaymentType === "contado" && ![...creditPaymentMethods, "mixto"].includes(normalizedPaymentMethod)) {
        return res.status(400).json({ error: "Metodo de pago invalido." });
      }
      if (!normalizedPaymentType || !normalizedPaymentMethod) {
        return res.status(400).json({ error: "Tipo de pago y mÃ©todo de pago son obligatorios." });
      }

      if (!["credito", "contado"].includes(normalizedPaymentType)) {
        return res.status(400).json({ error: "El tipo de pago debe ser credito o contado." });
      }

      if (normalizedPaymentType === "credito" && !dueDate) {
        return res.status(400).json({ error: "Fecha de vencimiento obligatoria para compras a crÃ©dito." });
      }

      const normalizedCashOut = cashOut === null || cashOut === undefined || cashOut === ""
        ? (cashReceived === null || cashReceived === undefined || cashReceived === "" ? null : Number(cashReceived))
        : Number(cashOut);
      const normalizedPaymentReference = String(paymentReference || "").trim();

      if (normalizedPaymentType === "contado" && (normalizedCashOut === null || !Number.isFinite(normalizedCashOut) || normalizedCashOut <= 0)) {
        return res.status(400).json({ error: "Monto de salida invÃ¡lido para compras de contado." });
      }

      if (normalizedPaymentType === "contado" && ["transferencia", "tarjeta"].includes(normalizedPaymentMethod) && !normalizedPaymentReference) {
        return res.status(400).json({ error: "La referencia es obligatoria para tarjeta o transferencia." });
      }

      const parsedDueDate = dueDate ? new Date(dueDate) : null;
      if (dueDate && Number.isNaN(parsedDueDate.getTime())) {
        return res.status(400).json({ error: "La fecha de vencimiento no es vÃ¡lida." });
      }

      const normalizedCashReceived = cashReceived === null || cashReceived === undefined || cashReceived === ""
        ? null
        : Number(cashReceived);

      const validatedItems = invoiceItems.map(item => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return null;
        const itemId = item.id !== undefined && item.id !== null ? String(item.id) : "";
        const itemNombre = String(item.nombre || "").trim();
        const itemCantidad = Number(item.cantidad);
        const itemCosto = Number(item.costo);
        const itemFlavorId = item.flavorId !== undefined && item.flavorId !== null ? String(item.flavorId).trim() : "";
        const itemToppingId = item.toppingId !== undefined && item.toppingId !== null ? String(item.toppingId).trim() : "";
        const itemSauceId = item.sauceId !== undefined && item.sauceId !== null ? String(item.sauceId).trim() : "";

        if ((!itemId && !itemNombre) || !Number.isFinite(itemCantidad) || itemCantidad <= 0 || !Number.isFinite(itemCosto) || itemCosto < 0) {
          return null;
        }

        const producto = itemId
          ? productos.find(p => String(p.id) === itemId)
          : productos.find(p => p.nombre.toLowerCase() === itemNombre.toLowerCase());

        if (!producto || !isPurchasableProduct(producto)) {
          return null;
        }

        const linkedFlavors = sabores.filter(flavor => String(flavor.materiaPrimaId || "") === String(producto.id));
        const linkedToppings = toppings.filter(topping => String(topping.materiaPrimaId || "") === String(producto.id));
        const linkedSauces = salsas.filter(sauce => String(sauce.materiaPrimaId || "") === String(producto.id));
        let selectedFlavor = null;
        let selectedTopping = null;
        let selectedSauce = null;
        if (linkedFlavors.length || linkedToppings.length || linkedSauces.length) {
          const selectedLinksCount = [itemFlavorId, itemToppingId, itemSauceId].filter(Boolean).length;
          if (selectedLinksCount !== 1) {
            return null;
          }

          if (itemFlavorId) {
            selectedFlavor = linkedFlavors.find(flavor => String(flavor.id) === itemFlavorId) || null;
            if (!selectedFlavor) {
              return null;
            }
          }

          if (itemToppingId) {
            selectedTopping = linkedToppings.find(topping => String(topping.id) === itemToppingId) || null;
            if (!selectedTopping) {
              return null;
            }
          }

          if (itemSauceId) {
            selectedSauce = linkedSauces.find(sauce => String(sauce.id) === itemSauceId) || null;
            if (!selectedSauce) {
              return null;
            }
          }

          if (!selectedFlavor && !selectedTopping && !selectedSauce) {
            return null;
          }
        }

        return {
          id: producto.id,
          nombre: producto.nombre,
          cantidad: itemCantidad,
          costo: itemCosto,
          flavorId: selectedFlavor ? selectedFlavor.id : null,
          flavorName: selectedFlavor ? selectedFlavor.nombre : null,
          toppingId: selectedTopping ? selectedTopping.id : null,
          toppingName: selectedTopping ? selectedTopping.nombre : null,
          sauceId: selectedSauce ? selectedSauce.id : null,
          sauceName: selectedSauce ? selectedSauce.nombre : null
        };
      });

      if (validatedItems.some(item => item === null)) {
        return res.status(400).json({ error: "Cada item debe tener producto vÃ¡lido, cantidad, precio y un sabor, topping o salsa/aderezo vÃ¡lido cuando la materia prima estÃ© vinculada." });
      }

      const totalAmount = validatedItems.reduce((sum, item) => sum + item.costo * item.cantidad, 0);
      if (!Number.isFinite(totalAmount) || (normalizedCashReceived !== null && !Number.isFinite(normalizedCashReceived))) {
        return res.status(400).json({ error: "Monto de compra fuera de rango." });
      }
      if (normalizedPaymentType === "contado" && normalizedCashOut + 1e-7 < totalAmount) {
        return res.status(400).json({ error: "El monto entregado debe cubrir el total de la compra." });
      }
      const balances = new Map();
      for (const item of validatedItems) {
        const product = productos.find(p => String(p.id) === String(item.id));
        const stock = balances.get(product) ?? Number(product.stock || 0);
        const next = stock + getMateriaPrimaStockIncrement(product, item.cantidad);
        if (!Number.isFinite(next)) return res.status(400).json({ error: "Saldo fuera de rango." });
        balances.set(product, next);
      }
      for (const [product, stock] of balances) product.stock = stock;
      const initialPaymentHistory = normalizedPaymentType === "contado"
        ? [{
          id: crypto.randomUUID(),
          amount: totalAmount,
          date: parsedDate.toISOString(),
          paymentMethod: normalizedPaymentMethod,
          paymentReference: normalizedPaymentReference || null,
          note: "Pago inicial de compra",
          account: getAccountFromPaymentMethod(normalizedPaymentMethod),
          createdAt: parsedDate.toISOString()
        }]
        : [];

      const compra = {
        id: "fc-" + crypto.createHash("sha256").update(key).digest("hex"),
        documento: String(documento).trim(),
        proveedor: String(proveedor).trim(),
        fecha: parsedDate.toISOString(),
        paymentType: normalizedPaymentType,
        originalPaymentType: normalizedPaymentType,
        paymentMethod: normalizedPaymentMethod,
        paymentReference: normalizedPaymentType === "contado" ? (normalizedPaymentReference || null) : null,
        dueDate: normalizedPaymentType === "credito" && parsedDueDate ? parsedDueDate.toISOString() : null,
        cashOut: normalizedPaymentType === "contado" ? normalizedCashOut : null,
        cashReceived: normalizedPaymentType === "contado" ? (normalizedCashReceived ?? normalizedCashOut) : null,
        cashChange: null,
        paidAt: normalizedPaymentType === "contado" ? parsedDate.toISOString() : null,
        paymentHistory: initialPaymentHistory,
        totalAmount,
        totalPaid: normalizedPaymentType === "contado" ? totalAmount : 0,
        balanceDue: normalizedPaymentType === "credito" ? totalAmount : 0,
        status: normalizedPaymentType === "credito" ? "pendiente" : "pagada",
        items: validatedItems
      };
      ensurePurchaseFinancialState(compra);
      compras.push(compra);
      const canonicalMovements = validatedItems.map((item, itemIndex) => {
        const producto = productos.find(p => String(p.id) === String(item.id));
        return producto ? buildCanonicalPurchaseMovement({ compra, item, producto, itemIndex }) : null;
      }).filter(Boolean);
      getInventoryMovements().push(...canonicalMovements);
      const purchaseOperations = [
        ...validatedItems.map(item => {
          const producto = productos.find(p => String(p.id) === String(item.id));
          return producto ? { type: "set", collection: collections.productos, id: producto.id, data: producto } : null;
        }),
        { type: "create", collection: collections.compras, id: compra.id, data: compra },
        ...canonicalMovements.map(movement => ({
          type: "set",
          collection: collections.inventoryMovements,
          id: movement.id,
          data: movement
        }))
      ];
      if (normalizedPaymentType === "contado") {
        initialPaymentHistory.forEach(paymentEntry => {
          syncPurchaseCardPendingPaymentOperations(compra, paymentEntry, purchaseOperations);
        });
      }
      await commitBatch([
        ...purchaseOperations
      ]);
      res.status(201).json({ message: "Compra registrada.", compra });
    }));

    app.get("/compras", asyncHandler(async (req, res) => {
      await hydrateStore([collections.compras], { forceRefresh: true });
      res.json(getCompras().map(compra => ensurePurchaseFinancialState(compra)));
    }));

    app.post("/compras/:id/pagar", asyncHandler(async (req, res) => {
      await hydrateStore(null, { forceRefresh: true });
      const compras = getCompras();
      const { id } = req.params;
      if (!id || typeof id !== "string" || !id.trim()) {
        return res.status(400).json({ error: "ID invÃ¡lido" });
      }
      const compra = compras.find(item => String(item.id) === String(id));

      if (!compra) {
        return res.status(404).json({ error: "Compra no encontrada." });
      }
      if (isCancelledPurchase(compra)) {
        return res.status(400).json({ error: "No se puede aplicar pago a una compra anulada." });
      }

      const currentPaymentType = String(compra.paymentType || "").toLowerCase();
      const originalPaymentType = String(compra.originalPaymentType || compra.paymentType || "").toLowerCase();
      const isCreditPurchase = currentPaymentType === "credito" || originalPaymentType === "credito";
      const isCashPurchase = currentPaymentType === "contado" || originalPaymentType === "contado";

      if (!isCreditPurchase && !isCashPurchase) {
        return res.status(400).json({ error: "Solo se pueden aplicar o editar pagos de compras registradas a crÃ©dito o contado." });
      }

      const paymentMethod = String(req.body?.paymentMethod || "").trim().toLowerCase();
      const paymentReference = String(req.body?.paymentReference || "").trim();
      const paidAt = req.body?.paidAt ? new Date(req.body.paidAt) : new Date();

      if (!paymentMethod) {
        return res.status(400).json({ error: "El mÃ©todo de pago es obligatorio." });
      }
      if (!creditPaymentMethods.includes(paymentMethod)) {
        return res.status(400).json({ error: "MÃ©todo de pago invÃ¡lido" });
      }

      if (Number.isNaN(paidAt.getTime())) {
        return res.status(400).json({ error: "La fecha de pago no es vÃ¡lida." });
      }

      if (["transferencia", "tarjeta"].includes(paymentMethod) && !paymentReference) {
        return res.status(400).json({ error: "La referencia es obligatoria para tarjeta o transferencia." });
      }

      ensurePurchaseFinancialState(compra);
      const totalAmount = Number(compra.totalAmount || calculatePurchaseInvoiceTotal(compra));
      const existingPaymentHistory = Array.isArray(compra.paymentHistory) ? compra.paymentHistory : [];
      const requestedPaymentEntryId = String(req.body?.paymentEntryId || "").trim();
      const existingPayment = isCreditPurchase && requestedPaymentEntryId
        ? existingPaymentHistory.find(entry => String(entry.id) === requestedPaymentEntryId) || null
        : null;
      const paymentAmount = isCreditPurchase
        ? Number(req.body?.amount)
        : totalAmount;

      const operation = invoicePayment(req, compra, "compra", paymentAmount, paymentMethod, paymentReference, paidAt, requestedPaymentEntryId);
      if (operation.status) return res.status(operation.status).json(operation.body);

      if (requestedPaymentEntryId && isCreditPurchase && !existingPayment) {
        return res.status(404).json({ error: "No se encontrÃ³ el abono seleccionado para esta compra." });
      }

      if (isCreditPurchase) {
        if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
          return res.status(400).json({ error: "El monto del abono debe ser mayor a cero." });
        }
        const maxAllowedAmount = existingPayment
          ? Number(compra.balanceDue || 0) + Number(existingPayment.amount || 0)
          : Number(compra.balanceDue || 0);
        if (paymentAmount - maxAllowedAmount > 0.0001) {
          return res.status(400).json({ error: "El abono no puede ser mayor que el saldo pendiente." });
        }
      }

      operation.record();
      const receiptNumber = paymentMethod === "efectivo"
        ? (existingPayment?.receiptNumber || buildNextOutgoingReceiptNumber())
        : null;
      const resolvedPaymentReference = paymentMethod === "efectivo"
        ? receiptNumber
        : (paymentReference || null);

      compra.originalPaymentType = originalPaymentType || (isCashPurchase ? "contado" : "credito");
      compra.paymentType = isCashPurchase ? "contado" : "credito";
      compra.cashOut = totalAmount;
      compra.cashReceived = totalAmount;
      compra.cashChange = 0;
      const cashPurchasePaymentId = existingPaymentHistory[0]?.id || crypto.randomUUID();
      compra.paymentHistory = isCashPurchase
        ? [{
          id: cashPurchasePaymentId,
          amount: totalAmount,
          date: paidAt.toISOString(),
          paymentMethod,
          paymentReference: resolvedPaymentReference,
          receiptNumber,
          note: "Pago actualizado de compra de contado",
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
              note: existingPayment.note || "Abono a compra a crÃ©dito",
              account: getAccountFromPaymentMethod(paymentMethod),
              createdAt: existingPayment.createdAt || new Date().toISOString(),
              updatedAt: new Date().toISOString()
            }
            : entry)
          : [
            ...(Array.isArray(compra.paymentHistory) ? compra.paymentHistory : []),
            {
              id: crypto.randomUUID(),
              amount: paymentAmount,
              date: paidAt.toISOString(),
              paymentMethod,
              paymentReference: resolvedPaymentReference,
              receiptNumber,
              note: "Abono a compra a crÃ©dito",
              account: getAccountFromPaymentMethod(paymentMethod),
              createdAt: new Date().toISOString()
            }
          ];

      const paymentEntryId = isCashPurchase ? compra.paymentHistory[0].id
        : existingPayment?.id || compra.paymentHistory.at(-1).id;
      ensurePurchaseFinancialState(compra);
      const purchaseOperations = [
        { type: "set", collection: collections.compras, id: compra.id, data: compra }
      ];
      const syncedPaymentEntries = Array.isArray(compra.paymentHistory) ? compra.paymentHistory : [];
      syncedPaymentEntries.forEach(paymentEntry => {
        syncPurchaseCardPendingPaymentOperations(compra, paymentEntry, purchaseOperations);
      });

      await commitBatch(purchaseOperations);
      res.json({
        paymentEntryId,
        message: isCashPurchase
          ? "Pago actualizado correctamente."
          : existingPayment
            ? compra.balanceDue <= 0
              ? "Abono actualizado y cuenta saldada correctamente."
              : "Abono actualizado correctamente."
            : compra.balanceDue <= 0
              ? "Abono aplicado y cuenta saldada correctamente."
              : "Abono aplicado correctamente.",
        compra
      });
    }));

    app.post("/compras/:id/anular", asyncHandler(async (req, res) => {
      await hydrateStore(null, { forceRefresh: true });
      const compras = getCompras();
      const productos = getProductos();
      const { id } = req.params;
      if (!id || typeof id !== "string" || !id.trim()) {
        return res.status(400).json({ error: "ID invÃƒÂ¡lido" });
      }

      const compra = compras.find(item => String(item.id) === String(id));
      if (!compra) {
        return res.status(404).json({ error: "Compra no encontrada." });
      }
      if (isCancelledPurchase(compra)) {
        return res.status(400).json({ error: "La compra ya fue anulada." });
      }

      if (hasReimbursement(compra.id)) {
        return res.status(409).json({ error: "No se puede anular una compra con pagos de tarjeta ya reembolsados." });
      }

      const canonicalMovements = getInventoryMovements()
        .filter(movement => isCanonicalPurchaseMovement(movement, compra.id))
        .filter(movement => String(movement.status || "activo").trim().toLowerCase() !== "anulada");
      if (canonicalMovements.some(hasConsumedCanonicalMovement)) {
        return res.status(409).json({ error: "No se puede anular la compra porque una o mas capas PEPS ya fueron consumidas." });
      }

      const reversals = [];
      const projectedStockByProductId = new Map();
      const invalidItem = (Array.isArray(compra.items) ? compra.items : []).find((item, itemIndex) => {
        const producto = productos.find(entry => String(entry.id) === String(item.id));
        if (!producto) {
          return true;
        }
        const layer = canonicalMovements.find(m => m.sourceItemIndex === itemIndex && String(m.productoId) === String(item.id));
        const quantityToReverse = layer ? getMovementOriginalQuantity(layer)
          : getMateriaPrimaStockIncrement(producto, Number(item.cantidad || 0));
        const productId = String(producto.id);
        const projectedStock = projectedStockByProductId.has(productId)
          ? projectedStockByProductId.get(productId)
          : Number(producto.stock || 0);
        if (projectedStock - quantityToReverse < -0.0001) {
          return true;
        }
        projectedStockByProductId.set(productId, projectedStock - quantityToReverse);
        reversals.push({ producto, quantityToReverse });
        return false;
      });

      if (invalidItem) {
        return res.status(400).json({ error: "No se puede anular la compra porque el stock actual no alcanza para revertirla." });
      }

      const affectedProducts = new Map();
      reversals.forEach(({ producto, quantityToReverse }) => {
        producto.stock = Number(producto.stock || 0) - quantityToReverse;
        affectedProducts.set(String(producto.id), producto);
      });

      const operations = Array.from(affectedProducts.values()).map(producto => ({
        type: "set",
        collection: collections.productos,
        id: producto.id,
        data: producto
      }));

      removeLinkedPurchasePaymentOperations(compra, operations);

      const cancelledReason = String(req.body?.reason || "").trim() || "Anulada desde la app";
      canonicalMovements.forEach(movement => {
        const originalQuantity = getMovementOriginalQuantity(movement);
        const originalValue = getMovementOriginalValue(movement);
        movement.originalQuantity = originalQuantity;
        movement.originalValue = originalValue;
        operations.push({
          type: "set",
          collection: collections.inventoryMovements,
          id: movement.id,
          data: cancelCanonicalPurchaseMovement(movement, cancelledReason)
        });
      });

      compra.status = "anulada";
      compra.cancelledAt = new Date().toISOString();
      compra.cancelledReason = cancelledReason;
      compra.paymentHistory = [];
      compra.totalPaid = 0;
      compra.balanceDue = 0;
      compra.paidAt = null;
      compra.paymentReference = null;
      ensurePurchaseFinancialState(compra);

      operations.push({ type: "set", collection: collections.compras, id: compra.id, data: compra });
      await commitBatch(operations);
      res.json({ message: "Compra anulada y stock revertido correctamente.", compra });
    }));
  }

  return { registerPurchaseRoutes };
}

module.exports = { createPurchaseHandlers };
