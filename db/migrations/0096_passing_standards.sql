CREATE TABLE passing_standards (
 assessment_id uuid PRIMARY KEY REFERENCES assessments(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 document jsonb NOT NULL
);
