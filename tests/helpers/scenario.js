const assert = require("node:assert/strict");
const { loadApp, withServer, bootstrapAdmin, jsonAuthHeaders } = require("./app");

function scenario(name, check) {
  return { name, async run() {
    const fixture = loadApp();
    try {
      await withServer(fixture.app, async base => {
        const admin = await bootstrapAdmin(base);
        async function request(route, body, { token = admin, method = body ? "POST" : "GET", status } = {}) {
          const response = await fetch(base + route, {
            method, headers: jsonAuthHeaders(token), body: body && JSON.stringify(body)
          });
          const result = await response.json();
          if (status) assert.equal(response.status, status, route + ": " + result.error);
          else assert.ok(response.ok, route + ": " + result.error);
          return result;
        }
        const product = async data => (await request("/productos", { stockMin: 1, ...data })).producto.id;
        await check({ base, admin, request, product, db: fixture.db });
      });
    } finally {
      fixture.restore();
    }
  } };
}

module.exports = { scenario };
