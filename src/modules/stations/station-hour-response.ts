/** PostgreSQL TIME and DATE are local schedule values, not absolute instants. */
export function operatingTime(value: string | Date | null): string | null {
  if (value === null) return null;
  const time = value instanceof Date ? value.toISOString().slice(11, 19) : value;
  return /^\d{2}:\d{2}$/.test(time) ? `${time}:00` : time;
}

export function calendarDate(value: string | Date | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
}
