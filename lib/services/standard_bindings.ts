import { and, eq } from "drizzle-orm";
import type { DbReadConnection, QflowDatabaseTransaction } from "../db.ts";
import { passingStandards } from "../db/schema.ts";
import { isCanonicalUuid } from "../uuid.ts";
import { scopes, type Edition } from "../passing_standard.ts";
import type { AssessmentRecord } from "./assessment_records.ts";
export async function standardRecord(db: DbReadConnection, tenant: string, id: string) {
  if (!isCanonicalUuid(id)) return;
  const [record] = await db
    .select()
    .from(passingStandards)
    .where(and(eq(passingStandards.assessmentId, id), eq(passingStandards.tenantId, tenant)));
  return record?.document;
}
export function marker(e: Edition, hrefs: string[]) {
  const options = scopes(e.form);
  const policy = {
    form: e.signature,
    edition: e.edition,
    placements: e.form.slots.map((s, n) => ({ href: hrefs[n], points: s.points })),
    rules: e.rules.map(({ unit, value, scope }) => {
      const entry = options.find((o) => o.scope === scope)!;
      return { unit, value, label: entry.label, members: entry.members };
    }),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(policy));
  return (
    "<!--qflow-standard:" + btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")) + "-->"
  );
}
export async function copyStandard(
  tx: QflowDatabaseTransaction,
  tenant: string,
  source: AssessmentRecord,
  copy: AssessmentRecord,
) {
  const book = await standardRecord(tx, tenant, source.id);
  const prior =
    book?.proposal ?? book?.history.find((e) => e.edition === book.active) ?? book?.copy;
  if (!prior) return;
  const rules = prior.rules.map((r) => ({
    ...r,
    scope: copy.parts[source.parts.findIndex((s) => s.id === r.scope)]?.id ?? r.scope,
  }));
  await tx.insert(passingStandards).values({
    tenantId: tenant,
    assessmentId: copy.id,
    document: { rounds: [], history: [], copy: { rules, form: prior.form } },
  });
}
