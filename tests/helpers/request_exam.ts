import { eq } from "drizzle-orm";
import { db } from "../../lib/db.ts";
import {
  assessmentPlacements,
  questions,
  questionRevisions,
  questionReviewRequests,
  editorialEvents,
  draftSessions,
} from "../../lib/db/schema.ts";
import { getAssessment } from "../../lib/services/assessment_records.ts";
import { createAssessmentDraft, deleteAssessment } from "../assessment_fixture.ts";
import { testAssessmentBlueprint } from "../assessment_blueprint_fixture.ts";
import { facultyAccounts } from "./exam_faculty.ts";
import { addEnrichmentQuestions, withEnrichmentWorkspace } from "./enrichment_workspace.ts";
import type { RequestContext } from "../../lib/tenants.ts";

export function withRequestExam(
  run: (
    ctx: RequestContext,
    accounts: RequestContext[],
    exam: string,
    part: string,
  ) => Promise<void>,
) {
  return withEnrichmentWorkspace(async (ctx) => {
    const { accounts, cleanup } = await facultyAccounts(ctx);
    const blueprint = testAssessmentBlueprint([
      { id: "core", questionType: "single_select", count: 90 },
      { id: "renal", questionType: "single_select", count: 10 },
    ]);
    const exam = await createAssessmentDraft(ctx, {
      title: "Systems II",
      targetCount: 97,
      blueprint,
    });
    try {
      const part = (await getAssessment(ctx, exam.id))?.parts[0].id;
      if (!part) throw Error("Missing exam part");
      const ids = await addEnrichmentQuestions(ctx, 97, db, { distinctContent: true });
      await db.insert(assessmentPlacements).values(
        ids.map((questionId, n) => ({
          id: crypto.randomUUID(),
          questionId,
          assessmentPartId: part,
          position: n + 1,
          blueprintTargetId: n < 90 ? "core" : "renal",
          pinnedRevision: 1,
        })),
      );
      await run(ctx, accounts, exam.id, part);
    } finally {
      await deleteAssessment(ctx, exam.id);
      await db.delete(draftSessions).where(eq(draftSessions.tenantId, ctx.tenantId));
      await db
        .delete(questionReviewRequests)
        .where(eq(questionReviewRequests.tenantId, ctx.tenantId));
      await db.delete(editorialEvents).where(eq(editorialEvents.tenantId, ctx.tenantId));
      await db
        .update(questions)
        .set({ latestRevisionId: null })
        .where(eq(questions.tenantId, ctx.tenantId));
      await db.delete(questionRevisions).where(eq(questionRevisions.tenantId, ctx.tenantId));
      await db.delete(questions).where(eq(questions.tenantId, ctx.tenantId));
      await cleanup();
    }
  });
}
