const assert = require("node:assert/strict");
const {
  authHeaders,
  bootstrapAdmin,
  createUser,
  jsonAuthHeaders,
  loadApp,
  loginUser,
  withServer
} = require("./helpers/app");

module.exports = [
  {
    name: "una lectura posterior no permite sobrescribir la version de otro usuario",
    async run() {
      const { db, restore } = loadApp();
      try {
        const { createFirestoreStore } = require("../backend/shared/store");
        let records;
        const store = createFirestoreStore({ db, collections: { users: "users" },
          assignCollectionData(name, rows) { records = rows; } });
        const ref = db.collection("users").doc("u");
        await ref.set({ id: "u", active: true });
        await store.hydrateStore();
        const stale = { ...records[0] };
        await ref.set({ id: "u", active: false });
        await store.hydrateStore(["users"], { forceRefresh: true });
        stale.nombre = "Otro";
        await assert.rejects(store.saveRecord("users", stale), { status: 409 });
        assert.equal((await db.collection("users").get()).docs[0].data().active, false);
      } finally { restore(); }
    }
  },
  {
    name: "dos instancias crean un solo administrador inicial y respetan pestañas denegadas",
    async run() {
      const { app, db, restore } = loadApp();
      try {
        delete require.cache[require.resolve("../server")];
        assert.equal(require.cache[require.resolve("../firebase")].exports, db);
        const second = require("../server");
        await withServer(app, a => withServer(second, async b => {
          const start = async base => fetch(base + "/auth/bootstrap", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "admin", nombre: "Prueba", password: "secreto123" })
          });
          const results = await Promise.all([start(a), start(b)]);
          assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
          assert.equal((await db.collection("users").get()).docs.length, 1);
          const { token } = await results.find(r => r.ok).json();
          await createUser(a, token, { username: "limitado", permissions: { ventas: true },
            tabPermissions: { ventas: { new: false, registro: false, receivables: false } } });
          const limited = await loginUser(b, "limitado");
          const response = await fetch(b + "/ventas/catalogo", { headers: authHeaders(limited) });
          assert.equal(response.status, 403);
          const created = await createUser(a, token, { username: "second", role: "admin" });
          const deactivate = (url, id) => fetch(url + "/auth/users/" + id, {
            method: "PATCH", headers: jsonAuthHeaders(token), body: JSON.stringify({ active: false })
          });
          const changes = await Promise.all([deactivate(a, created.user.id), deactivate(b, "bootstrap-admin")]);
          assert.equal(changes.filter(r => r.ok).length, 1);
          const users = (await db.collection("users").get()).docs.map(doc => doc.data());
          assert.equal(users.filter(u => u.active && u.role === "admin").length, 1);
        }));
      } finally { restore(); }
    }
  },
  {
    name: "bootstrap crea el primer administrador en entorno local sin clave extra",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const response = await fetch(`${baseUrl}/auth/bootstrap`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              nombre: "Admin Mesa",
              username: "mesa-admin",
              password: "secreto123"
            })
          });

          assert.equal(response.status, 201);
          const result = await response.json();
          assert.ok(result.token);
          assert.equal(result.user.username, "mesa-admin");
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "bootstrap en producción exige clave de instalación válida",
    async run() {
      const { app, restore } = loadApp({
        APP_ENV: "production",
        APP_BOOTSTRAP_SECRET: "instalacion-segura"
      });

      try {
        await withServer(app, async baseUrl => {
          const withoutSecret = await fetch(`${baseUrl}/auth/bootstrap`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              nombre: "Admin Mesa",
              username: "mesa-admin",
              password: "secreto123"
            })
          });
          assert.equal(withoutSecret.status, 403);

          const withSecret = await fetch(`${baseUrl}/auth/bootstrap`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Bootstrap-Secret": "instalacion-segura"
            },
            body: JSON.stringify({
              nombre: "Admin Mesa",
              username: "mesa-admin",
              password: "secreto123"
            })
          });
          assert.equal(withSecret.status, 201);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "permisos de modulo se aplican en rutas del backend",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const adminToken = await bootstrapAdmin(baseUrl);

          await createUser(baseUrl, adminToken, {
            nombre: "Sin Ventas",
            username: "sin-ventas",
            permissions: {
              dashboard: true
            }
          });
          const restrictedToken = await loginUser(baseUrl, "sin-ventas");

          const restrictedResponse = await fetch(`${baseUrl}/ventas`, {
            headers: authHeaders(restrictedToken)
          });
          assert.equal(restrictedResponse.status, 403);

          await createUser(baseUrl, adminToken, {
            nombre: "Con Ventas",
            username: "con-ventas",
            permissions: {
              dashboard: true,
              ventas: true
            }
          });
          const allowedToken = await loginUser(baseUrl, "con-ventas");

          const allowedResponse = await fetch(`${baseUrl}/ventas`, {
            headers: authHeaders(allowedToken)
          });
          assert.equal(allowedResponse.status, 200);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "tabPermissions se guardan y regresan al iniciar sesion",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const adminToken = await bootstrapAdmin(baseUrl);

          const createResponse = await fetch(`${baseUrl}/auth/users`, {
            method: "POST",
            headers: jsonAuthHeaders(adminToken),
            body: JSON.stringify({
              nombre: "Solo ventas nueva",
              username: "solo-nueva",
              password: "secreto123",
              role: "user",
              permissions: {
                dashboard: true,
                ventas: true
              },
              tabPermissions: {
                dashboard: {
                  overview: true,
                  cashflow: false,
                  "income-statement": false
                },
                ventas: {
                  new: true,
                  registro: false,
                  receivables: false
                }
              }
            })
          });

          assert.equal(createResponse.status, 201);
          const createdResult = await createResponse.json();
          assert.equal(createdResult.user.tabPermissions.dashboard.overview, true);
          assert.equal(createdResult.user.tabPermissions.dashboard.cashflow, false);
          assert.equal(createdResult.user.tabPermissions.dashboard["income-statement"], false);
          assert.equal(createdResult.user.tabPermissions.ventas.new, true);
          assert.equal(createdResult.user.tabPermissions.ventas.registro, false);
          assert.equal(createdResult.user.tabPermissions.ventas.receivables, false);

          const loginResponse = await fetch(`${baseUrl}/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              username: "solo-nueva",
              password: "secreto123"
            })
          });

          assert.equal(loginResponse.status, 200);
          const loginResult = await loginResponse.json();
          assert.equal(loginResult.user.tabPermissions.dashboard.overview, true);
          assert.equal(loginResult.user.tabPermissions.dashboard.cashflow, false);
          assert.equal(loginResult.user.tabPermissions.dashboard["income-statement"], false);
          assert.equal(loginResult.user.tabPermissions.ventas.new, true);
          assert.equal(loginResult.user.tabPermissions.ventas.registro, false);
          assert.equal(loginResult.user.tabPermissions.ventas.receivables, false);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "tabPermissions parciales no reactivan pestañas omitidas",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const adminToken = await bootstrapAdmin(baseUrl);

          const createResponse = await fetch(`${baseUrl}/auth/users`, {
            method: "POST",
            headers: jsonAuthHeaders(adminToken),
            body: JSON.stringify({
              nombre: "Dashboard parcial",
              username: "dashboard-parcial",
              password: "secreto123",
              role: "user",
              permissions: {
                dashboard: true
              },
              tabPermissions: {
                dashboard: {
                  overview: true
                }
              }
            })
          });

          assert.equal(createResponse.status, 201);
          const createdResult = await createResponse.json();
          assert.equal(createdResult.user.tabPermissions.dashboard.overview, true);
          assert.equal(createdResult.user.tabPermissions.dashboard.cashflow, false);
          assert.equal(createdResult.user.tabPermissions.dashboard["income-statement"], false);
        });
      } finally {
        restore();
      }
    }
  },
  {
    name: "tabPermissions se aplican en rutas sensibles del backend",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const adminToken = await bootstrapAdmin(baseUrl);

          const createSalesUserResponse = await fetch(`${baseUrl}/auth/users`, {
            method: "POST",
            headers: jsonAuthHeaders(adminToken),
            body: JSON.stringify({
              nombre: "Ventas solo nueva",
              username: "ventas-nueva-backend",
              password: "secreto123",
              role: "user",
              permissions: {
                dashboard: true,
                ventas: true
              },
              tabPermissions: {
                ventas: {
                  new: true,
                  registro: false,
                  receivables: false
                }
              }
            })
          });
          assert.equal(createSalesUserResponse.status, 201);

          const salesToken = await loginUser(baseUrl, "ventas-nueva-backend");
          const deniedSalesRegistry = await fetch(`${baseUrl}/ventas`, {
            headers: authHeaders(salesToken)
          });
          assert.equal(deniedSalesRegistry.status, 403);

          const allowedSalesCreate = await fetch(`${baseUrl}/ventas`, {
            method: "POST",
            headers: jsonAuthHeaders(salesToken),
            body: JSON.stringify({})
          });
          assert.notEqual(allowedSalesCreate.status, 403);

          const deniedSalePayment = await fetch(`${baseUrl}/ventas/venta-inexistente/pagar`, {
            method: "POST",
            headers: jsonAuthHeaders(salesToken),
            body: JSON.stringify({})
          });
          assert.equal(deniedSalePayment.status, 403);

          const createPurchasesUserResponse = await fetch(`${baseUrl}/auth/users`, {
            method: "POST",
            headers: jsonAuthHeaders(adminToken),
            body: JSON.stringify({
              nombre: "Compras solo pagos",
              username: "compras-payables-backend",
              password: "secreto123",
              role: "user",
              permissions: {
                dashboard: true,
                compras: true
              },
              tabPermissions: {
                compras: {
                  new: false,
                  registro: false,
                  payables: true
                }
              }
            })
          });
          assert.equal(createPurchasesUserResponse.status, 201);

          const purchasesToken = await loginUser(baseUrl, "compras-payables-backend");
          const deniedPurchaseCreate = await fetch(`${baseUrl}/compras`, {
            method: "POST",
            headers: jsonAuthHeaders(purchasesToken),
            body: JSON.stringify({})
          });
          assert.equal(deniedPurchaseCreate.status, 403);

          const allowedPurchasePayment = await fetch(`${baseUrl}/compras/compra-inexistente/pagar`, {
            method: "POST",
            headers: jsonAuthHeaders(purchasesToken),
            body: JSON.stringify({})
          });
          assert.notEqual(allowedPurchasePayment.status, 403);

          const createPaymentsUserResponse = await fetch(`${baseUrl}/auth/users`, {
            method: "POST",
            headers: jsonAuthHeaders(adminToken),
            body: JSON.stringify({
              nombre: "Pagos catalogo",
              username: "pagos-catalogo-backend",
              password: "secreto123",
              role: "user",
              permissions: {
                dashboard: true,
                pagos: true
              },
              tabPermissions: {
                pagos: {
                  new: false,
                  registro: false,
                  pending: false,
                  catalog: true
                }
              }
            })
          });
          assert.equal(createPaymentsUserResponse.status, 201);

          const paymentsToken = await loginUser(baseUrl, "pagos-catalogo-backend");
          const allowedCatalog = await fetch(`${baseUrl}/pagos-categorias`, {
            headers: authHeaders(paymentsToken)
          });
          assert.equal(allowedCatalog.status, 200);

          const deniedPendingReimbursement = await fetch(`${baseUrl}/pagos/reembolsar-lote`, {
            method: "POST",
            headers: jsonAuthHeaders(paymentsToken),
            body: JSON.stringify({})
          });
          assert.equal(deniedPendingReimbursement.status, 403);
        });
      } finally {
        restore();
      }
    }
  }
];
