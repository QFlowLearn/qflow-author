CREATE TABLE migration_pilots (
 batch_id uuid PRIMARY KEY REFERENCES migration_batches(id) ON DELETE CASCADE,
 course text NOT NULL,
 mapping jsonb NOT NULL,
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 withdrawn_by uuid,
 withdrawn_at timestamptz,
 signoff jsonb,
 signed_by uuid,
 signed_at timestamptz
);
CREATE INDEX migration_pilots_course_idx ON migration_pilots(course);

CREATE TABLE migration_pilot_choices (
 item_id uuid PRIMARY KEY REFERENCES migration_items(id) ON DELETE CASCADE,
 context_hash text NOT NULL,
 disposition text NOT NULL CHECK (disposition IN ('copy','reuse','exclude','defer')),
 revision_id uuid,
 CHECK ((disposition = 'reuse') = (revision_id IS NOT NULL))
);
