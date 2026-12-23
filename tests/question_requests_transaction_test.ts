import { programWorkspace } from "../lib/services/programs.ts";
import { coverage, projectedForms, template } from "../lib/program_map.ts";
import { makeupExam } from "../lib/services/assessment_makeup.ts";
import { publishBankDraft } from "../lib/services/bank_drafts.ts";
import { deleteAssessment } from "./assessment_fixture.ts";
import { uploadsTable } from "../lib/db/schema.ts";
import { examReview } from "../lib/services/exam_review.ts";
import { publicationReview } from "../lib/services/exam_review_publication.ts";
import { getAssessment } from "../lib/services/assessment_records.ts";
import { afterAll, expect, test } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, shutdownDb } from "../lib/db.ts";
import {
  assessmentPlacements,
  assessments,
  organizationMemberships,
  questionRevisions,
  postExamReviews,
} from "../lib/db/schema.ts";
import { metrics, parseRequest, type Command } from "../lib/question_requests.ts";
import { questionRequest } from "../lib/services/question_requests.ts";
import type { RequestContext } from "../lib/tenants.ts";
import { saveQuestionRevisionFixture } from "./question_revision_fixture.ts";
import { exportQti3TestItemXml } from "./qti3_writer_test_helpers.ts";
import { newAuthoringItemLanguage } from "../lib/types/item_language.ts";
import { testAssessmentBlueprint } from "./assessment_blueprint_fixture.ts";
import { withRequestExam } from "./helpers/request_exam.ts";
import { withEnrichmentWorkspace, addEnrichmentQuestions } from "./helpers/enrichment_workspace.ts";
import { parseDraftSessionId } from "../lib/draft_session_id.ts";
import { getDraftSession } from "../lib/services/drafts.ts";
import { csv } from "../islands/RequestReport.tsx";

afterAll(() => shutdownDb());
const ok = async (ctx: RequestContext, c: Command) => {
  const parsed = parseRequest(c);
  if (!parsed) throw Error("Command rejected " + c.action);
  const r = await questionRequest(ctx, parsed);
  if (!("view" in r)) throw Error(c.action + " failed: " + r.reason);
  return r.view;
};
function plan(exam: string, a: RequestContext, b: RequestContext, r: RequestContext) {
  return {
    action: "plan",
    exam,
    target: "renal",
    settings: { reuse: true, rationale: true, points: 1 },
    allocations: [a, b].map((writer, n) => ({
      count: 2,
      writer: writer.userId,
      reviewer: r.userId,
      due: "2030-04-01",
      instructions: n ? "Laboratory trends" : "Fluid balance",
    })),
  } as const;
}
test("Systems II: four contributions fill three slots, corrections preserve earlier decisions, and the fourth stays available", async () => {
  await withRequestExam(async (ctx, [chen, patel, reader], exam, part) => {
    const planned = await ok(ctx, plan(exam, chen, patel, reader));
    const id = planned.detail!.id;
    const inspect = { action: "inspect", id } as const;
    expect(planned.form?.count).toBe(97);
    expect(planned.detail?.current).toMatchObject({ actual: 7, remaining: 3 });
    expect((await ok(chen, { action: "list" })).inbox).toEqual([]);
    expect((await questionRequest(chen, inspect)).status).toBe(403);
    const issued = await ok(ctx, { action: "issue", id });
    const slots = issued.detail!.slots.map((s) => s.id);
    expect(metrics(issued.detail!.slots)).toMatchObject({ requested: 4, ready: 0 });
    expect((await ok(patel, inspect)).detail?.slots).toHaveLength(2);
    expect(JSON.stringify(await ok(chen, inspect))).not.toContain("Laboratory trends");
    const items = [
      ...(await addEnrichmentQuestions(chen, 2, db, { distinctContent: true })),
      ...(await addEnrichmentQuestions(patel, 2, db, { distinctContent: true })),
    ];
    const revisions = await db
      .select()
      .from(questionRevisions)
      .where(inArray(questionRevisions.questionId, items));
    const ids = items.map((item) => revisions.find((r) => r.questionId === item)!.id);
    const submit = (n: number) =>
      ({
        action: "submit",
        id,
        slot: slots[n],
        revisionId: ids[n],
        rationale: "Teaching point",
        reference: "Lesson 3",
      }) as const;
    const decision = (n: number) =>
      ({
        action: "decide",
        id,
        slot: slots[n],
        revisionId: ids[n],
        kind: "approve",
        note: "",
      }) as const;
    expect(await questionRequest(chen, { ...submit(0), rationale: "" })).toMatchObject({
      status: 409,
      reason: "rationale",
    });
    expect(
      (await questionRequest(chen, { ...submit(0), revisionId: crypto.randomUUID() })).status,
    ).toBe(409);
    expect((await questionRequest(patel, submit(0))).status).toBe(403);
    for (let n = 0; n < 4; n++) await ok(n < 2 ? chen : patel, submit(n));
    expect((await questionRequest(chen, decision(0))).status).toBe(403);
    await ok(reader, decision(0));
    await ok(reader, { ...decision(1), kind: "return", note: "Two defensible options" });
    await ok(reader, decision(2));
    const mid = await ok(ctx, inspect);
    expect(mid.form?.count).toBe(97);
    expect(metrics(mid.detail!.slots)).toMatchObject({
      submitted: 4,
      ready: 2,
      pending: 1,
      returned: 1,
    });
    const place = {
      action: "place" as const,
      id,
      slots: slots.slice(0, 3),
      part,
      confirmed: true as const,
    };
    expect((await questionRequest(ctx, place)).status).toBe(409);
    expect((await ok(ctx, inspect)).form?.count).toBe(97);
    const body = {
      type: "single_select",
      title: "Revised balance",
      itemLanguage: newAuthoringItemLanguage(),
      promptHtml: "<p>Which trend changed?</p>",
      choices: [
        { id: "a", text: "One" },
        { id: "b", text: "Two" },
      ],
      correctId: "b",
    };
    const corrected = await saveQuestionRevisionFixture(chen, {
      questionId: items[1],
      title: body.title,
      body,
      qtiXml: exportQti3TestItemXml("single_select", body, { identifier: "changed" }),
      draftState: "published",
      provenance: { _tag: "Revision", operation: "revised", expectedParentRevision: 1 },
    });
    const stale = decision(1);
    ids[1] = corrected.revisionId;
    await ok(chen, submit(1));
    expect((await questionRequest(reader, stale)).status).toBe(409);
    const ready = await ok(reader, decision(1));
    expect(ready.detail?.slots[1].attempts).toMatchObject([
      { revision: 1, decision: { kind: "return", note: "Two defensible options" } },
      { revision: 2, decision: { kind: "approve" } },
    ]);
    expect(metrics(ready.detail!.slots)).toMatchObject({ submitted: 4, ready: 3 });
    const placed = await ok(ctx, place);
    expect(placed.form?.count).toBe(100);
    expect(placed.detail?.current).toMatchObject({ actual: 10, remaining: 0 });
    expect(metrics(placed.detail!.slots).placed).toBe(3);
    const persisted = await db
      .select()
      .from(assessmentPlacements)
      .where(inArray(assessmentPlacements.questionId, items))
      .orderBy(assessmentPlacements.position);
    expect(persisted.map((p) => p.pinnedRevision)).toEqual([1, 2, 1]);
    await ok(reader, decision(3));
    expect((await questionRequest(ctx, { ...place, slots: [slots[3]] })).status).toBe(409);
    const reserve = { action: "reserve" as const, id, slot: slots[3] };
    const spare = await ok(ctx, reserve);
    expect(spare.form?.count).toBe(100);
    expect(metrics(spare.detail!.slots)).toMatchObject({ spare: 1, placed: 3, ready: 0 });
    await db.delete(assessmentPlacements).where(eq(assessmentPlacements.id, persisted[0].id));
    const reopened = await ok(ctx, inspect);
    expect(reopened.detail?.current?.remaining).toBe(1);
    expect(metrics(reopened.detail!.slots)).toMatchObject({ placed: 2, ready: 1, spare: 1 });
    await withEnrichmentWorkspace(async (other) =>
      expect((await questionRequest(other, inspect)).status).toBe(404),
    );
  });
}, 60000);
test("withdrawals and reassignment never transfer a private working draft, even with a direct reference", async () => {
  await withRequestExam(async (ctx, [chen, patel, reviewer], exam) => {
    const id = (await ok(ctx, plan(exam, chen, patel, reviewer))).detail!.id;
    const d = (await ok(ctx, { action: "issue", id })).detail!;
    const slot = d.slots[0].id,
      inspect = { action: "inspect", id } as const;
    const started = await ok(chen, { action: "start", id, slot });
    const draft = parseDraftSessionId(started.detail?.slots[0].draft);
    if (!draft) expect.unreachable();
    expect(await getDraftSession(chen, draft)).toBeTruthy();
    expect(await getDraftSession(patel, draft)).toBeNull();
    const changed = await ok(ctx, {
      action: "revise",
      id,
      slot,
      brief: {
        writer: patel.userId,
        reviewer: reviewer.userId,
        due: "2030-04-04",
        instructions: "Updated brief",
      },
    });
    expect(changed.detail?.events.at(-1)?.previous?.writer).toBe(chen.userId);
    expect(JSON.stringify(await ok(patel, inspect))).not.toContain(draft);
    expect(
      (await questionRequest(chen, { action: "withdraw", id, slot, note: "Not mine" })).status,
    ).toBe(403);
    await ok(patel, { action: "withdraw", id, slot, note: "Cannot cover" });
    expect(metrics((await ok(ctx, inspect)).detail!.slots).requested).toBe(3);
    const reissued = await ok(ctx, {
      action: "revise",
      id,
      slot,
      brief: {
        writer: ctx.userId,
        reviewer: reviewer.userId,
        due: "2030-04-07",
        instructions: "Cover remaining slot",
      },
    });
    expect(metrics(reissued.detail!.slots).requested).toBe(4);
    expect(reissued.detail?.events.find((e) => e.action === "withdraw")?.note).toBe("Cannot cover");
    expect(JSON.stringify(await ok(patel, inspect))).not.toContain("Cover remaining slot");
    await db.delete(organizationMemberships).where(eq(organizationMemberships.userId, chen.userId));
    expect((await questionRequest(chen, inspect)).status).toBe(403);
  });
}, 30000);
test("reject invalid calendar dates, blank feedback, ambiguous placement, forged assignments and spreadsheet formulas", () => {
  const id = crypto.randomUUID(),
    slot = crypto.randomUUID();
  expect(
    parseRequest({ action: "decide", id, slot, revisionId: id, kind: "return", note: " " }),
  ).toBeNull();
  expect(
    parseRequest({ action: "place", id, part: id, slots: [slot, slot], confirmed: true }),
  ).toBeNull();
  const brief = { writer: id, reviewer: slot, due: "2030-02-30", instructions: "Brief" };
  expect(parseRequest({ action: "revise", id, slot, brief })).toBeNull();
  expect(
    parseRequest({
      action: "revise",
      id,
      slot,
      brief: { ...brief, due: "2030-02-01", writer: slot },
    }),
  ).toBeNull();
  expect(csv([["=2+2", 'A "quoted" name']])).toBe('"\'=2+2","A ""quoted"" name"');
});

test("the same revision earns two acknowledgments but one place, losing target fit and eligibility independently", async () => {
  await withRequestExam(async (ctx, [chen, patel, reader], exam, part) => {
    const id = (await ok(ctx, plan(exam, chen, patel, reader))).detail!.id;
    const [a, b] = (await ok(ctx, { action: "issue", id })).detail!.slots;
    const [item] = await addEnrichmentQuestions(chen, 1, db, { distinctContent: true });
    const [revision] = await db
      .select()
      .from(questionRevisions)
      .where(eq(questionRevisions.questionId, item));
    const submit = {
      action: "submit" as const,
      id,
      revisionId: revision.id,
      rationale: "Source lesson",
      reference: "",
    };
    const approve = {
      action: "decide" as const,
      id,
      revisionId: revision.id,
      kind: "approve" as const,
      note: "Aligned",
    };
    for (const slot of [a.id, b.id]) {
      await ok(chen, { ...submit, slot });
      await ok(reader, { ...approve, slot });
    }
    const inspect = { action: "inspect" as const, id };
    const before = (await ok(ctx, inspect)).detail!;
    expect(metrics(before.slots)).toMatchObject({ submitted: 2, ready: 1 });
    expect(before.slots[1].reason).toBe("duplicate");
    expect(before.slots[0].attempts[0].reviewId).toBe(before.slots[1].attempts[0].reviewId);
    const reserve = { action: "reserve" as const, id, slot: a.id };
    expect((await ok(ctx, reserve)).detail?.slots[1].stage).toBe("ready");
    const place = { action: "place" as const, part, id, slots: [b.id], confirmed: true as const };
    const source = {
      title: "Restricted course",
      assignment: "a",
      version: "v",
      assessment: exam,
      publish: "p",
      digest: "d",
      minimum: 5,
      date: "2030-01-01",
    };
    await db.insert(postExamReviews).values({
      tenantId: ctx.tenantId,
      assignmentId: "a",
      versionId: "v",
      document: {
        receipt: "r",
        history: [],
        checked: source.date,
        reopened: false,
        source,
        tasks: [
          {
            id: crypto.randomUUID(),
            question: item,
            revision: 1,
            revisionId: revision.id,
            decision: "revise",
            event: 1,
            entries: [],
          },
        ],
      },
    });
    const restricted = await ok(ctx, inspect);
    expect(restricted.detail?.slots[1].reason).toBe("held");
    expect(JSON.stringify(restricted)).not.toContain(source.title);
    expect(await questionRequest(ctx, place)).toMatchObject({ status: 409, reason: "held" });
    await db.delete(postExamReviews).where(eq(postExamReviews.tenantId, ctx.tenantId));
    const changed = testAssessmentBlueprint([
      { id: "core", questionType: "single_select", count: 90 },
      { id: "new", questionType: "single_select", count: 10 },
    ]);
    await db.update(assessments).set({ blueprint: changed }).where(eq(assessments.id, exam));
    expect(await questionRequest(ctx, place)).toMatchObject({ status: 409 });
    const remapped = await ok(ctx, { action: "remap", id, target: "new" });
    expect(remapped.detail?.slots[1].stage).toBe("pending");
    expect(remapped.detail?.events.filter((e) => e.action === "priorFit")).toHaveLength(2);
    expect((await questionRequest(ctx, place)).status).toBe(409);
    await ok(reader, { ...approve, slot: b.id });
    expect((await ok(ctx, place)).form?.count).toBe(98);
  });
}, 30000);

test("approvals alone leave faculty sign-off valid, replacing the chosen placement changes the signed form", async () => {
  await withRequestExam(async (ctx, [chen, patel, reader], exam, part) => {
    const program = await programWorkspace(ctx, {
      action: "import",
      name: "MD",
      period: "Fall",
      provider: "Medicine",
      version: "2027",
      confirmed: true,
      csv: template + "\nRECALL,R,Recall findings,,,,active",
    });
    const pid = program.view!.plan!.id;
    const enrolled = await programWorkspace(ctx, {
      action: "course",
      id: pid,
      exam,
      course: "Systems",
      family: "Final",
      alternative: false,
      instructor: chen.userId,
    });
    const original = enrolled.view!.packet!.forms[0].uses[96];
    expect(
      (
        await programWorkspace(ctx, {
          id: pid,
          action: "map",
          kind: "confirm",
          objective: "RECALL",
          rows: [original],
          reason: "Definition",
          exam,
        })
      ).status,
    ).toBe(200);
    const start = await examReview(ctx, exam, { action: "inspect" });
    if (start.status !== 200) expect.unreachable();
    const { current } = start.view;
    const slots = current.slots.map((s) => s.id);
    const assignments = {
      content: Object.fromEntries(slots.map((s) => [s, [reader.userId]])),
      whole: reader.userId,
      approver: ctx.userId,
      due: "2030-04-01",
    };
    expect(
      (
        await examReview(ctx, exam, {
          action: "submit",
          round: 0,
          fingerprint: current.fingerprint,
          plan: assignments,
        })
      ).status,
    ).toBe(200);
    expect(
      (await examReview(reader, exam, { action: "accept", round: 1, slots: [...slots, "exam"] }))
        .status,
    ).toBe(200);
    expect((await examReview(ctx, exam, { action: "sign", round: 1 })).status).toBe(200);
    const gate = async () => publicationReview(ctx, (await getAssessment(ctx, exam))!);
    const signed = await gate();
    expect(signed.status).toBe("signed");
    const id = (await ok(ctx, plan(exam, chen, patel, reader))).detail!.id;
    const slot = (await ok(ctx, { action: "issue", id })).detail!.slots[0].id;
    const [item] = await addEnrichmentQuestions(chen, 1, db, { distinctContent: true });
    const [r] = await db
      .select()
      .from(questionRevisions)
      .where(eq(questionRevisions.questionId, item));
    const ref = { id, slot, revisionId: r.id };
    await ok(chen, { action: "submit", ...ref, rationale: "Lesson", reference: "" });
    await ok(reader, { action: "decide", ...ref, kind: "approve", note: "" });
    expect(await gate()).toEqual(signed);
    const place = { action: "place" as const, part, id, slots: [slot], confirmed: true as const };
    expect((await questionRequest(ctx, { ...place, replace: slots[0] })).status).toBe(409);
    const packet = (await ok(ctx, { action: "inspect", id })).form!.programs![0];
    const alignments = [
      {
        program: pid,
        objective: "DATA-04",
        revision: r.id,
        reason: "Requires comparing serial data",
      },
    ];
    const next = projectedForms(
      packet,
      exam,
      slots[96],
      [{ itemId: item, revisionId: r.id, revision: 1, points: 1 }],
      alignments,
    );
    expect(coverage(packet.forms, "RECALL", "draft").questions).toBe(1);
    expect(coverage(packet.forms, "DATA-04", "draft").questions).toBe(0);
    expect(coverage(next, "RECALL", "draft").questions).toBe(0);
    expect(coverage(next, "DATA-04", "draft").questions).toBe(1);
    const placed = await ok(ctx, { ...place, replace: slots[96], alignments });
    const actual = (await programWorkspace(ctx, { action: "inspect", id: pid })).view!.packet!
      .forms;
    for (const oid of ["RECALL", "DATA-04"])
      expect(coverage(actual, oid, "draft")).toEqual(coverage(next, oid, "draft"));
    expect(placed.form?.count).toBe(97);
    expect(placed.detail?.current?.actual).toBe(7);
    expect((await gate()).status).toBe("required");
    const after = await examReview(ctx, exam, { action: "inspect" });
    if (after.status !== 200) expect.unreachable();
    expect(after.view.current.slots[96]).toMatchObject({ id: slots[96], itemId: item });
    expect(after.view.history?.rounds[0].form.fingerprint).toEqual(current.fingerprint);
  });
}, 60000);

test("a writer's saved draft stays out of makeup suggestions until its exact revision has independent review", async () => {
  await withRequestExam(async (ctx, [chen, patel, reader], exam) => {
    const command: Extract<Command, { action: "plan" }> = plan(exam, chen, patel, reader);
    command.settings.reuse = false;
    const id = (await ok(ctx, command)).detail!.id;
    const slot = (await ok(ctx, { action: "issue", id })).detail!.slots[0].id;
    const started = (await ok(chen, { action: "start", id, slot })).detail!.slots[0];
    const draftId = parseDraftSessionId(started.draft);
    if (!draftId) expect.unreachable();
    const session = await getDraftSession(chen, draftId);
    if (!session) expect.unreachable();
    const result = await publishBankDraft(chen, {
      id: draftId,
      draft: { ...session.draft, title: "New renal question" },
    });
    if (!result.ok) expect.unreachable();
    const created = await makeupExam(ctx, exam, { action: "create", title: "Friday" });
    if (created.value.kind !== "created") expect.unreachable();
    const alternate = created.value.id;
    try {
      const search = async () => {
        const available = await makeupExam(ctx, alternate, {
          action: "search",
          targetId: "renal",
          query: "",
          page: 0,
        });
        if (available.value.kind !== "bank") expect.unreachable();
        return available.value.items;
      };
      expect(await search()).toEqual([]);
      const choices = await ok(chen, { action: "search", slot, id, page: 0, query: "" });
      expect(choices.candidates).toHaveLength(1);
      const revisionId = choices.candidates![0].revisionId;
      await ok(chen, {
        action: "submit",
        id,
        slot,
        revisionId,
        rationale: "Teaching context",
        reference: "",
      });
      expect(await search()).toEqual([]);
      await ok(reader, { action: "decide", id, slot, revisionId, kind: "approve", note: "" });
      expect(await search()).toMatchObject([{ revisionId }]);
    } finally {
      await deleteAssessment(ctx, alternate);
    }
  });
}, 60000);

test("two different questions may use the same image; missing media and incorrect point values prevent submission", async () => {
  await withRequestExam(async (ctx, [chen, patel, reader], exam) => {
    const id = (await ok(ctx, plan(exam, chen, patel, reader))).detail!.id;
    const slots = (await ok(ctx, { action: "issue", id })).detail!.slots;
    const image = crypto.randomUUID(),
      url = "/uploads/" + image;
    function make(title: string, maximumScore: number) {
      const body = {
        type: "single_select",
        title,
        itemLanguage: newAuthoringItemLanguage(),
        promptHtml: "<p>" + title + '</p><img src="' + url + '" alt="Radiograph"/>',
        choices: [
          { id: "a", text: "One" },
          { id: "b", text: "Two" },
        ],
        correctId: "b",
        maximumScore,
      };
      return saveQuestionRevisionFixture(chen, {
        questionId: crypto.randomUUID(),
        title,
        body,
        qtiXml: exportQti3TestItemXml("single_select", body, { identifier: "case" }),
        draftState: "published",
        provenance: { _tag: "Authored" },
      });
    }
    const wrong = await make("Unexpected weight", 2);
    const first = await make("Observation", 1),
      second = await make("Interpretation", 1);
    const submit = {
      action: "submit" as const,
      id,
      slot: slots[0].id,
      revisionId: first.revisionId,
      rationale: "Image assessment",
      reference: "",
    };
    expect(await questionRequest(chen, { ...submit, revisionId: wrong.revisionId })).toMatchObject({
      status: 409,
      reason: "points",
    });
    expect(await questionRequest(chen, submit)).toMatchObject({ status: 409, reason: "media" });
    await db.insert(uploadsTable).values({
      id: image,
      tenantId: ctx.tenantId,
      url,
      name: "x.png",
      path: "x.png",
      size: 42,
      mimeType: "image/png",
    });
    try {
      for (const [n, item] of [first, second].entries()) {
        const ref = { slot: slots[n].id, revisionId: item.revisionId };
        await ok(chen, { ...submit, ...ref });
        await ok(reader, { ...ref, action: "decide", id, kind: "approve", note: "" });
      }
      expect(metrics((await ok(ctx, { action: "inspect", id })).detail!.slots).ready).toBe(2);
    } finally {
      await db.delete(uploadsTable).where(eq(uploadsTable.id, image));
    }
    expect(metrics((await ok(ctx, { action: "inspect", id })).detail!.slots).ready).toBe(0);
  });
}, 60000);
