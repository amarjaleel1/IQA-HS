/** Date helpers for reports. */
export function startOfWeek(date) {
  const d = new Date(date);
  const day = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - day);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function formatIsoDate(date) {
  return new Date(date).toISOString().slice(0, 10);
}
