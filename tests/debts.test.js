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

          const paymentResponse = await fetch(`${baseUrl}/deudas-externas/${encodeURIComponent(debtResult.debt.id)}/abonos`, {
            method: "POST",
            headers: jsonAuthHeaders(token),
            body: JSON.stringify({
              amount: 45,
              account: "efectivo",
              fecha: paymentDate
            })
          });
          assert.equal(paymentResponse.status, 200);
          const paymentResult = await paymentResponse.json();
          assert.equal(paymentResult.debt.totalPaid, 45);
          assert.equal(paymentResult.debt.balanceDue, 75);
          assert.equal(paymentResult.debt.status, "abonada");
          assert.equal(paymentResult.debt.paymentHistory.length, 1);
        });
      } finally {
        restore();
      }
    }
  }
];
