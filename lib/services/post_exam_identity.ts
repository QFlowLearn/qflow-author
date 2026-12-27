import { bindings } from "./group_bindings.ts";
import { groupResource } from "../question_groups.ts";
import { parseQtiFixedTestOrdering } from "@longsightgroup/qti3-core";
import { strFromU8, unzipSync } from "fflate";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type DbReadConnection } from "../db.ts";
import {
  assessmentDeliveryPublishAttempts,
  assessmentExportReceipts,
  postExamPublications,
  postExamReviews,
  questionRevisions,
} from "../db/schema.ts";
import { accessBook } from "./access_bindings.ts";
import { assessmentItemResourceId, placementResource } from "../export/assessment_loader.ts";
import { parseAssessmentExportReceiptEvidence } from "../export/assessment_export_receipt_evidence.ts";
import {
  assessmentExportArtifactStorageKey,
  readMaterializedAssessmentExportArtifact,
} from "../export/assessment_export_artifact.ts";
import { publishedCanonicalRevision } from "../assessment_publication_status.ts";
import type { RequestContext } from "../tenants.ts";
import type { ObjectReader } from "../storage_contract.ts";
import { isCanonicalUuid } from "../uuid.ts";
import {
  disposition,
  held,
  type Evidence,
  type Snapshot,
  type Source,
  type Use,
  type Workspace,
  type FollowUp,
} from "../post_exam.ts";
import { parseDeliveryPublishAttemptRow } from "./delivery_publish_attempt_state.ts";
import {
  buildValidatedQti3Assessment,
  toAssessmentExportSelectionDocument,
} from "../export/assessment.ts";
import { loadAssessmentItemExports } from "../export/assessment_loader.ts";
import { createAssessmentCanonicalRevisionId } from "../export/assessment_export_preflight.ts";

import { assessmentSelectionRevisions } from "./bank_question_identity.ts";
import type { AssessmentRecord } from "./assessment_records.ts";

export async function restrictions(database: DbReadConnection, tenant: string) {
  const rows = await database
    .select({ tasks: sql<FollowUp[]>`${postExamReviews.document}->'tasks'` })
    .from(postExamReviews)
    .where(eq(postExamReviews.tenantId, tenant));
  return rows
    .flatMap((row) => row.tasks)
    .filter((t) => t.decision === "revise" || t.decision === "retire");
}
export async function examUses(
  database: DbReadConnection,
  ctx: RequestContext,
  exam: AssessmentRecord,
): Promise<Use[]> {
  const selected = await assessmentSelectionRevisions(database, ctx.tenantId, exam.id);
  if (!selected) throw Error("Cannot establish assessment membership");
  const groups = await bindings(database, ctx.tenantId, exam.id);
  const uses: Use[] = [];
  const resourceFor = placementResource(Boolean(await accessBook(database, ctx, exam.id)));
  for (const p of exam.parts)
    for (const pl of p.placements) {
      if ("content" in pl) continue;
      const r = selected.find(
        (x) =>
          x.itemId === pl.itemId &&
          (pl.snapshotRev === null
            ? x.revisionId === x.latestRevisionId
            : x.revision === pl.snapshotRev),
      );
      if (!r) throw Error("Missing question revision");
      const plan = exam.blueprint;
      const target =
        plan._tag === "Defined"
          ? plan.targets.find((t) => t.id === pl.blueprintTargetId)
          : undefined;
      const outcome =
        plan._tag === "Defined"
          ? plan.outcomes.find((o) => o.id === target?.outcomeId)?.title
          : null;
      const group = groups.find((g) => g.placements.includes(pl.id));
      const resource = group ? undefined : resourceFor(r.itemId, r.revision, pl.id);
      uses.push({
        ...(resource?.startsWith("placement-") ? { resource } : {}),
        ...(group
          ? {
              resource: groupResource(group, group.placements.indexOf(pl.id)),
              maximum: group.version.members[group.placements.indexOf(pl.id)].points,
              group: {
                size: group.placements.length,
                id: group.groupId,
                revision: group.revision,
                instance: group.instance,
                title: group.version.title,
              },
            }
          : {}),
        question: r.itemId,
        revision: r.revision,
        revisionId: r.revisionId,
        placement: pl.id,
        position: uses.length + 1,
        section: p.title,
        outcome: outcome ?? null,
      });
    }
  return uses;
}
export async function blockedPlacements(
  database: DbReadConnection,
  ctx: RequestContext,
  exam: AssessmentRecord,
  tasks?: FollowUp[],
): Promise<Workspace["blocked"]> {
  const rules = tasks ?? (await restrictions(database, ctx.tenantId));
  if (!rules.length) return [];
  const uses = await examUses(database, ctx, exam);
  return uses.flatMap(({ question, revision, position, revisionId, placement }) => {
    if (!placement) return [];
    const target = { assessment: exam.id, placement, revisionId };
    return rules
      .filter((t) => held(t, question, revision, target))
      .map((t) => ({
        position,
        question,
        revision,
        target,
        id: t.id,
        retired: disposition(t)?.action === "retire",
      }));
  });
}

/** Bind the durable attempt's own receipt before releasing its package to Deliver. */
export async function preserveUses(ctx: RequestContext, exam: AssessmentRecord, receiptId: string) {
  if (exam.adaptivePlan) return;
  const [saved] = await db
    .select()
    .from(postExamPublications)
    .where(eq(postExamPublications.receiptId, receiptId));
  if (saved) return;
  const [row] = await db
    .select()
    .from(assessmentExportReceipts)
    .where(
      and(
        eq(assessmentExportReceipts.id, receiptId),
        eq(assessmentExportReceipts.tenantId, ctx.tenantId),
        eq(assessmentExportReceipts.assessmentId, exam.id),
      ),
    );
  if (!row) throw Error("Missing export receipt");
  const { canonical, programMaps } = await examIdentity(db, ctx, exam);
  if (publishedCanonicalRevision(JSON.parse(row.receipt), exam.id, receiptId) !== canonical)
    throw Error("Delivery package differs from saved assessment");
  const uses = await examUses(db, ctx, exam);

  await db.insert(postExamPublications).values({ receiptId, uses, programMaps });
}

const path = (use: Use) =>
  "items/" + (use.resource ?? assessmentItemResourceId(use.question, use.revision)) + ".xml";
/** Old packages prove the bank revision and authored positions, never a live placement ID. */
async function legacyUses(ctx: RequestContext, bytes: Uint8Array) {
  const entries = unzipSync(bytes, { filter: (f) => f.name === "assessment.xml" });
  if (!entries["assessment.xml"]) return [];
  const order = parseQtiFixedTestOrdering(strFromU8(entries["assessment.xml"]));
  if (!order.ok) return [];
  const hrefs = order.value.sections.flatMap((s) => s.items.map((r) => r.href));
  const ids = hrefs.flatMap((h) => {
    const id = /^items\/item-([\da-f-]+)-r\d+\.xml$/.exec(h)?.[1];
    return isCanonicalUuid(id) ? [id] : [];
  });
  if (!ids.length) return [];
  const rows = await db
    .select({
      question: questionRevisions.questionId,
      revision: questionRevisions.revision,
      revisionId: questionRevisions.id,
    })
    .from(questionRevisions)
    .where(
      and(eq(questionRevisions.tenantId, ctx.tenantId), inArray(questionRevisions.questionId, ids)),
    );
  return hrefs.flatMap((h, i) => {
    const r = rows.find(
      (x) => "items/" + assessmentItemResourceId(x.question, x.revision) + ".xml" === h,
    );
    return r ? [{ ...r, position: i + 1, placement: null, outcome: null }] : [];
  });
}
export function matchUses(
  snapshot: Snapshot,
  uses: Use[],
  actor: string,
  minimum: number,
): Evidence {
  const paths = new Set<string>(),
    duplicates = new Set<string>();
  for (const { href } of snapshot.items)
    if (href) {
      if (paths.has(href)) duplicates.add(href);
      paths.add(href);
    }
  return {
    ...snapshot,
    at: new Date().toISOString(),
    actor,
    minimum,
    items: snapshot.items.map((row) => {
      const matches = uses.filter((use) => path(use) === row.href);
      if (row.href && duplicates.has(row.href))
        return { ...row, uses: [], reason: "ambiguous" as const };
      return matches.length
        ? { ...row, uses: matches }
        : { ...row, uses: [], reason: "missing" as const };
    }),
  };
}
export async function publishedUses(ctx: RequestContext, source: Source, storage: ObjectReader) {
  const id = source.publish.replace(/^qflow-/, "");
  if (!isCanonicalUuid(id)) return null;
  const [row] = await db
    .select({
      attempt: assessmentDeliveryPublishAttempts,
      receipt: assessmentExportReceipts,
      map: postExamPublications,
    })
    .from(assessmentDeliveryPublishAttempts)
    .innerJoin(
      assessmentExportReceipts,
      eq(assessmentExportReceipts.id, assessmentDeliveryPublishAttempts.exportReceiptId),
    )
    .leftJoin(postExamPublications, eq(postExamPublications.receiptId, assessmentExportReceipts.id))
    .where(
      and(
        eq(assessmentDeliveryPublishAttempts.id, id),
        eq(assessmentDeliveryPublishAttempts.tenantId, ctx.tenantId),
        eq(assessmentDeliveryPublishAttempts.assessmentId, source.assessment),
        eq(assessmentExportReceipts.tenantId, ctx.tenantId),
        eq(assessmentExportReceipts.assessmentId, source.assessment),
      ),
    );
  if (!row) return null;
  const attempt = parseDeliveryPublishAttemptRow(row.attempt);
  if (
    attempt.phase !== "published" ||
    attempt.response.publishId !== source.publish ||
    attempt.response.version.assessmentVersionId !== source.version
  )
    return null;
  const proof = parseAssessmentExportReceiptEvidence(JSON.parse(row.receipt.receipt));
  if (
    !proof.ok ||
    proof.value.receiptId !== row.receipt.id ||
    proof.value.package.sha256 !== source.digest ||
    proof.value.target.id !== "qti3-conformant"
  )
    return null;
  const receipt = row.receipt.id;
  if (row.map) return { receipt, uses: row.map.uses };
  const artifact = await readMaterializedAssessmentExportArtifact(storage, {
    ...proof.value.package,
    storageKey: assessmentExportArtifactStorageKey({
      tenantId: ctx.tenantId,
      assessmentId: source.assessment,
      artifactSha256: source.digest,
    }),
  });
  return { receipt, uses: artifact.ok ? await legacyUses(ctx, artifact.value) : [] };
}

export async function examIdentity(
  database: DbReadConnection,
  ctx: RequestContext,
  exam: AssessmentRecord,
) {
  const exports = await loadAssessmentItemExports(
    database,
    ctx,
    toAssessmentExportSelectionDocument(exam),
  );
  const test = await buildValidatedQti3Assessment(exports.document);
  const canonical = await createAssessmentCanonicalRevisionId({
    assessmentId: exam.id,
    assessmentXml: test.xml,
    itemsXml: exports.itemsXml,
    programMaps: exports.programMaps,
  });
  return { canonical, programMaps: exports.programMaps, standards: exports.standardsByItem };
}
export async function examCanonical(
  database: DbReadConnection,
  ctx: RequestContext,
  exam: AssessmentRecord,
) {
  return (await examIdentity(database, ctx, exam)).canonical;
}

export async function hasBlockedPlacements(ctx: RequestContext, exam: AssessmentRecord) {
  return (await blockedPlacements(db, ctx, exam)).length > 0;
}
