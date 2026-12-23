CREATE TABLE question_groups (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 document jsonb NOT NULL
);
CREATE INDEX question_groups_tenant ON question_groups(tenant_id);
CREATE TABLE assessment_groups (
 instance uuid PRIMARY KEY,
 assessment_id uuid NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
 group_id uuid NOT NULL REFERENCES question_groups(id),
 revision integer NOT NULL,
 placements uuid[] NOT NULL
);
CREATE INDEX assessment_groups_exam ON assessment_groups(assessment_id);
