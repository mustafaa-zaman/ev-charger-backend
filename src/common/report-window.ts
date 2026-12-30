import { ApiException } from './api-exception.js';

/** Half-open report range. Both bounds are supplied together and span at most 366 days. */
export function reportWindow(q: { from?: string; to?: string }) {
  const from = q.from ? new Date(q.from) : null;
  const to = q.to ? new Date(q.to) : null;
  if (Boolean(from) !== Boolean(to) || from && to &&
    (to <= from || to.getTime() - from.getTime() > 366 * 86_400_000))
    throw new ApiException('INVALID_REPORT_WINDOW', 'Invalid report time range', 400);
  return { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) };
}
