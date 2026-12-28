import { accessBook } from "./access_bindings.ts";
import { availableChecks } from "./follow_up.ts";
import { plans, activity, handoff } from "../follow_up.ts";
import { teamEdition } from "./team_rules.ts";
import { standardRecord } from "./standard_bindings.ts";
import { loadAssessmentItemExports } from "../export/assessment_loader.ts";
import { toAssessmentExportSelectionDocument } from "../export/assessment.ts";
import { bindings } from "./group_bindings.ts";
import { programsForExam } from "./program_bindings.ts";
import { restrictions, examCanonical, blockedPlacements } from "./post_exam_identity.ts";
import { followUpHref } from "../post_exam.ts";
export function reuseBlocked(id: string) {
  return Response.json(
    {
      error: "QuestionReuseBlocked",
      reviewUrl: followUpHref(id),
      message: "Resolve post-exam holds before publishing.",
    },
    { status: 409 },
  );
}
import { and, eq } from "drizzle-orm";
import { parseAssessmentExportFinalReceiptId } from "../export/assessment_export_http.ts";
import { findAssessmentExportReceipt } from "../export/assessment_export_receipt_store.ts";
import { db } from "../db.ts";
import { examReviewExports } from "../db/schema.ts";
import { reviewHref, reviewSigned } from "../exam_review.ts";
import { publishedCanonicalRevision } from "../assessment_publication_status.ts";
import type { RequestContext } from "../tenants.ts";
import type { AssessmentRecord } from "./assessment_records.ts";
import { hasWorkspaceCapability } from "./workspace_authorization.ts";
import { captureReview, faculty, reviewRecord } from "./exam_review.ts";

export function reviewRequired(id: string, standard = false) {
  return Response.json(
    {
      error: "ExamReviewRequired",
      message: standard
        ? "Review and approve the passing standard on the saved exam."
        : "This exam requires faculty sign-off.",
      reviewUrl: standard ? "/items/standard?exam=" + id : reviewHref(id),
    },
    { status: 409 },
  );
}
/** Resolve approved student content for the requested delivery receipt. */
export async function deliveryRequirements(
  ctx: RequestContext,
  exam: AssessmentRecord,
  codes: readonly string[],
) {
  const access = (await accessBook(db, ctx, exam.id))
    ? (await loadAssessmentItemExports(db, ctx, toAssessmentExportSelectionDocument(exam))).access
    : undefined;
  const prefix = "qflow.export.follow_up_requires_deliver.";
  const tag = codes.find((code) => code.startsWith(prefix));
  const book = tag ? await standardRecord(db, ctx.tenantId, exam.id) : undefined;
  const edition = book?.history.find(
    (e) => e.edition === book.active && tag === prefix + e.edition,
  );
  return {
    access,
    requiresFollowUp: Boolean(tag),
    followUp: edition ? handoff(edition) : undefined,
  };
}

export async function publicationReview(ctx: RequestContext, exam: AssessmentRecord) {
  const groups = await bindings(db, ctx.tenantId, exam.id);
  if (groups.some((g) => g.hold)) return { status: "held" } as const;
  const rules = await restrictions(db, ctx.tenantId);
  if ((await blockedPlacements(db, ctx, exam, rules)).length) return { status: "held" } as const;
  const book = await standardRecord(db, ctx.tenantId, exam.id);
  if (book && (book.active || book.copy || book.proposal || book.rounds.length)) {
    const edition = book.history.find((e) => e.edition === book.active);
    if (
      !edition ||
      !(await faculty(db, ctx))[edition.approver] ||
      !(await loadAssessmentItemExports(db, ctx, toAssessmentExportSelectionDocument(exam)))
        .approvedStandard
    )
      return { status: "required", standard: true } as const;
    if (plans(edition.rules).some((p) => p.activity.check)) {
      const checks = await availableChecks(db, ctx, exam.id);
      if (!plans(edition.rules).every((p) => activity(p.activity, edition.form, checks)))
        return { status: "required", standard: true } as const;
    }
  }
  const saved = await reviewRecord(db, ctx, exam.id);
  // A resumed upload may carry a different form than today's draft.
  if (
    !saved &&
    !exam.adaptivePlan &&
    ((await accessBook(db, ctx, exam.id)) ||
      (await teamEdition(db, ctx.tenantId, exam.id)) ||
      book ||
      groups.length ||
      rules.length ||
      (await programsForExam(db, ctx.tenantId, exam.id)).length)
  )
    return {
      status: "optional",
      assessmentId: exam.id,
      canonical: await examCanonical(db, ctx, exam),
    } as const;
  if (!saved) return { status: "optional" } as const;
  if (
    !exam.adaptivePlan &&
    exam.parts.some((p) => p.placements.some((s) => "itemId" in s)) &&
    (await hasWorkspaceCapability(ctx, "manage_content"))
  ) {
    const form = await captureReview(db, ctx, exam);
    if (reviewSigned(saved.document, form, await faculty(db, ctx)))
      return {
        status: "signed",
        assessmentId: exam.id,
        formId: form.fingerprint,
        canonical: form.canonical,
        roundNumber: saved.document.rounds.length,
      } as const;
  }
  return { status: "required" } as const;
}

/** Bind the receipt actually used by the durable attempt, including resumed Canvas uploads. */
export async function bindSignedExport(
  ctx: RequestContext,
  gate: Awaited<ReturnType<typeof publicationReview>>,
  receiptId: string,
) {
  if (gate.status === "held" || gate.status === "required") return false;
  if (!gate.canonical) return gate.status === "optional";
  const { assessmentId } = gate;
  const parsed = parseAssessmentExportFinalReceiptId(receiptId);
  if (!parsed.ok) return false;
  const stored = await findAssessmentExportReceipt(ctx, assessmentId, parsed.receiptId);
  if (
    !stored.ok ||
    publishedCanonicalRevision(JSON.parse(stored.document), assessmentId, receiptId) !==
      gate.canonical
  )
    return false;
  if (gate.status === "optional") return true;
  const { formId, roundNumber } = gate;
  const [existing] = await db
    .select()
    .from(examReviewExports)
    .where(eq(examReviewExports.receiptId, receiptId));
  if (existing) return existing.formId === formId && existing.assessmentId === assessmentId;
  await db.insert(examReviewExports).values({ receiptId, assessmentId, formId, roundNumber });
  return true;
}

/** Keep immutable receipt bytes intact while identifying the signed review copy. */
export async function reviewReceiptHeaders(
  assessmentId: string,
  receiptId: string,
): Promise<Record<string, string>> {
  const [binding] = await db
    .select()
    .from(examReviewExports)
    .where(
      and(
        eq(examReviewExports.assessmentId, assessmentId),
        eq(examReviewExports.receiptId, receiptId),
      ),
    );
  return binding
    ? { "x-qflow-review-form": binding.formId, "x-qflow-review-round": String(binding.roundNumber) }
    : {};
}
