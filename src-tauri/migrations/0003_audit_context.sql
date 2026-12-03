ALTER TABLE audit_events ADD COLUMN operation_id TEXT;
ALTER TABLE audit_events ADD COLUMN primary_entry_id TEXT;
ALTER TABLE audit_events ADD COLUMN context_json TEXT;
CREATE INDEX audit_operation ON audit_events(operation_id, id) WHERE operation_id IS NOT NULL;
CREATE INDEX audit_primary_entry ON audit_events(operation_id, entry_id, id) WHERE operation_id IS NOT NULL;
CREATE INDEX audit_action ON audit_events(action, id);
PRAGMA user_version = 3;
