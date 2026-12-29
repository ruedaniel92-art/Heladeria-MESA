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

function addDays(date, days) {
  const nextDate = new Date(date);
  nextDate.setDate(nextDate.getDate() + days);
  return nextDate;
}

function formatInputDate(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

module.exports = [
  {
    name: "deuda externa recibe abono y actualiza saldo tras la extraccion",
    async run() {
      const { app, restore } = loadApp();
      try {
        await withServer(app, async baseUrl => {
          const token = await bootstrapAdmin(baseUrl);
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          const debtDate = formatInputDate(addDays(today, 1));
          const dueDate = formatInputDate(addDays(today, 10));
          const paymentDate = formatInputDate(addDays(today, 2));

          const debtResponse = await fetch(`${baseUrl}/deudas-externas`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              tercero: "Proveedor externo",
              concepto: "Prestamo temporal",
              tipo: "por-pagar",
              fecha: debtDate,
              dueDate,
              monto: 120
            })
          });
          assert.equal(debtResponse.status, 201);
          const debtResult = await debtResponse.json();
          assert.equal(debtResult.debt.balanceDue, 120);
          assert.equal(debtResult.debt.status, "pendiente");

          const receivable = await (await fetch(baseUrl + "/deudas-externas", {
            method: "POST", headers: jsonAuthHeaders(token),
            body: JSON.stringify({ tercero: "Prueba", concepto: "Credito", tipo: "por-cobrar", monto: 30,
              fecha: debtDate, dueDate, observacion: "Nota" })
          })).json();
          const patch = await fetch(baseUrl + "/deudas-externas/" + receivable.debt.id, {
            method: "PATCH", headers: jsonAuthHeaders(token), body: JSON.stringify({ concepto: "Ajustado" })
          });
          assert.equal(patch.status, 200);
          const updated = (await patch.json()).debt;
          assert.equal(updated.type, "por-cobrar");
          assert.equal(updated.dueDate, receivable.debt.dueDate);
          assert.equal(updated.observacion, "Nota");
          assert.equal(updated.balanceDue, 30);
          const paymentResponse = await fetch(`${baseUrl}/deudas-externas/${encodeURIComponent(debtResult.debt.id)}/abonos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              operationId: "test-debt-one",
              amount: 45,
              account: "efectivo",
              fecha: paymentDate
            })
          });
          assert.equal(paymentResponse.status, 200);
          const paymentResult = await paymentResponse.json();
          assert.equal(paymentResult.paymentEntryId, paymentResult.debt.paymentHistory[0].id);
          assert.equal(paymentResult.debt.totalPaid, 45);
          assert.equal(paymentResult.debt.balanceDue, 75);
          assert.equal(paymentResult.debt.status, "abonada");
          assert.equal(paymentResult.debt.paymentHistory.length, 1);
          const retry = changes => fetch(paymentResponse.url, {
            method: "POST", headers: jsonAuthHeaders(token),
            body: JSON.stringify({ operationId: "test-debt-one", amount: 45, account: "efectivo", fecha: paymentDate, ...changes })
          });
          const replay = await (await retry({})).json();
          assert.equal(replay.replayed, true);
          assert.equal(replay.debt.balanceDue, 75);
          assert.equal(replay.debt.paymentHistory.length, 1);
          assert.equal((await retry({ amount: 30 })).status, 409);
          assert.equal((await retry({ note: "Cambio" })).status, 409);
          assert.equal((await retry({ fecha: debtDate })).status, 409);
          assert.equal((await retry({ operationId: "" })).status, 400);
        });
      } finally {
        restore();
      }
    }
  }
];
