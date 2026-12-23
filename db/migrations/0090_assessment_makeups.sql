-- The source may later change or be deleted. Only the new draft owns the comparison.
CREATE TABLE assessment_makeups (
  assessment_id uuid PRIMARY KEY REFERENCES assessments(id) ON DELETE CASCADE,
  reference_form jsonb NOT NULL,
  decisions jsonb NOT NULL DEFAULT '[]'::jsonb
);
