import { createReader } from './reader.js';
import { code39, readFrame } from './barcodes.js';

const el = id => document.getElementById(id);
const input = (element, value) => {
  element.value = value;
  element.dispatchEvent(new Event('input', { bubbles:true }));
};
const targets = {
  bucket: ['sabores','bucketControls','saborId','bucket-open-form','bucket-open-flavor','bucket-open-date'],
  topping: ['toppings','toppingControls','toppingId','topping-control-open-form','topping-control-open-topping','topping-control-open-date'],
  sauce: ['sauces','sauceControls','sauceId','sauce-control-open-form','sauce-control-open-sauce','sauce-control-open-date']
};
const icon = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 8V4h4m10 0h4v4m0 8v4h-4M7 20H3v-4M7 7v10m3-10v10m4-10v10m3-10v10"/></svg>';

export function installScanner({ state, productUsesFlavors, productUsesFreeComponents, setActiveTab,
  canAccessModule, syncSearchablePickerTrigger, showSuccess, showScan, showError }) {
  const dialog = document.createElement('dialog');
  dialog.id = 'scanner';
  dialog.setAttribute('aria-labelledby','scan-title');
  dialog.innerHTML = `<div class="scan-head"><h3 id="scan-title">Escanear</h3>
    <button type="button" id="scan-done">Listo</button></div>
    <div id="camera-box" hidden><video playsinline muted></video></div>
    <form id="scan-form"><label for="scan-input">Código de barras</label>
      <div class="code-entry"><input id="scan-input" autocomplete="off" spellcheck="false" placeholder="Lector o teclado" maxlength="64" required>
      <button type="submit">Usar</button></div>
    </form>
    <button id="camera" type="button">Usar cámara</button>
    <p role="status" id="scan-status"></p><div id="scan-choices"></div>`;
  document.body.append(dialog);
  const field = el('scan-input'), choices = el('scan-choices'), status = el('scan-status');
  const video = dialog.querySelector('video'), canvas = document.createElement('canvas');
  let mode, cameraId = 0, resume = null;
  function stopCamera() {
    cameraId++;
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    el('camera-box').hidden = true;
    el('camera').textContent = 'Usar cámara';
  }
  async function startCamera() {
    const session = ++cameraId;
    try {
      status.textContent = 'Permití el acceso a la cámara para leer la etiqueta.';
      el('camera').textContent = 'Detener cámara';
      const stream = await navigator.mediaDevices.getUserMedia({ video:{facingMode:{ideal:'environment'},width:{ideal:1280}},audio:false });
      if (session !== cameraId || !dialog.open) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      video.srcObject = stream;
      el('camera-box').hidden = false;
      field.blur();
      await video.play();
      let detector;
      try { if (window.BarcodeDetector) detector = new window.BarcodeDetector(); } catch {}
      if (session !== cameraId) return;
      status.textContent = 'Centrá el código horizontalmente sobre la línea.';
      let last = '';
      while (session === cameraId && dialog.open) {
        let code;
        if (detector) {
          try { code = (await detector.detect(video))[0]?.rawValue; } catch { detector = null; }
        }
        if (!code) code = readFrame(video,canvas);
        if (session !== cameraId) return;
        if (code && code === last) {
          accept(code);
          return;
        }
        last = code;
        await new Promise(resolve => setTimeout(resolve,120));
      }
    } catch {
      if (session !== cameraId) return;
      stopCamera();
      status.textContent = 'No se pudo usar la cámara. Revisá el permiso y la conexión HTTPS o usá el lector o teclado.';
      field.focus();
    }
  }
  function button(text, click) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.onclick = click;
    return b;
  }
  function option(text, click) {
    choices.append(button(text, () => {
      try { click(); } catch (e) { fail(e.message); }
    }));
  }
  function fail(message) {
    reveal();
    status.textContent = message;
    status.className = 'scan-error';
    field.select();
  }
  function select(control, value) {
    const opt = [...control.options].find(o => o.value === value && !o.disabled);
    if (!opt) throw Error('El producto no está disponible para esta operación.');
    control.value = value;
    control.dispatchEvent(new Event('change',{bubbles:true}));
    syncSearchablePickerTrigger(control);
  }
  function invoice(p) {
    const sale = mode === 'sale';
    const lines = el(mode+'-lines');
    const source = '.'+mode+'-product-source';
    if (![...lines.querySelector(source).options].some(o=>o.value===p.id && !o.disabled)) {
      throw Error('El producto no corresponde a esta operación.');
    }
    let row = lines.querySelector('.purchase-row.is-editing');
    const qty = '.'+mode+'-quantity', price = '.'+mode+'-price';
    if (row && (row.querySelector(qty).value || row.querySelector(price).value || !row.querySelector(source)
      || row.querySelector('.sale-addon-row') || [...row.querySelectorAll('.sale-flavor-row :is(select,input),.sale-component-row select')].some(input => input.value))) {
      el('add-'+mode+'-line').click();
      if (row.classList.contains('is-editing')) throw Error('Terminá de completar la línea anterior antes de escanear otro producto.');
      row = lines.lastElementChild;
    } else if (!row) {
      el('add-'+mode+'-line').click();
      row = lines.lastElementChild;
    }
    if (!row?.classList.contains('is-editing') || !row.querySelector(source)) throw Error('Revisá la línea anterior.');
    select(row.querySelector(source),p.id);
    input(row.querySelector(qty),1);
    if (sale) input(row.querySelector(price),Number(p.precio || 0));
    if (!sale || productUsesFlavors(p) || productUsesFreeComponents(p)) {
      const manual = dialog.open;
      dialog.close();
      if (!sale) {
        if (manual) row.querySelector(price).focus();
        else showScan(p.nombre + ' · Completá el costo de compra.');
      } else if (row.dataset.flavorEditorOpen !== 'true') row.querySelector('.toggle-sale-flavor-editor')?.click();
      return;
    }
    row.querySelector('.toggle-sale-line').click();
    if (row.classList.contains('is-editing')) {
      dialog.close();
      return;
    }
    if (!dialog.open) return showScan(p.nombre + ' agregado · Total ' + el('sale-total').textContent);
    status.textContent = p.nombre + ' agregado · Total ' + el('sale-total').textContent + '. Escaneá otro o tocá Listo.';
    field.value = '';
    field.focus();
  }
  function container(code, product) {
    const [catalog,list,key,form,selectId,date] = targets[mode];
    const matches = state[catalog].filter(item => item.barcode === code || (product?.id != null && item.materiaPrimaId === product.id));
    if (!matches.length) throw Error('El código no está vinculado a este tipo de envase.');
    status.textContent = matches.length > 1 ? 'Elegí el envase que corresponde.' : matches[0].nombre;
    for (const entry of matches) {
      const current = state[list].find(c => c[key] === entry.id && c.estado === 'abierto');
      if (current) {
        option('Cerrar · '+entry.nombre,()=>{
          const close = [...document.querySelectorAll('[data-control-close-submit]')].find(b=>
            b.dataset.controlCloseSubmit === current.id && b.closest('[data-control-close-kind]')?.dataset.controlCloseKind === mode);
          if (!close) throw Error('El control cambió. Actualizá la pantalla.');
          dialog.close();
          close.click();
        });
      } else {
        const item = [...el(selectId).options].find(o=>o.value===entry.id);
        if (item?.disabled && product && product.stock <= 0) {
          status.textContent = entry.nombre + ' · Sin existencias disponibles.';
          continue;
        }
        option('Abrir · '+entry.nombre,()=>{
          // The server validates open stock again against the live FIFO layers.
          if (!item) throw Error('Actualizá el catálogo antes de abrir el envase.');
          const disabled = item.disabled;
          item.disabled = false;
          select(el(selectId),entry.id);
          el(date).value = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Managua'}).format(new Date());
          dialog.close();
          try { el(form).requestSubmit(); } finally { item.disabled = disabled; }
        });
      }
    }
  }
  function apply(p) {
    if (mode === 'sale' || mode === 'purchase') return invoice(p);
    if (mode === 'lookup') {
      el('inventory-summary-type-filter').value = el('inventory-summary-movement-filter').value = 'all';
      input(el('inventory-summary-search'),p.barcode);
    } else if (mode === 'sale-history' || mode === 'purchase-history') {
      input(el(mode === 'sale-history' ? 'sale-filter-product' : 'filter-product'),p.barcode);
    } else if (mode === 'production') {
      const target = el('production-target-product');
      if (target.value && target.value !== p.id) throw Error('Ya hay un producto final seleccionado. Revisá la producción antes de cambiarlo.');
      select(target,p.id);
    } else if (mode === 'catalog') {
      input(el('product-search'),p.barcode);
    } else {
      const prefix = 'inventory-'+mode;
      select(el(prefix+'-product'),p.id);
    }
    const manual = dialog.open;
    dialog.close();
    const quantity = mode === 'production' ? el('production-quantity') : el('inventory-'+mode+'-quantity');
    if (quantity && manual) quantity.focus();
    showScan(p.nombre);
  }
  function reveal() {
    if (!dialog.open) dialog.showModal();
    field.focus();
    field.select();
  }
  function accept(value) {
    stopCamera();
    choices.replaceChildren();
    status.className = '';
    const code = value.trim().toUpperCase();
    if (!/^[A-Z0-9./+%$ -]{1,64}$/.test(code)) return fail('Código inválido. Revisá la etiqueta.');
    field.value = code;
    if (dialog.open || targets[mode]) reveal();
    try {
      let p = state.productos.find(p=>p.barcode === code);
      if (!p && /^\d{12}$/.test(code)) p = state.productos.find(p=>p.barcode==='0'+code);
      if (!p && /^0\d{12}$/.test(code)) p = state.productos.find(p=>p.barcode===code.slice(1));
      if (mode === 'bind') {
        input(el('barcode'),code);
        dialog.close();
        return;
      }
      if (targets[mode]) return container(code,p);
      if (!p) {
        reveal();
        status.textContent = 'Código sin registrar · ' + code;
        if (canAccessModule('ingreso') && ['catalog','initial','purchase','lookup'].includes(mode)) {
          option('Crear producto',()=>{
            dialog.close();
            setActiveTab('ingreso');
            el('open-product-modal').click();
            input(el('barcode'),code);
            el('name').focus();
            if (mode !== 'catalog') resume = { mode,code };
          });
        }
        return;
      }
      apply(p);
    } catch(e) { fail(e.message); }
  }
  function launch(action,title) {
    mode = action;
    choices.replaceChildren();
    el('scan-title').textContent = title;
    status.className = '';
    status.textContent = 'Escaneá con el lector y Enter, escribí el código o usá la cámara.';
    field.value = '';
    reveal();
  }
  function attach(node, action, title) {
    const b = button('',e=>{e.preventDefault();launch(action,title);});
    b.className = 'scan-trigger';
    b.id = 'scan-'+action;
    b.title = title;
    b.innerHTML = icon+'Escanear';
    const box = document.createElement('div');
    box.className = 'scan-head';
    node.before(box);
    box.append(node,b);
  }
  for (const [key, values] of Object.entries(targets)) attach(el(values[3]).previousElementSibling,key,'Abrir o cerrar envase');
  for (const key of ['sale','purchase']) attach(el(key+'-total').closest('.purchase-summary').previousElementSibling,key,key==='sale'?'Agregar a la venta':'Agregar a la compra');
  attach(el('sale-registro').querySelector('h3'),'sale-history','Buscar ventas por producto');
  attach(el('purchase-registro').querySelector('h3'),'purchase-history','Buscar compras por producto');
  attach(document.querySelector('.production-entry-panel h4'),'production','Seleccionar producto final');
  for (const [action,id,title] of [['lookup','inventory-summary-search','Consultar inventario'],['catalog','product-search','Buscar producto'],
    ['bind','barcode','Asignar código'],['initial','inventory-initial-product','Inventario inicial'],
    ['adjustment','inventory-adjustment-product','Ajuste de inventario'],['kardex','inventory-kardex-product','Kardex']]) {
    const label = action==='catalog' ? el(id).closest('.ingreso-products-toolbar').querySelector('h3') : document.querySelector('label[for="'+id+'"]');
    if (label) attach(label,action,title);
  }
  const toggle = el('scanner-toggle');
  const preference = 'mesa.reader.enabled';
  const reader = createReader(activeTrigger, (trigger,code) => {
    mode = trigger.id.slice(5);
    el('scan-title').textContent = trigger.title;
    accept(code);
  });
  function activeTrigger() {
    if (document.hidden || document.body.matches('.auth-locked,.mobile-nav-open') ||
        document.querySelector('dialog[open],#user-menu-panel:not(.field-hidden),.product-modal:not(.field-hidden)')) return null;
    const panel = el('module-'+state.activeTab);
    if (!panel?.matches('.active') || !canAccessModule(state.activeTab)) return null;
    if ([...panel.querySelectorAll('.purchase-caja-float,.sale-flavor-editor')].some(visible)) return null;
    const buttons = [...panel.querySelectorAll('.scan-trigger:not(:disabled)')].filter(visible);
    return buttons.length === 1 ? buttons[0] : null;
  }
  function visible(node) {
    return node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
  }
  function setReader(enabled) {
    reader.reset();
    toggle.setAttribute('aria-checked', String(enabled));
    el('scanner-state').textContent = enabled ? 'Sí' : 'No';
    document.body.classList.toggle('reader-enabled',enabled);
  }
  function readPreference() {
    try { setReader(localStorage.getItem(preference) === '1'); }
    catch { setReader(false); }
  }
  readPreference();
  toggle.onclick = () => {
    const enabled = toggle.getAttribute('aria-checked') !== 'true';
    try { localStorage.setItem(preference,enabled ? '1' : '0'); }
    catch { return showError('El navegador no permite guardar esta preferencia.'); }
    setReader(enabled);
    el('user-menu-toggle').click();
    showSuccess(enabled ? 'Lector activo en este navegador. Escaneá fuera de los campos de texto.' : 'Lector permanente desactivado.');
  };
  window.addEventListener('storage',event => {
    if (!event.key || event.key === preference) readPreference();
  });
  for (const event of ['blur','hashchange','pagehide']) window.addEventListener(event,reader.reset);
  for (const event of ['focusin','pointerdown','visibilitychange']) document.addEventListener(event,reader.reset);
  document.addEventListener('keydown',event => {
    if (toggle.getAttribute('aria-checked') !== 'true' || !state.auth.user || document.hidden ||
        event.target === field || event.target.isContentEditable || event.target.closest('textarea,input[type="password"]')) {
      return reader.reset();
    }
    reader.keydown(event,Boolean(event.target.closest('input,select,[role="textbox"]')));
  },true);
  el('generate-code').onclick = () => {
    if (el('barcode').value && !confirm('¿Reemplazar el código de este producto?')) return;
    input(el('barcode'),'M'+crypto.getRandomValues(new Uint32Array(1))[0].toString(36).toUpperCase().padStart(7,'0'));
  };
  el('barcode').addEventListener('keydown',e=>{if(e.key==='Enter') e.preventDefault();});
  el('scan-form').onsubmit = e => {e.preventDefault();accept(field.value);};
  el('scan-done').onclick = () => dialog.close();
  el('camera').onclick = () => {
    choices.replaceChildren();
    if (el('camera').textContent==='Usar cámara') startCamera();
    else { stopCamera(); status.textContent = ''; field.focus(); }
  };
  field.oninput = () => choices.replaceChildren();
  dialog.onclose = stopCamera;
  window.addEventListener('hashchange', () => { if (dialog.open) dialog.close(); });
  window.addEventListener('pagehide',stopCamera);
  document.addEventListener('visibilitychange',()=>{ if(document.hidden) stopCamera(); });
  new MutationObserver(()=>{
    if (document.body.classList.contains('auth-locked')) {
      dialog.close();
      resume = null;
    }
  }).observe(document.body,{attributes:true,attributeFilter:['class']});
  const labels = button('Imprimir códigos',()=>{
    const items = state.productos.filter(p => p.barcode && (!state.productSearch ||
      [p.nombre,p.barcode,p.tipo].some(text=>text?.toLowerCase().includes(state.productSearch))));
    if (!items.length) return showError('Asigná un código a los productos que querés imprimir.');
    const page = document.createElement('div');
    page.id = 'label-print';
    for (const item of items) {
      const label = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = item.nombre;
      const bars = document.createElement('div');
      bars.innerHTML = code39(item.barcode);
      label.append(name,bars,document.createTextNode(item.barcode));
      page.append(label);
    }
    document.body.append(page);
    try { window.print(); } finally { page.remove(); }
  });
  labels.className = 'secondary-btn';
  labels.id = 'print-codes';
  el('open-product-modal').before(labels);
  el('close-product-modal').addEventListener('click',()=>{resume=null;});
  return newCode => {
    const pending = resume;
    resume = null;
    if (!pending || pending.code !== newCode) return;
    mode = pending.mode;
    if (mode === 'purchase') setActiveTab('compras',{subroute:'new'});
    else setActiveTab('inventario',{subroute:mode==='initial'?'initial':'summary'});
    const p = state.productos.find(p=>p.barcode===pending.code);
    if (p) {
      try { apply(p); } catch(e) { showError(e.message); }
    }
  };
}
