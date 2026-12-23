-- Review history belongs to one assessment, never to duplicated draft metadata.
CREATE TABLE exam_reviews (
 assessment_id uuid PRIMARY KEY REFERENCES assessments(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 participants uuid[] NOT NULL,
 document jsonb NOT NULL
);
CREATE INDEX exam_reviews_tenant ON exam_reviews(tenant_id);
CREATE TABLE exam_review_exports (
 receipt_id text PRIMARY KEY REFERENCES assessment_export_receipts(id) ON DELETE CASCADE,
 assessment_id uuid NOT NULL REFERENCES exam_reviews(assessment_id) ON DELETE CASCADE,
 round_number integer NOT NULL,
 form_id text NOT NULL
);
