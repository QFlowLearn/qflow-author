import { expect, test } from "vitest";
import { held, readSnapshot, ingest, type RecordBook, type Use } from "../lib/post_exam.ts";
import { matchUses } from "../lib/services/post_exam_identity.ts";

const source = {
  assessment: crypto.randomUUID(),
  version: "fall-v1",
  publish: "package",
  assignment: "monday",
  date: "2026-12-02",
  title: "Block II",
  digest: "digest",
  minimum: 5,
};
const use: Use = {
  question: crypto.randomUUID(),
  revisionId: crypto.randomUUID(),
  placement: crypto.randomUUID(),
  revision: 4,
  position: 7,
  outcome: "Systems",
};
const original = {
  scored: 22,
  fullCredit: 0,
  sampleSize: 20,
  pointBiserial: null,
  unavailable: "No variation in item credit",
};
const current = { ...original, fullCredit: 12, pointBiserial: 0, unavailable: null };
const result = {
  itemId: "item1",
  href: "items/item-" + use.question + "-r4.xml",
  event: 21,
  decision: "revise" as const,
  correction: "set-correct-response",
  statistics: { original, current },
};
const snapshot = { id: 22, finished: source.date, attempts: 23, items: [result] };
const payload = { schema: "qflow.review-evidence.v1", source, snapshot };

test("preserve zero, undefined discrimination and distinct denominators without accepting private fields", () => {
  const item = {
    ...result,
    notes: "private",
    statistics: { original, current: { ...current, learner: "private" } },
  };
  const data = readSnapshot(
    { ...payload, snapshot: { ...snapshot, items: [item], responses: ["private"] } },
    source,
  );
  expect(data).toEqual(snapshot);
  for (const bad of [
    { ...result, correction: "private" },
    { ...result, statistics: { original: { ...original, unavailable: "private" }, current } },
    { ...result, statistics: { original, current: { ...current, sampleSize: 4 } } },
    { ...result, statistics: { original, current: { ...current, fullCredit: 23 } } },
  ]) {
    expect(() =>
      readSnapshot({ ...payload, snapshot: { ...snapshot, items: [bad] } }, source),
    ).toThrow();
  }
  expect(() =>
    readSnapshot({ ...payload, snapshot: { ...snapshot, items: [result, result] } }, source),
  ).toThrow();
  expect(() => readSnapshot(payload, { ...source, assignment: "tuesday" })).toThrow();
  expect(() => readSnapshot(payload, { ...source, minimum: 25 })).toThrow();
});
test("repeated placements share one result and one task, ambiguous and absent resources have no effect", () => {
  const repeated = { ...use, placement: crypto.randomUUID(), position: 42 };
  const evidence = matchUses(snapshot, [use, repeated], "actor", 5);
  expect(evidence.items[0].uses).toEqual([use, repeated]);
  const book: RecordBook = {
    source,
    history: [],
    tasks: [],
    receipt: "r",
    checked: "",
    reopened: false,
  };
  ingest(book, evidence);
  ingest(book, evidence);
  expect(book.tasks).toHaveLength(1);
  const next = matchUses(
    {
      ...snapshot,
      id: 25,
      items: [
        result,
        { ...result, event: 23, itemId: "second" },
        { ...result, event: 24, itemId: "third", href: null },
      ],
    },
    [use, repeated],
    "actor",
    5,
  );
  expect(next.items.map((r) => r.reason)).toEqual(["ambiguous", "ambiguous", "missing"]);
  expect(next.items.flatMap((r) => r.uses)).toEqual([]);
  ingest(book, next);
  expect(book.tasks).toHaveLength(1);
  expect(ingest(book, evidence)).toBe(false);
});
test("approval clears only independently reviewed versions and never overrides a second administration's retirement", () => {
  const task = {
    ...use,
    id: "hold",
    decision: "revise" as const,
    entries: [5, 7].map((revision) => ({
      action: "approve" as const,
      by: "reviewer",
      at: source.date,
      event: 21,
      note: "Verified",
      replacement: { revision, revisionId: crypto.randomUUID() },
    })),
  };
  const other = { ...task, id: "other", decision: "retire" as const, entries: [] };
  expect([3, 4, 5, 6, 7, 8].map((v) => held(task, use.question, v))).toEqual([
    false,
    true,
    false,
    true,
    false,
    true,
  ]);
  expect(held(other, use.question, 5)).toBe(true);
  expect(held(other, crypto.randomUUID(), 5)).toBe(false);
});

test("reconfirming an unresolved recommendation preserves the assignment and records both decisions", () => {
  const book: RecordBook = {
    source,
    history: [],
    tasks: [],
    receipt: "r",
    checked: "",
    reopened: false,
  };
  ingest(book, matchUses(snapshot, [use], "actor", 5));
  const id = book.tasks[0].id;
  const entry = {
    action: "assign" as const,
    owner: "lead",
    due: "2030-01-01",
    by: "steward",
    note: "",
    at: source.date,
    event: 21,
  };
  book.tasks[0].entries.push(entry);
  book.reopened = true;
  const next = matchUses(
    {
      ...snapshot,
      id: 30,
      items: [
        { ...result, event: 29, correction: null, statistics: { original, current: original } },
      ],
    },
    [use],
    "actor",
    5,
  );
  ingest(book, next);
  expect(book.reopened).toBe(false);
  expect(book.tasks).toMatchObject([{ id, event: 29, entries: [entry] }]);
  expect(book.history.map((e) => e.items[0].correction)).toEqual(["set-correct-response", null]);
  expect(held(book.tasks[0], use.question, 4)).toBe(true);
});
