import { sql } from "drizzle-orm";
import { db } from "../db.ts";
import { changes, dispositions, stableId, type Contract } from "./department_contract.ts";
import type { PilotItem, Prior, reconcile } from "./pilot_reconciliation.ts";
import type { ImportedPart } from "./types.ts";
import type { ImportedOrganizationGroup } from "./organization_groups.ts";

type Reader = Pick<typeof db, "execute">;
export type Move = {
  batch: string;
  department: string;
  contract: Contract;
  started: string;
  configured_by: string;
  baseline: Baseline | null;
  frozen_by: string | null;
  frozen_at: string | null;
  verification: unknown;
  verified_by: string | null;
  verified_at: string | null;
};
type Baseline = {
  records: ReturnType<typeof reconcile>["records"];
  summary: Pick<ReturnType<typeof reconcile>, "exceptions" | "totals">;
  retiredImpacts: { id: string; exams: string[] }[];
  carried: PilotItem[];
  previous: string | null;
  totals: ReturnType<typeof dispositions>;
};
type Decision = {
  id: number;
  elapsedSeconds: number;
  batch: string;
  action: string;
  actor: string;
  decided: string;
  minutes: number;
  reason: string;
};
export async function moveInfo(reader: Reader, tenant: string, batch: string) {
  const [move] = await reader.execute<Move>(
    sql`select m.* from department_moves m join migration_batches b on b.id=m.batch where b.tenant_id=${tenant} and m.batch=${batch}`,
  );
  return move ?? null;
}
export async function related(reader: Reader, tenant: string, batch: string, department?: string) {
  return await reader.execute<{
    batch: string;
    course: string;
    department: string;
    contract: Contract;
    baseline: Baseline | null;
    decisions: Decision[];
    withdrawn: string | null;
    started: string;
    owner: string;
  }>(sql`
 select m.batch,p.course,m.department,m.contract,m.baseline,p.withdrawn_at withdrawn,m.started,p.mapping->>'steward' as owner,
 coalesce((select jsonb_agg(to_jsonb(d)||jsonb_build_object('elapsedSeconds',round(extract(epoch from d.decided-m.started))) order by d.id desc) from department_decisions d where d.batch=m.batch),'[]') decisions
 from department_moves m join migration_pilots p on p.batch_id=m.batch join migration_batches b on b.id=m.batch
 where b.tenant_id=${tenant} and (${department ?? null}::text is null or m.department=${department ?? null})
 and (select collection_id from migration_runs where batch_id=m.batch limit 1) is not distinct from
 (select collection_id from migration_runs where batch_id=${batch} limit 1)
 order by m.started desc`);
}
/** Only project placement order and delivery controls. Instructions and feedback may contain answers. */
export async function sourceStructure(reader: Reader, tenant: string, batch: string) {
  const runs = await reader.execute<{
    id: string;
    parts: ImportedPart[];
    groups: ImportedOrganizationGroup[];
  }>(
    sql`select id,parts,organization_groups as groups from migration_runs where tenant_id=${tenant} and batch_id=${batch} order by batch_position`,
  );
  return runs.map(({ id, groups, parts }) => ({
    run: id,
    groups,
    stages: parts.map(({ id, title, placements, options }) => ({
      id,
      title,
      order: placements.map((p) => ("href" in p ? p.href : null)),
      shuffle: options?.shuffleQuestions,
      feedback: options?.answerFeedbackRelease,
      navigation: options?.navigationMode,
      submission: options?.submissionMode,
      timeLimits: options?.timeLimits,
    })),
  }));
}
export async function departmentInventory(
  reader: Reader,
  tenant: string,
  batch: string,
  course: string,
  items: PilotItem[],
  move: Move,
) {
  const c = move.contract;
  const all = await related(reader, tenant, batch, move.department);
  const prior = all.filter(
    (m) =>
      m.baseline &&
      !m.withdrawn &&
      m.batch !== batch &&
      m.started < move.started &&
      m.contract.source === c.source,
  );
  const seen = new Set<string>();
  const latest = prior.filter((m) => {
    if (seen.has(m.course)) return false;
    seen.add(m.course);
    return true;
  });
  const old = latest.find((m) => m.course === course);
  const previous = old?.baseline ? [...old.baseline.records, ...old.baseline.carried] : [];
  const previousIds = previous.map((r) => r.stable!);
  const index = new Map(items.map((r) => [r.id, r]));
  // Compare complete converted content (including keys and feedback), not package order, names or tag paths.
  // Bind the whole media set conservatively when an adapter cannot identify per-item dependencies.
  const proofs = await reader.execute<{
    id: string;
    fingerprint: string;
    wording: string | null;
  }>(sql`
 with media as (select a.run_id,jsonb_agg(jsonb_build_array(a.source_path,a.sha256) order by a.source_path) files
 from migration_assets a join migration_runs r on r.id=a.run_id where r.batch_id=${batch} group by a.run_id)
 select i.id,encode(sha256(convert_to(jsonb_build_array(i.item_type,
 case when jsonb_typeof(i.imported_draft)='object' then i.imported_draft-'tags' else to_jsonb(i.source_xml) end,
 i.warnings,m.files)::text,'UTF8')),'hex') fingerprint,
 encode(sha256(convert_to(nullif(concat_ws(' ',i.imported_draft->>'bodyHtml',i.imported_draft->>'promptHtml'),''),'UTF8')),'hex') wording
 from migration_runs r join migration_items i on i.run_id=r.id left join media m on m.run_id=r.id
 where r.batch_id=${batch} and r.tenant_id=${tenant}`);
  for (const proof of proofs) {
    const r = index.get(proof.id)!;
    const stable = stableId(c, r);
    Object.assign(r, proof, {
      stable,
      course,
      category: Object.hasOwn(c.paths, stable) ? c.paths[stable] : r.categories.join(" / "),
      objective: Object.hasOwn(c.objectives, stable) ? c.objectives[stable] : "",
    });
  }
  const delta = changes(
    previousIds,
    items.map((r) => r.stable!),
    c.retired,
  );
  const omitted = new Set(delta.omitted);
  const carried = previous.filter((r) => omitted.has(r.stable!));
  const revisions = new Map<string, PilotItem>();
  for (const m of latest)
    for (const r of [...m.baseline!.records, ...m.baseline!.carried])
      if (r.revision && !revisions.has(r.id)) revisions.set(r.id, r);
  const targets = await reader.execute<{
    revision: string;
    question: string;
    available: boolean;
    localEdit: boolean;
    exams: string[];
  }>(sql`
 select qr.id revision,q.id question,q.latest_revision_id is distinct from qr.id as "localEdit",
 (q.lifecycle_state='active' and (r.collection_id is null or exists(select 1 from bank_collection_items b where b.collection_id=r.collection_id and b.question_id=q.id and b.tenant_id=q.tenant_id))) available,
 to_jsonb(array(select distinct x.title||' · '||x.id from assessment_placements pl join assessment_parts p on p.id=pl.assessment_part_id join assessments x on x.id=p.assessment_id where x.tenant_id=q.tenant_id and pl.question_id=q.id)) exams
 from question_revisions qr join questions q on qr.question_id=q.id and q.tenant_id=qr.tenant_id
 join migration_runs r on r.id=(select id from migration_runs where batch_id=${batch} limit 1)
 where qr.tenant_id=${tenant} and qr.id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify([...revisions.values(), ...items].map((r) => r.revision).filter(Boolean))}::jsonb))`);
  const byId = new Map(targets.map((t) => [t.revision, t]));
  const history: Prior[] = [];
  const affected = new Map<string, string[]>();
  for (const r of revisions.values()) {
    const target = byId.get(r.revision!);
    if (!target) continue;
    history.push({ ...r, ...target });
    if (r.course === course && !affected.has(r.stable!)) affected.set(r.stable!, target.exams);
  }
  for (const r of items)
    r.affected = [
      ...new Set([
        ...(affected.get(r.stable!) ?? []),
        ...(byId.get(r.revision ?? "")?.exams ?? []),
        ...c.exams.filter((e) => e.members.includes(r.stable!)).map((e) => e.name),
      ]),
    ];
  return {
    history,
    delta: {
      ...delta,
      previous: old?.batch ?? null,
      carried,
      retiredImpacts: c.retired.map((id) => ({ id, exams: affected.get(id) ?? [] })),
    },
  };
}
export async function departmentSummary(tenant: string, batch: string, department: string) {
  const all = await related(db, tenant, batch, department);
  const active = new Map<string, number>();
  for (const m of all) {
    const last = m.decisions[0];
    if (last?.action === "accept")
      active.set(m.course, Math.max(last.id, active.get(m.course) ?? 0));
  }
  return all.map((m) => {
    const current = !!m.decisions.length && active.get(m.course) === m.decisions[0].id;
    return {
      course: m.course,
      batch: m.batch,
      owner: m.owner,
      started: m.started,
      current,
      decisions: m.decisions,
      totals: m.baseline?.totals ?? null,
      withdrawn: m.withdrawn,
    };
  });
}
