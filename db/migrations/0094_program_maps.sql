CREATE TABLE program_maps (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 exams uuid[] NOT NULL,
 document jsonb NOT NULL
);
CREATE INDEX program_maps_tenant ON program_maps(tenant_id);
CREATE TABLE program_packets (
 id uuid PRIMARY KEY,
 program_id uuid NOT NULL REFERENCES program_maps(id) ON DELETE CASCADE,
 actor uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 document jsonb NOT NULL
);
CREATE INDEX program_packets_program ON program_packets(program_id);
ALTER TABLE post_exam_publications ADD COLUMN program_maps jsonb;
