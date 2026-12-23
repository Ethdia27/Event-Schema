-- The content of a schema version never changes, whoever writes to the database.
CREATE FUNCTION eventschema_protect_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (
      SELECT 1 FROM schemas s WHERE s.org_id = OLD.org_id AND s.id = OLD.schema_id AND s.status = 'deleted'
    ) THEN
      RAISE EXCEPTION 'Version % is immutable and its schema is not deleted', OLD.version USING ERRCODE = 'ES001';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.org_id, NEW.id, NEW.schema_id, NEW.version, NEW.source, NEW.format_options, NEW.fingerprint, NEW.created_by, NEW.created_at)
    IS DISTINCT FROM
    (OLD.org_id, OLD.id, OLD.schema_id, OLD.version, OLD.source, OLD.format_options, OLD.fingerprint, OLD.created_by, OLD.created_at)
  THEN
    RAISE EXCEPTION 'Version % is immutable', OLD.version USING ERRCODE = 'ES001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER schema_versions_immutable BEFORE UPDATE OR DELETE ON schema_versions
  FOR EACH ROW EXECUTE FUNCTION eventschema_protect_version();
--> statement-breakpoint
-- The audit log can only grow.
CREATE FUNCTION eventschema_protect_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The audit log cannot be changed' USING ERRCODE = 'ES002';
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION eventschema_protect_audit();
--> statement-breakpoint
-- Row-level security: a transaction sees only the organisation named in app.org_id. This is a second
-- barrier behind the filters of the application. FORCE applies it to the owner of the tables as well;
-- superusers and roles with BYPASSRLS are exempt, so the application must not connect as one.
DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY[
    'memberships', 'projects', 'namespaces', 'environments', 'events', 'schemas', 'schema_versions',
    'compatibility_checks', 'approvals', 'services', 'declarations', 'observations', 'usage_hourly',
    'validation_hourly', 'governance_policies', 'audit_log', 'api_keys'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = current_setting(''app.org_id'', true)) '
      'WITH CHECK (org_id = current_setting(''app.org_id'', true))', name);
  END LOOP;
END $$;
--> statement-breakpoint
-- Authentication must find a key before it knows the organisation. It can see only the key it presents.
CREATE POLICY authentication ON api_keys FOR SELECT USING (hash = current_setting('app.key_hash', true));
--> statement-breakpoint
ALTER TABLE organisations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organisations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON organisations USING (id = current_setting('app.org_id', true));
--> statement-breakpoint
-- Administration through the command line lists organisations. Request handlers never set app.system.
CREATE POLICY administration ON organisations FOR SELECT USING (current_setting('app.system', true) = 'on');
