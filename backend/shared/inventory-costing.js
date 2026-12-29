function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function getSortTime(value) {
  const timestamp = new Date(value || 0).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function buildPepsLayers(entries = []) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry, index) => {
      const quantity = toNumber(entry?.originalQuantity ?? entry?.quantity ?? entry?.cantidad);
      const totalCostRaw = entry?.originalValue ?? entry?.totalCost ?? entry?.costoTotal;
      const unitCost = totalCostRaw !== undefined && totalCostRaw !== null && quantity > 0
        ? toNumber(totalCostRaw) / quantity
        : toNumber(entry?.unitCost ?? entry?.costoUnitario);
      const originalValue = quantity * unitCost;
      const remainingQuantity = entry?.remainingQuantity !== undefined && entry?.remainingQuantity !== null
        ? toNumber(entry.remainingQuantity)
        : quantity;
      const remainingValue = entry?.remainingValue !== undefined && entry?.remainingValue !== null
        ? toNumber(entry.remainingValue)
        : remainingQuantity * unitCost;

      return {
        layerKey: String(entry?.layerKey || entry?.id || entry?.key || `layer-${index}`),
        sourceId: entry?.sourceId || entry?.id || null,
        date: entry?.date || entry?.fecha || null,
        originalQuantity: quantity,
        originalValue,
        remainingQuantity,
        remainingValue,
        unitCost,
        originalIndex: index
      };
    })
    .filter(layer => layer.originalQuantity > 0)
    .sort((left, right) => {
      const leftTime = getSortTime(left.date);
      const rightTime = getSortTime(right.date);
      if (leftTime !== rightTime) {
        return leftTime - rightTime;
      }
      return left.originalIndex - right.originalIndex;
    });
}

function cloneLayer(layer, index) {
  return {
    ...layer,
    layerKey: String(layer?.layerKey || layer?.id || layer?.key || `layer-${index}`),
    date: layer?.date || layer?.fecha || null,
    originalQuantity: toNumber(layer?.originalQuantity ?? layer?.quantity ?? layer?.cantidad),
    originalValue: toNumber(layer?.originalValue ?? layer?.totalCost ?? layer?.costoTotal),
    remainingQuantity: toNumber(layer?.remainingQuantity ?? layer?.quantity ?? layer?.cantidad),
    remainingValue: toNumber(layer?.remainingValue ?? layer?.totalCost ?? layer?.costoTotal),
    unitCost: toNumber(layer?.unitCost ?? layer?.costoUnitario),
    originalIndex: Number.isInteger(layer?.originalIndex) ? layer.originalIndex : index
  };
}

function sortLayers(layers) {
  return layers.slice().sort((left, right) => {
    const leftTime = getSortTime(left.date);
    const rightTime = getSortTime(right.date);
    if (leftTime !== rightTime) {
      return leftTime - rightTime;
    }
    return Number(left.originalIndex || 0) - Number(right.originalIndex || 0);
  });
}

function consumePepsLayers(layers = [], quantity) {
  const requestedQuantity = toNumber(quantity);
  const nextLayers = sortLayers((Array.isArray(layers) ? layers : []).map(cloneLayer));
  const availableQuantity = nextLayers.reduce((sum, layer) => sum + Math.max(toNumber(layer.remainingQuantity), 0), 0);

  if (requestedQuantity <= 0) {
    return {
      ok: false,
      error: "La cantidad a consumir debe ser mayor a cero.",
      requiredQuantity: requestedQuantity,
      availableQuantity,
      layers: nextLayers,
      consumedLayers: []
    };
  }

  if (availableQuantity + 0.0000001 < requestedQuantity) {
    return {
      ok: false,
      error: "Stock insuficiente para consumir por PEPS.",
      requiredQuantity: requestedQuantity,
      availableQuantity,
      layers: nextLayers,
      consumedLayers: []
    };
  }

  let remainingToConsume = requestedQuantity;
  let totalCost = 0;
  const consumedLayers = [];

  nextLayers.forEach(layer => {
    if (remainingToConsume <= 0) {
      return;
    }

    const layerQuantity = Math.max(toNumber(layer.remainingQuantity), 0);
    const layerValue = Math.max(toNumber(layer.remainingValue), 0);
    if (layerQuantity <= 0) {
      return;
    }

    const consumedQuantity = Math.min(layerQuantity, remainingToConsume);
    const unitCost = layerValue / layerQuantity;
    const consumedCost = consumedQuantity * unitCost;

    layer.remainingQuantity = layerQuantity - consumedQuantity;
    layer.remainingValue = layerValue - consumedCost;
    totalCost += consumedCost;
    remainingToConsume -= consumedQuantity;

    consumedLayers.push({
      layerKey: layer.layerKey,
      sourceId: layer.sourceId || null,
      date: layer.date || null,
      quantity: consumedQuantity,
      unitCost,
      totalCost: consumedCost
    });
  });

  return {
    ok: true,
    layers: nextLayers,
    consumedLayers,
    totalQuantity: requestedQuantity,
    totalCost,
    unitCost: totalCost / requestedQuantity,
    remainingQuantity: remainingToConsume
  };
}

function applyPepsMovements(movements = []) {
  let layers = [];
  const results = [];
  const sortedMovements = (Array.isArray(movements) ? movements : [])
    .map((movement, index) => ({ ...movement, originalIndex: index }))
    .sort((left, right) => {
      const leftTime = getSortTime(left.date || left.fecha);
      const rightTime = getSortTime(right.date || right.fecha);
      if (leftTime !== rightTime) {
        return leftTime - rightTime;
      }
      return left.originalIndex - right.originalIndex;
    });

  for (const movement of sortedMovements) {
    const direction = String(movement.direction || movement.direccion || "").toLowerCase();
    if (direction === "entrada") {
      layers = buildPepsLayers([
        ...layers,
        {
          id: movement.id,
          layerKey: movement.layerKey || movement.id,
          date: movement.date || movement.fecha,
          quantity: movement.quantity ?? movement.cantidad,
          totalCost: movement.totalCost ?? movement.costoTotal,
          unitCost: movement.unitCost ?? movement.costoUnitario
        }
      ]);
      results.push({ ok: true, movement, layers });
      continue;
    }

    if (direction === "salida") {
      const consumption = consumePepsLayers(layers, movement.quantity ?? movement.cantidad);
      if (!consumption.ok) {
        return { ...consumption, failedMovement: movement, results };
      }
      layers = consumption.layers;
      results.push({ ok: true, movement, consumption, layers });
    }
  }

  return { ok: true, layers, results };
}

module.exports = {
  applyPepsMovements,
  buildPepsLayers,
  consumePepsLayers
};
