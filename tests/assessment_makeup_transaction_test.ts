import { expect, test, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, shutdownDb } from "../lib/db.ts";
import { assessmentQuestionDefaults } from "../lib/db/assessment_question_defaults_schema.ts";
import { assessmentParts, assessmentPlacements, questionRevisions } from "../lib/db/schema.ts";
import { getAssessment, duplicateAssessment } from "../lib/services/assessment_records.ts";
import { saveAssessmentQuestion } from "../lib/services/assessment_question_authoring.ts";
import { setPlacementFollowLatest } from "../lib/services/assessment_structure.ts";
import { newAuthoringItemLanguage } from "../lib/types/item_language.ts";
import { changeQuestionPresentation } from "../lib/question_presentation.ts";
import { compareMakeup, type MakeupCommand } from "../lib/assessment_makeup.ts";
import { makeupExam } from "../lib/services/assessment_makeup.ts";
import { mergeDeliveryPublishMetadata } from "../lib/delivery_publish.ts";
import { createAssessmentDraft, deleteAssessment } from "./assessment_fixture.ts";
import { testAssessmentBlueprint } from "./assessment_blueprint_fixture.ts";
import { addEnrichmentQuestions, withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";

afterAll(() => shutdownDb());
test("pinned makeup snapshots survive bank edits, manual reviews follow exact revisions, invalid batches write nothing", async () => {
  await withEnrichmentWorkspace(async (ctx) => {
    const blueprint = testAssessmentBlueprint([
      { id: "resp", count: 3, questionType: "single_select" },
    ]);
    const source = await createAssessmentDraft(ctx, {
      blueprint,
      metadata: mergeDeliveryPublishMetadata(
        { blueprintConfirmations: { old: "old" } },
        {
          publishId: "existing",
          status: "published",
          version: { assessmentId: "source", assessmentVersionId: "published-version" },
          links: {},
        },
      ),
    });
    const separate = await createAssessmentDraft(ctx);
    const cleanup = [source.id, separate.id];
    try {
      const partId = (await getAssessment(ctx, source.id))?.parts[0].id;
      const bankPart = (await getAssessment(ctx, separate.id))?.parts[0].id;
      if (!partId || !bankPart) expect.unreachable();
      expect(
        (await makeupExam(ctx, separate.id, { action: "create", title: "No plan" })).status,
      ).toBe(409);
      const ordinary = await duplicateAssessment(ctx, separate.id);
      if (ordinary._tag !== "Duplicated") expect.unreachable();
      cleanup.push(ordinary.id);
      const initial = {
        title: "Source one",
        type: "single_select" as const,
        itemLanguage: newAuthoringItemLanguage(),
        bodyHtml: "<p>First case</p>",
        choices: [
          { id: "A", text: "Alpha" },
          { id: "B", text: "Beta" },
        ],
        correctId: "A",
        maximumScore: 0.5,
      };
      const created = await saveAssessmentQuestion(ctx, source.id, {
        _tag: "Create",
        partId,
        draft: initial,
        blueprintTargetId: "resp",
      });
      if (!created.ok) expect.unreachable();
      const { itemId, placementId } = created.value;
      await setPlacementFollowLatest(ctx, source.id, placementId);
      const second = await saveAssessmentQuestion(ctx, source.id, {
        _tag: "Create",
        partId,
        draft: { ...initial, title: "Source two", bodyHtml: "<p>Second case</p>" },
        blueprintTargetId: "resp",
      });
      if (!second.ok) expect.unreachable();
      const converted = changeQuestionPresentation(initial);
      if (!converted.ok) expect.unreachable();
      const wrong = await saveAssessmentQuestion(ctx, separate.id, {
        _tag: "Create",
        partId: bankPart,
        draft: converted.draft,
      });
      if (!wrong.ok) expect.unreachable();
      const [wrongRevision] = await db
        .select()
        .from(questionRevisions)
        .where(eq(questionRevisions.questionId, wrong.value.itemId));
      await db
        .insert(assessmentQuestionDefaults)
        .values({ assessmentId: source.id, maximumScore: 2.5 });
      const options = { shuffleQuestions: true, timeLimits: { maxTime: 1500 } };
      await db.update(assessmentParts).set({ options }).where(eq(assessmentParts.id, partId));
      const snapshot = await getAssessment(ctx, source.id);
      const made = await makeupExam(ctx, source.id, { action: "create", title: "New exam" });
      if (made.value.kind !== "created") expect.unreachable();
      const id = made.value.id;
      cleanup.push(id);
      expect(await getAssessment(ctx, source.id)).toEqual(snapshot);
      const b = await getAssessment(ctx, id);
      expect(b?.metadata).toEqual({});
      expect(b?.parts[0].options).toEqual(options);
      expect(b?.parts[0].placements[0]).toMatchObject({ snapshotRev: 1, itemId });
      expect(b?.parts[0].id).not.toBe(partId);
      expect(
        (
          await db
            .select()
            .from(assessmentQuestionDefaults)
            .where(eq(assessmentQuestionDefaults.assessmentId, id))
        )[0].maximumScore,
      ).toBe(2.5);
      const inspect = async () => {
        const result = await makeupExam(ctx, id, { action: "inspect" });
        if (result.value.kind !== "view") expect.unreachable();
        return result.value.view;
      };
      const first = await inspect();
      expect(compareMakeup(first).before.targets[0].remaining).toBe(1);
      const [a, z] = first.current.slots;
      const review = {
        action: "review",
        id: a.id,
        revisionId: a.revisionId,
        reason: "Common anchor",
      } as const;
      expect((await makeupExam(ctx, id, review)).status).toBe(200);
      expect(compareMakeup(await inspect())).toMatchObject({
        shared: 2,
        approved: 1,
        rows: [{ review: { actor: ctx.userId, reason: "Common anchor" } }, {}],
      });
      const edit = await saveAssessmentQuestion(ctx, source.id, {
        _tag: "Revise",
        placementId,
        itemId,
        expectedParentRevision: 1,
        draft: { ...initial, bodyHtml: "<p>Corrected case</p>" },
        blueprintTargetId: "resp",
      });
      if (!edit.ok) expect.unreachable();
      expect((await inspect()).reference).toEqual(first.reference);
      expect((await inspect()).current.slots[0].revision).toBe(1);
      await setPlacementFollowLatest(ctx, id, a.id);
      expect(compareMakeup(await inspect())).toMatchObject({ shared: 2, approved: 0 });
      expect((await makeupExam(ctx, id, review)).status).toBe(409);
      const latest = (await inspect()).current.slots[0];
      expect(latest.revision).toBe(2);
      await addEnrichmentQuestions(ctx, 1);
      const search = { action: "search", query: "", targetId: "resp", page: 0 } as const;
      const available = await makeupExam(ctx, id, search);
      if (available.value.kind !== "bank") expect.unreachable();
      expect(available.value.items).toHaveLength(1);
      const candidate = available.value.items[0];
      expect(candidate.verified).toBe(false);
      const valid = {
        id: a.id,
        original: latest.revisionId,
        revisionId: candidate.revisionId,
        confirmed: true,
      } as const;
      const apply = { action: "apply", changes: [valid] } as const;
      const commands: MakeupCommand[] = [
        search,
        review,
        { action: "inspect" },
        { action: "apply", changes: [valid] },
        { action: "create", title: "Other" },
      ];
      await withEnrichmentWorkspace(async (other) => {
        for (const command of commands) {
          expect((await makeupExam(other, id, command)).status).toBe(404);
          expect(
            (await makeupExam({ ...ctx, role: "teaching_assistant" }, id, command)).status,
          ).toBe(403);
        }
        const [foreign] = await addEnrichmentQuestions(other, 1);
        const [foreignRevision] = await db
          .select()
          .from(questionRevisions)
          .where(eq(questionRevisions.questionId, foreign));
        for (const revisionId of [
          foreignRevision.id,
          wrongRevision.id,
          latest.revisionId,
          candidate.revisionId,
        ]) {
          const result = await makeupExam(ctx, id, {
            action: "apply",
            changes: [valid, { ...valid, id: z.id, original: z.revisionId, revisionId }],
          });
          expect(result).toEqual({ status: 409, value: { kind: "invalid", id: z.id } });
          expect((await inspect()).current.slots[0]).toEqual(latest);
        }
      });
      expect((await makeupExam(ctx, id, { ...apply, changes: [valid] })).status).toBe(200);
      expect(compareMakeup(await inspect())).toMatchObject({ shared: 1, points: 1.5, approved: 0 });
      const [newSlot] = await db
        .select()
        .from(assessmentPlacements)
        .where(eq(assessmentPlacements.id, a.id));
      expect(newSlot).toMatchObject({
        questionId: candidate.itemId,
        pinnedRevision: 1,
        blueprintTargetId: "resp",
        position: 1,
      });
      expect((await getAssessment(ctx, source.id))?.metadata).toEqual(snapshot?.metadata);
    } finally {
      for (const id of cleanup.reverse()) await deleteAssessment(ctx, id);
    }
  });
});
