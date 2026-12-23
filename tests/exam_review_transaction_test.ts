import { receiptApiRoute } from "../lib/http/routes/assessment_api/receipt.ts";
import { newAuthoringItemLanguage } from "../lib/types/item_language.ts";
import { afterAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { db, shutdownDb } from "../lib/db.ts";
import {
  assessmentCanvasPublishAttempts,
  assessmentExportReceipts,
  assessmentParts,
  assessmentPlacements,
  examReviewExports,
  organizationMemberships,
  questionReviewRequests,
} from "../lib/db/schema.ts";
import { examReview, queueReviews } from "../lib/services/exam_review.ts";
import { publicationReview, bindSignedExport } from "../lib/services/exam_review_publication.ts";
import { duplicateAssessment, getAssessment } from "../lib/services/assessment_records.ts";
import { makeupExam } from "../lib/services/assessment_makeup.ts";
import { setPlacementFollowLatest } from "../lib/services/assessment_structure.ts";
import { requestQuestionReview, decideQuestionReview } from "../lib/services/question_reviews.ts";
import { createCanvasPublishHandler } from "../lib/http/routes/assessment_api/publish_canvas.ts";
import { invokeHttpRoute, makeHttpRequest } from "./helpers/http_route.ts";
import { saveQuestionRevisionFixture } from "./question_revision_fixture.ts";
import { exportQti3TestItemXml } from "./qti3_writer_test_helpers.ts";
import { createMemoryObjectStorage } from "./memory_object_storage.ts";
import { exportCanvasPackage } from "./canvas_publish_export_fixture.ts";
import { successfulCanvasFetch } from "./canvas_publish_transport_fixture.ts";
import {
  canvasTestRuntime,
  deleteCanvasConnectionFixture,
  seedCanvasConnectionFixture,
  TEST_CANVAS_CONNECTION_ID,
} from "./canvas_connection_fixture.ts";
import { facultyAccounts } from "./helpers/exam_faculty.ts";
import { withEnrichmentWorkspace, addEnrichmentQuestions } from "./helpers/enrichment_workspace.ts";
import { testAssessmentBlueprint } from "./assessment_blueprint_fixture.ts";
import { createAssessmentDraft, deleteAssessment } from "./assessment_fixture.ts";
import type { RequestContext } from "../lib/tenants.ts";
import type { ReviewCommand } from "../lib/exam_review.ts";

afterAll(() => shutdownDb());
async function inspect(ctx: RequestContext, id: string) {
  const result = await examReview(ctx, id, { action: "inspect" });
  if (result.status !== 200) expect.unreachable("inspect " + result.status);
  return result.view;
}
async function gate(ctx: RequestContext, id: string) {
  const exam = await getAssessment(ctx, id);
  if (!exam) expect.unreachable();
  return publicationReview(ctx, exam);
}

test("review follows exact bank keys, enforces membership and binds the approved version to the real Canvas receipt", async () => {
  await withEnrichmentWorkspace(async (ctx) => {
    const {
      accounts: [reviewer, other, third],
      cleanup,
    } = await facultyAccounts(ctx);
    const storage = createMemoryObjectStorage(),
      runtime = canvasTestRuntime();
    const { id } = await createAssessmentDraft(ctx, {
      title: "Systems",
      blueprint: testAssessmentBlueprint([{ id: "case", count: 1, questionType: "single_select" }]),
    });
    const exams = [id];
    const slot = crypto.randomUUID();
    const run = async (actor: RequestContext, cmd: ReviewCommand, status = 200) =>
      expect((await examReview(actor, id, cmd)).status).toBe(status);
    try {
      const part = (await getAssessment(ctx, id))?.parts[0];
      if (!part) expect.unreachable();
      const save = (correctId: string, questionId?: string) => {
        const body = {
          itemLanguage: newAuthoringItemLanguage(),
          type: "single_select",
          title: "Select one",
          bodyHtml: "<p>Select one.</p>",
          choices: [
            { id: "A", text: "One" },
            { id: "B", text: "Two" },
          ],
          correctId,
        };
        return saveQuestionRevisionFixture(ctx, {
          questionId,
          body,
          title: body.title,
          qtiXml: exportQti3TestItemXml("single_select", body, { identifier: "case" }),
          draftState: "published",
          provenance: questionId
            ? { _tag: "Revision", operation: "revised", expectedParentRevision: 1 }
            : { _tag: "Authored" },
        });
      };
      const first = await save("A");
      const req = await requestQuestionReview(
        ctx,
        first.questionId,
        reviewer.userId,
        "Check the key",
      );
      if (!req.ok) expect.unreachable();
      expect(
        (await decideQuestionReview(reviewer, first.questionId, req.requestId, "approved", null))
          .ok,
      ).toBe(true);
      await db.insert(assessmentPlacements).values({
        id: slot,
        assessmentPartId: part.id,
        questionId: first.questionId,
        position: 1,
        pinnedRevision: 1,
        blueprintTargetId: "case",
      });
      expect(await gate(ctx, id)).toEqual({ status: "optional" });
      const { current } = await inspect(ctx, id);
      expect(current.slots[0].bank).toBe("independent_review");
      const plan = {
        content: { [slot]: [reviewer.userId] },
        whole: other.userId,
        approver: ctx.userId,
        due: "2030-01-01",
      };
      const submit = {
        action: "submit" as const,
        round: 0,
        fingerprint: current.fingerprint,
        plan,
      };
      await run(ctx, { ...submit, plan: { ...plan, content: { [slot]: [ctx.userId] } } }, 409);
      await run(ctx, submit);
      expect(await gate(ctx, id)).toEqual({ status: "required" });
      expect((await inspect(ctx, id)).history?.rounds[0].accepted).toEqual([]);
      await run(third, { action: "inspect" }, 403);
      await run(
        third,
        { action: "raise", round: 1, scope: slot, required: false, links: [], note: "Hello" },
        403,
      );
      expect(await queueReviews(third)).toEqual([]);
      await withEnrichmentWorkspace(async (stranger) => {
        await run(stranger, { action: "inspect" }, 404);
        await run(stranger, { action: "sign", round: 1 }, 404);
        expect(await queueReviews(stranger)).toEqual([]);
      });
      await run(reviewer, { action: "accept", slots: [slot, "exam"], round: 1 }, 409);
      await run(other, { action: "accept", slots: ["exam"], round: 1 });
      await run(ctx, { action: "sign", round: 1 }, 409);
      await run(reviewer, { action: "accept", slots: [slot], round: 1 });
      await run(reviewer, { action: "sign", round: 1 }, 409);
      await run(ctx, { action: "sign", round: 1 });
      const signed = await gate(ctx, id);
      expect(signed).toMatchObject({ status: "signed", formId: current.fingerprint });
      const newer = await save("B", first.questionId);
      await addEnrichmentQuestions(ctx, 1);
      expect(await gate(ctx, id)).toEqual(signed);
      const duplicate = await duplicateAssessment(ctx, id);
      if (duplicate._tag !== "Duplicated") expect.unreachable();
      exams.push(duplicate.id);
      const makeup = await makeupExam(ctx, id, { action: "create", title: "Makeup" });
      if (makeup.status !== 200 || makeup.value.kind !== "created") expect.unreachable();
      exams.push(makeup.value.id);
      for (const copy of exams.slice(1))
        expect(await gate(ctx, copy)).toEqual({ status: "optional" });

      await seedCanvasConnectionFixture(ctx, runtime);
      const pkg = await exportCanvasPackage(ctx, id, storage);
      const calls: string[] = [];
      const publish = (publishId: string) =>
        invokeHttpRoute(
          createCanvasPublishHandler({ fetchImpl: successfulCanvasFetch(calls) }),
          makeHttpRequest(
            new Request("https://qflow.example/api/assessments/" + id + "/publish/canvas", {
              method: "POST",
              headers: { "content-type": "application/json", "idempotency-key": publishId },
              body: JSON.stringify({
                connectionId: TEST_CANVAS_CONNECTION_ID,
                targetId: "canvas-classic",
                destination: { type: "course", courseId: "17" },
                preflightId: pkg.preflightId,
                acknowledgement: pkg.acknowledgement,
                scoring: "automatic",
                interaction: "preserve",
              }),
            }),
            { params: { id }, auth: ctx, state: { storage, runtime } },
          ),
        );
      const publishId = crypto.randomUUID();
      const response = await publish(publishId);
      expect(response.status, await response.text()).toBe(200);
      expect(calls.length).toBeGreaterThan(0);
      const published = (await inspect(ctx, id)).publications;
      expect(published).toMatchObject([{ round: 1, id: publishId, channel: "Canvas" }]);
      const binding = () =>
        db.select().from(examReviewExports).where(eq(examReviewExports.assessmentId, id));
      expect(await binding()).toMatchObject([
        { formId: current.fingerprint, receiptId: published[0].receipt, roundNumber: 1 },
      ]);
      await setPlacementFollowLatest(ctx, id, slot);
      const changed = await inspect(ctx, id);
      expect(changed.current.slots[0]).toMatchObject({
        revisionId: newer.revisionId,
        bank: "none",
      });
      expect(changed.history?.rounds[0].form.slots[0].revisionId).toBe(first.revisionId);
      expect(changed.publications).toEqual(published);
      expect(await gate(ctx, id)).toEqual({ status: "required" });
      calls.length = 0;
      expect((await publish(crypto.randomUUID())).status).toBe(409);
      expect(calls).toEqual([]);
      const receiptId = published[0].receipt;
      const receipt = await invokeHttpRoute(
        receiptApiRoute.handle,
        makeHttpRequest(
          new Request("https://qflow.example/api/assessments/" + id + "/receipts/" + receiptId),
          { params: { id, receiptId }, auth: ctx, state: { storage, runtime } },
        ),
      );
      expect(receipt.headers.get("x-qflow-review-form")).toBe(current.fingerprint);
      expect(receipt.headers.get("x-qflow-review-round")).toBe("1");
      expect(await receipt.json()).toMatchObject({
        receiptId,
        assessment: { canonicalRevisionId: current.canonical },
      });

      await db
        .delete(organizationMemberships)
        .where(eq(organizationMemberships.userId, reviewer.userId));
      expect(await queueReviews(reviewer)).toEqual([]);
      await run(reviewer, { action: "inspect" }, 403);
      await run(reviewer, { action: "accept", round: 1, slots: [slot] }, 403);
      await run(ctx, { ...submit, round: 1, fingerprint: changed.current.fingerprint }, 409);
      await run(ctx, {
        ...submit,
        round: 1,
        fingerprint: changed.current.fingerprint,
        plan: { ...plan, content: { [slot]: [third.userId] } },
      });
      expect((await inspect(third, id)).history?.rounds[1].accepted).toEqual([]);
      await run(third, { action: "accept", round: 2, slots: [slot] });
      await run(other, { action: "accept", round: 2, slots: ["exam"] });
      await run(ctx, { action: "sign", round: 2 });
      const secondGate = await gate(ctx, id);
      expect(secondGate.status).toBe("signed");
      expect(await bindSignedExport(ctx, secondGate, receiptId)).toBe(false);
      expect((await inspect(ctx, id)).publications).toEqual(published);
    } finally {
      await db
        .delete(assessmentCanvasPublishAttempts)
        .where(eq(assessmentCanvasPublishAttempts.assessmentId, id));
      await db
        .delete(assessmentExportReceipts)
        .where(eq(assessmentExportReceipts.assessmentId, id));
      await deleteCanvasConnectionFixture(ctx.tenantId);
      await db
        .delete(questionReviewRequests)
        .where(eq(questionReviewRequests.tenantId, ctx.tenantId));
      for (const exam of exams.reverse()) await deleteAssessment(ctx, exam);
      await cleanup();
    }
  });
});

test("timing and order preserve content, a shared image reopens its section and identified questions only", async () => {
  await withEnrichmentWorkspace(async (ctx) => {
    const {
      accounts: [reader],
      cleanup,
    } = await facultyAccounts(ctx);
    const { id } = await createAssessmentDraft(ctx);
    try {
      const first = (await getAssessment(ctx, id))?.parts[0].id;
      if (!first) expect.unreachable();
      const second = crypto.randomUUID();
      await db.insert(assessmentParts).values({
        id: second,
        assessmentId: id,
        title: "Independent cases",
        position: 2,
        options: { shuffleQuestions: true },
      });
      const items = await addEnrichmentQuestions(ctx, 3);
      const image = () => ({
        kind: "image",
        alt: "Figure",
        src: "/uploads/" + crypto.randomUUID(),
        longDescription: "",
      });
      const anchor = crypto.randomUUID();
      await db.insert(assessmentPlacements).values({
        id: anchor,
        assessmentPartId: first,
        position: 1,
        fixed: true,
        content: image(),
      });
      const rows = items.map((questionId, n) => ({
        id: crypto.randomUUID(),
        questionId,
        assessmentPartId: n === 2 ? second : first,
        position: n === 2 ? 1 : n + 2,
      }));
      await db.insert(assessmentPlacements).values(rows);
      const plan = {
        content: Object.fromEntries(rows.map((r) => [r.id, [reader.userId]])),
        whole: reader.userId,
        approver: ctx.userId,
        due: "2030-04-05",
      };
      async function submit(round: number) {
        const { current } = await inspect(ctx, id);
        const result = await examReview(ctx, id, {
          round,
          action: "submit",
          plan,
          fingerprint: current.fingerprint,
        });
        if (result.status !== 200) expect.unreachable();
        return result.view.history?.rounds[round];
      }
      await submit(0);
      expect(
        (
          await examReview(reader, id, {
            action: "accept",
            round: 1,
            slots: [...rows.map((r) => r.id), "exam"],
          })
        ).status,
      ).toBe(200);
      expect((await examReview(ctx, id, { action: "sign", round: 1 })).status).toBe(200);
      await db
        .update(assessmentParts)
        .set({ options: { timeLimits: { maxTime: 6300 } } })
        .where(eq(assessmentParts.id, first));
      expect(await gate(ctx, id)).toEqual({ status: "required" });
      expect((await submit(1))?.accepted.map((a) => a.slot)).toEqual(rows.map((r) => r.id));
      await db
        .update(assessmentPlacements)
        .set({ position: 4 })
        .where(eq(assessmentPlacements.id, rows[0].id));
      const reordered = await submit(2);
      expect(reordered?.form.slots.map((s) => s.id)).toEqual([rows[1].id, rows[0].id, rows[2].id]);
      expect(reordered?.accepted).toHaveLength(3);
      await db
        .update(assessmentPlacements)
        .set({ content: image() })
        .where(eq(assessmentPlacements.id, anchor));
      const changed = await submit(3);
      expect(changed?.accepted).toMatchObject([{ slot: rows[2].id, from: 1 }]);
      expect((await inspect(ctx, id)).history?.rounds[0].signature?.actor).toBe(ctx.userId);
    } finally {
      await deleteAssessment(ctx, id);
      await cleanup();
    }
  });
});
