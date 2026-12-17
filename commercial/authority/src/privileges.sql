-- Apply in the dedicated authority database, after all schema migrations.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nexora_runtime') THEN
    CREATE ROLE nexora_runtime NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nexora_backup') THEN
    CREATE ROLE nexora_backup NOLOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO nexora_runtime, nexora_backup;

GRANT SELECT ON
  recovery_gate, operators, licenses, invitations, bindings, events, outbox,
  operations, challenges, grants, service_nonces, authenticators, approvals,
  panel_factors, panel_sessions, panel_access_log, signing_attempts, backup_receipts
TO nexora_runtime, nexora_backup;

GRANT INSERT ON
  operators, licenses, invitations, bindings, events, outbox, operations,
  challenges, grants, service_nonces, authenticators, approvals, panel_factors,
  panel_sessions, panel_access_log, signing_attempts
TO nexora_runtime;

GRANT UPDATE ON
  operators, licenses, invitations, bindings, grants, authenticators,
  panel_factors, panel_sessions, signing_attempts
TO nexora_runtime;
GRANT UPDATE (archived_at) ON outbox TO nexora_runtime;

GRANT DELETE ON
  invitations, operations, challenges, grants, service_nonces, authenticators,
  approvals, panel_factors, panel_sessions, signing_attempts
TO nexora_runtime;

GRANT USAGE ON SEQUENCE events_id_seq, panel_access_log_id_seq, signing_attempts_id_seq
TO nexora_runtime;
GRANT SELECT ON SEQUENCE
  events_id_seq, panel_access_log_id_seq, signing_attempts_id_seq, backup_receipts_id_seq
TO nexora_backup;
GRANT INSERT (snapshot_at, sha256) ON backup_receipts TO nexora_backup;
COMMIT;
