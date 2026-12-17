/**
 * OCPP 2.0.1 N09/N10 report bookkeeping. Customer data is never stored; only
 * sequencing metadata is kept so the CSMS can tell whether the station sent a
 * complete, ordered report (seqNo starts at 0, tbc=false marks the last part).
 *
 * Functional limit of this policy: N09's objective is to *retrieve* raw customer
 * information (for example to answer a privacy-law request). The certification
 * test cases TC_N_27..N_32 only verify the CSMS request and its
 * NotifyCustomerInformationResponse, so they pass without keeping the data. But
 * because the data is discarded, an operator can confirm that a complete report
 * arrived and that a clear happened, and cannot read or hand over the reported
 * content. Delivering it would need a retention and access decision (storage
 * and an authorised read path) that is deliberately not made here.
 */
export const CUSTOMER_INFO_REPORT_TIMEOUT_MS = 10 * 60_000;

export interface CustomerReportPart { seqNo: number; tbc: boolean; conflict?: boolean }
export type CustomerReportState = 'NOT_EXPECTED' | 'PENDING' | 'COMPLETE' | 'INCOMPLETE' | 'CONFLICT';
export interface CustomerReportSummary {
  state: CustomerReportState;
  receivedParts: number;
  missingSeqNo: number[];
  finalSeqNo?: number;
}

export function summarizeCustomerReport(input: {
  accepted: boolean; since: Date | null; parts: CustomerReportPart[]; now: Date;
}): CustomerReportSummary {
  const empty = { receivedParts: 0, missingSeqNo: [] as number[] };
  // A rejected or unconfirmed request carries no report obligation.
  if (!input.accepted) return { state: 'NOT_EXPECTED', ...empty };
  const unique = [...new Map(input.parts.filter(p => !p.conflict).map(p => [p.seqNo, p])).values()];
  const finals = unique.filter(p => !p.tbc);
  const finalSeqNo = finals.length === 1 ? finals[0]!.seqNo : undefined;
  const highest = unique.reduce((max, p) => Math.max(max, p.seqNo), -1);
  const base = { receivedParts: unique.length, ...(finalSeqNo === undefined ? {} : { finalSeqNo }) };
  // Conflicting repeats, two last parts, or a part beyond the last part.
  if (input.parts.some(p => p.conflict) || finals.length > 1 ||
      (finalSeqNo !== undefined && highest > finalSeqNo))
    return { state: 'CONFLICT', missingSeqNo: [], ...base };
  const seen = new Set(unique.map(p => p.seqNo));
  const missingSeqNo: number[] = [];
  for (let seq = 0; seq <= (finalSeqNo ?? highest); seq++) if (!seen.has(seq)) missingSeqNo.push(seq);
  // Parts are sent one request at a time, so a gap can never be filled later.
  if (missingSeqNo.length) return { state: 'INCOMPLETE', missingSeqNo, ...base };
  if (finalSeqNo !== undefined) return { state: 'COMPLETE', missingSeqNo, ...base };
  const waited = input.since ? input.now.getTime() - input.since.getTime() : 0;
  return { state: waited > CUSTOMER_INFO_REPORT_TIMEOUT_MS ? 'INCOMPLETE' : 'PENDING', missingSeqNo, ...base };
}
