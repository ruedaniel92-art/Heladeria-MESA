export function convertOpening(quantity, unitCost, yieldPerPack, packs) {
  const multiplier = packs ? Number(yieldPerPack) : 1;
  if (!Number.isFinite(multiplier) || multiplier < 1) throw new Error('Revisa el rendimiento del envase.');
  return { quantity: quantity * multiplier, unitCost: unitCost / multiplier };
}

export function setupOpening(findProduct) {
  const field = suffix => document.getElementById('inventory-initial-' + suffix);
  const packs = field('packs');
  function amounts() {
    const product = findProduct(field('product').value);
    return convertOpening(Number(field('quantity').value), Number(field('unit-cost').value),
      product?.rendimientoPorCompra, packs.checked);
  }
  function refresh(reset = false) {
    const product = findProduct(field('product').value);
    const eligible = product?.tipo === 'materia prima' && product.rendimientoPorCompra > 1;
    if (reset || !eligible || packs.dataset.product !== field('product').value) packs.checked = false;
    packs.dataset.product = field('product').value;
    field('pack-mode').hidden = !eligible;
    document.querySelector('label[for="inventory-initial-quantity"]').textContent =
      packs.checked ? 'Envases' : eligible ? 'Porciones' : 'Cantidad';
    document.querySelector('label[for="inventory-initial-unit-cost"]').textContent =
      packs.checked ? 'Costo por envase' : eligible ? 'Costo por porción' : 'Costo unitario';
    const { quantity, unitCost } = amounts();
    field('conversion').textContent = !eligible ? '' :
      '1 envase = ' + product.rendimientoPorCompra + ' porciones · ' + Number(quantity.toFixed(4)) +
      ' porciones a C$' + unitCost.toFixed(4) + ' · Total C$' + (quantity * unitCost).toFixed(2);
  }
  packs.addEventListener('change', () => refresh());
  for (const key of ['quantity', 'unit-cost']) field(key).addEventListener('input', () => refresh());
  return { amounts, refresh };
}

export function renderOpeningReview(state) {
  const review = document.getElementById('opening-review');
  review.replaceChildren();
  review.hidden = state.auth.user?.role !== 'admin';
  if (review.hidden) return;
  const products = new Map(state.productos.map(p => [String(p.id), p]));
  const notes = [];
  const waste = [];
  for (const p of products.values()) {
    if (p.tipo !== 'materia prima' && !(p.precio > 0)) notes.push(p.nombre + ' · Revisar precio de venta.');
    if (p.stock < 0) notes.push(p.nombre + ' · Saldo negativo de ' + p.stock + '.');
  }
  for (const m of state.inventoryMovements) {
    const product = products.get(String(m.productoId));
    const name = [product?.nombre || m.productoNombre, m.flavorName || m.toppingName || m.sauceName].filter(Boolean).join(' · ');
    if (m.tipo === 'inventario-inicial') {
      if (!(m.costoUnitario > 0)) notes.push(name + ' · Carga inicial sin costo.');
      if (product?.rendimientoPorCompra > 1 && m.cantidad < product.rendimientoPorCompra) {
        notes.push(name + ' · Se registraron ' + m.cantidad + ' porciones. Un envase rinde ' +
          product.rendimientoPorCompra + '. Si era un envase parcial, el saldo puede ser correcto.');
      }
    } else if (m.tipo === 'cierre-control' && (!m.estadoCierre || m.estadoCierre === 'cerrado') && m.cantidad > 0) {
      const cost = m.consumedLayers?.reduce((sum, l) => sum + Number(l.totalCost), 0);
      waste.push(String(m.fecha).slice(0, 10) + ' · ' + name + ' · ' + m.cantidad + ' porciones · ' +
        (m.consumedLayers?.length && Number.isFinite(cost) ? 'C$' + cost.toFixed(2) : 'Sin costo histórico'));
    }
  }
  const summary = document.createElement('summary');
  summary.textContent = 'Revisión de apertura · ' + notes.length + ' avisos';
  review.append(summary);
  function section(label, rows) {
    const title = document.createElement('strong');
    title.textContent = label;
    const list = document.createElement('ul');
    for (const row of rows) {
      const li = document.createElement('li');
      li.textContent = row;
      list.append(li);
    }
    review.append(title, list);
  }
  section('Precios, costos y unidades', notes.length ? notes : ['Sin alertas en los registros cargados.']);
  if (waste.length) section('Últimas mermas de cierre ya descontadas', waste.sort().reverse().slice(0, 10));
}
