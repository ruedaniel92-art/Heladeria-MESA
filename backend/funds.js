function validMoney(raw, amount) {
  return (typeof raw === "number" || (typeof raw === "string" && /^\d+(?:\.\d{1,2})?$/.test(raw.trim())))
    && Number.isFinite(amount) && amount >= 0 && Number.isSafeInteger(Math.round(amount * 100))
    && Math.round(amount * 100) / 100 === amount;
}

function createFundHandlers({
  app,
  asyncHandler,
  collections,
  commitBatch,
  getCurrentFundSettings,
  getFundTransfers,
  hydrateStore,
  normalizeFundAccount,
  normalizeNonNegativeAmount,
  saveRecord,
  setFundSettings
}) {
  function registerFundRoutes() {
    app.get("/efectivo/traslados", asyncHandler(async (req, res) => {
      await hydrateStore([collections.fundTransfers], { forceRefresh: true });
      const sortedTransfers = getFundTransfers()
        .slice()
        .sort((left, right) => new Date(right.fecha || right.createdAt || 0) - new Date(left.fecha || left.createdAt || 0));
      res.json(sortedTransfers);
    }));

    app.get("/efectivo/configuracion", asyncHandler(async (req, res) => {
      await hydrateStore([collections.fundSettings], { forceRefresh: true });
      res.json(getCurrentFundSettings());
    }));

    app.post("/efectivo/configuracion", asyncHandler(async (req, res) => {
      await hydrateStore([collections.fundSettings], { forceRefresh: true });

      const openingCashBalance = normalizeNonNegativeAmount(req.body?.openingCashBalance);
      const openingBankBalance = normalizeNonNegativeAmount(req.body?.openingBankBalance);
      const minimumCashReserve = normalizeNonNegativeAmount(req.body?.minimumCashReserve);

      if (!validMoney(req.body?.openingCashBalance, openingCashBalance)
        || !validMoney(req.body?.openingBankBalance, openingBankBalance)
        || !validMoney(req.body?.minimumCashReserve, minimumCashReserve)) {
        return res.status(400).json({ error: "Los saldos iniciales y el fondo mínimo deben ser números no negativos con hasta dos decimales." });
      }

      const currentSettings = getCurrentFundSettings();
      const closureHours = req.body?.closureHours ?? currentSettings.closureHours ?? 48;
      if (![0, 24, 48, 72].includes(closureHours)) return res.status(400).json({ error: "Plazo de cierre inválido." });
      if (closureHours !== currentSettings.closureHours && req.authUser.role !== "admin") {
        return res.status(403).json({ error: "Solo Administración puede cambiar el plazo de cierre." });
      }
      const cardRate = req.body?.cardRate ?? currentSettings.cardRate ?? 0;
      if (typeof cardRate !== "number" || !Number.isFinite(cardRate) || cardRate < 0 || cardRate > 100 || Number(cardRate.toFixed(2)) !== cardRate) {
        return res.status(400).json({ error: "Revisa el porcentaje de comisión del POS." });
      }
      const now = new Date().toISOString();
      const nextSettings = {
        ...currentSettings,
        id: currentSettings.id || "main",
        openingCashBalance,
        openingBankBalance,
        minimumCashReserve,
        cardRate,
        closureHours,
        createdAt: currentSettings.createdAt || now,
        updatedAt: now
      };

      setFundSettings([nextSettings]);
      await saveRecord(collections.fundSettings, nextSettings);
      res.json({ message: "Configuración de efectivo y bancos guardada correctamente.", settings: nextSettings });
    }));

    app.post("/efectivo/traslados", asyncHandler(async (req, res) => {
      const operationId = req.body?.operationId;
      const fromAccount = normalizeFundAccount(req.body?.fromAccount);
      const toAccount = normalizeFundAccount(req.body?.toAccount);
      const amount = Number(req.body?.amount);
      const transferDate = req.body?.fecha ? new Date(req.body.fecha) : new Date();
      const description = String(req.body?.description || "").trim();
      const reference = String(req.body?.reference || "").trim();
      const note = String(req.body?.note || "").trim();

      if (!fromAccount || !toAccount) {
        return res.status(400).json({ error: "Debes seleccionar una cuenta origen y una cuenta destino válidas." });
      }
      if (fromAccount === toAccount) {
        return res.status(400).json({ error: "El origen y el destino del traslado deben ser distintos." });
      }
      if (!validMoney(req.body?.amount, amount) || amount <= 0) {
        return res.status(400).json({ error: "El monto del traslado debe ser mayor a cero y tener hasta dos decimales." });
      }
      if (Number.isNaN(transferDate.getTime())) {
        return res.status(400).json({ error: "La fecha del traslado no es válida." });
      }

      if (typeof operationId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(operationId)) {
        return res.status(400).json({ error: "Falta el identificador de traslado. Actualizá la página." });
      }
      const id = "transfer-" + operationId.toLowerCase();
      const details = {
        fromAccount, toAccount, amount,
        description: description || `Traslado de ${fromAccount} a ${toAccount}`,
        reference: reference || null, note: note || null
      };
      const requestedDate = req.body.fecha ? transferDate.toISOString() : null;
      const fingerprint = require("node:crypto").createHash("sha256")
        .update(JSON.stringify(["transfer-v1",req.authUser.id,requestedDate,details])).digest("hex");
      const replay = prior => {
        if (prior.fingerprint !== fingerprint) {
          return res.status(409).json({ error: "El traslado ya se registró con otros datos. Revisá el historial." });
        }
        return res.json({ message:"Traslado ya registrado.", transfer:prior });
      };
      const lookup = async () => {
        await hydrateStore([collections.fundTransfers], { forceRefresh:true });
        return getFundTransfers().find(t => t.id === id);
      };
      const prior = await lookup();
      if (prior) return replay(prior);
      const now = new Date().toISOString();
      const transfer = { id, ...details, fecha:transferDate.toISOString(), fingerprint, createdAt:now, updatedAt:now };
      try {
        await commitBatch([{ type:"create", collection:collections.fundTransfers, id, data:transfer }]);
      } catch (error) {
        if (error.status === 409) {
          const existing = await lookup();
          if (existing) return replay(existing);
        }
        throw error;
      }
      res.status(201).json({ message: "Traslado de fondos registrado correctamente.", transfer });
    }));
  }

  return { registerFundRoutes };
}

module.exports = { createFundHandlers };
