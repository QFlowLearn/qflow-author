import { expect, test } from "vitest";
import { changes, contract, dispositions, stableId } from "../lib/import/department_contract.ts";
import { reconcile, type PilotItem, type Prior } from "../lib/import/pilot_reconciliation.ts";
import { answerSheet } from "../lib/import/department_practice.ts";

function item(i: number): PilotItem {
  const id = String(i);
  return {
    id,
    run: "run",
    position: i + 1,
    filename: "new.zip",
    href: id + ".xml",
    identifier: id,
    hash: id,
    exact: null,
    title: "Question " + id,
    type: "single_select",
    scoring: "all_or_nothing",
    categories: [],
    readiness: "ready",
    warnings: [],
    decision: "pending",
    choice: null,
    reason: null,
    reviewer: null,
    context: id,
    question: null,
    revision: null,
    owner: null,
    stable: id,
    course: "Science",
    fingerprint: "key-" + id,
    wording: "stem-" + id,
  };
}
test("1,200 dispositions balance and a reordered final extract distinguishes corrections, additions and explicit retirements", () => {
  const rows = Array.from({ length: 1200 }, (_, i) => item(i));
  const history: Prior[] = [];
  for (const [i, row] of rows.entries()) {
    if (i < 1160) {
      row.question = "q" + i;
      row.revision = "r" + i;
      if (i >= 1100) row.choice = "reuse";
      history.push({
        ...row,
        question: row.question,
        revision: row.revision,
        localEdit: false,
        available: true,
      });
    } else row.choice = i < 1190 ? "defer" : "exclude";
  }
  expect(dispositions(rows)).toEqual({
    created: 1100,
    reused: 60,
    deferred: 30,
    excluded: 10,
    pending: 0,
  });
  const final = Array.from({ length: 1170 }, (_, i) => item(i < 1158 ? i : i + 42)).reverse();
  for (const r of final) {
    r.filename = "final.zip";
    r.category = "Renamed";
    if (Number(r.id) < 3) r.fingerprint += " corrected";
  }
  const result = reconcile(final, history);
  expect(result.totals).toMatchObject({ new: 12, changed: 3, unchanged: 1155 });
  expect(result.records.filter((r) => r.canReuse)).toHaveLength(1155);
  expect(result.records.filter((r) => r.conflict).map((r) => r.id)).toEqual(["2", "1", "0"]);
  const delta = changes(
    rows.map((r) => r.id),
    final.map((r) => r.id),
    ["1158", "1159"],
  );
  expect(delta.omitted).toEqual(rows.slice(1160).map((r) => r.id));
  expect(delta.retired).toEqual(["1158", "1159"]);
});
const base = { source: "Archive", version: "2", identifier: "uid", extent: "partial", fields: {} };
test("aliases disambiguate repeated IDs and omission never implies retirement", () => {
  const row = item(1);
  const c = contract({
    ...base,
    aliases: { "old.zip#1": "other" },
    files: [{ name: "paper.dat", reason: "Request export" }],
  });
  expect(c.files[0].rows).toBeNull();
  expect(c.unavailable.map((f) => f.field)).toEqual(["points", "authorship", "history"]);
  expect(() => changes([], ["1", "1"], [])).toThrow(/duplicate/);
  const ids = [stableId(c, row), stableId(c, { ...row, filename: "old.zip" })];
  expect(changes(["1", "other", "missing"], ids, [])).toEqual({
    omitted: ["missing"],
    retired: [],
  });
  for (const retired of [["1"], ["unknown"], ["missing", "missing"]])
    expect(() => changes(["1", "missing"], ids, retired)).toThrow(/Retire/);
});
test("historical metrics require population, real dates, revision and a positive denominator", () => {
  const entry = {
    id: "1",
    date: "2024-02-29",
    source: "Bank",
    revision: "2",
    population: "Autumn",
    value: 0.2,
    metric: "facility",
    denominator: 75,
  };
  expect(contract({ ...base, history: [entry] }).history).toEqual([entry]);
  for (const invalid of [
    { date: "2025-02-29" },
    { denominator: 0 },
    { population: "" },
    { revision: null },
  ]) {
    expect(() => contract({ ...base, history: [{ ...entry, ...invalid }] })).toThrow();
  }
});
test("practice requires distinct submitted cases and respects partial and corrected coverage", () => {
  const sample = {
    receipt: "p",
    title: "Sample",
    assessment: "a",
    version: "v",
    digest: "d",
    items: [{ position: 1, maximum: 2, revisionId: "r", href: "1.xml" }],
  };
  function trial(label: string, score: number) {
    return {
      label,
      attempt: label,
      total: score,
      items: [{ answered: label !== "blank", score, explanation: null }],
    };
  }
  const cases = [
    trial("full", 2),
    trial("blank", 0),
    trial("wrong", 0),
    trial("partial", 1),
    trial("corrected", 2),
  ];
  expect(answerSheet(cases, sample, true, true)).toHaveLength(5);
  for (const key of cases.slice(1))
    expect(() =>
      answerSheet(
        cases.filter((c) => c !== key),
        sample,
        true,
        true,
      ),
    ).toThrow(/Include/);
  expect(() => answerSheet([...cases, cases[0]], sample, true, true)).toThrow(/separate/);
  expect(() => answerSheet([...cases, trial("excess", 3)], sample, true, true)).toThrow(/score/);
  expect(() =>
    answerSheet([...cases, { ...trial("incorrect sum", 1), total: 2 }], sample, true, true),
  ).toThrow(/total/);
});
