import { test, expect } from "vitest";
import {
  coverage,
  template,
  editionCsv,
  importEdition,
  chooseForms,
  key,
  itemPath,
  standard,
  standardKey,
  materialize,
  conflicts,
  type Use,
  type Form,
  type Program,
  type Requirement,
} from "../lib/program_map.ts";
import { extractCurriculumStandards } from "../lib/standards.ts";
import { refreshEvidence } from "../lib/services/program_forms.ts";
import { selection } from "../lib/services/programs.ts";
import { bindPrograms } from "../lib/services/program_bindings.ts";
import { reportRows } from "../islands/ProgramReport.tsx";
const o = importEdition(template).objectives[0];
const p: Program = {
  name: "Medicine",
  provider: "School",
  period: "Fall",
  version: "2027",
  objectives: [o],
  id: "school",
  courses: [],
  requirements: {},
  history: [],
  decisions: [],
  readers: [],
};
const rule: Requirement = {
  questions: 5,
  exams: 2,
  owner: "Dean",
  action: "Replace recall",
  due: "2027-05-10",
  by: "lead",
  at: "today",
  external: false,
  reference: "",
};
const tag = { id: o.id, key: key(p, o), code: o.code, by: "reviewer", at: "today" };
function slot(n: number, points: number | null = 1): Use {
  return {
    placement: "p" + n,
    item: "q" + n,
    revision: "r" + n,
    number: 1,
    position: n,
    points,
    section: "A",
    outcome: "",
    identity: null,
    pilot: false,
    tags: [tag],
    suggested: [],
  };
}
function form(family: string, uses: Use[]): Form {
  return {
    family,
    exam: family,
    course: family,
    instructor: "a",
    alternative: false,
    links: [],
    title: family,
    uses,
    reference: "receipt",
    targets: [],
    unavailable: false,
  };
}
test("framework comparisons retain old rows, preserve quoted CSV and identify invalid row repairs", () => {
  const renamed = { ...o, title: 'Read "serial", results', description: "A\nB" };
  const split = { ...o, id: "new", parent: o.id };
  const result = importEdition(editionCsv([renamed, split]), [o]);
  expect(result.objectives).toEqual([renamed, split]);
  expect(result.changes).toEqual([expect.stringContaining("Δ"), expect.stringContaining("+ new")]);
  expect(importEdition(template, result.objectives).changes).toContain("− new · " + o.title);
  expect(result.objectives).toHaveLength(2);
  expect(importEdition(editionCsv([o, renamed])).issues).toEqual(["3 · duplicate · DATA-04"]);
  expect(importEdition(editionCsv([split])).issues).toEqual(["2 · parent · DATA-04"]);
  expect(importEdition(editionCsv([{ ...o, parent: "new" }, split])).issues).toEqual([
    "2 · cycle · DATA-04",
    "3 · cycle · new",
  ]);
  expect(importEdition(template.replace("DATA-04,", ",")).issues[0]).toContain("2 · fields");
});
test("the same display code in different schools, editions and URI scopes never merges, even when labels match", () => {
  const keys = extractCurriculumStandards({
    standards: [
      standard(p, o),
      standard({ ...p, provider: "Dental" }, o),
      standard({ ...p, version: "2026" }, o),
      standard(p, { ...o, uri: "urn:example" }),
      { label: o.id, providerId: p.provider, standardVersion: p.version },
    ],
  });
  expect(new Set(keys.map(standardKey)).size).toBe(5);
  expect(keys.at(-1)?.standardId).toBe("");
  expect(standardKey(keys[0])).toBe(key(p, o));
  const plan = {
    ...p,
    decisions: [
      {
        exam: "main",
        placement: "a",
        revision: "r",
        kind: "confirm" as const,
        objective: o.id,
        by: "faculty",
        at: "now",
        reason: "Trends",
      },
    ],
  };
  const placements = [
    { id: "a", revisionId: "r" },
    { id: "b", revisionId: "r" },
  ];
  const map = materialize(plan, "main", placements);
  expect([...conflicts(map)]).toEqual(["r"]);
  const b = bindPrograms([plan], "main", placements);
  expect(b.standards("r", keys).map((s) => s.providerId)).toEqual(["Dental", "School"]);
  expect(materialize(plan, "main", [{ id: "a", revisionId: "new" }]).slots[0].tags).toEqual([]);
});
test("distinct questions, repeated placements, pilots, alternate families and overlapping dental objectives", () => {
  const i = form("I", [slot(12), slot(40)]),
    ii = form("II", [
      slot(38, 2),
      slot(72),
      { ...slot(18), tags: [], suggested: [o.id] },
      { ...slot(90), pilot: true },
    ]);
  const main = [i, ii];
  expect(coverage(main, o.id, "draft", rule)).toMatchObject({
    questions: 4,
    points: 5,
    placements: 4,
    exams: 2,
    pending: 1,
    short: 1,
    status: "below",
  });
  ii.uses[2] = slot(100);
  const makeup = { ...form("II", [slot(72), slot(101)]), exam: "alt", alternative: true };
  expect(chooseForms([...main, makeup], ["alt"])).toEqual([i, makeup]);
  expect(coverage([i, makeup], o.id, "draft", rule)).toMatchObject({ questions: 4, short: 1 });
  expect(coverage(main, o.id, "published", rule)).toMatchObject({
    questions: 5,
    points: 6,
    status: "confirmed",
  });
  const repeated = [
    form("Repeat", [
      slot(1),
      { ...slot(1), placement: "p2" },
      { ...slot(1), revision: "r2", number: 2, placement: "p3" },
    ]),
  ];
  expect(coverage(repeated, o.id, "signed")).toMatchObject({
    questions: 1,
    placements: 3,
    points: 3,
  });
  const dental = [
    form("Radiology", [
      { ...slot(1), tags: [] },
      { ...slot(2, null), tags: [tag, { ...tag, id: "PLAN" }] },
    ]),
  ];
  expect(coverage(dental, null, "draft")).toMatchObject({
    questions: 2,
    placements: 2,
    points: null,
  });
  for (const id of [o.id, "PLAN"])
    expect(coverage(dental, id, "draft")).toMatchObject({
      points: null,
      questions: 1,
      placements: 1,
    });
  expect(coverage(dental, "CLINICAL", "draft", { ...rule, external: true }).status).toBe(
    "external",
  );
  const rows = reportRows(
    {
      ...p,
      program: p.id,
      requirements: { [o.id]: rule },
      at: "today",
      forms: main,
      selection: selection({}, p),
    },
    (k) => k,
  );
  expect(rows.slice(1).map((row) => row[22])).toEqual(["p12", "p40", "p38", "p72", "p100", "p90"]);
  expect(rows.at(-1)).toContain("pilot");
});
test("Q38 exclusion, reversal and suppression use the verified Deliver membership and never overwrite published maxima", async () => {
  const main = [form("I", [slot(12), slot(40)]), form("II", [slot(38, 2), slot(72), slot(100)])];
  const source = {
    title: "exam",
    assignment: "a",
    publish: "p",
    version: "v",
    date: "today",
    digest: "digest",
    minimum: 5,
    assessment: "id",
  };
  const ctx = { tenantId: "tenant", userId: "user", role: "owner" as const };
  for (const [state, points] of [
    ["original", 6],
    ["exclude", 4],
    ["reverse", 6],
    ["suppressed", null],
    ["wrong edition", null],
  ] as const) {
    const forms = structuredClone(main);
    for (const f of forms) {
      const items = f.uses.map((u) => ({
        href: itemPath(u),
        keys: [state === "wrong edition" ? key({ ...p, version: "2026" }, o) : tag.key],
      }));
      const scores = f.uses.map((u) => {
        const excluded = state === "exclude" && u.position === 38;
        return {
          href: itemPath(u),
          learners: excluded ? 0 : 6,
          possible: excluded ? 0 : 6 * u.points!,
          earned: 0,
          missing: 0,
          excluded: excluded ? 6 : 0,
          revisions: [],
        };
      });
      const evidence = {
        status: state === "suppressed" ? "Suppressed" : "Scored",
        at: "today",
        counts: { learners: 6, observations: 6, possible: 6, earned: 0, missing: 0, excluded: 0 },
        items: scores,
      };
      await refreshEvidence(ctx, p, f, source, selection({ mode: "scored" }, p), () =>
        Promise.resolve({ schema: "qflow.program-evidence.v1", source, items, evidence }),
      );
    }
    const result = coverage(forms, o.id, "scored", rule);
    if (points === null) expect(result.status).toBe("unavailable");
    else expect(result).toMatchObject({ points, questions: points === 4 ? 4 : 5 });
    expect(coverage(main, o.id, "published").points).toBe(6);
  }
});
