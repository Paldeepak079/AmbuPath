-- Forward production migration (preserves migration history from 0001_init.sql & 0002_demo.sql)
CREATE TABLE IF NOT EXISTS app_settings (
  name text PRIMARY KEY,
  value jsonb NOT NULL
);

DO $$
BEGIN
  IF to_regclass('public.demo_settings') IS NOT NULL THEN
    INSERT INTO app_settings(name, value)
    SELECT name, value FROM demo_settings
    ON CONFLICT (name) DO NOTHING;
    DROP TABLE demo_settings;
  END IF;
END $$;

ALTER TABLE hospitals
  ADD COLUMN IF NOT EXISTS external_id text,
  ADD COLUMN IF NOT EXISTS source_license text;

CREATE UNIQUE INDEX IF NOT EXISTS hospitals_external_id_uidx
  ON hospitals(external_id)
  WHERE external_id IS NOT NULL;

ALTER TABLE sms_messages
  ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'RECEIVED',
  ADD COLUMN IF NOT EXISTS gateway_msg_id text;

CREATE INDEX IF NOT EXISTS sms_messages_device_ts_idx
  ON sms_messages(device_id, received_at DESC);

CREATE INDEX IF NOT EXISTS sms_messages_gateway_id_idx
  ON sms_messages(gateway_msg_id)
  WHERE gateway_msg_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS hospital_notifications_ack_code_idx
  ON hospital_notifications(ack_code)
  WHERE ack_code IS NOT NULL AND ack_status = 'PENDING';

CREATE INDEX IF NOT EXISTS alert_events_decided_at_idx
  ON alert_events(decided_at DESC);

CREATE TABLE IF NOT EXISTS alert_receipts (
  jti text PRIMARY KEY,
  leg_id uuid REFERENCES incident_legs(id) ON DELETE CASCADE,
  spoken boolean NOT NULL DEFAULT false,
  rejected boolean NOT NULL DEFAULT false,
  displayed_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT now()
);
