-- A failed remote-start attempt retains its history, while a valid booking
-- may authorize one new attempt. There may still be only one live or
-- successfully completed charging session for a reservation.
DROP INDEX sessions_reservation_uq;
CREATE UNIQUE INDEX sessions_reservation_uq ON charging_sessions(reservation_id)
  WHERE reservation_id IS NOT NULL
    AND status IN ('PENDING','START_REQUESTED','CHARGING','STOP_REQUESTED','COMPLETED');
