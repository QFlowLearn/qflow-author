import { bindings } from "./group_bindings.ts";
import { groupResource, displayMaterial } from "../question_groups.ts";
import { examIdentity, blockedPlacements } from "./post_exam_identity.ts";
import { parseAssessmentPartOptions } from "../assessment_arrangement.ts";
import { and, eq, inArray, desc, arrayContains, sql } from "drizzle-orm";
import { db, type DbReadConnection } from "../db.ts";
import {
  examReviews,
  examReviewExports,
  assessments,
  assessmentDeliveryPublishAttempts,
  assessmentCanvasPublishAttempts,
  organizationMemberships,
  users,
  questionRevisions,
  questionReviewRequests,
} from "../db/schema.ts";
import { hasCapability, parseRole } from "../roles.ts";
import { parseQuestionProvenanceEntry } from "../question_provenance.ts";
import { classifyReviewIndependence } from "../publication_evidence.ts";
import { type RequestContext } from "../tenants.ts";
import {
  type ReviewHistory,
  type ReviewCommand,
  type ReviewForm,
  type ReviewSlot,
  type ExamReviewView,
  participants,
  applyReview,
} from "../exam_review.ts";
import { getAssessment, type AssessmentRecord } from "./assessment_records.ts";
import { assessmentSelectionRevisions } from "./bank_question_identity.ts";
import {
  hasWorkspaceCapability,
  lockWorkspaceAndRequireAuthority,
} from "./workspace_authorization.ts";
import { parseValidPersistedDraft } from "../persisted_draft.ts";
import { revisionPoints } from "./blueprint_bank.ts";
import { sha256Hex } from "../sha256.ts";
import { canonicalJsonStringify, projectJsonPersistenceObject } from "../canonical_json.ts";
import { readAssessmentPublicationReview } from "./assessment_publication_status.ts";
import type { ObjectReader } from "../storage_contract.ts";

function digest(value: object) {
  return sha256Hex(
    new TextEncoder().encode(canonicalJsonStringify(projectJsonPersistenceObject(value))),
  );
}
export async function faculty(
  db: DbReadConnection,
  ctx: RequestContext,
): Promise<Record<string, string>> {
  const rows = await db
    .select({
      id: users.id,
      name: users.displayName,
      email: users.email,
      role: organizationMemberships.role,
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(users.id, organizationMemberships.userId))
    .where(eq(organizationMemberships.tenantId, ctx.tenantId));
  return Object.fromEntries(
    rows.flatMap((r) => {
      const role = parseRole(r.role);
      return role && hasCapability(role, "manage_content") ? [[r.id, r.name || r.email]] : [];
    }),
  );
}

/** Stable placement, exact revision and owned upload references. Bank review evidence is informational. */
export async function captureReview(
  database: DbReadConnection,
  ctx: RequestContext,
  exam: AssessmentRecord,
): Promise<ReviewForm> {
  const selected = await assessmentSelectionRevisions(database, ctx.tenantId, exam.id);
  if (!selected?.length || exam.adaptivePlan) throw Error("A review requires fixed questions");
  const ids = selected.map((r) => r.revisionId);
  const authors = await database
    .select({ id: questionRevisions.id, provenance: questionRevisions.provenance })
    .from(questionRevisions)
    .where(and(eq(questionRevisions.tenantId, ctx.tenantId), inArray(questionRevisions.id, ids)));
  const authorById = new Map(
    authors.map((r) => [r.id, parseQuestionProvenanceEntry(r.provenance).event.author.id]),
  );
  const bank = await database
    .select({
      id: questionReviewRequests.revisionId,
      by: questionReviewRequests.decidedBy,
      state: questionReviewRequests.state,
    })
    .from(questionReviewRequests)
    .where(
      and(
        eq(questionReviewRequests.tenantId, ctx.tenantId),
        inArray(questionReviewRequests.revisionId, ids),
      ),
    )
    .orderBy(desc(questionReviewRequests.requestedAt));
  const groups = await bindings(database, ctx.tenantId, exam.id);
  const slots: ReviewSlot[] = [];
  const sections: ReviewForm["sections"] = [];
  const blueprint = exam.blueprint;
  for (const part of exam.parts) {
    const settings = parseAssessmentPartOptions(part.options);
    if (!settings.ok) throw Error("Stored assessment part settings are invalid.");
    const section: ReviewForm["sections"][number] = {
      id: part.id,
      title: part.title,
      options: settings.options,
      content: [],
    };
    sections.push(section);
    let number = 0;
    for (const pl of part.placements) {
      if ("content" in pl) section.content.push({ before: number, anchor: pl });
      else number++;
    }
    // Standalone stimuli have no explicit dependency graph. Recheck the entire section when changed.
    const material = await digest({
      instructions: section.options.instructionsHtml ?? "",
      content: section.content,
    });
    for (const pl of part.placements) {
      if ("content" in pl) continue;
      const row = selected.find(
        (r) =>
          r.itemId === pl.itemId &&
          (pl.snapshotRev === null
            ? r.revisionId === r.latestRevisionId
            : r.revision === pl.snapshotRev),
      );
      const author = row && authorById.get(row.revisionId);
      if (!row || !author) throw Error("Missing exam review revision");
      const draft = parseValidPersistedDraft(row.body);
      const target =
        blueprint._tag === "Defined"
          ? blueprint.targets.find((t) => t.id === pl.blueprintTargetId)
          : undefined;
      const outcome =
        blueprint._tag === "Defined"
          ? blueprint.outcomes.find((o) => o.id === target?.outcomeId)
          : undefined;
      const evidence = bank.find((e) => e.id === row.revisionId);
      const group = groups.find((g) => g.placements.includes(pl.id));
      const index = group?.placements.indexOf(pl.id) ?? -1;
      slots.push({
        ...(group
          ? {
              resource: groupResource(group, index),
              stimuli: displayMaterial(group.version, index + 1),
              group: {
                id: group.groupId,
                instance: group.instance,
                revision: group.revision,
                title: group.version.title,
              },
            }
          : {}),
        id: pl.id,
        partId: part.id,
        itemId: pl.itemId,
        revisionId: row.revisionId,
        revision: row.revision,
        author,
        title: draft.title,
        questionType: draft.type,
        points: revisionPoints(draft),
        scoring:
          draft.customResponseProcessingXml || draft.preserveSourceXml
            ? "custom"
            : (draft.responseMode ??
              (draft.type === "single_select" || draft.type === "multi_select"
                ? "all_or_nothing"
                : "default")),
        fixed: !!pl.fixed,
        targetId: pl.blueprintTargetId,
        alignment: canonicalJsonStringify([
          pl.blueprintTargetId,
          target?.outcomeId ?? null,
          outcome?.title ?? null,
          target?.cognitiveDemand ?? null,
          target?.difficulty ?? null,
          target?.questionType ?? null,
        ]),
        material: group
          ? await digest({
              material,
              mode: group.version.mode,
              index,
              order: group.placements,
              visible: displayMaterial(group.version, index + 1),
            })
          : material,
        bank:
          evidence?.state === "approved" && evidence.by
            ? classifyReviewIndependence(author, evidence.by)
            : "none",
      });
    }
  }
  const { canonical, programMaps } = await examIdentity(database, ctx, exam);
  const fingerprint = await digest({
    canonical,
    blueprint,
    sections,
    slots: slots.map((s) => [s.id, s.revisionId, s.partId, s.targetId, s.fixed]),
    title: exam.title,
  });
  return {
    ...(programMaps ? { programMaps } : {}),
    updatedAt: exam.updatedAt,
    id: exam.id,
    title: exam.title,
    blueprint,
    sections,
    slots,
    canonical,
    fingerprint,
  };
}

export async function reviewRecord(database: DbReadConnection, ctx: RequestContext, id: string) {
  const [record] = await database
    .select()
    .from(examReviews)
    .where(and(eq(examReviews.tenantId, ctx.tenantId), eq(examReviews.assessmentId, id)));
  return record;
}

async function publications(ctx: RequestContext, id: string) {
  const rows = await db
    .select({
      round: examReviewExports.roundNumber,
      receipt: examReviewExports.receiptId,
      delivery: assessmentDeliveryPublishAttempts.id,
      canvas: assessmentCanvasPublishAttempts.id,
    })
    .from(examReviewExports)
    .leftJoin(
      assessmentDeliveryPublishAttempts,
      and(
        eq(assessmentDeliveryPublishAttempts.exportReceiptId, examReviewExports.receiptId),
        eq(assessmentDeliveryPublishAttempts.tenantId, ctx.tenantId),
        eq(assessmentDeliveryPublishAttempts.phase, "published"),
      ),
    )
    .leftJoin(
      assessmentCanvasPublishAttempts,
      and(
        eq(assessmentCanvasPublishAttempts.exportReceiptId, examReviewExports.receiptId),
        eq(assessmentCanvasPublishAttempts.tenantId, ctx.tenantId),
        eq(assessmentCanvasPublishAttempts.phase, "published"),
      ),
    )
    .where(eq(examReviewExports.assessmentId, id));
  return rows.flatMap(({ round, receipt, delivery, canvas }) =>
    delivery
      ? [{ round, receipt, channel: "Deliver", id: "qflow-" + delivery }]
      : canvas
        ? [{ round, receipt, channel: "Canvas", id: canvas }]
        : [],
  );
}

export async function queueReviews(ctx: RequestContext) {
  if (!(await hasWorkspaceCapability(ctx, "manage_content"))) return [];
  return db
    .select({
      id: assessments.id,
      title: assessments.title,
      due: sql<string>`${examReviews.document}->'rounds'->-1->'plan'->>'due'`,
    })
    .from(examReviews)
    .innerJoin(assessments, eq(assessments.id, examReviews.assessmentId))
    .where(
      and(
        eq(examReviews.tenantId, ctx.tenantId),
        eq(assessments.tenantId, ctx.tenantId),
        arrayContains(examReviews.participants, [ctx.userId]),
      ),
    );
}
type Result = { status: 403 | 404 | 409 } | { status: 200; view: ExamReviewView };
export async function examReview(
  ctx: RequestContext,
  id: string,
  command: ReviewCommand,
  storage?: ObjectReader,
): Promise<Result> {
  const result = await db.transaction(async (tx) => {
    const reading = command.action === "inspect";
    if (
      !(reading
        ? await hasWorkspaceCapability(ctx, "manage_content", tx)
        : await lockWorkspaceAndRequireAuthority(tx, ctx, { capability: "manage_content" }))
    )
      return 403;
    const exam = await getAssessment(ctx, id, tx);
    if (!exam) return 404;
    if (exam.adaptivePlan || !exam.parts.some((p) => p.placements.some((s) => "itemId" in s)))
      return 409;
    const saved = await reviewRecord(tx, ctx, id);
    if (saved && !saved.participants.includes(ctx.userId)) return 403;
    const members = await faculty(tx, ctx);
    const history: ReviewHistory = saved?.document ?? {
      coordinator: ctx.userId,
      rounds: [],
      threads: [],
      names: {},
    };
    const blocked = await blockedPlacements(tx, ctx, exam);
    if (command.action === "sign" && blocked.length) return 409;
    const current = await captureReview(tx, ctx, exam);
    if (command.action !== "inspect") {
      if (
        !applyReview(history, current, members, command, {
          actor: ctx.userId,
          time: new Date().toISOString(),
        })
      )
        return 409;
      const last = history.rounds.at(-1);
      if (!last) throw Error("Missing review round");
      const data = {
        document: history,
        participants: participants(last.plan, history.coordinator),
      };
      if (saved) await tx.update(examReviews).set(data).where(eq(examReviews.assessmentId, id));
      else
        await tx.insert(examReviews).values({ ...data, assessmentId: id, tenantId: ctx.tenantId });
    }
    return {
      exam,
      members,
      current,
      held: blocked.map((b) => b.position),
      history: history.rounds.length ? history : null,
    };
  });
  if (typeof result === "number") return { status: result };
  const { exam, ...view } = result;
  const published =
    storage && exam.metadata.delivery
      ? await readAssessmentPublicationReview(db, ctx, exam, storage)
      : { status: "unavailable" as const };
  return {
    status: 200,
    view: { ...view, user: ctx.userId, published, publications: await publications(ctx, id) },
  };
}
