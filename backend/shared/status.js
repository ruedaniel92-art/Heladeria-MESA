function isCancelledRecord(record) {
  return String(record?.status || "").trim().toLowerCase() === "anulada";
}

module.exports = {
  isCancelledRecord
};