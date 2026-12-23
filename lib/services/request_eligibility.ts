import { and, eq, inArray, desc } from "drizzle-orm";
import type { QflowDatabaseTransaction as Tx } from "../db.ts";
import {
  draftSessions,
  questions,
  questionRevisions,
  questionReviewRequests,
  uploadsTable,
  assessmentMakeups,
} from "../db/schema.ts";
import type { RequestContext } from "../tenants.ts";
import { parseValidPersistedDraft } from "../persisted_draft.ts";
import { parseQuestionProvenanceEntry } from "../question_provenance.ts";
import { held } from "../post_exam.ts";
import { restrictions } from "./post_exam_identity.ts";
import { loadQuestionSelectionIdentities } from "./bank_question_identity.ts";
import { bankSearchTerm, revisionPoints, confirmationSignature } from "./blueprint_bank.ts";
import { sameQuestion, type MakeupReference, type Revision } from "../assessment_makeup.ts";
import type { Candidate, Plan, Row, Target, Contribution } from "../question_requests.ts";
import { isCanonicalUuid } from "../uuid.ts";
import { ASSET_ATTR_REGEX } from "../asset_refs.ts";
import { uploadIdFromUrl } from "../uploads.ts";

type Filter = { ids: string[] } | { query: string; page: number; item?: string };
export async function candidates(tx: Tx, ctx: RequestContext, filter: Filter) {
  const rows = await tx
    .select({
      revisionId: questionRevisions.id,
      itemId: questions.id,
      revision: questionRevisions.revision,
      body: questionRevisions.body,
      provenance: questionRevisions.provenance,
      xml: questionRevisions.qtiXml,
    })
    .from(questions)
    .innerJoin(
      questionRevisions,
      and(
        eq(questionRevisions.questionId, questions.id),
        eq(questionRevisions.tenantId, ctx.tenantId),
      ),
    )
    .where(
      and(
        eq(questions.tenantId, ctx.tenantId),
        eq(questions.lifecycleState, "active"),
        eq(questionRevisions.draftState, "published"),
        "ids" in filter
          ? inArray(questionRevisions.id, filter.ids)
          : filter.item
            ? eq(questions.id, filter.item)
            : bankSearchTerm(filter.query),
      ),
    )
    .orderBy(desc(questions.updatedAt), questions.id, desc(questionRevisions.revision))
    .limit("ids" in filter ? filter.ids.length : 15)
    .offset("ids" in filter ? 0 : filter.page * 15);
  return rows.map(({ body, provenance, xml, ...r }) => {
    const draft = parseValidPersistedDraft(body);
    const candidate: Candidate = {
      ...r,
      title: draft.title,
      points: revisionPoints(draft),
      type: draft.type,
      author: parseQuestionProvenanceEntry(provenance).event.author.id,
    };
    const assets = Array.from(xml.matchAll(ASSET_ATTR_REGEX), (m) => uploadIdFromUrl(m[3])).filter(
      (id): id is string => id !== null,
    );
    return { candidate, draft, assets };
  });
}
export async function drafts(tx: Tx, ctx: RequestContext, slots: Contribution[]) {
  const ids = slots.flatMap((s) => (s.writer === ctx.userId && s.draft ? [s.draft] : []));
  if (!ids.length) return new Map<string, string | null>();
  const rows = await tx
    .select({ id: draftSessions.id, item: draftSessions.publishedQuestionId })
    .from(draftSessions)
    .where(
      and(
        eq(draftSessions.tenantId, ctx.tenantId),
        eq(draftSessions.authorId, ctx.userId),
        inArray(draftSessions.id, ids),
      ),
    );
  return new Map(rows.map((r) => [r.id, r.item]));
}
export async function missingAssets(tx: Tx, ctx: RequestContext, assets: string[]) {
  const ids = [...new Set(assets.filter(isCanonicalUuid))];
  const files = ids.length
    ? await tx
        .select({ id: uploadsTable.id })
        .from(uploadsTable)
        .where(and(eq(uploadsTable.tenantId, ctx.tenantId), inArray(uploadsTable.id, ids)))
    : [];
  const present = new Set(files.map((f) => f.id));
  return new Set(assets.filter((id) => !present.has(id)));
}

export function currentTarget(exam: string, targets: readonly Target[], plan: Plan) {
  return targets.find(
    (t) => confirmationSignature(exam, t) === confirmationSignature(exam, plan.target),
  );
}

/** Readiness is a projection of the saved form, bank and both decisions. */
export async function evaluate(
  tx: Tx,
  ctx: RequestContext,
  plan: Plan,
  form: MakeupReference,
  target?: Target,
) {
  const ids = plan.slots.flatMap((s) => s.attempts.slice(-1).map((a) => a.revisionId));
  const bank = ids.length ? await candidates(tx, ctx, { ids }) : [];
  const missing = await missingAssets(
    tx,
    ctx,
    bank.flatMap((c) => c.assets),
  );
  const reviews = ids.length
    ? await tx
        .select()
        .from(questionReviewRequests)
        .where(
          and(
            eq(questionReviewRequests.tenantId, ctx.tenantId),
            inArray(questionReviewRequests.revisionId, ids),
          ),
        )
    : [];
  const identities = await loadQuestionSelectionIdentities(tx, ctx.tenantId, ids);
  const rules = await restrictions(tx, ctx.tenantId);
  const [makeup] = await tx
    .select()
    .from(assessmentMakeups)
    .where(eq(assessmentMakeups.assessmentId, form.id));
  const accepted: Revision[] = [];
  const rows: Row[] = plan.slots.map((s) => {
    const sub = s.attempts.at(-1);
    const row: Row = { ...s, stage: s.withdrawn ? "withdrawn" : "writing" };
    if (!sub) return row;
    const review = reviews.find((r) => r.id === sub.reviewId && r.revisionId === sub.revisionId);
    row.bankState = review?.state;
    row.bankDate = review?.decidedAt?.toISOString();
    row.bankReviewer = review?.reviewerUserId;
    row.bankNote = review?.decisionNote ?? undefined;
    const found = bank.find((r) => r.candidate.revisionId === sub.revisionId);
    const c = found?.candidate;
    row.points = c?.points;
    const rev = c && {
      ...c,
      questionType: found.draft.type,
      identity: identities.get(c.revisionId) ?? null,
    };
    const placed = form.slots.find(
      (p) =>
        s.placements.includes(p.id) &&
        p.revisionId === sub.revisionId &&
        p.blueprintTargetId === plan.target.id,
    );
    let problem: string | undefined;
    if (!target) problem = "remap";
    else if (!found || !c || !rev) problem = "inactive";
    else if (found.assets.some((a) => missing.has(a))) problem = "media";
    else if (c.type !== target.questionType) problem = "type";
    else if (plan.points !== null && plan.points !== c.points) problem = "points";
    else if (rules.some((t) => held(t, c.itemId, c.revision))) problem = "held";
    else if (makeup?.reference.slots.some((p) => sameQuestion(p, rev))) problem = "overlap";
    else if (!placed && form.slots.some((p) => sameQuestion(p, rev))) problem = "used";
    row.reason = problem;
    if (placed) row.stage = "placed";
    else if (sub.decision?.kind === "decline") row.stage = "declined";
    else if (sub.decision?.kind === "return" || review?.state === "changes_requested")
      row.stage = "returned";
    else if (!sub.decision) row.stage = "pending";
    else if (
      problem ||
      !rev ||
      review?.state !== "approved" ||
      !review.decidedBy ||
      review.decidedBy === sub.author ||
      sub.decision.by === sub.author
    ) {
      row.stage = "blocked";
      row.reason = problem ?? "independent";
    } else if (s.spare) row.stage = "spare";
    else if (accepted.some((p) => sameQuestion(p, rev))) {
      row.stage = "blocked";
      row.reason = "duplicate";
      row.duplicate = accepted.find((p) => sameQuestion(p, rev))?.title;
    } else {
      row.stage = "ready";
      accepted.push(rev);
    }
    return row;
  });
  return { rows, bank };
}
