import { expect, test, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, shutdownDb } from "../lib/db.ts";
import { questions, assessmentPlacements } from "../lib/db/schema.ts";
import { previewBlueprintPlacement, type BlueprintPlacement } from "../lib/assessment_blueprint.ts";
import { parseBlueprintBankCommand } from "../lib/blueprint_bank.ts";
import { blueprintBank } from "../lib/services/blueprint_bank.ts";
import { getAssessment } from "../lib/services/assessment_records.ts";
import { createAssessmentDraft, deleteAssessment } from "./assessment_fixture.ts";
import { testAssessmentBlueprint } from "./assessment_blueprint_fixture.ts";
import { withEnrichmentWorkspace, addEnrichmentQuestions } from "./helpers/enrichment_workspace.ts";
import { saveAssessmentQuestion } from "../lib/services/assessment_question_authoring.ts";
import { changeQuestionPresentation } from "../lib/question_presentation.ts";
import { newAuthoringItemLanguage } from "../lib/types/item_language.ts";
import { mergeDeliveryPublishMetadata } from "../lib/delivery_publish.ts";
import { updateAssessmentBlueprint } from "../lib/services/assessment_structure.ts";
import { getQuestionRevision } from "../lib/services/questions.ts";

afterAll(() => shutdownDb());

const blueprint = testAssessmentBlueprint([
  { id: "short", count: 2, questionType: "single_select" },
  { id: "over", count: 1, questionType: "single_select" },
]);
test("same outcome, different quotas, wrong types, unassigned and removed targets remain distinct", () => {
  const row = (
    id: string,
    blueprintTargetId?: string,
    points: number | null = 1,
  ): BlueprintPlacement => ({
    id,
    itemId: id,
    blueprintTargetId,
    points,
    questionType: "single_select",
  });
  const rows = [
    row("a", "over", null),
    row("b", "over", 0),
    row("c", "short", 2.5),
    row("d"),
    row("e", "gone"),
    { ...row("f", "over"), questionType: "multi_select" as const },
  ];
  const candidate = row("new", "short", 0.125);
  for (const id of ["c", "d", "e", "f", "missing"])
    expect(previewBlueprintPlacement(blueprint, rows, candidate, id)).toBeNull();
  for (const invalid of [
    { ...candidate, itemId: "d" },
    { ...candidate, questionType: "multi_select" as const },
    row("new", "over"),
  ])
    expect(previewBlueprintPlacement(blueprint, rows, invalid, "a")).toBeNull();
  const result = previewBlueprintPlacement(blueprint, rows, candidate, "a");
  expect(result?.before).toMatchObject({
    points: null,
    count: 6,
    coverage: {
      complete: false,
      unassigned: 1,
      unknownTarget: 1,
      incompatibleQuestionType: 1,
      targets: [{ remaining: 1 }, { excess: 1 }],
    },
  });
  expect(result?.after).toMatchObject({
    points: 5.625,
    count: 6,
    coverage: { complete: false, targets: [{ actual: 2 }, { actual: 1 }] },
  });
  expect(previewBlueprintPlacement(blueprint, rows, candidate)?.after).toMatchObject({
    points: null,
    count: 7,
    coverage: { targets: [{ actual: 2 }, { excess: 1 }] },
  });
});
test("placement requires confirmation, an exact revision and one destination", () => {
  const partId = crypto.randomUUID();
  const cmd = {
    action: "place",
    targetId: "short",
    itemId: crypto.randomUUID(),
    confirmed: true,
    revision: 1,
    destination: { partId },
  };
  expect(parseBlueprintBankCommand(cmd)).toEqual(cmd);
  for (const invalid of [
    { revision: 1.2 },
    { revision: 0 },
    { confirmed: "true" },
    { confirmed: false },
    { targetId: "" },
    {
      destination: {
        partId,
        replaceId: crypto.randomUUID(),
        beforePlacementId: crypto.randomUUID(),
      },
    },
    { destination: { partId, beforePlacementId: null } },
  ])
    expect(parseBlueprintBankCommand({ ...cmd, ...invalid })).toBeNull();
});
test("bank revisions are scoped, individually classified and pinned without changing the source or publication", async () => {
  await withEnrichmentWorkspace(async (ctx) => {
    const metadata = mergeDeliveryPublishMetadata(
      {},
      {
        publishId: "existing",
        status: "published",
        version: { assessmentId: "published", assessmentVersionId: "immutable" },
        links: {},
      },
    );
    const exam = await createAssessmentDraft(ctx, { blueprint, metadata });
    const source = await createAssessmentDraft(ctx, { blueprint });
    const search = { action: "search", targetId: "short", query: "", page: 0 } as const;
    try {
      const partId = (await getAssessment(ctx, exam.id))?.parts[0].id;
      const sourcePart = (await getAssessment(ctx, source.id))?.parts[0].id;
      if (!partId || !sourcePart) expect.unreachable();
      const initial = {
        type: "single_select" as const,
        itemLanguage: newAuthoringItemLanguage(),
        title: "Respiratory",
        bodyHtml: "<p>Choose Alpha.</p>",
        choices: [
          { id: "A", text: "Alpha" },
          { id: "B", text: "Beta" },
        ],
        correctId: "A",
        maximumScore: 0,
      };
      const created = await saveAssessmentQuestion(ctx, source.id, {
        _tag: "Create",
        partId: sourcePart,
        draft: initial,
      });
      const converted = changeQuestionPresentation({ ...initial, maximumScore: 3.125 });
      if (!created.ok || !converted.ok) expect.unreachable();
      const { itemId, placementId } = created.value;
      const revised = await saveAssessmentQuestion(ctx, source.id, {
        _tag: "Revise",
        itemId,
        placementId,
        expectedParentRevision: 1,
        draft: converted.draft,
      });
      expect(revised.ok).toBe(true);
      const original = await getAssessment(ctx, source.id);
      const old = await getQuestionRevision(ctx, itemId, 1);
      const anchor = crypto.randomUUID();
      await db.insert(assessmentPlacements).values({
        id: anchor,
        assessmentPartId: partId,
        position: 1,
        fixed: true,
        content: { kind: "text", text: "Next section" },
      });
      const place = {
        action: "place",
        targetId: "short",
        confirmed: true,
        itemId,
        revision: 1,
        destination: { partId, beforePlacementId: anchor },
      } as const;
      const statuses = async () => {
        const result = await blueprintBank(ctx, exam.id, search);
        if (result.status !== 200) expect.unreachable();
        return result.value.candidates;
      };
      expect(await statuses()).toMatchObject([
        { revision: 1, status: "review", points: 0 },
        { revision: 2, status: "incompatible", points: 3.125 },
      ]);
      expect(await blueprintBank(ctx, exam.id, { ...search, query: "no such text" })).toMatchObject(
        { status: 200, value: { candidates: [] } },
      );
      for (const command of [search, place]) {
        expect(
          await blueprintBank({ ...ctx, role: "teaching_assistant" }, exam.id, command),
        ).toEqual({ status: 403 });
        expect(
          await blueprintBank({ ...ctx, userId: crypto.randomUUID() }, exam.id, command),
        ).toEqual({ status: 403 });
      }
      await withEnrichmentWorkspace(async (foreign) => {
        const [other] = await addEnrichmentQuestions(foreign, 1);
        expect(await blueprintBank(foreign, exam.id, search)).toEqual({ status: 404 });
        expect(await blueprintBank(ctx, exam.id, { ...place, itemId: other })).toEqual({
          status: 404,
        });
        expect(await getQuestionRevision(foreign, itemId, 1)).toBeNull();
        expect(await statuses()).toHaveLength(2);
      });
      for (const invalid of [
        { revision: 2 },
        { destination: { partId: sourcePart } },
        { destination: { partId, replaceId: anchor } },
        { destination: { partId, beforePlacementId: placementId } },
      ])
        expect(await blueprintBank(ctx, exam.id, { ...place, ...invalid })).toEqual({
          status: 409,
        });
      const saved = await blueprintBank(ctx, exam.id, place);
      if (saved.status !== 201) expect.unreachable();
      const id = saved.value.selection.items[0].placementId;
      expect(await blueprintBank(ctx, exam.id, place)).toEqual({ status: 409 });
      expect(await statuses()).toMatchObject([{ status: "duplicate" }, { status: "duplicate" }]);
      const result = await getAssessment(ctx, exam.id);
      expect(result?.parts[0].placements).toMatchObject([
        { id, itemId, snapshotRev: 1, blueprintTargetId: "short" },
        { id: anchor },
      ]);
      expect(result?.metadata?.delivery).toEqual(JSON.parse(JSON.stringify(metadata.delivery)));
      expect(await getQuestionRevision(ctx, itemId, 1)).toEqual(old);
      expect(await getAssessment(ctx, source.id)).toEqual(original);
      await db.delete(assessmentPlacements).where(eq(assessmentPlacements.id, id));
      expect(await statuses()).toMatchObject([{ status: "verified" }, { status: "incompatible" }]);
      await updateAssessmentBlueprint(ctx, exam.id, {
        ...blueprint,
        targets: blueprint.targets.map((t) => ({ ...t, cognitiveDemand: "apply" })),
      });
      expect(await statuses()).toMatchObject([{ status: "review" }, { status: "incompatible" }]);
      await db
        .update(questions)
        .set({ lifecycleState: "archived", archivedAt: new Date(), archivedBy: ctx.userId })
        .where(eq(questions.id, itemId));
      expect(await statuses()).toEqual([]);
      expect(await blueprintBank(ctx, exam.id, place)).toEqual({ status: 404 });
    } finally {
      await deleteAssessment(ctx, exam.id);
      await deleteAssessment(ctx, source.id);
    }
  });
});
