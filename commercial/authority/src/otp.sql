BEGIN;
CREATE TABLE panel_factors (
 subject text PRIMARY KEY REFERENCES operators,
 sealed bytea NOT NULL,
 confirmed_at timestamptz,
 setup_until timestamptz NOT NULL,
 last_step bigint NOT NULL DEFAULT -1,
 failures integer NOT NULL DEFAULT 0,
 locked_until timestamptz
);
ALTER TABLE operators ADD COLUMN otp_enroll_until timestamptz;
CREATE TABLE panel_sessions (
 digest bytea PRIMARY KEY,
 subject text UNIQUE NOT NULL REFERENCES panel_factors ON DELETE CASCADE,
 expires_at timestamptz NOT NULL,
 idle_until timestamptz NOT NULL
);
CREATE TABLE panel_access_log (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 subject text NOT NULL REFERENCES operators,
 action text NOT NULL,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX access_by_subject ON panel_access_log(subject,occurred_at DESC);
CREATE FUNCTION expire_panel_access() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT NEW.enabled OR NEW.role <> OLD.role THEN
   DELETE FROM panel_sessions WHERE subject=NEW.subject;
   DELETE FROM approvals WHERE subject=NEW.subject;
   NEW.otp_enroll_until=NULL;
   NEW.enroll_until=NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER invalidate_panel_access BEFORE UPDATE OF enabled,role ON operators
 FOR EACH ROW EXECUTE FUNCTION expire_panel_access();
COMMIT;
