CREATE TABLE team_activity_editions (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 assessment_id uuid NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
 signature text NOT NULL, rules jsonb, approved_by uuid NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX team_activity_latest ON team_activity_editions(assessment_id,recorded_at DESC);
