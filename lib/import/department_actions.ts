import { sql } from "drizzle-orm";
import { db } from "../db.ts";
import { resolveUserId, type RequestContext } from "../tenants.ts";
import { getMigrationBatch } from "./migration_batches.ts";
import { pilotWorkspace, type PilotWorkspace } from "./pilot_inventory.ts";
import { updateMigrationItems } from "./migration_run_review.ts";
import {
  checks,
  contract,
  changes,
  dispositions,
  MoveError,
  parseJson,
  stableId,
  text,
} from "./department_contract.ts";
import { related } from "./department_inventory.ts";
import { verifyPractice } from "./department_practice.ts";

type View = Extract<PilotWorkspace, { stage: "review" }>;
async function report(ctx: RequestContext, id: string) {
  const batch = await getMigrationBatch(ctx, id);
  const view = batch && (await pilotWorkspace(ctx, batch));
  if (view?.stage !== "review" || view.pilot.withdrawn_at)
    throw new MoveError("Course unavailable.");
  return view;
}
async function companion(data: FormData, key: string) {
  const file = data.get(key);
  if (typeof file === "string" || !file) return file?.trim() ?? "";
  if (file.size > 5000000) throw new MoveError("Choose a JSON file under 5 MB.");
  return (await file.text()).trim();
}
async function configure(ctx: RequestContext, view: View, data: FormData) {
  const department = text(data.get("department"), "department", 120);
  const roster = await related(db, ctx.tenantId, view.batch, department);
  const template = roster.find(
    (v) => v.batch === data.get("template") && v.baseline && !v.withdrawn,
  );
  if (data.get("template") && !template)
    throw new MoveError("Choose a frozen mapping from this department.");
  const raw = await companion(data, "contract");
  const previous = template?.contract;
  const extras = raw ? parseJson(raw) : {};
  if (!extras || typeof extras !== "object" || Array.isArray(extras))
    throw new MoveError("Provide a JSON mapping object.");
  const c = contract({
    fields: previous?.fields ?? {},
    paths: previous?.paths,
    objectives: previous?.objectives,
    ...extras,
    source: data.get("source"),
    version: data.get("version"),
    identifier: data.get("identifier"),
    extent: data.get("extent"),
  });
  const prior = roster.find(
    (m) =>
      m.course === view.pilot.course &&
      m.baseline &&
      !m.withdrawn &&
      m.contract.source === c.source,
  );
  const old = prior?.baseline ? [...prior.baseline.records, ...prior.baseline.carried] : [];
  const current = view.records.map((r) => stableId(c, r));
  changes(
    old.map((r) => r.stable!),
    current,
    c.retired,
  );
  const ids = new Set([...current, ...old.map((r) => r.stable)]);
  if (
    c.history.some((h) => !ids.has(h.id)) ||
    c.exams.some((e) => e.members.some((id) => !ids.has(id)))
  )
    throw new MoveError("Check exam and history identifiers against the bank.");
  if (view.packages.some((p) => ["Queued", "Analyzing"].includes(p.execution._tag)))
    throw new MoveError("Wait for analysis to finish.");
  await db.execute(
    sql`insert into department_moves(batch,department,contract,configured_by) values(${view.batch},${department},${JSON.stringify(c)}::jsonb,${resolveUserId(ctx)})`,
  );
}
async function link(ctx: RequestContext, v: View, run: string) {
  const rows = v.records.filter(
    (r) => r.run === run && r.canReuse && !r.choice && !r.revision && r.decision === "pending",
  );
  if (!rows.length) throw new MoveError("No eligible links in this file.");
  const choices = rows.map((r) => ({ id: r.id, revision: r.candidate!.revision }));
  await updateMigrationItems(
    ctx,
    run,
    rows.map((r) => r.id),
    { kind: "reject", reviewNote: "Verified identical content and media" },
    Object.fromEntries(
      rows.map((r) => [
        r.id,
        { contentHash: r.hash, contextHash: r.context, decision: r.decision },
      ]),
    ),
    async (tx) => {
      await tx.execute(sql`insert into migration_pilot_choices(item_id,context_hash,disposition,revision_id)
 select i.id,i.context_hash,'reuse',x.revision from jsonb_to_recordset(${JSON.stringify(choices)}::jsonb) as x(id uuid,revision uuid) join migration_items i on i.id=x.id
 on conflict(item_id) do update set context_hash=excluded.context_hash,disposition='reuse',revision_id=excluded.revision_id`);
    },
  );
}
export async function departmentAction(ctx: RequestContext, id: string, data: FormData) {
  const v = await report(ctx, id);
  const actor = resolveUserId(ctx),
    action = data.get("action"),
    m = v.move;
  if (!m && action === "move-configure" && !v.pilot.signed_at) return configure(ctx, v, data);
  if (!m || !v.delta) throw new MoveError("Configure a department first.");
  const current = v.department.find((c) => c.batch === id)!;
  const latest = current.decisions[0];
  if (latest?.action === "withdraw") throw new MoveError("This course was withdrawn.");
  if (!m.baseline && action === "move-link") return link(ctx, v, text(data.get("run"), "file"));
  if (!m.baseline && action === "move-freeze") {
    const totals = dispositions(v.records);
    if (
      totals.pending ||
      v.records.some((r) => r.needsResolution || (!r.revision && !r.reason)) ||
      v.packages.some((p) => !["Failed", "Analyzed", "Committed"].includes(p.execution._tag))
    )
      throw new MoveError("Reconcile every row before freezing.");
    const baseline = {
      course: v.pilot.course,
      collection: v.collection,
      mapping: v.pilot.mapping,
      previous: v.delta.previous,
      carried: v.delta.carried,
      records: v.records,
      summary: { totals: v.totals, exceptions: v.exceptions },
      totals,
      structure: v.structure,
      packages: v.packages,
      assets: v.assets,
      artifacts: v.artifacts,
      retiredImpacts: v.delta.retiredImpacts,
    };
    await db.execute(
      sql`update department_moves set baseline=${JSON.stringify(baseline)}::jsonb,frozen_at=now(),frozen_by=${actor} where batch=${id}`,
    );
    return;
  }
  if (m.baseline && !latest && action === "move-verify") {
    const result = await verifyPractice(
      ctx.tenantId,
      v,
      text(data.get("receipt"), "publication"),
      parseJson(text(await companion(data, "sheet"), "practice sheet", 5000000)),
    );
    await db.execute(
      sql`update department_moves set verification=${JSON.stringify(result)}::jsonb,verified_by=${actor},verified_at=now() where batch=${id}`,
    );
    return;
  }
  const resolutions: Record<string, string> = {};
  if (action === "move-accept" && !latest && m.baseline) {
    if (
      !m.verification ||
      checks.some((k) => data.get(k) !== "on") ||
      v.packages.some((p) => p.execution._tag === "Failed") ||
      m.contract.files.length
    )
      throw new MoveError(
        "Verify practice, resolve losses and check all comparisons. Resupply failed or unparsed files in a new batch.",
      );
    for (const finding of v.repairs)
      resolutions[finding.id] = text(
        data.get("repair-" + finding.id),
        "repair evidence for " + finding.description,
      );
  } else if (action === "move-restore" && current.current) {
    // Revert the course pointer only. Never rewrite existing publications or bank revisions.
  } else if (action !== "move-withdraw" || current.current)
    throw new MoveError("Invalid course transition.");
  const minutes = Number(text(data.get("minutes"), "faculty minutes", 6));
  if (!Number.isSafeInteger(minutes) || minutes < 0) throw new MoveError("Enter whole minutes.");
  const reason = text(data.get("reason"), "decision reason");
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`insert into department_decisions(batch,actor,action,reason,minutes,resolutions) values(${id},${actor},${action.slice(5)},${reason},${minutes},${JSON.stringify(resolutions)}::jsonb)`,
    );
    if (action === "move-withdraw")
      await tx.execute(
        sql`update migration_pilots set withdrawn_at=now(),withdrawn_by=${actor} where batch_id=${id}`,
      );
  });
}
export async function departmentManifest(ctx: RequestContext, id: string) {
  const v = await pilotForArchive(ctx, id);
  if (!v?.move) throw new MoveError("Choose a department.");
  const courses = [];
  for (const entry of v.department) {
    const view = entry.batch === id ? v : await pilotForArchive(ctx, entry.batch);
    if (!view?.move) throw new MoveError("Course unavailable.");
    const { move, delta, pilot, records, assets, artifacts, packages } = view;
    courses.push({
      ...entry,
      move,
      pilot,
      delta,
      live: move.baseline
        ? undefined
        : {
            records,
            structure: view.structure,
            assets,
            artifacts,
            packages,
            totals: dispositions(records),
          },
    });
  }
  return Response.json(
    {
      schema: "qflow.department.v1",
      department: v.move.department,
      collection: v.collection,
      activeTotals: dispositions(
        courses.flatMap((c) =>
          c.current && c.move.baseline
            ? [...c.move.baseline.records, ...c.move.baseline.carried]
            : [],
        ),
      ),
      courses,
    },
    {
      headers: {
        "cache-control": "private, no-store",
        "content-disposition": 'attachment; filename="department-' + id + '.json"',
      },
    },
  );
}
async function pilotForArchive(ctx: RequestContext, id: string) {
  const batch = await getMigrationBatch(ctx, id);
  const view = batch && (await pilotWorkspace(ctx, batch));
  return view?.stage === "review" ? view : null;
}

/** Supply positions only. The source reviewer must supply independent expectations. */
export function departmentTemplate(v: View, receipt: string | null) {
  const sample = v.move?.baseline && v.samples.find((s) => s.receipt === receipt);
  if (receipt !== null && !sample) return new Response(null, { status: 404 });
  const data = sample
    ? ["full", "incorrect", "blank", "partial", "corrected"].map((label) => ({
        label,
        attempt: "",
        total: null,
        items: sample.items.map(({ position }) => ({
          position,
          answered: null,
          score: null,
          explanation: null,
        })),
      }))
    : {
        fields: {},
        paths: {},
        objectives: {},
        aliases: {},
        exams: [],
        history: [],
        losses: [],
        files: [],
        retired: [],
      };
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      "content-disposition":
        'attachment; filename="' + (sample ? "practice" : "mapping") + "-" + v.batch + '.json"',
    },
  });
}
