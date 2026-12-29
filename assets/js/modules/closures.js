const local = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Managua' });
const day = value => /T00:00:00.000Z$/.test(value) ? value.slice(0, 10) : local.format(new Date(value));
const deadline = new Intl.DateTimeFormat('es-NI', {
  timeZone: 'America/Managua', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
});

export function closureStatus(c) {
  if (c.estado === 'pendiente') return '<span class="status-chip pending">Pendiente</span><br><small>Hasta ' +
    deadline.format(new Date(c.cierreDefinitivoDesde)) + '</small>';
  if (c.estado === 'revision') return '<span class="status-chip pending">Revisar · sin ventas</span>';
  return c.estado === 'abierto' ? '<span class="status-chip pending">Abierto</span>' :
    '<span class="status-chip success">Cerrado</span>';
}

export function saleReserve(list, field, id) {
  const date = document.getElementById('sale-date').value;
  return list.filter(c => c[field] === id && c.cierreDefinitivoDesde && day(c.fechaApertura) <= date &&
    day(c.fechaCierre) >= date).reduce((n,c) => n + Math.max(0,c.rendimientoTeorico - c.porcionesVendidas),0);
}

export async function submitSale(endpoint, body) {
  const send = () => fetch(endpoint, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  let response = await send();
  let result = await response.json();
  if (response.status === 409 && result.requiresClosureReason) {
    const reason = window.prompt('Esta jornada ya tiene un cierre definitivo. Se recalcularán los costos de las ventas asociadas. Escribí el motivo para confirmar el ajuste.');
    if (!reason?.trim()) throw new Error('Ajuste cancelado. La venta no se registró.');
    body.closureReason = reason.trim();
    response = await send();
    result = await response.json();
  }
  return { response, result };
}

let timer;
export function watchClosures(state, refresh) {
  clearTimeout(timer);
  const all = [...state.bucketControls, ...state.toppingControls, ...state.sauceControls];
  const warnings = all.filter(c => c.estado === 'revision');
  const alert = document.getElementById('closure-alert');
  alert.hidden = warnings.length === 0;
  alert.textContent = warnings.length ? 'Revisá los cierres sin ventas en Catálogos · ' +
    warnings.map(c => c.saborNombre || c.toppingNombre || c.sauceNombre).join(', ') : '';
  const due = Math.min(...all.filter(c => c.estado === 'pendiente').map(c => Date.parse(c.cierreDefinitivoDesde)));
  if (Number.isFinite(due)) {
    timer = setTimeout(() => {
      if (state.auth.user && !document.body.classList.contains('auth-locked')) refresh();
    }, Math.max(15000, due - Date.now() + 5500));
  }
}
