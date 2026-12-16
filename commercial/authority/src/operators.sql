BEGIN;
ALTER TABLE operators ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK(revision>0);
ALTER TABLE panel_access_log ADD COLUMN operator_change jsonb;
CREATE FUNCTION operator_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.role,OLD.enabled,OLD.otp_enroll_until,OLD.enroll_until)
 IS DISTINCT FROM (NEW.role,NEW.enabled,NEW.otp_enroll_until,NEW.enroll_until) THEN
   NEW.revision=OLD.revision+1;
   IF NOT NEW.enabled OR NEW.role<>OLD.role OR NEW.otp_enroll_until IS NOT NULL AND NEW.otp_enroll_until IS DISTINCT FROM OLD.otp_enroll_until THEN
     DELETE FROM panel_factors WHERE subject=NEW.subject AND confirmed_at IS NULL;
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER operator_revision BEFORE UPDATE ON operators
 FOR EACH ROW EXECUTE FUNCTION operator_revision();
COMMIT;
