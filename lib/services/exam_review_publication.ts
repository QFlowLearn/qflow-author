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

export function reviewRequired(id: string) {
  return Response.json(
    {
      error: "ExamReviewRequired",
      message: "This exam requires faculty sign-off.",
      reviewUrl: reviewHref(id),
    },
    { status: 409 },
  );
}
export async function publicationReview(ctx: RequestContext, exam: AssessmentRecord) {
  const saved = await reviewRecord(db, ctx, exam.id);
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
  if (gate.status !== "signed") return gate.status === "optional";
  const { assessmentId, formId, roundNumber } = gate;
  const parsed = parseAssessmentExportFinalReceiptId(receiptId);
  if (!parsed.ok) return false;
  const stored = await findAssessmentExportReceipt(ctx, assessmentId, parsed.receiptId);
  if (
    !stored.ok ||
    publishedCanonicalRevision(JSON.parse(stored.document), assessmentId, receiptId) !==
      gate.canonical
  )
    return false;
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
