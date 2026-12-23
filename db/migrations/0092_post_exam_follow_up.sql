CREATE TABLE post_exam_publications (
 receipt_id text PRIMARY KEY REFERENCES assessment_export_receipts(id) ON DELETE CASCADE,
 uses jsonb NOT NULL
);
CREATE TABLE post_exam_reviews (
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 assignment_id text NOT NULL,
 version_id text NOT NULL,
 document jsonb NOT NULL,
 PRIMARY KEY (tenant_id,assignment_id,version_id)
);
