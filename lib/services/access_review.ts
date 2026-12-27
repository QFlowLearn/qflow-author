import { and, eq } from "drizzle-orm";
import { db } from "../db.ts";
import { accessReviews, assessments } from "../db/schema.ts";
import type { RequestContext } from "../tenants.ts";
import { getAssessment } from "./assessment_records.ts";
import {
  hasWorkspaceCapability,
  lockWorkspaceAndRequireAuthority,
} from "./workspace_authorization.ts";
import { reviewRecord, faculty, captureReview } from "./exam_review.ts";
import { accessBook, currentReview } from "./access_bindings.ts";
import {
  accessTargets,
  validResolution,
  type AccessBook,
  type AccessView,
} from "../access_review.ts";
import { loadAssessmentItemExports } from "../export/assessment_loader.ts";
import { toAssessmentExportSelectionDocument } from "../export/assessment.ts";

export function accessReview(
  ctx: RequestContext,
  id: string,
  body: Record<string, unknown>,
): Promise<{ status: number; view?: AccessView }> {
  const target = accessTargets.find((t) => t === body.target);
  if (!target) return Promise.resolve({ status: 400 });
  return db.transaction(async (tx) => {
    const reading = body.action === "inspect";
    if (
      !(reading
        ? await hasWorkspaceCapability(ctx, "manage_content", tx)
        : await lockWorkspaceAndRequireAuthority(tx, ctx, { capability: "manage_content" }))
    )
      return { status: 403 };
    const exam = await getAssessment(ctx, id, tx);
    if (!exam) return { status: 404 };
    if (exam.adaptivePlan) return { status: 409 };
    const facultyReview = await reviewRecord(tx, ctx, id);
    if (facultyReview && !facultyReview.participants.includes(ctx.userId)) return { status: 403 };
    const [source] = await tx
      .select({ author: assessments.createdBy })
      .from(assessments)
      .where(and(eq(assessments.tenantId, ctx.tenantId), eq(assessments.id, id)));
    const book: AccessBook = (await accessBook(tx, ctx, id)) ?? { events: [] };
    const user = ctx.userId;
    if (
      book.events.length &&
      user !== source.author &&
      !book.events.some((e) => e.author === user || e.reviewer === user) &&
      !facultyReview
    )
      return { status: 403 };
    const members = await faculty(tx, ctx);
    const built = await loadAssessmentItemExports(
      tx,
      ctx,
      toAssessmentExportSelectionDocument(exam),
      false,
      target,
      true,
    );
    const slots = built.access!.rows;
    if (!reading) {
      const row = slots.find((s) => s.id === body.slot);
      if (!row || row.fingerprint !== body.fingerprint || body.edition !== built.access!.edition)
        return { status: 409 };
      const at = new Date().toISOString();
      if (body.action === "propose") {
        const resolution = validResolution(body.resolution, row, at);
        const reviewer = body.reviewer;
        if (
          !resolution ||
          typeof reviewer !== "string" ||
          !Object.hasOwn(members, reviewer) ||
          reviewer === user ||
          reviewer === source.author ||
          (facultyReview && !facultyReview.participants.includes(reviewer))
        )
          return { status: 422 };
        if (
          row.resource &&
          (await captureReview(tx, ctx, exam)).slots.some(
            (s) => s.id === row.id && s.author === reviewer,
          )
        )
          return { status: 422 };
        book.events.push({
          id: crypto.randomUUID(),
          slot: row.id,
          fingerprint: row.fingerprint,
          target,
          author: user,
          reviewer,
          at,
          resolution,
        });
      } else if (body.action === "approve") {
        const decision = book.events.find((e) => e.id === row.decision?.id);
        if (
          !decision ||
          row.status !== "waiting" ||
          decision.author === user ||
          decision.reviewer !== user ||
          user === source.author ||
          body.checked !== true
        )
          return { status: 403 };
        decision.signed = at;
      } else return { status: 400 };
      await tx
        .insert(accessReviews)
        .values({ tenantId: ctx.tenantId, assessmentId: id, document: book })
        .onConflictDoUpdate({ target: accessReviews.assessmentId, set: { document: book } });
    }
    const current = await currentReview(slots, target, book, members);
    return {
      status: 200,
      view: {
        ...current,
        user,
        target,
        members: Object.fromEntries(
          Object.entries(members).filter(
            ([key]) =>
              key !== source.author && (!facultyReview || facultyReview.participants.includes(key)),
          ),
        ),
      },
    };
  });
}
