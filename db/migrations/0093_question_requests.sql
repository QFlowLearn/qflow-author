CREATE TABLE question_requests (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 assessment_id uuid NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
 coordinator_id uuid NOT NULL,
 participants uuid[] NOT NULL,
 document jsonb NOT NULL
);
CREATE INDEX question_requests_by_exam ON question_requests(tenant_id,assessment_id);
