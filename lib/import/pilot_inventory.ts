import {
  sourceStructure,
  departmentInventory,
  departmentSummary,
  moveInfo,
  related,
} from "./department_inventory.ts";
import { repairChecks } from "./department_contract.ts";
import { assessmentItemResourceId } from "../export/assessment_loader.ts";
import { revisionPoints } from "../services/blueprint_bank.ts";
import { parseValidPersistedDraft } from "../persisted_draft.ts";
import { sql } from "drizzle-orm";
import { db, type QflowDatabaseTransaction } from "../db.ts";
import type { RequestContext } from "../tenants.ts";
import { canStartBankIntake } from "../services/bank_intake_access.ts";
import { reconcile, type PilotItem, type Prior } from "./pilot_reconciliation.ts";
import type { MigrationBatchRecord } from "./migration_types.ts";

type Reader = Pick<typeof db, "execute">;
type Pilot = {
  course: string;
  mapping: { categories: string; framework: string; steward: string };
  created_by: string;
  created_at: string;
  withdrawn_at: string | null;
  withdrawn_by: string | null;
  signed_by: string | null;
  signed_at: string | null;
  signoff: Record<string, unknown> | null;
};
async function configuration(reader: Reader, tenant: string, batch: string) {
  const [pilot] = await reader.execute<Pilot>(sql`
 select p.* from migration_pilots p join migration_batches b on b.id=p.batch_id
 where b.id=${batch} and b.tenant_id=${tenant}`);
  return pilot;
}

// Project only reconciliation evidence. Never pull source XML, answer keys or assets into the manifest.
async function inventory(reader: Reader, tenant: string, batch: string, course: string) {
  const items = await reader.execute<PilotItem>(sql`
 select i.id,r.id as run,r.source_filename as filename,i.source_identifier as identifier,
 i.source_href as href,i.position,i.title,i.item_type as type,i.readiness,i.content_hash as hash,
 i.context_hash as context,i.exact_content_identity as exact,i.decision,i.review_note as reason,
 i.reviewed_by as reviewer,c.disposition as choice,
 to_jsonb(array(select distinct w->>'code' from jsonb_array_elements(i.warnings) w)) as warnings,
 case when jsonb_typeof(i.imported_draft->'tags')='array' then i.imported_draft->'tags' else '[]'::jsonb end as categories,
 coalesce(i.imported_draft#>>'{scoring,mode}',i.imported_draft#>>'{scoring,type}',i.imported_draft->>'responseMode') as scoring,
 qr.question_id as question,qr.id as revision,q.owner_user_id as owner
 from migration_runs r join migration_items i on i.run_id=r.id
 left join migration_pilot_choices c on c.item_id=i.id and c.context_hash=i.context_hash
 left join question_revisions made on made.question_id=i.created_question_id and made.revision=i.created_revision and made.tenant_id=r.tenant_id
 left join question_revisions qr on qr.id=coalesce(made.id,c.revision_id) and qr.tenant_id=r.tenant_id
 left join questions q on q.id=qr.question_id and q.tenant_id=r.tenant_id
 where r.tenant_id=${tenant} and r.batch_id=${batch} order by r.batch_position,i.position`);
  const move = await moveInfo(reader, tenant, batch);
  if (move?.baseline) {
    const { records, summary, previous, carried, retiredImpacts } = move.baseline;
    return {
      ...summary,
      records,
      move,
      delta: {
        previous,
        carried,
        retiredImpacts,
        retired: move.contract.retired,
        omitted: carried.map((r) => r.stable!),
      },
    };
  }
  if (move) {
    const { history, delta } = await departmentInventory(
      reader,
      tenant,
      batch,
      course,
      items,
      move,
    );
    return { ...reconcile(items, history), move, delta };
  }
  const history = await reader.execute<Prior>(sql`
 select r.source_filename as filename,i.source_identifier as identifier,i.source_href as href,
 i.content_hash as hash,i.exact_content_identity as exact,q.id as question,qr.id as revision,
 q.latest_revision_id is distinct from qr.id as "localEdit",
 (q.lifecycle_state='active' and (r.collection_id is null or exists
 (select 1 from bank_collection_items m where m.collection_id=r.collection_id and m.question_id=q.id and m.tenant_id=r.tenant_id))) as available
 from migration_pilots p join migration_runs r on r.batch_id=p.batch_id
 join migration_items i on i.run_id=r.id
 join question_revisions qr on qr.question_id=i.created_question_id and qr.revision=i.created_revision and qr.tenant_id=r.tenant_id
 join questions q on q.id=qr.question_id and q.tenant_id=r.tenant_id
 where r.tenant_id=${tenant} and p.course=${course} and p.batch_id<>${batch}
 and r.collection_id is not distinct from (select collection_id from migration_runs where batch_id=${batch} limit 1)
 and p.created_at<(select created_at from migration_pilots where batch_id=${batch})
 order by r.committed_at desc,i.position`);
  return { ...reconcile(items, history), move: null, delta: null };
}

async function samples(tenant: string, records: ReturnType<typeof reconcile>["records"]) {
  const revisions = new Set(records.flatMap((r) => (r.revision ? [r.revision] : [])));
  if (!revisions.size) return [];
  const rows = await db.execute<{
    receipt: string;
    title: string;
    assessment: string;
    version: string;
    digest: string;
    uses: {
      question: string;
      revision: number;
      resource?: string;
      revisionId: string;
      position: number;
      maximum: number | null;
    }[];
  }>(sql`
 select a.export_receipt_id as receipt,x.title,a.assessment_id as assessment,
 a.response->'version'->>'assessmentVersionId' as version,a.response->'version'->>'sourcePackageSha256' as digest,p.uses
 from assessment_delivery_publish_attempts a join post_exam_publications p on p.receipt_id=a.export_receipt_id
 join assessment_export_receipts e on e.id=p.receipt_id and e.assessment_id=a.assessment_id and e.tenant_id=a.tenant_id
 join assessments x on x.id=a.assessment_id and x.tenant_id=a.tenant_id
 where a.tenant_id=${tenant} and a.phase='published' and e.target_id='qti3-conformant'
 and a.response->'version'->>'sourcePackageSha256'=e.receipt::jsonb#>>'{package,sha256}'
 order by a.published_at desc`);
  const matches = rows.filter(
    (r) => r.version && r.uses.length && r.uses.every((u) => revisions.has(u.revisionId)),
  );
  const ids = [...new Set(matches.flatMap((r) => r.uses.map((u) => u.revisionId)))];
  if (!ids.length) return [];
  const points = new Map<string, number | null>();
  const bodies = await db.execute<{ id: string; body: unknown }>(
    sql`select id,body from question_revisions where tenant_id=${tenant} and id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`,
  );
  for (const row of bodies) points.set(row.id, revisionPoints(parseValidPersistedDraft(row.body)));
  return matches.map((r) => ({
    receipt: r.receipt,
    title: r.title,
    assessment: r.assessment,
    version: r.version,
    digest: r.digest,
    items: r.uses.map(({ revisionId, position, maximum, question, revision, resource }) => ({
      href: "items/" + (resource ?? assessmentItemResourceId(question, revision)) + ".xml",
      revisionId,
      position,
      maximum: maximum ?? points.get(revisionId) ?? null,
    })),
  }));
}

export async function pilotWorkspace(ctx: RequestContext, batch: MigrationBatchRecord) {
  const first = batch.runs[0]?.destination;
  if (
    batch.purpose !== "recover_existing" ||
    first?._tag !== "WorkspaceBank" ||
    batch.runs.some(
      (r) =>
        r.destination._tag !== "WorkspaceBank" || r.destination.collectionId !== first.collectionId,
    ) ||
    !(await canStartBankIntake(ctx, first.collectionId))
  )
    return null;
  const pilot = await configuration(db, ctx.tenantId, batch.id);
  const jobs =
    await db.execute(sql`select 1 from migration_commit_jobs j join migration_runs r on r.id=j.id
 where r.batch_id=${batch.id} and r.tenant_id=${ctx.tenantId} limit 1`);
  const started = !!jobs.length || batch.runs.some((r) => r.execution._tag === "Committed");
  if (!pilot) {
    if (started) return null;
    const templates = await db.execute<{
      course: string;
      batch: string;
      mapping: Pilot["mapping"];
    }>(sql`
      select distinct on (p.course) p.course,p.batch_id as batch,p.mapping
      from migration_pilots p join migration_runs r on r.batch_id=p.batch_id
      where r.tenant_id=${ctx.tenantId} and r.collection_id is not distinct from ${first.collectionId}::uuid
        and p.signed_at is not null
      order by p.course,p.signed_at desc`);
    return { stage: "setup" as const, templates };
  }
  const report = await inventory(db, ctx.tenantId, batch.id, pilot.course);
  return {
    stage: "review" as const,
    batch: batch.id,
    collection: first.collectionId,
    pilot,
    started,
    repairs: report.move
      ? repairChecks(report.move.contract, [
          ...report.records.flatMap((r) => (r.revision ? r.warnings : [])),
          ...batch.runs.flatMap((r) => r.summary.globalWarnings?.map((w) => w.code) ?? []),
        ])
      : [],
    structure: report.move ? await sourceStructure(db, ctx.tenantId, batch.id) : [],
    department: report.move
      ? await departmentSummary(ctx.tenantId, batch.id, report.move.department)
      : [],
    templates:
      !report.move && !started
        ? (await related(db, ctx.tenantId, batch.id))
            .filter((m) => m.baseline && !m.withdrawn)
            .map((m) => ({ batch: m.batch, course: m.course, department: m.department }))
        : [],
    assets: await db.execute(
      sql`select a.run_id,a.source_path,a.mime_type,a.size,a.sha256 from migration_assets a join migration_runs r on r.id=a.run_id where r.tenant_id=${ctx.tenantId} and r.batch_id=${batch.id} order by r.batch_position,a.source_path`,
    ),
    artifacts: await db.execute(
      sql`select a.id,a.run_id,a.kind,a.filename,a.size,a.sha256 from conversion_source_artifacts a join migration_runs r on r.id=a.run_id where r.tenant_id=${ctx.tenantId} and r.batch_id=${batch.id} order by r.batch_position,a.kind`,
    ),
    packages: batch.runs.map((r) => ({
      run: r.id,
      filename: r.sourceFilename,
      adapter: r.adapter,
      rows:
        r.execution._tag === "Failed"
          ? null
          : report.records.filter((row) => row.run === r.id).length,
      execution: r.execution,
      summary: r.summary,
      approval: r.approval,
    })),
    ...report,
    samples: await samples(ctx.tenantId, report.records),
  };
}
export type PilotWorkspace = NonNullable<Awaited<ReturnType<typeof pilotWorkspace>>>;

/** Both foreground and queued commits must honor withdrawal and explicit duplicate decisions. */
export async function assertPilotSelection(
  tx: QflowDatabaseTransaction,
  tenant: string,
  batch: string,
  ids: readonly string[],
) {
  const pilot = await configuration(tx, tenant, batch);
  if (!pilot) return;
  if (pilot.withdrawn_at || pilot.signed_at) throw new Error("This course pilot is closed.");
  const selected = new Set(ids);
  const { records, move } = await inventory(tx, tenant, batch, pilot.course);
  if (move?.baseline) throw new Error("Department baseline closed.");
  if (records.some((r) => selected.has(r.id) && r.needsResolution))
    throw new Error("Resolve repeated sources in the course pilot before importing.");
}
