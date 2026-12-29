const { check, dayOf } = require("./shift");

const specs = {
  bucket: ["saborId", "baldeControlId", "saborNombre"],
  topping: ["toppingId", "toppingControlId", "toppingNombre"],
  sauce: ["sauceId", "sauceControlId", "sauceNombre"]
};
const write = (collection, data) => ({ type: "set", collection, id: data.id, data });

function settle(kind, control, movements, collections, applyCosts, now = Date.now()) {
  const sold = Number(control.porcionesVendidas);
  const due = now >= Date.parse(control.cierreDefinitivoDesde);
  const final = due && sold > 0;
  const movement = movements.find(m => m.controlId === control.id && m.controlKind === kind);
  control.estado = !due ? "pendiente" : final ? "cerrado" : "revision";
  control.costoEstado = final ? "final" : "provisional";
  control.rendimientoReal = final ? sold : null;
  control.costoPorcionFinal = final ? Number(control.costoAperturaTotal) / sold : null;
  control.mermaReal = final ? Math.max(control.rendimientoTeorico - sold, 0) : null;
  const ops = [];
  if (movement) {
    movement.estadoCierre = control.estado;
    movement.observacion = (final ? "Diferencia de rendimiento" : due ? "Revisar cierre sin ventas" : "Pendiente de consolidación")
      + " · " + control[specs[kind][2]];
    ops.push(write(collections.inventoryMovements, movement));
  }
  if (final) {
    check(Number.isFinite(control.costoPorcionFinal), "Revisá el costo de apertura.");
    for (const sale of applyCosts(kind, control)) ops.push(write(collections.ventas, sale));
  }
  return ops;
}

// Physical closure already took these portions out of stock. Move their original
// FIFO references to the invoice rather than consuming the next container.
function transfer(refs, quantity) {
  const parts = [];
  for (const ref of refs) {
    if (quantity <= 1e-7) break;
    const n = Math.min(ref.quantity, quantity);
    if (!(n > 0)) continue;
    parts.push({ ...ref, quantity: n, totalCost: n * ref.unitCost });
    ref.quantity -= n;
    ref.totalCost = ref.quantity * ref.unitCost;
    quantity -= n;
  }
  check(quantity <= 1e-7, "El cierre no coincide con las capas de inventario.", 409);
  return parts;
}

function saleControls({ groups, date, daily, user, reason, products, movements, collections, applyCosts }) {
  const options = new Map(), byId = new Map(), used = new Map(), affected = new Map();
  const reserves = new Map(), now = Date.now();
  const key = (kind, id) => kind + ":" + id;
  const past = date < dayOf(new Date(now));
  const stock = products.map(p => ({ ...p }));
  const closed = new Map(movements.filter(m => m.tipo === "cierre-control").map(m => [key(m.controlKind, m.controlId), m]));
  for (const [kind, controls] of Object.entries(groups)) {
    for (const c of controls) {
      const open = c.estado === "abierto";
      if (!open && (!c.cierreDefinitivoDesde || date > dayOf(c.fechaCierre))) continue;
      if (dayOf(c.fechaApertura) > date) continue;
      const k = key(kind, c[specs[kind][0]]);
      if (!options.has(k)) options.set(k, []);
      const move = closed.get(key(kind, c.id));
      const capacity = open
        ? Math.max(0, Number(c.rendimientoTeorico || 0) - Number(c.porcionesVendidas || 0))
        : Number(move?.cantidad || 0);
      if (!open && capacity <= 0) continue;
      if (!open) {
        reserves.set(k, (reserves.get(k) || 0) + capacity);
        const p = stock.find(p => String(p.id) === String(c.materiaPrimaId));
        if (p) p.stock = Number(p.stock) + capacity;
      }
      const row = { c, kind, move, capacity, open, k };
      options.get(k).push(row);
      byId.set(key(kind, c.id), row);
    }
  }
  for (const list of options.values()) {
    list.sort((a, b) => (!daily && !past && Number(b.open) - Number(a.open))
      || Date.parse(a.c.fechaApertura) - Date.parse(b.c.fechaApertura)
      || Number(a.open) - Number(b.open)
      || String(a.c.registradoEn || "").localeCompare(String(b.c.registradoEn || ""))
      || String(a.c.fechaCierre || "").localeCompare(String(b.c.fechaCierre || "")));
  }
  const audit = [];
  function allocate(entry, field, multiplier = 1) {
    const kind = Object.keys(specs).find(k => entry[specs[k][1]]);
    if (!kind) return [entry];
    const controlField = specs[kind][1];
    const first = byId.get(key(kind, entry[controlField]));
    check(first, "Revisá la fecha de apertura del envase.", 409);
    const list = options.get(first.k);
    let left = Number(entry[field]);
    const result = [];
    for (const row of list) {
      if (left <= 1e-7) break;
      const { c, open, capacity } = row;
      check(String(c.materiaPrimaId) === String(entry.materiaPrimaId || entry.id),
        "El insumo cambió desde la apertura. Revisá el vínculo antes de vender.", 409);
      const n = Math.min(left, capacity - (used.get(c) || 0));
      if (n <= 1e-7) continue;
      if (!open) {
        const late = now >= Date.parse(c.cierreDefinitivoDesde);
        if (late) {
          check(user.role === "admin", "El plazo venció. Un administrador debe autorizar la venta atrasada.", 403);
          if (typeof reason !== "string" || !reason.trim() || reason.length > 300) {
            const message = "Indicá el motivo del ajuste de cierre definitivo (máximo 300 caracteres).";
            throw Object.assign(new Error(message), { status: 409, publicMessage: message, requiresClosureReason: true });
          }
        }
        affected.set(c, row);
        audit.push({ controlId: c.id, kind, porciones: n, estimado: list.length > 1,
          fecha: new Date(now).toISOString(), usuario: user.id, motivo: late ? reason.trim() : "Dentro del plazo",
          costoAnterior: c.costoPorcionFinal ?? null });
      }
      const cost = Number(c.costoPorcionProvisional || 0);
      const part = { ...entry, [field]: n, [controlField]: c.id,
        costoUnitarioProvisional: cost, costoTotalProvisional: cost * n,
        costoEstado: "provisional", costoUnitarioFinal: null, costoTotalFinal: null };
      if (field === "cantidadTotal") part.cantidad = n / multiplier;
      result.push(part);
      used.set(c, (used.get(c) || 0) + n);
      left -= n;
    }
    check(left <= 1e-7, list.some(row => row.open)
      ? "Las porciones superan el saldo del envase. Revisá las cantidades y las aperturas."
      : "Las porciones superan el saldo reservado del cierre. Revisá la jornada.", 409);
    return result;
  }
  return {
    stock, audit,
    find(kind, id) {
      const first = options.get(key(kind, id))?.[0];
      if (!first && groups[kind].some(c => c[specs[kind][0]] === id && c.estado === "abierto")) {
        check(false, "El control abierto no corresponde a la fecha de la hoja. Revisá la apertura.", 409);
      }
      return first?.c;
    },
    extra: (kind, id) => reserves.get(key(kind, id)) || 0,
    split(items) {
      for (const item of items) {
        for (const [group, field] of [["ingredientes","cantidad"],["sabores","porciones"],["adicionales","cantidad"],["componentes","cantidadTotal"]]) {
          if (item[group]) item[group] = item[group].flatMap(entry => allocate(entry, field, item.cantidad));
        }
      }
    },
    reserve(entry, quantity) {
      for (const [c, row] of affected) {
        if (entry[specs[row.kind][1]] !== c.id) continue;
        const m = row.move;
        const parts = transfer(m.consumedLayers, quantity);
        m.consumedLayers = m.consumedLayers.filter(ref => ref.quantity > 1e-7);
        m.cantidad = Math.max(0, m.cantidad - quantity);
        m.saldoAnterior = m.saldoNuevo + m.cantidad;
        return parts;
      }
      return null;
    },
    finish() {
      const ops = [];
      for (const [c, row] of affected) {
        ops.push(...settle(row.kind, c, movements, collections, applyCosts));
        for (const a of audit) if (a.controlId === c.id && a.kind === row.kind) a.costoNuevo = c.costoPorcionFinal;
      }
      return ops;
    }
  };
}

module.exports = { settle, saleControls, specs, write };
