// Midnight UTC is how the API serializes a day entered without a time.
export function businessDate(value) {
  const parts = typeof value === 'string' && value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.000)?Z)?$/);
  return parts ? new Date(+parts[1], +parts[2] - 1, +parts[3]) : new Date(value);
}
