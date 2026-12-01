-- A confirmed booking's agreed rate stays a fixed snapshot, except for an explicit, recorded rate
-- correction before the hours are paid (changeShiftRate in the payments domain), which sets the
-- transaction-local flag rgxm.rate_correction = 'on' and writes an audit entry. After a line is in a
-- batch, billed or paid, a rate change is paid as a linked adjustment instead.
CREATE OR REPLACE FUNCTION rgxm_guard_agreed_rate() RETURNS trigger AS $$
BEGIN
  IF OLD.agreed_rate_cents IS NOT NULL
     AND NEW.agreed_rate_cents IS DISTINCT FROM OLD.agreed_rate_cents
     AND OLD.status IN ('confirmed', 'completed', 'no_show')
     AND coalesce(current_setting('rgxm.rate_correction', true), '') <> 'on' THEN
    RAISE EXCEPTION 'agreed_rate_cents is fixed once a booking is confirmed (booking %)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
