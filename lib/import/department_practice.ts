import { fetchPracticeEvidence } from "../delivery_launch.ts";
import { sha256Hex } from "../sha256.ts";
import { array, object, text, MoveError } from "./department_contract.ts";
import type { PilotWorkspace } from "./pilot_inventory.ts";

type Report = Extract<PilotWorkspace, { stage: "review" }>;
type Sample = Report["samples"][number];
const equal = (actual: unknown, expected: number) =>
  typeof actual === "number" && Math.abs(actual - expected) < 1e-8;
export function answerSheet(input: unknown, sample: Sample, partial: boolean, corrected: boolean) {
  const references = new Set<string>();
  const trials = array(input).map((entry) => {
    const row = object(entry),
      attempt = text(row.attempt, "practice reference", 255);
    const label = text(row.label, "case");
    if (references.has(attempt)) throw new MoveError("Use a separate preview for each case.");
    references.add(attempt);
    const items = array(row.items).map((value, i) => {
      const expected = object(value),
        item = sample.items[i];
      if (
        !item ||
        item.position !== i + 1 ||
        (expected.position !== undefined && expected.position !== item.position) ||
        item.maximum === null ||
        typeof expected.score !== "number" ||
        !Number.isFinite(expected.score) ||
        expected.score < 0 ||
        expected.score > item.maximum ||
        typeof expected.answered !== "boolean" ||
        (!expected.answered && expected.score !== 0)
      )
        throw new MoveError(
          "Check the expected score and response state for item " + (i + 1) + ".",
        );
      return {
        score: expected.score,
        answered: expected.answered,
        explanation:
          expected.explanation === null
            ? null
            : text(expected.explanation, "released explanation", 10000).replace(/\s+/g, " "),
        maximum: item.maximum,
        position: i + 1,
        href: item.href,
      };
    });
    const total = items.reduce((n, item) => n + item.score, 0);
    if (!items.length || items.length !== sample.items.length || !equal(row.total, total))
      throw new MoveError("Check the item count and total in " + label + ".");
    return { label, attempt, items, total };
  });
  if (
    trials.length > 12 ||
    !trials.some((t) => t.items.every((i) => i.answered && equal(i.score, i.maximum))) ||
    !trials.some((t) => t.items.every((i) => !i.answered)) ||
    !trials.some((t) => t.items.some((i) => i.answered && i.score === 0)) ||
    (partial && !trials.some((t) => t.items.some((i) => i.score > 0 && i.score < i.maximum))) ||
    (corrected && !trials.some((t) => t.label === "corrected"))
  )
    throw new MoveError(
      "Include full credit, incorrect, blank and applicable partial and corrected cases.",
    );
  return trials;
}
export async function verifyPractice(
  tenant: string,
  view: Report,
  receipt: string,
  input: unknown,
) {
  const sample = view.samples.find((s) => s.receipt === receipt);
  if (!sample) throw new MoveError("Publish a pinned sample from this course first.");
  const selected = view.records.filter((r) =>
    sample.items.some((i) => i.revisionId === r.revision),
  );
  const changed = view.records.filter((r) => r.change === "changed" && r.revision);
  if (changed.some((r) => !selected.includes(r)))
    throw new MoveError("Include changed revisions in the practice exam.");
  const trials = answerSheet(
    input,
    sample,
    selected.some((r) => r.scoring === "partial"),
    changed.length > 0,
  );
  const observations = [];
  for (const trial of trials) {
    const { version, digest, assessment } = sample;
    const actual = object(
      await fetchPracticeEvidence(tenant, { version, digest, assessment, attempt: trial.attempt }),
    );
    const items = array(actual.items);
    if (
      actual.schema !== "qflow.migration.v1" ||
      actual.attempt !== trial.attempt ||
      actual.version !== version ||
      actual.digest !== digest ||
      actual.assessment !== assessment ||
      items.length !== trial.items.length ||
      !equal(actual.total, trial.total) ||
      !equal(
        actual.maximum,
        trial.items.reduce((n, i) => n + i.maximum, 0),
      )
    )
      throw new MoveError(
        "Check the published version, question count and total for " + trial.label + ".",
      );
    const results = [];
    for (const expected of trial.items) {
      const item = object(items[expected.position - 1]);
      const explanation =
        expected.explanation === null
          ? null
          : await sha256Hex(new TextEncoder().encode(expected.explanation));
      if (
        item.position !== expected.position ||
        item.href !== expected.href ||
        item.answered !== expected.answered ||
        !equal(item.maximum, expected.maximum) ||
        !equal(item.score, expected.score) ||
        item.explanation !== explanation
      )
        throw new MoveError(
          "Review order, score and released explanation in " +
            trial.label +
            ", item " +
            expected.position +
            ".",
        );
      results.push({ ...expected, explanation });
    }
    observations.push({
      label: trial.label,
      attempt: trial.attempt,
      total: trial.total,
      submitted: actual.submitted,
      items: results,
    });
  }
  return { sample, observations };
}
