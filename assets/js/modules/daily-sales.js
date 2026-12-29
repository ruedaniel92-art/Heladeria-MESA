import { submitSale } from './closures.js';
const money = n => 'C$' + Number(n).toFixed(2);
const cents = n => Math.round(Number(n) * 100);
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Managua' }).format(new Date());

export function setupDailySales({ buildApiUrl, escapeHtml, refresh }) {
  const el = id => document.getElementById('daily-' + id);
  const dialog = el('dialog');
  const date = el('date');
  const form = el('form');
  const submit = el('submit');
  const status = el('status');
  let sheet, draft, rows = [], requestId = 0, saving = false, reviewing = false;
  const endpoint = buildApiUrl('/ventas/diaria');

  function renderRows(container, entries, extras = false) {
    const root = el(container);
    root.innerHTML = '<div class="daily-row"><small>Producto</small><small>Hoja</small><small>MESA</small><small>Faltan</small></div>';
    for (const entry of entries) {
      const label = (entry.kind === 'salsa' ? 'Salsa / aderezo · ' : entry.kind === 'topping' ? 'Topping · ' : '') + entry.name;
      const name = escapeHtml(label);
      const row = document.createElement('div');
      row.className = 'daily-row';
      const note = entry.custom ? 'Venta individual' : !entry.kind ? money(entry.price) : '';
      row.innerHTML = '<div>' + name + '<small>' + note + '</small></div>' +
        '<input type="number" inputmode="numeric" min="0" step="1" placeholder="0" aria-label="Hoja de ' + name + '" ' +
        (entry.custom ? 'disabled' : '') + '><span></span><strong></strong>' +
        (extras ? '<label hidden>Precio extra por unidad (C$)<input type="number" min="0" step="0.01" inputmode="decimal" placeholder="0"></label>' : '');
      const input = row.querySelector('input');
      input.value = entry.recorded || '';
      row.querySelector('span').textContent = entry.recorded;
      root.append(row);
      rows.push({ row, input, label, entry, price: row.querySelector('label input'), pending: row.querySelector('strong') });
    }
    if (!entries.length) root.textContent = 'Sin opciones en el catálogo.';
  }

  function renderReport() {
    const { report: r, catalog, choices } = sheet;
    const p = r.payments;
    el('report').textContent = [
      'En MESA · ' + r.individual + (r.individual === 1 ? ' individual · ' : ' individuales · ') +
        r.consolidated + (r.consolidated === 1 ? ' consolidada · ' : ' consolidadas · ') + money(r.total),
      'Efectivo ' + money(p.efectivo) + ' · Tarjeta ' + money(p.tarjeta) + ' · Transferencia ' + money(p.transferencia),
      'Comisión POS ' + money(r.fees) + ' · Neto de tarjeta ' + money(r.netCard) + (p.credito ? ' · Crédito ' + money(p.credito) : '')
    ].join('\n');
    const byName = (a,b) => a.name.localeCompare(b.name, 'es');
    renderRows('products', catalog.slice().sort(byName));
    renderRows('flavor-list', choices.filter(e => e.kind === 'sabor').sort(byName));
    renderRows('extra-list', choices.filter(e => e.kind !== 'sabor').sort(byName), true);
    el('card').value = p.tarjeta;
    el('transfer').value = p.transferencia;
    el('search').value = el('reference').value = '';
    el('extras').hidden = !choices.some(e => e.kind !== 'sabor');
    el('flavors').hidden = !choices.some(e => e.kind === 'sabor');
    el('extras').open = el('flavors').open = false;
  }

  function calculate() {
    const p = sheet.report.payments;
    const body = { date: sheet.report.date, version: sheet.version, products: [], options: [],
      card: Number(el('card').value), transfer: Number(el('transfer').value), reference: el('reference').value.trim() };
    const lines = [];
    let amount = 0, portions = 0, assigned = 0, count = 0, extras = 0;
    let error = p.sinDesglose ? 'Hay pagos previos sin desglose. Revisa el registro.' : '';
    for (const { input, entry, row, label, pending, price } of rows) {
      const total = Number(input.value);
      const diff = total - entry.recorded;
      const invalid = !Number.isSafeInteger(total) || diff < 0 || input.validity.badInput;
      if (invalid) error ||= 'Revisa el total de ' + label + '. Ya hay ' + entry.recorded + ' en MESA.';
      row.classList.toggle('daily-invalid', invalid);
      pending.textContent = invalid ? '!' : diff || '—';
      if (price) {
        price.parentElement.hidden = diff <= 0;
        price.disabled = diff <= 0;
      }
      if (invalid || !diff) continue;
      const value = entry.kind ? Number(price?.value || 0) : entry.price;
      if (entry.kind) {
        body.options.push({ key: entry.key, total, price: value });
        if (entry.kind === 'sabor') assigned += diff;
        else extras += diff;
      } else {
        if (!(value > 0)) error ||= 'Revisa el precio de ' + label + '.';
        body.products.push({ id: entry.id, total });
        count += diff;
        portions += entry.portions * diff;
      }
      amount += cents(value) * diff;
      lines.push(diff + ' × ' + label + (value ? ' · ' + money(value * diff) : ''));
    }
    el('count').textContent = portions || assigned ? '· ' + assigned + ' de ' + portions + ' porciones pendientes' : '';
    if (assigned !== portions) error ||= el('flavors').hidden ? 'Falta configurar los sabores.' : 'Revisa las porciones en Sabores.';
    const card = cents(body.card) - cents(p.tarjeta);
    const transfer = cents(body.transfer) - cents(p.transferencia);
    const cash = amount - card - transfer;
    const fee = Math.round(card * Math.round(sheet.cardRate * 100) / 10000);
    if (Math.min(card, transfer, cash) < 0) error ||= 'Los cobros no cuadran con lo registrado y lo pendiente.';
    const bank = card > 0 || transfer > 0;
    el('reference-field').hidden = !bank;
    el('reference').required = bank;
    if (!bank) body.reference = '';
    el('payment').textContent = error ? '' : 'Pendiente en efectivo ' + money(cash / 100) +
      ' · Tarjeta ' + money(card / 100) + ' · Transferencia ' + money(transfer / 100) +
      (card ? '\nPOS ' + sheet.cardRate + '% · Comisión ' + money(fee / 100) + ' · Neto tarjeta ' + money((card - fee) / 100) : '') +
      '\nEfectivo del día ' + money(p.efectivo + cash / 100) + ' · Venta del día ' + money(sheet.report.total + amount / 100);
    el('total').textContent = (count ? count + (count === 1 ? ' producto' : ' productos') : '') +
      (extras ? (count ? ' + ' : '') + extras + (extras === 1 ? ' adicional' : ' adicionales') : '') +
      (count || extras ? ' · ' + money(amount / 100) : '0 pendientes');
    status.textContent = error || (count || extras ? '' : 'Sin productos pendientes.');
    status.classList.toggle('daily-invalid', Boolean(error));
    submit.disabled = saving || !!error || !(count || extras);
    return { body, lines };
  }

  function review(on) {
    reviewing = on;
    el('body').hidden = on || !sheet;
    el('review').hidden = el('back').hidden = !on;
    date.disabled = el('yesterday').disabled = el('reload').disabled = on;
    submit.textContent = on ? 'Registrar pendientes' : 'Revisar';
    el('scroll').scrollTop = 0;
  }

  async function load() {
    if (saving) return;
    if (sheet && sheet.report.date === date.value) {
      draft = {
        date:date.value,
        rows:rows.filter(r => r.input.value !== String(r.entry.recorded || '') || r.price?.value)
          .map(r => ({ id:r.entry.key || r.entry.id, value:r.input.value, price:r.price?.value })),
        payments:['card','transfer','reference'].map(id => el(id).value)
      };
    } else if (draft?.date !== date.value) draft = null;
    const current = ++requestId;
    sheet = null;
    rows = [];
    review(false);
    submit.disabled = true;
    el('report').textContent = el('total').textContent = '';
    status.classList.remove('daily-invalid');
    status.textContent = 'Consultando la jornada…';
    if (!date.value || !date.validity.valid) {
      status.textContent = 'Seleccioná una fecha válida.';
      return;
    }
    try {
      el('reload').disabled = true;
      const response = await fetch(endpoint + '?fecha=' + encodeURIComponent(date.value), { cache: 'no-store' });
      const result = await response.json();
      if (current !== requestId || !dialog.open) return;
      if (!response.ok) throw new Error(result.error);
      sheet = result;
      renderReport();
      if (draft) {
        for (const row of rows) {
          const saved = draft.rows.find(item => item.id === (row.entry.key || row.entry.id));
          if (!saved) continue;
          row.input.value = saved.value;
          if (row.price) row.price.value = saved.price;
          if (row.entry.kind) el(row.entry.kind === 'sabor' ? 'flavors' : 'extras').open = true;
        }
        ['card','transfer','reference'].forEach((id,i) => { el(id).value = draft.payments[i]; });
        draft = null;
      }
      el('body').hidden = false;
      calculate();
    } catch (error) {
      if (current === requestId) status.textContent = error.message;
    } finally {
      if (current === requestId) el('reload').disabled = false;
    }
  }

  form.addEventListener('input', event => {
    if (sheet && event.target !== date && !saving) calculate();
  });
  el('search').oninput = () => {
    const term = el('search').value.toLowerCase().trim();
    for (const { row, entry } of rows) if (!entry.kind) row.hidden = !entry.name.toLowerCase().includes(term);
  };
  form.addEventListener('invalid', event => {
    const group = event.target.closest('details');
    if (group) group.open = true;
  }, true);
  form.onsubmit = async event => {
    event.preventDefault();
    if (!sheet || saving || sheet.report.date !== date.value) return;
    const { body, lines } = calculate();
    if (submit.disabled) return;
    if (!reviewing) {
      if ((el('reference').required && !body.reference)) {
        el('reference').focus();
        status.textContent = 'Indica la referencia o lote del día.';
        return;
      }
      el('review').textContent = ['Se registrará solo lo pendiente del ' + body.date.split('-').reverse().join('/'), ...lines,
        '', el('payment').textContent, body.reference,
        body.options.length ? 'Los sabores y adicionales se distribuyen para inventario como totales de la jornada.' : ''].filter(Boolean).join('\n');
      review(true);
      return;
    }
    saving = el('close').disabled = el('back').disabled = submit.disabled = true;
    status.textContent = 'Guardando…';
    const current = requestId;
    try {
      const { response, result } = await submitSale(endpoint, body);
      if (current !== requestId) return;
      if (!response.ok) throw new Error(result.error);
      sheet = null;
      review(false);
      el('report').textContent = 'Venta registrada · ' + result.venta.documento + ' · ' + money(result.venta.totalAmount);
      el('total').textContent = '';
      status.textContent = 'Guardado. Actualizá para ver el resumen del día.';
      await refresh();
    } catch (error) {
      if (current === requestId) {
        review(false);
        saving = false;
        if (sheet) calculate();
        status.textContent = sheet ? error.message + ' Verificá el registro antes de reintentar.' : 'Venta guardada. Actualizá el registro.';
        status.classList.add('daily-invalid');
      }
    } finally {
      saving = el('close').disabled = el('back').disabled = false;
    }
  };
  el('back').onclick = () => review(false);
  date.onchange = el('reload').onclick = load;
  el('yesterday').onclick = () => {
    date.value = today();
    date.stepDown();
    load();
  };
  el('open').onclick = () => {
    date.max = date.value = today();
    dialog.showModal();
    load();
  };
  el('close').onclick = () => dialog.close();
  dialog.oncancel = e => { if (saving) e.preventDefault(); };
  dialog.onclose = () => {
    requestId++;
    draft = null;
    rows = [];
    sheet = null;
    form.reset();
    for (const id of ['products', 'flavor-list', 'extra-list', 'review', 'report', 'status', 'total', 'payment']) el(id).replaceChildren();
  };
  new MutationObserver(() => {
    if (dialog.open && document.body.classList.contains('auth-locked')) dialog.close();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}
