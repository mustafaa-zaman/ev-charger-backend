import type { Prisma } from '../../generated/prisma/client.js';

/**
 * A direct remote-start cannot have an unbounded physical end. Treat
 * reservations starting in the next 15 minutes as a short-term conflict,
 * without fetching all future bookings (tomorrow, next week, etc.).
 *
 * This is a safety lookahead, NOT a promise that an unrestricted charging
 * session will finish before a more distant booking.
 */
export const CHARGING_RESERVATION_LOOKAHEAD_MS = 15 * 60_000;

export function findUnresolvedReservationCancellation(tx: Prisma.TransactionClient,
  deviceId: string, bookingId: string) {
  const key='CANCEL_RES:'+bookingId;
  return tx.chargerCommand.findFirst({where:{charging_device_id:deviceId,
    command_type:'CANCEL_RESERVATION',status:{in:['PENDING','SENDING','ACKNOWLEDGED','UNKNOWN']},
    OR:[{idempotency_key:key},{idempotency_key:{startsWith:key+':'}}]},select:{id:true}});
}

export function findRelevantChargingReservations(
  tx: Prisma.TransactionClient,
  evseId: string,
  now: Date,
) {
  return tx.reservation.findMany({
    where: {
      evse_id: evseId,
      status: { in: ['PENDING', 'CONFIRMED', 'ACTIVE'] },
      // Both timestamp predicates execute inside PostgreSQL, not in JS.
      starts_at: { lte: new Date(now.getTime() + CHARGING_RESERVATION_LOOKAHEAD_MS) },
      ends_at: { gt: now },
    },
    select: {
      id: true, user_id: true, status: true, connector_id: true,
      vehicle_id: true, policy_snapshot: true, starts_at: true, ends_at: true,
    },
    orderBy: [{ starts_at: 'asc' }, { id: 'asc' }],
    take: 2, // A second overlapping match signals ambiguity: fail closed.
  });
}
