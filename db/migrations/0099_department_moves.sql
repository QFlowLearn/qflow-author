-- One restricted course batch per extract. Baselines are preserved independently of later bank edits.
CREATE TABLE department_moves (
 batch uuid PRIMARY KEY REFERENCES migration_pilots(batch_id) ON DELETE CASCADE,
 department text NOT NULL, contract jsonb NOT NULL, configured_by uuid NOT NULL,
 started timestamptz NOT NULL DEFAULT now(), baseline jsonb, frozen_at timestamptz, frozen_by uuid,
 verification jsonb, verified_by uuid, verified_at timestamptz
);
CREATE INDEX department_moves_scope ON department_moves(department);
CREATE TABLE department_decisions (
 id bigserial PRIMARY KEY, batch uuid NOT NULL REFERENCES department_moves(batch) ON DELETE CASCADE,
 actor uuid NOT NULL, decided timestamptz NOT NULL DEFAULT now(),
 action text NOT NULL CHECK(action IN ('accept','restore','withdraw')),
 resolutions jsonb NOT NULL DEFAULT '{}',
 reason text NOT NULL, minutes integer NOT NULL CHECK(minutes>=0)
);
