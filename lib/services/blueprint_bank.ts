import { bindings } from "./group_bindings.ts";
import { restrictions } from "./post_exam_identity.ts";
import { held } from "../post_exam.ts";
import { isCanonicalUuid } from "../uuid.ts";
import { and, asc, inArray, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "../db.ts";
import {
  assessments,
  assessmentParts,
  assessmentPlacements,
  questions,
  questionRevisions,
} from "../db/schema.ts";
import type { RequestContext } from "../tenants.ts";
import { hasWorkspaceCapability, lockWorkspace } from "./workspace_authorization.ts";
import { isAdaptiveAssessment } from "./assessment_membership.ts";
import { insertBankRevisions } from "./assessment_bank_selection.ts";
import { assessBlueprintCoverage, previewBlueprintPlacement } from "../assessment_blueprint.ts";
import { parseValidPersistedDraft, type PersistedDraft } from "../persisted_draft.ts";
import type { BlueprintBankCommand, BlueprintSearch, BlueprintSaved } from "../blueprint_bank.ts";

const pageSize = 20;

export function revisionPoints(draft: PersistedDraft) {
  if (draft.maximumScore !== undefined) return draft.maximumScore;
  if (
    draft.preserveSourceXml ||
    draft.customResponseProcessingXml ||
    draft.responseMode === "custom"
  )
    return null;
  if (draft.type === "multi_select" && draft.responseMode === "partial")
    return draft.correctIds?.length ?? null;
  return draft.type === "single_select" || draft.type === "multi_select" ? 1 : null;
}

type Result =
  | { status: 403 | 404 | 409 }
  | { status: 200; value: BlueprintSearch }
  | { status: 201; value: BlueprintSaved };

/** Search and commit share the same workspace, revision and coverage rules. */
export function blueprintBank(
  ctx: RequestContext,
  assessmentId: string,
  command: BlueprintBankCommand,
): Promise<Result> {
  return db.transaction(async (tx): Promise<Result> => {
    if (
      (command.action === "place" && !(await lockWorkspace(tx, ctx.tenantId))) ||
      !(await hasWorkspaceCapability(ctx, "manage_content", tx))
    )
      return { status: 403 };
    const query = tx
      .select({ blueprint: assessments.blueprint, metadata: assessments.metadata })
      .from(assessments)
      .where(and(eq(assessments.tenantId, ctx.tenantId), eq(assessments.id, assessmentId)));
    const [exam] = await (command.action === "place" ? query.for("update") : query);
    if (!exam) return { status: 404 };
    if (exam.blueprint._tag !== "Defined" || (await isAdaptiveAssessment(tx, assessmentId)))
      return { status: 409 };
    const current = await tx
      .select({
        id: assessmentPlacements.id,
        partId: assessmentParts.id,
        itemId: questions.id,
        target: assessmentPlacements.blueprintTargetId,
        body: questionRevisions.body,
      })
      .from(assessmentParts)
      .innerJoin(
        assessmentPlacements,
        eq(assessmentParts.id, assessmentPlacements.assessmentPartId),
      )
      .innerJoin(
        questions,
        and(
          eq(questions.id, assessmentPlacements.questionId),
          eq(questions.tenantId, ctx.tenantId),
        ),
      )
      .innerJoin(
        questionRevisions,
        and(
          eq(questionRevisions.questionId, questions.id),
          eq(questionRevisions.tenantId, ctx.tenantId),
          or(
            eq(questionRevisions.revision, assessmentPlacements.pinnedRevision),
            and(
              sql`${assessmentPlacements.pinnedRevision} is null`,
              eq(questionRevisions.id, questions.latestRevisionId),
            ),
          ),
        ),
      )
      .where(eq(assessmentParts.assessmentId, assessmentId));
    const placements = current.map((row) => {
      const draft = parseValidPersistedDraft(row.body);
      return {
        id: row.id,
        itemId: row.itemId,
        questionType: draft.type,
        blueprintTargetId: row.target ?? undefined,
        points: revisionPoints(draft),
      };
    });
    const target = assessBlueprintCoverage(exam.blueprint, placements).targets.find(
      (t) => t.id === command.targetId,
    );
    if (!target?.remaining) return { status: 409 };
    // A copied assessment or a changed target must never inherit this verification.
    const signature = confirmationSignature(assessmentId, target);
    const prior = exam.metadata.blueprintConfirmations;
    const confirmations = prior && typeof prior === "object" && !Array.isArray(prior) ? prior : {};
    const rules = await restrictions(tx, ctx.tenantId);
    const { bank, scope } = activeBankRevisions(tx, ctx.tenantId);
    if (command.action === "search") {
      const verified = new Set(
        Object.entries(confirmations).flatMap(([id, value]) =>
          value === signature && isCanonicalUuid(id) ? [id] : [],
        ),
      );
      const existing = new Set(placements.map((p) => p.itemId));
      const rows = await bank
        .where(and(scope, bankSearchTerm(command.query)))
        .orderBy(
          desc(sql`${questionRevisions.body}->>'type' = ${target.questionType}`),
          ...(existing.size ? [asc(inArray(questions.id, [...existing]))] : []),
          ...(verified.size ? [desc(inArray(questionRevisions.id, [...verified]))] : []),
          desc(questions.updatedAt),
          questions.id,
          desc(questionRevisions.revision),
        )
        .limit(pageSize + 1)
        .offset(command.page * pageSize);
      const candidates = rows
        .slice(0, pageSize)
        .map((row): BlueprintSearch["candidates"][number] => {
          const draft = parseValidPersistedDraft(row.body);
          return {
            itemId: row.itemId,
            revision: row.revision,
            title: draft.title,
            questionType: draft.type,
            points: revisionPoints(draft),
            status: rules.some((t) => held(t, row.itemId, row.revision))
              ? "held"
              : existing.has(row.itemId)
                ? "duplicate"
                : draft.type !== target.questionType
                  ? "incompatible"
                  : verified.has(row.id)
                    ? "verified"
                    : "review",
          };
        });
      return { status: 200, value: { candidates, more: rows.length > pageSize, placements } };
    }
    const [row] = await bank.where(
      and(
        scope,
        eq(questions.id, command.itemId),
        eq(questionRevisions.revision, command.revision),
      ),
    );
    if (!row) return { status: 404 };
    if (rules.some((t) => held(t, row.itemId, row.revision))) return { status: 409 };
    const draft = parseValidPersistedDraft(row.body);
    const { partId, replaceId, beforePlacementId } = command.destination;
    const item = {
      placementId: replaceId ?? crypto.randomUUID(),
      itemId: row.itemId,
      revision: row.revision,
      draft,
    };
    if (
      !command.confirmed ||
      !previewBlueprintPlacement(
        exam.blueprint,
        placements,
        {
          id: item.placementId,
          itemId: item.itemId,
          questionType: draft.type,
          points: revisionPoints(draft),
          blueprintTargetId: target.id,
        },
        replaceId,
      )
    )
      return { status: 409 };
    if (replaceId) {
      if (
        (await bindings(tx, ctx.tenantId, assessmentId)).some((g) =>
          g.placements.includes(replaceId),
        )
      )
        return { status: 409 };
      if (!current.some((p) => p.id === replaceId && p.partId === partId)) return { status: 409 };
      await tx
        .update(assessmentPlacements)
        .set({
          questionId: item.itemId,
          pinnedRevision: item.revision,
          blueprintTargetId: target.id,
          updatedAt: sql`now()`,
        })
        .where(eq(assessmentPlacements.id, replaceId));
    } else {
      const [part] = await tx
        .select({ id: assessmentParts.id })
        .from(assessmentParts)
        .where(and(eq(assessmentParts.id, partId), eq(assessmentParts.assessmentId, assessmentId)));
      if (
        !part ||
        !(await insertBankRevisions(tx, assessmentId, partId, [item], beforePlacementId, target.id))
      )
        return { status: 409 };
    }
    await tx
      .update(assessments)
      .set({
        updatedAt: sql`now()`,
        metadata: {
          ...exam.metadata,
          blueprintConfirmations: { ...confirmations, [row.id]: signature },
        },
      })
      .where(eq(assessments.id, assessmentId));
    return {
      status: 201,
      value: {
        selection: { items: [item], partId },
        targetId: target.id,
        destination: command.destination,
      },
    };
  });
}

export function confirmationSignature(
  assessmentId: string,
  target: import("../assessment_blueprint.ts").AssessmentBlueprintCoverageTarget,
) {
  return JSON.stringify([
    assessmentId,
    target.id,
    target.outcomeId,
    target.outcomeTitle,
    target.cognitiveDemand,
    target.difficulty,
    target.questionType,
  ]);
}

export function activeBankRevisions(
  tx: import("../db.ts").QflowDatabaseTransaction,
  tenantId: string,
) {
  const bank = tx
    .select({
      id: questionRevisions.id,
      itemId: questions.id,
      revision: questionRevisions.revision,
      body: questionRevisions.body,
    })
    .from(questions)
    .innerJoin(
      questionRevisions,
      and(eq(questionRevisions.questionId, questions.id), eq(questionRevisions.tenantId, tenantId)),
    );
  const scope = and(eq(questions.tenantId, tenantId), eq(questions.lifecycleState, "active"));
  return { bank, scope };
}

export function bankSearchTerm(query: string) {
  const term = "%" + query.replace(/[\\%_]/g, "\\$&") + "%";
  return query
    ? or(
        ilike(questionRevisions.searchText, term),
        ilike(sql`${questionRevisions.body}->>'title'`, term),
      )
    : undefined;
}
