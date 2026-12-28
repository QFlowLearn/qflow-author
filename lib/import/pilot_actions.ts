import { sql } from "drizzle-orm";
import { db } from "../db.ts";
import { listMembers } from "../services/memberships.ts";
import { resolveUserId, type RequestContext } from "../tenants.ts";
import { getMigrationBatch } from "./migration_batches.ts";
import { updateMigrationItems } from "./migration_run_review.ts";
import { pilotWorkspace, type PilotWorkspace } from "./pilot_inventory.ts";

type Review = Extract<PilotWorkspace, { stage: "review" }>;
function required(data: FormData, key: string, max = 500) {
  const value = String(data.get(key) ?? "").trim();
  if (!value || value.length > max) throw new Error("Missing or invalid pilot field.");
  return value;
}

async function start(ctx: RequestContext, batch: string, data: FormData) {
  const course = required(data, "course", 120);
  const steward = required(data, "steward");
  if (!(await listMembers(ctx.tenantId)).some((m) => m.userId === steward))
    throw new Error("Unknown course steward.");
  const mapping = {
    categories: required(data, "categories"),
    framework: required(data, "framework"),
    steward,
  };
  await db.execute(sql`insert into migration_pilots(batch_id,course,mapping,created_by)
 values(${batch},${course},${JSON.stringify(mapping)}::jsonb,${resolveUserId(ctx)})`);
}

async function decide(ctx: RequestContext, view: Review, data: FormData) {
  const row = view.records.find((r) => r.id === data.get("item"));
  const choice = required(data, "choice");
  if (
    !row ||
    (row.revision && row.choice !== "reuse") ||
    !["copy", "reuse", "defer", "exclude"].includes(choice)
  )
    throw new Error("Invalid pilot decision.");
  const target = choice === "reuse" ? row.candidate?.revision : null;
  if (
    choice === "reuse" &&
    (!row.canReuse || !target || target !== data.get("revision") || row.readiness === "blocked")
  )
    throw new Error("Cannot reuse this revision.");
  if (choice === "copy" && !row.duplicate) throw new Error("Accept new items in import review.");
  await updateMigrationItems(
    ctx,
    row.run,
    [row.id],
    { kind: choice === "copy" ? "accept" : "reject", reviewNote: required(data, "reason") },
    { [row.id]: { contentHash: row.hash, contextHash: row.context, decision: row.decision } },
    async (tx) => {
      await tx.execute(sql`insert into migration_pilot_choices(item_id,context_hash,disposition,revision_id)
 select id,context_hash,${choice},${target} from migration_items where id=${row.id}
 on conflict(item_id) do update set context_hash=excluded.context_hash,disposition=excluded.disposition,revision_id=excluded.revision_id`);
    },
  );
}

function points(data: FormData, key: string) {
  const raw = required(data, key, 24);
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error("Invalid score.");
  return Number(raw);
}

/** A staff observation tied to a published version. Author never impersonates a student. */
export function practiceEvidence(view: Review, data: FormData) {
  const sample = view.samples.find((s) => s.receipt === data.get("receipt"));
  if (
    !sample ||
    view.records.some((r) => r.outstanding && r.choice !== "defer") ||
    view.packages.some((p) => p.execution._tag !== "Committed" && p.execution._tag !== "Analyzed")
  )
    throw new Error("Finish review and publish the pilot sample.");
  const partial = new Set(
    view.records.filter((r) => r.scoring === "partial").map((r) => r.revision),
  );
  const checks = ["media", "exhibits", "privacy", "practice"];
  if (checks.some((c) => data.get(c) !== "on")) throw new Error("Complete the practice checks.");
  const maximum = points(data, "maximum");
  const expected = sample.items.every((i) => typeof i.maximum === "number")
    ? sample.items.reduce((sum, i) => sum + (i.maximum ?? 0), 0)
    : null;
  if (
    !maximum ||
    (expected !== null && Math.abs(maximum - expected) > 1e-8) ||
    points(data, "displayed") !== maximum ||
    points(data, "correct") !== maximum ||
    points(data, "incorrect") !== 0
  )
    throw new Error("Practice scores differ.");
  const needsPartial = sample.items.some((i) => partial.has(i.revisionId));
  const some = needsPartial || data.get("partial") || data.get("observed");
  const credit = some ? points(data, "partial") : null;
  if (credit !== null && (credit <= 0 || credit >= maximum || credit !== points(data, "observed")))
    throw new Error("Partial credit differs.");
  return {
    sample,
    reference: required(data, "reference"),
    checks,
    maximum,
    displayed: maximum,
    correct: maximum,
    incorrect: 0,
    partial: credit,
  };
}

export async function pilotAction(ctx: RequestContext, id: string, data: FormData) {
  const batch = await getMigrationBatch(ctx, id);
  const view = batch && (await pilotWorkspace(ctx, batch));
  const action = required(data, "action");
  if (!view) throw new Error("Course pilot unavailable.");
  if (view.stage === "setup" && action === "pilot-start") return await start(ctx, id, data);
  if (view.stage !== "review" || view.pilot.withdrawn_at || view.pilot.signed_at)
    throw new Error("Course pilot unavailable.");
  if (
    view.move?.baseline ||
    (view.move && (action === "pilot-sign" || action === "pilot-withdraw"))
  )
    throw new Error("Use department acceptance for this baseline.");
  const actor = resolveUserId(ctx);
  if (action === "pilot-withdraw" && !view.started) {
    await db.execute(
      sql`update migration_pilots set withdrawn_at=now(),withdrawn_by=${actor} where batch_id=${id}`,
    );
  } else if (action === "pilot-decide") {
    await decide(ctx, view, data);
  } else if (action === "pilot-sign") {
    const evidence = practiceEvidence(view, data);
    await db.execute(
      sql`update migration_pilots set signed_by=${actor},signed_at=now(),signoff=${JSON.stringify(evidence)}::jsonb where batch_id=${id}`,
    );
  } else throw new Error("Invalid pilot action.");
}
