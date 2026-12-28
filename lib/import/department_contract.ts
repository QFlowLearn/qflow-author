import { explainMigrationWarning, parseMigrationWarningCode } from "./migration_warning_catalog.ts";
import type { PilotItem } from "./pilot_reconciliation.ts";

export class MoveError extends Error {}
export function text(value: unknown, field: string, limit = 500) {
  if (typeof value !== "string" || !value.trim() || value.length > limit)
    throw new MoveError("Check " + field + ".");
  return value.trim();
}
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new MoveError("Expected a JSON object.");
  return value as Record<string, unknown>;
}
export function array(value: unknown) {
  if (!Array.isArray(value)) throw new MoveError("Expected a list.");
  return value as unknown[];
}
export function parseJson(raw: string) {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new MoveError("Check the JSON syntax.");
  }
}
function strings(value: unknown) {
  return array(value).map((v) => text(v, "entry"));
}
function mapping(value: unknown) {
  return Object.fromEntries(
    Object.entries(object(value)).map(([k, v]) => [
      text(k, "source field"),
      text(v, "destination"),
    ]),
  );
}
export const checks = [
  "order",
  "pools",
  "points",
  "partial",
  "equivalence",
  "feedback",
  "media",
  "descriptions",
  "stages",
] as const;
export function contract(input: unknown) {
  const c = object(input);
  const fields = mapping(c.fields);
  const unavailable = ["points", "authorship", "history"]
    .filter(
      (key) =>
        !Object.hasOwn(fields, key) &&
        !(key === "history" && Array.isArray(c.history) && c.history.length),
    )
    .map((key) => ({
      field: key,
      request: "Request the source " + key + " extract with stable item IDs.",
    }));
  const history = array(c.history ?? []).map((entry) => {
    const h = object(entry);
    if (
      typeof h.denominator !== "number" ||
      !Number.isSafeInteger(h.denominator) ||
      h.denominator <= 0 ||
      typeof h.value !== "number" ||
      !Number.isFinite(h.value) ||
      typeof h.date !== "string" ||
      !/^\d{4}-\d\d-\d\d$/.test(h.date) ||
      !Number.isFinite(Date.parse(h.date)) ||
      new Date(h.date).toISOString().slice(0, 10) !== h.date
    )
      throw new MoveError("Check historical denominator, date and value.");
    return {
      id: text(h.id, "question"),
      source: text(h.source, "source"),
      population: text(h.population, "population"),
      date: h.date,
      denominator: h.denominator,
      revision: text(h.revision, "revision"),
      metric: text(h.metric, "metric"),
      value: h.value,
    };
  });
  const losses = array(c.losses ?? []).map((entry) => {
    const loss = object(entry);
    if (!checks.some((key) => key === loss.field)) throw new MoveError("Unknown comparison field.");
    return {
      field: String(loss.field),
      detail: text(loss.detail, "loss"),
      repair: text(loss.repair, "repair"),
      resolution: loss.resolution ? text(loss.resolution, "repair evidence") : null,
    };
  });
  const exams = array(c.exams ?? []).map((entry) => {
    const exam = object(entry);
    return {
      name: text(exam.name, "exam"),
      members: strings(exam.members),
      settings: mapping(exam.settings),
    };
  });
  if (c.extent !== "full" && c.extent !== "partial")
    throw new MoveError("Choose full or partial extract.");
  const files = array(c.files ?? []).map((entry) => {
    const f = object(entry);
    return {
      name: text(f.name, "filename"),
      reason: text(f.reason, "unparsed reason"),
      rows: null,
    };
  });
  return {
    source: text(c.source, "source"),
    version: text(c.version, "source version"),
    extent: c.extent,
    identifier: text(c.identifier, "identifier field"),
    fields,
    unavailable,
    history,
    losses,
    files,
    exams,
    retired: strings(c.retired ?? []),
    paths: mapping(c.paths ?? {}),
    objectives: mapping(c.objectives ?? {}),
    aliases: mapping(c.aliases ?? {}),
  };
}
export type Contract = ReturnType<typeof contract>;
export function stableId(c: Contract, row: Pick<PilotItem, "filename" | "identifier">) {
  const key = row.filename + "#" + row.identifier;
  return Object.hasOwn(c.aliases, key) ? c.aliases[key] : row.identifier;
}
export function dispositions(rows: Pick<PilotItem, "choice" | "revision">[]) {
  const totals = { created: 0, reused: 0, deferred: 0, excluded: 0, pending: 0 };
  for (const row of rows) {
    if (row.revision) totals[row.choice === "reuse" ? "reused" : "created"]++;
    else if (row.choice === "defer") totals.deferred++;
    else if (row.choice === "exclude") totals.excluded++;
    else totals.pending++;
  }
  return totals;
}
export function changes(before: string[], current: string[], retired: string[]) {
  const old = new Set(before),
    present = new Set(current),
    removed = new Set(retired);
  if (present.size !== current.length || present.has(""))
    throw new MoveError("Resolve duplicate or missing source IDs with file aliases.");
  if (removed.size !== retired.length || retired.some((id) => !old.has(id) || present.has(id)))
    throw new MoveError("Retire only previously mapped rows absent from this extract.");
  return { retired, omitted: before.filter((id) => !present.has(id) && !removed.has(id)) };
}

/** Require evidence per distinct scoring/disclosure finding in the material being adopted. */
export function repairChecks(c: Contract, codes: string[]) {
  const repairs: { id: string; description: string; repair: string }[] = [];
  for (const code of new Set(codes)) {
    if (!/(?:^|_)(?:POINTS|SCORING|FEEDBACK|PARTIAL|ANSWERS?|KEYS?|CORRECT)(?:_|$)/.test(code))
      continue;
    const policy = explainMigrationWarning(parseMigrationWarningCode(code));
    repairs.push({ id: code, description: policy.title, repair: policy.reviewAction });
  }
  c.losses.forEach((loss, i) => {
    if (!loss.resolution)
      repairs.push({ id: "loss-" + i, description: loss.detail, repair: loss.repair });
  });
  return repairs;
}
