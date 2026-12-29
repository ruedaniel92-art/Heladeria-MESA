const assert = require("node:assert/strict");
const { scenario } = require("./helpers/scenario");
const { dayOf } = require("../backend/shared/shift");
const { createUser, loginUser } = require("./helpers/app");
const settings = closureHours => ({ closureHours, minimumCashReserve: 0, openingBankBalance: 0, openingCashBalance: 0 });

async function setup({ product, request }, hours) {
  if (hours !== undefined) await request("/efectivo/configuracion", settings(hours));
  const raw = await product({ nombre: "Helado", tipo: "materia prima", medida: "balde", rendimientoPorCompra: 100, barcode: "00123" });
  const { sabor } = await request("/sabores", { nombre: "Chocolate", materiaPrimaId: raw });
  const id = await product({ nombre: "Cono", tipo: "productos", modoControl: "helado-sabores", pelotasPorUnidad: 1, precio: 20 });
  const date = dayOf(new Date(Date.now() - 86400000));
  for (const [i, unitCost] of [8.5, 9].entries()) {
    await request("/inventario/inicial", { productId: raw, quantity: 100, flavorId: sabor.id, unitCost, date: "2026-01-0" + (1 + i) });
  }
  const open = async () => (await request("/baldes-control/abrir", { saborId: sabor.id, fechaApertura: date })).balde;
  const close = async (c, when = new Date().toISOString()) => (await request("/baldes-control/" + c.id + "/cerrar", { fechaCierre: when })).balde;
  const item = cantidad => ({ id, cantidad, precio: 20, sabores: [{ id: sabor.id, porciones: cantidad }] });
  const sell = async qty => (await request("/ventas", { cliente:"Caja", fecha:date, items:[item(qty)], paymentType:"contado", paymentMethod:"efectivo", cashReceived:20 * qty })).venta;
  const sheet = async total => ({ date, version:(await request("/ventas/diaria?fecha=" + date)).version,
    products:[{ id,total }], options:[{ key:"sabor:" + sabor.id,total }], card:0, transfer:0 });
  const stock = async () => (await request("/inventario")).productos.find(p => p.id === raw).stock;
  return { open, close, sell, stock, sheet, date, raw, sabor };
}

module.exports = [
  scenario("el inventario inicial protege sabores, toppings y salsas antes de abrirlos", async ({product,request}) => {
    const other = await product({nombre:"Otra base",tipo:"materia prima",medida:"balde",rendimientoPorCompra:10});
    for (const [path,key,kind] of [["sabores","sabor","flavor"],["toppings","topping","topping"],["salsas","sauce","sauce"]]) {
      const productId = await product({nombre:"Base "+kind,tipo:"materia prima",medida:"balde",rendimientoPorCompra:10});
      const nombre = "Opción "+kind;
      const link = (await request("/"+path,{nombre,materiaPrimaId:productId}))[key].id;
      await request("/inventario/inicial",{productId,quantity:10,unitCost:5,[kind+"Id"]:link,date:"2026-01-01"});
      await request("/"+path+"/"+link,null,{method:"DELETE",status:400});
      await request("/"+path,{nombre,originalId:link,materiaPrimaId:other},{status:400});
    }
  }),
  scenario("editar un producto no permite que una receta se consuma a sí misma", async ({product,request}) => {
    const originalId = await product({nombre:"Base",tipo:"productos",precio:20,modoControl:"directo"});
    const body = { originalId,nombre:"Copa",stockMin:1,tipo:"producto terminado",precio:20,modoControl:"receta",
      ingredientes:[{id:originalId,nombre:"Base",cantidad:1}] };
    await request("/productos",body,{status:400});
    assert.equal((await request("/productos")).find(p=>p.id===originalId).modoControl,"directo");
  }),
  scenario("un balde abierto no consume el próximo balde al superar su rendimiento", async ctx => {
    const { open, sell, stock } = await setup(ctx);
    await open();
    await sell(60);
    await assert.rejects(sell(41), /envase/);
    assert.equal(await stock(),140);
    await sell(40);
    assert.equal((await ctx.request("/baldes-control"))[0].porcionesVendidas,100);
  }),
  scenario("traslado único ante concurrencia, reintento tardío y conflicto de importe o usuario", async ctx => {
    const { request,base,admin } = ctx;
    const data = {fromAccount:"banco",toAccount:"efectivo",amount:10,fecha:"2026-03-15"};
    const route = "/efectivo/traslados";
    await request(route,data,{status:400});
    const body = {...data,operationId:require("node:crypto").randomUUID()};
    const [a,b] = await Promise.all([request(route,body),request(route,body)]);
    assert.deepEqual(a.transfer,b.transfer);
    await request(route,{...body,amount:"10.00"},{status:200});
    await request(route,{...body,amount:12},{status:409});
    await request(route,{...body,fromAccount:"efectivo",toAccount:"banco"},{status:409});
    await createUser(base,admin,{username:"traslados",permissions:{efectivo:true},tabPermissions:{efectivo:{transfers:true}}});
    const token = await loginUser(base,"traslados","secreto123");
    await request(route,body,{token,status:409});
    assert.equal((await request(route)).length,1);
    await request(route,{...body,operationId:require("node:crypto").randomUUID()},{status:201});
    assert.equal((await request(route)).length,2);
  }),
  scenario("una venta personalizada respeta el control del insumo vinculado", async ctx => {
    const { product,request } = ctx;
    const { open,raw,sabor,date,stock } = await setup(ctx);
    await open();
    const id = await product({nombre:"Copa libre",tipo:"productos",modoControl:"personalizado",precio:20});
    const sale = component => ({ cliente:"Caja",fecha:date,paymentType:"contado",paymentMethod:"efectivo",cashReceived:20,
      items:[{id,cantidad:1,precio:20,componentes:[{cantidad:1,...component}]}] });
    await request("/ventas",sale({sourceCategory:"producto",id:raw}),{status:400});
    assert.equal(await stock(),200);
    await request("/ventas",sale({sourceCategory:"sabor",sourceId:sabor.id}),{status:201});
    assert.equal((await request("/baldes-control"))[0].porcionesVendidas,1);
  }),
  scenario("el catálogo rechaza importes no válidos al crear y editar productos", async ({request,product}) => {
    const data = { nombre:"Cono",tipo:"productos",modoControl:"directo",stockMin:1,precio:15,barcode:"45678" };
    await request("/productos",{...data,precio:-10},{status:400});
    const originalId = await product(data);
    for (const precio of [-1,"Infinity",null,"",false]) {
      await request("/productos",{...data,originalId,precio},{status:400});
    }
    assert.equal((await request("/productos")).find(p=>p.id===originalId).precio,15);
  }),
  scenario("catálogos protegen sabores, toppings y salsas incluidos en recetas sin ventas", async ({request,product}) => {
    const other = await product({nombre:"Otra base",tipo:"materia prima",medida:"balde",rendimientoPorCompra:10});
    for (const [path,key,kind] of [["sabores","sabor","flavor"],["toppings","topping","topping"],["salsas","sauce","sauce"]]) {
      const id = await product({nombre:"Base "+kind,tipo:"materia prima",medida:"balde",rendimientoPorCompra:10});
      const nombre = "Opción "+kind;
      const link = (await request("/"+path,{nombre,materiaPrimaId:id}))[key].id;
      const recipe = await product({nombre:"Copa "+kind,tipo:"producto terminado",precio:30,modoControl:"receta",
        ingredientes:[{id,nombre:"Base "+kind,cantidad:1,[kind+"Id"]:link}]});
      await request("/"+path+"/"+link,null,{method:"DELETE",status:400});
      await request("/"+path,{nombre,originalId:link,materiaPrimaId:other},{status:400});
      await request("/productos/"+recipe,null,{method:"DELETE",status:200});
      await request("/"+path+"/"+link,null,{method:"DELETE",status:200});
    }
  }),
  scenario("anular un mixto descuenta una venta por balde aunque se use en receta y sabor", async ctx => {
    const { request, product } = ctx;
    const { open, sell, raw, sabor, date } = await setup(ctx);
    await open();
    await sell(1);
    const id = await product({ nombre:"Copa mixta", tipo:"producto terminado", modoControl:"mixto", precio:35, pelotasPorUnidad:1,
      ingredientes:[{ id:raw, nombre:"Helado", cantidad:1, flavorId:sabor.id }] });
    const { venta } = await request("/ventas",{ cliente:"Caja", fecha:date, paymentType:"contado", paymentMethod:"efectivo",
      cashReceived:35, items:[{ id, cantidad:1, precio:35, sabores:[{id:sabor.id, porciones:1}] }] });
    const before = (await request("/baldes-control"))[0];
    assert.equal(before.ventasAsociadas,2);
    assert.equal(before.porcionesVendidas,3);
    await request("/ventas/"+venta.id+"/anular",{});
    const after = (await request("/baldes-control"))[0];
    assert.equal(after.ventasAsociadas,1);
    assert.equal(after.porcionesVendidas,1);
  }),
  scenario("una receta con ingrediente nulo devuelve 400", async ({ request }) => {
    await request("/productos",{ nombre:"Copa", tipo:"producto terminado", precio:30, stockMin:0, modoControl:"receta", ingredientes:[null] },{status:400});
  }),
  scenario("eliminar insumo exige desvincular recetas incluso sin ventas", async ({ product, request }) => {
    const id = await product({ nombre:"Galleta", tipo:"productos", modoControl:"directo", precio:1 });
    const recipe = await product({ nombre:"Copa", tipo:"producto terminado", precio:30, modoControl:"receta", ingredientes:[{id,nombre:"Galleta",cantidad:1}] });
    await request("/productos/"+id,null,{method:"DELETE",status:400});
    await request("/productos/"+recipe,null,{method:"DELETE",status:200});
    await request("/productos/"+id,null,{method:"DELETE",status:200});
  }),
  scenario("cierre físico 48 h, reapertura PEPS y consolidación del día sin duplicar stock", async ctx => {
    const { request } = ctx;
    const { open, close, sell, stock, sheet } = await setup(ctx);
    const first = await open();
    await sell(65);
    const c = await close(first);
    assert.equal(c.estado, "pendiente");
    assert.equal(Date.parse(c.cierreDefinitivoDesde) - Date.parse(c.fechaCierre), 48*3600000);
    assert.equal(c.costoPorcionFinal,null);
    assert.equal(await stock(),100);
    assert.equal((await open()).costoAperturaTotal,900);
    const { venta } = await request("/ventas/diaria", await sheet(95));
    assert.equal(venta.items[0].sabores[0].baldeControlId,first.id);
    assert.equal(await stock(),100);
    const list = await request("/baldes-control");
    assert.equal(list.find(b=>b.id===first.id).porcionesVendidas,95);
    await request("/ventas/"+venta.id+"/anular",{});
    assert.equal(await stock(),100);
    assert.equal((await request("/baldes-control")).find(b=>b.id===first.id).porcionesVendidas,65);
    const split = (await request("/ventas/diaria",await sheet(105))).venta;
    assert.deepEqual(split.items[0].sabores.map(f => f.porciones),[35,5]);
    assert.equal(await stock(),95);
  }),
  scenario("vencimiento sin hoja, recosteo de ventas y ajuste tardío auditado", async ctx => {
    const { request } = ctx;
    const { open, close, sell, sheet, stock } = await setup(ctx,24);
    const c = await open();
    const original = await sell(65);
    const end = Date.now() - 86400000 + 60000;
    const before = await close(c, new Date(end).toISOString());
    assert.equal(before.estado,"pendiente");
    const oldNow = Date.now;
    try {
      Date.now = () => end + 86400001;
      assert.equal((await request("/baldes-control?cierres=1"))[0].estado,"cerrado");
      const body = await sheet(95);
      await request("/ventas/diaria",body,{status:409});
      const { venta } = await request("/ventas/diaria",{...body,closureReason:"Hoja recibida tarde"});
      assert.equal(venta.ajustesCierre[0].motivo,"Hoja recibida tarde");
      assert.equal(venta.items[0].sabores[0].costoUnitarioFinal,850/95);
      assert.equal((await request("/ventas")).find(v=>v.id===original.id).items[0].sabores[0].costoUnitarioFinal,850/95);
      assert.equal(await stock(),100);
      await request("/ventas/"+venta.id+"/anular",{});
      assert.equal((await request("/baldes-control"))[0].costoPorcionFinal,850/65);
    } finally { Date.now = oldNow; }
  }),
  scenario("sin porciones se pide revisión y no se asume merma", async ctx => {
    const { request } = ctx;
    await request("/efectivo/configuracion",settings(-1),{status:400});
    const { open, close, sheet } = await setup(ctx,0);
    const c = await close(await open());
    assert.equal(c.estado,"revision");
    assert.equal(c.mermaReal,null);
    const body = {...await sheet(10),closureReason:"Corrección"};
    await createUser(ctx.base,ctx.admin,{username:"vendedor",permissions:{ventas:true},tabPermissions:{ventas:{new:true,registro:true}}});
    const token = await loginUser(ctx.base,"vendedor","secreto123");
    await request("/ventas/diaria",body,{token,status:403});
    await request("/ventas/diaria",body);
    assert.equal((await request("/baldes-control"))[0].estado,"cerrado");
  }),
  scenario("un balde de hoy no recibe porciones de ayer, incluso al abrirlo antes de consolidar", async ctx => {
    const { request } = ctx;
    const { open, close, sell, sheet, stock } = await setup(ctx,72);
    const old = await open();
    await sell(65);
    await close(old);
    const current = (await request("/baldes-control/abrir", {saborId:old.saborId})).balde;
    await request("/ventas/diaria",await sheet(105),{status:409});
    await request("/ventas/diaria",await sheet(95));
    assert.equal(await stock(),100);
    assert.equal((await request("/baldes-control")).find(c=>c.id===current.id).porcionesVendidas,0);
  }),
  scenario("anular todas las ventas después del cierre exige revisión y conserva la salida física", async ctx => {
    const { request } = ctx;
    const { open, close, sell, stock } = await setup(ctx,0);
    const c = await open();
    const {id} = await sell(100);
    await close(c);
    await request("/ventas/"+id+"/anular",{});
    assert.equal(await stock(),100);
    const [result] = await request("/baldes-control");
    assert.equal(result.estado,"revision");
    assert.equal(result.mermaReal,null);
  }),
  scenario("códigos únicos, ceros y edición de catálogo", async ({ product,request }) => {
    const data = { nombre:"Cono", tipo:"productos", modoControl:"directo", precio:10, stockMin:1 };
    const id = await product({...data,barcode:" 00a01 "});
    await request("/productos",{...data,nombre:"Copa",barcode:"00A01"},{status:409});
    await request("/productos",{...data,nombre:"Copa",barcode:345},{status:400});
    await request("/productos",{...data,originalId:id,precio:11});
    assert.equal((await request("/ventas/catalogo")).productos[0].barcode,"00A01");
    await request("/productos",{...data,originalId:id,barcode:""});
    assert.equal((await request("/productos"))[0].barcode,"");
    await product({...data,nombre:"Caja",barcode:"123456789012"});
    await request("/productos",{...data,nombre:"Caja 2",barcode:"0123456789012"},{status:409});
  })
];
