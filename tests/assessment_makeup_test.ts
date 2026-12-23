import { expect, test } from "vitest";
import {
  compareMakeup,
  parseMakeupCommand,
  suggestMakeup,
  type Candidate,
  type Slot,
  type MakeupView,
} from "../lib/assessment_makeup.ts";
import { testAssessmentBlueprint } from "./assessment_blueprint_fixture.ts";
import { questionSelectionIdentity } from "../lib/question_selection_identity.ts";
import { exportQti3AssessmentItemXml } from "../lib/types/qti3_authoring.ts";
import { prepareDriverDraftForBuild } from "../lib/types/buildable_driver_draft.ts";
import { newAuthoringItemLanguage } from "../lib/types/item_language.ts";

const blueprint = testAssessmentBlueprint([
  { id: "apply", count: 1, questionType: "single_select" },
  { id: "recall", count: 1, questionType: "single_select" },
]);
function slot(id: string, target = "apply", points: number | null = 1): Slot {
  return {
    id,
    itemId: id,
    revisionId: id,
    revision: 1,
    title: id,
    section: "Section",
    sectionId: "one",
    identity: id,
    points,
    questionType: "single_select",
    blueprintTargetId: target,
  };
}
function view(a: Slot[], b: Slot[]): MakeupView {
  const base = { title: "Exam", updatedAt: "2026-10-05", blueprint };
  return {
    reference: { ...base, id: "a", slots: a },
    current: { ...base, id: "b", slots: b },
    decisions: [],
  };
}
function candidate(id: string, points: number | null): Candidate {
  return {
    itemId: id,
    title: id,
    revisionId: id,
    revision: 1,
    verified: false,
    points,
    questionType: "single_select",
    identity: id,
  };
}
test("moved revisions, renamed copies, repeated placements and unresolved images count independently", async () => {
  const xml = exportQti3AssessmentItemXml(
    "single_select",
    prepareDriverDraftForBuild("single_select", {
      title: "Original",
      itemLanguage: newAuthoringItemLanguage(),
      promptHtml: "Which option?",
      choices: [
        { id: "A", text: "First" },
        { id: "B", text: "Second" },
      ],
      correctId: "A",
    }),
    { identifier: "first-item" },
  );
  const identity = await questionSelectionIdentity(xml);
  expect(identity).toBeTruthy();
  const copy = await questionSelectionIdentity(
    xml.replace("first-item", "second-item").replace("Original", "Renamed"),
  );
  const image = await questionSelectionIdentity(
    xml.replace("Which option?", '<img src="scan.png" alt="scan"/>'),
  );
  expect(image).toBeNull();
  const data = view(
    [{ ...slot("a"), identity }, slot("b")],
    [
      { ...slot("second"), revision: 2, itemId: "b", sectionId: "other" },
      { ...slot("copy"), identity: copy },
      { ...slot("c"), identity: image },
      slot("d"),
      { ...slot("e"), identity: "d" },
    ],
  );
  data.decisions.push({
    kind: "unchecked",
    id: "c",
    revisionId: "c",
    actor: "faculty",
    at: "2026-01-01",
    reason: "Image checked",
  });
  const c = compareMakeup(data);
  expect(c).toMatchObject({ shared: 2, unchecked: 1, repeated: 2, approved: 0 });
  expect(c.rows[2].review?.reason).toBe("Image checked");
  expect(c.rows[3].status).toBe("distinct");
  expect(compareMakeup(view([{ ...slot("a"), identity: null }], [slot("c")])).unchecked).toBe(1);
});
test("a complete plan and unchanged total can mask offsetting target point changes", () => {
  const a = slot("a", "apply", 2.25),
    b = slot("b", "recall", 0);
  const data = view([a, b], [a, b]);
  const preview = compareMakeup(
    data,
    new Map([
      ["a", candidate("zero", 0)],
      ["b", candidate("fraction", 2.25)],
    ]),
  );
  expect(preview).toMatchObject({
    sourcePoints: 2.25,
    points: 2.25,
    coverage: { complete: true },
    targets: [
      { sourcePoints: 2.25, points: 0 },
      { sourcePoints: 0, points: 2.25 },
    ],
  });
  expect(compareMakeup(data).shared).toBe(2);
  expect(compareMakeup(data, new Map([["a", candidate("unknown", null)]])).points).toBeNull();
  const gaps = compareMakeup(
    view(
      [a],
      [
        { ...a, blueprintTargetId: undefined },
        { ...b, blueprintTargetId: "removed" },
        { ...slot("c"), questionType: "multi_select" },
      ],
    ),
  );
  expect(gaps.before.targets[1].remaining).toBe(1);
  expect(gaps.coverage).toMatchObject({
    unassigned: 1,
    unknownTarget: 1,
    incompatibleQuestionType: 1,
  });
});
test("reserve the only exact point match for its slot and never propose a second revision or copy twice", () => {
  const rows = [slot("a", "apply", 1), slot("b", "apply", 2)];
  const data = view(rows, rows);
  const one = candidate("usable", 2);
  const choices = suggestMakeup(data, rows, [
    candidate("a", 1),
    { ...candidate("bad", 1), questionType: "multi_select" },
    one,
    { ...one, revision: 2, revisionId: "v2" },
    { ...one, itemId: "copy" },
  ]);
  expect([...choices.keys()]).toEqual(["b"]);
  expect(compareMakeup(data, choices).shared).toBe(1);
  expect(suggestMakeup(data, rows, [candidate("next", 3)], choices).size).toBe(2);
});
test("reject ambiguous or unreviewed batches before any database access", () => {
  const change = {
    id: crypto.randomUUID(),
    original: crypto.randomUUID(),
    revisionId: crypto.randomUUID(),
    confirmed: true,
  };
  for (const changes of [
    [],
    [change, change],
    [{ ...change, confirmed: false }],
    [{ ...change, original: 1 }],
    [null],
  ]) {
    expect(parseMakeupCommand({ action: "apply", changes })).toBeNull();
  }
  expect(parseMakeupCommand({ action: "apply", changes: [change] })).toEqual({
    action: "apply",
    changes: [change],
  });
  expect(parseMakeupCommand({ action: "review", ...change, reason: "  " })).toBeNull();
});
