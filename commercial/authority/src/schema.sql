BEGIN;
CREATE TABLE recovery_gate (ready boolean PRIMARY KEY CHECK (ready));
INSERT INTO recovery_gate(ready) VALUES(true);
CREATE TABLE operators (
  subject text PRIMARY KEY,
  role text NOT NULL CHECK (role IN ('owner','manager','support','auditor')),
  enroll_until timestamptz,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE licenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer text NOT NULL CHECK (length(customer) BETWEEN 1 AND 100),
  seats integer NOT NULL CHECK (seats BETWEEN 1 AND 10000),
  target_seats integer CHECK (target_seats BETWEEN 1 AND seats-1),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','suspended','revoked')),
  expires_at timestamptz,
  offline_hours integer NOT NULL CHECK (offline_hours IN (24,72,168)),
  manual boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  generation integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE invitations (
  digest bytea PRIMARY KEY,
  license_id uuid NOT NULL REFERENCES licenses,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX invitations_by_license ON invitations(license_id);
CREATE TABLE bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  license_id uuid NOT NULL REFERENCES licenses,
  thumbprint text NOT NULL,
  alias text NOT NULL,
  platform text NOT NULL CHECK (platform IN ('windows','macos')),
  state text NOT NULL CHECK (state IN ('pending','active','retiring','retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz,
  held_until timestamptz
);
CREATE UNIQUE INDEX one_live_binding ON bindings(license_id,thumbprint) WHERE state <> 'retired';
CREATE TABLE events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  license_id uuid NOT NULL REFERENCES licenses,
  actor text NOT NULL, action text NOT NULL, reason text,
  details jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX events_by_license ON events(license_id,id DESC);
CREATE TABLE outbox (
  event_id bigint PRIMARY KEY REFERENCES events,
  archived_at timestamptz
);
CREATE TABLE operations (
  actor text NOT NULL, id uuid NOT NULL,
  fingerprint text NOT NULL, result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor,id)
);
CREATE TABLE challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thumbprint text NOT NULL, intent text NOT NULL,
  target text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX challenges_expiry ON challenges(expires_at);
CREATE TABLE grants (
  id uuid PRIMARY KEY, binding_id uuid NOT NULL REFERENCES bindings,
  generation integer NOT NULL, claims jsonb NOT NULL, expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','issued','cancelled')),
  token text
);
CREATE INDEX grants_by_binding ON grants(binding_id);
CREATE TABLE service_nonces (nonce uuid PRIMARY KEY, expires_at timestamptz NOT NULL);
CREATE TABLE authenticators (
  id text PRIMARY KEY, subject text NOT NULL REFERENCES operators,
  public_key bytea NOT NULL, counter bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), subject text NOT NULL REFERENCES operators,
  command text NOT NULL, challenge text NOT NULL, expires_at timestamptz NOT NULL
);
COMMIT;
