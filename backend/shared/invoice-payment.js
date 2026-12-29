const { createHash } = require("node:crypto");

function digest(values) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

// All payments here are ledger entries, without an external payment processor.
// The replay marker shares the invoice's atomic, version-guarded write.
function invoicePayment(req, invoice, kind, amount, method, reference, date, entryId) {
  const fingerprint = digest(["v1", kind, invoice.id, entryId || null, amount, method,
    reference, kind === "debt"
      ? (req.body.date || req.body.fecha ? date.toISOString() : null)
      : (req.body.paidAt ? date.toISOString() : null),
    ...(kind === "debt" ? [String(req.body.note || req.body.observacion || "").trim()] : [])]);
  const operation = String(req.body.operationId || "").trim();
  if (!operation || typeof req.body.operationId !== "string" || operation.length > 128) {
    return { status: 400, body: { error: "Falta un identificador de pago valido. Actualiza la aplicacion." } };
  }
  const key = digest([kind, invoice.id, operation]);
  const actor = String(req.authUser.id);
  const history = invoice.paymentOperations || [];
  const prior = history.find(row => row.key === key);
  if (prior) {
    if (prior.actor !== actor || prior.fingerprint !== fingerprint) {
      return { status: 409, body: { operationConflict: true, error: "Ese abono ya fue registrado con otros datos. Revisa el historial." } };
    }
    return { status: 200, body: { message: "El pago ya estaba registrado.", replayed: true, [kind]: invoice } };
  }
  return {
    record() {
      invoice.paymentOperations = [...history, { key, actor, fingerprint, version: 1, createdAt: new Date().toISOString() }];
    }
  };
}

module.exports = { invoicePayment };
