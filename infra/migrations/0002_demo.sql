CREATE TABLE ambulance_positions_default PARTITION OF ambulance_positions DEFAULT;
CREATE INDEX position_ts ON ambulance_positions USING brin(ts);
CREATE INDEX scenes ON incidents USING gist(scene_location);
CREATE TABLE journeys (
  id uuid PRIMARY KEY REFERENCES incidents(id), state jsonb NOT NULL, updated_at timestamptz DEFAULT now()
);
CREATE TABLE demo_settings (name text PRIMARY KEY, value jsonb NOT NULL);
ALTER TABLE hospital_resources ADD CONSTRAINT available_within_total CHECK (available <= total);
ALTER TABLE devices ADD CONSTRAINT active_has_id CHECK (status <> 'ACTIVE' OR short_id BETWEEN 1 AND 4294967295);
CREATE SEQUENCE IF NOT EXISTS incident_ref_seq;
CREATE SEQUENCE IF NOT EXISTS device_ref_seq;
CREATE FUNCTION protect_audit() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'audit log is append-only'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER audit_guard BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION protect_audit();
