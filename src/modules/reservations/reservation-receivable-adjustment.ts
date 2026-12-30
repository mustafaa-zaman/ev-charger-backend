import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { postOrganizationRefund } from '../organization-finance/organization-ledger.js';

type ReservationInvoiceBalance = {
  grand_total: Prisma.Decimal;
  invoice_settlements: Array<{ amount_applied: Prisma.Decimal }>;
  credit_notes: Array<{ amount: Prisma.Decimal }>;
};

/** Split a policy adjustment between unpaid receivables and collected funds. */
export function reservationReceivableAdjustment(invoice: ReservationInvoiceBalance,
  retained: Prisma.Decimal) {
  const credited = invoice.credit_notes.reduce((total, note) => total.plus(note.amount),
    new Prisma.Decimal(0));
  const collected = invoice.invoice_settlements.reduce((total, settlement) =>
    total.plus(settlement.amount_applied), new Prisma.Decimal(0));
  const outstanding = invoice.grand_total.minus(credited).minus(collected);
  const credit = Prisma.Decimal.max(0, Prisma.Decimal.min(outstanding,
    invoice.grand_total.minus(retained).minus(credited)));
  const refund = Prisma.Decimal.max(0, Prisma.Decimal.min(collected,
    invoice.grand_total.minus(retained).minus(credited).minus(credit)));
  return { credit, refund, outstanding };
}

/** Caller locks the reservation first; this function locks its invoice, then its wallet. */
export async function adjustReservationInvoice(tx: Prisma.TransactionClient, input: {
  reservationId: string; retained: Prisma.Decimal; creditNoteNumber: string;
  reason: string; at: Date;
}): Promise<void> {
  const invoiceRef = await tx.invoice.findFirst({where:{reservation_id:input.reservationId,
    status:{in:['ISSUED','PARTIALLY_PAID','PAID','CREDITED']}},select:{id:true}});
  if (!invoiceRef) return;
  await tx.$queryRaw`SELECT id FROM invoices WHERE id=${invoiceRef.id}::uuid FOR UPDATE`;
  const invoice = await tx.invoice.findUniqueOrThrow({where:{id:invoiceRef.id},
    select:{id:true,status:true,grand_total:true,currency:true,organization_id:true,user_id:true,
      invoice_settlements:{select:{amount_applied:true}},
      credit_notes:{select:{credit_note_number:true,amount:true}}}});
  const {credit,refund,outstanding}=reservationReceivableAdjustment(invoice,input.retained);
  if (credit.gt(0) && !invoice.credit_notes.some(note=>
    note.credit_note_number===input.creditNoteNumber)) {
    await tx.creditNote.create({data:{invoice_id:invoice.id,
      credit_note_number:input.creditNoteNumber,amount:credit,currency:invoice.currency,
      reason:input.reason,issued_at:input.at}});
    if (credit.equals(outstanding) && invoice.status!=='PAID')
      await tx.invoice.update({where:{id:invoice.id},data:{status:'CREDITED'}});
  }
  if (refund.lte(0)) return;
  const wallet=await tx.wallet.upsert({where:{user_id_currency:{
    user_id:invoice.user_id,currency:invoice.currency}},
    create:{user_id:invoice.user_id,currency:invoice.currency,status:'ACTIVE'},update:{}});
  await tx.$queryRaw`SELECT id FROM wallets WHERE id=${wallet.id}::uuid FOR UPDATE`;
  const idempotencyKey=`reservation-refund:${input.reservationId}`;
  const already=await tx.walletTransaction.findUnique({where:{wallet_id_idempotency_key:{
    wallet_id:wallet.id,idempotency_key:idempotencyKey}},select:{id:true}});
  if (already) return;
  const movement=await tx.walletTransaction.create({data:{wallet_id:wallet.id,
    user_id:invoice.user_id,currency:invoice.currency,transaction_type:'REFUND',
    direction:'CREDIT',amount:refund,reservation_id:input.reservationId,
    idempotency_key:idempotencyKey,status:'POSTED',description:input.reason}});
  const group=randomUUID();
  await tx.financialLedgerEntry.createMany({data:[
    {transaction_group_id:group,account_code:'RESERVATION_REFUND_EXPENSE',
      organization_id:invoice.organization_id,user_id:invoice.user_id,
      wallet_transaction_id:movement.id,debit_amount:refund,currency:invoice.currency,
      posted_at:input.at},
    {transaction_group_id:group,account_code:'CUSTOMER_WALLET_LIABILITY',
      organization_id:invoice.organization_id,user_id:invoice.user_id,
      wallet_transaction_id:movement.id,credit_amount:refund,currency:invoice.currency,
      posted_at:input.at},
  ]});
  await postOrganizationRefund(tx,invoice.id,movement.id);
}

/** Preserve the first customer request time even when hardware answers later. */
export async function firstReservationCancellationRequestAt(tx:Prisma.TransactionClient,
  reservationId:string):Promise<Date|null>{
  const original=await tx.reservationEvent.findFirst({where:{
    reservation_id:reservationId,event_type:'CANCELLATION_REQUESTED'},
    select:{occurred_at:true},orderBy:[{occurred_at:'asc'},{id:'asc'}]});
  return original?.occurred_at??null;
}

export function reservationCancellationRequestedOnTime(requestedAt:Date,
  policy:{cancellationCutoffMinutes?:number;startsAt?:string}):boolean{
  const cutoff=Number(policy.cancellationCutoffMinutes??0);
  return !policy.startsAt || requestedAt.getTime()<=
    new Date(policy.startsAt).getTime()-cutoff*60_000;
}

export async function adjustAcceptedReservationCancellation(tx:Prisma.TransactionClient,
  input:{reservationId:string;policy:{lateCancellationFee?:string;
    cancellationCutoffMinutes?:number;startsAt?:string};fallbackRequestedAt:Date;
    at:Date}):Promise<void>{
  const invoice=await tx.invoice.findFirst({where:{reservation_id:input.reservationId},
    select:{grand_total:true}});
  if(!invoice)return;
  const requestedAt=(await firstReservationCancellationRequestAt(tx,input.reservationId))??
    input.fallbackRequestedAt;
  const onTime=reservationCancellationRequestedOnTime(requestedAt,input.policy);
  const retained=onTime?new Prisma.Decimal(0):
    Prisma.Decimal.min(invoice.grand_total,
      new Prisma.Decimal(input.policy.lateCancellationFee??'0'));
  await adjustReservationInvoice(tx,{reservationId:input.reservationId,retained,
    creditNoteNumber:`RES-CN-${input.reservationId}`,
    reason:onTime?'Timely reservation cancellation':'Late cancellation adjustment',
    at:input.at});
}
