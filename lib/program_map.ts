import type { CurriculumStandardAlignment as Standard } from "./standards.ts";
export type Objective = {
  id: string;
  code: string;
  title: string;
  description: string;
  parent: string;
  uri: string;
  retired: boolean;
};
export type Edition = { provider: string; version: string; objectives: Objective[] };
export type Requirement = {
  questions: number | null;
  exams: number | null;
  external: boolean;
  owner: string;
  reference: string;
  action: string;
  due: string;
  by: string;
  at: string;
};
export type Course = {
  exam: string;
  course: string;
  family: string;
  alternative: boolean;
  instructor: string;
  links: { outcome: string; objective: string }[];
};
export type Decision = {
  exam: string;
  placement: string;
  revision: string;
  objective: string;
  kind: "confirm" | "reject" | "propose" | "pilot" | "score";
  by: string;
  at: string;
  reason: string;
};
export type Program = Edition & {
  id: string;
  name: string;
  period: string;
  courses: Course[];
  decisions: Decision[];
  requirements: Record<string, Requirement>;
  readers: string[];
  prior?: string;
  history: { by: string; at: string; action: string; details: string }[];
};
export type Tag = { id: string; key: string; code: string; by: string; at: string };
export type Mapping = {
  program: string;
  version: string;
  slots: { placement: string; revision: string; pilot: boolean; tags: Tag[] }[];
};
export type Use = {
  resource?: string;
  group?: { id: string; revision: number; instance: string; title: string };
  placement: string;
  item: string;
  revision: string;
  number: number;
  position: number;
  points: number | null;
  section: string;
  outcome: string;
  identity: string | null;
  pilot: boolean;
  tags: Tag[];
  suggested: string[];
  legacy?: string[];
  matchKinds?: string[];
  stale?: boolean;
};
export type Evidence = {
  at: string;
  status: string;
  counts: null | {
    learners: number;
    observations: number;
    possible: number;
    earned: number;
    excluded: number;
    missing: number;
  };
  items: {
    href: string;
    learners: number;
    possible: number;
    earned: number;
    missing: number;
    excluded: number;
    revisions: { action: string; date: string; status: string }[];
  }[];
};
export type Form = Course & {
  title: string;
  uses: Use[];
  reference: string;
  unavailable: boolean;
  targets: { id: string; outcome: string; title: string }[];
  verified?: boolean;
  evidence?: Evidence;
  source?: string;
  authorization?: import("./post_exam.ts").Source;
  missing?: string[];
};
export type Mode = "draft" | "signed" | "published" | "scored";
export type Selection = {
  mode: Mode;
  alternates: string[];
  objective: string;
  policy: "first" | "latest";
  from: string;
  to: string;
  assignments: Record<string, string>;
};
export type Packet = {
  id: string;
  program: string;
  name: string;
  period: string;
  provider: string;
  version: string;
  at: string;
  selection: Selection;
  objectives: Objective[];
  requirements: Record<string, Requirement>;
  forms: Form[];
};
export type Workspace = {
  actor: string;
  lead: boolean;
  members: Record<string, string>;
  programs: {
    id: string;
    name: string;
    period: string;
    version: string;
    provider: string;
    objectives?: Objective[];
  }[];
  assessments: { id: string; title: string }[];
  plan?: Program;
  limited?: boolean;
  packet?: Packet;
  archives: { id: string; at: string; mode: string }[];
  sources: { id: string; title: string; exam: string }[];
  changes?: string[];
  issues?: string[];
};
export const template =
  "id,code,title,description,parent,uri,status\nDATA-04,DATA-04,Interpret diagnostic trends,Compare serial results,,,active";
export const programHref = (exam?: string) => "/items/programs" + (exam ? "?exam=" + exam : "");
export function key(p: Edition, o: Objective) {
  return JSON.stringify([p.provider, o.id, p.version, o.uri || null]);
}
export function standard(p: Edition, o: Objective): Standard {
  return {
    providerId: p.provider,
    standardId: o.id,
    standardVersion: p.version,
    uri: o.uri || null,
    label: o.title,
    code: o.code,
  };
}
export function matchKind(p: Edition, s: Standard) {
  const id = p.objectives.find((o) => key(p, o) === standardKey(s));
  if (id) return id.retired ? "retired" : "exact";
  if (!s.standardId) return "labelOnly";
  if (!s.standardVersion) return "unversioned";
  return "legacy";
}
export function standardKey(s: Standard) {
  return JSON.stringify([
    s.providerId ?? null,
    s.standardId,
    s.standardVersion ?? null,
    s.uri ?? null,
  ]);
}
export function csv(rows: string[][], safe = true) {
  return rows
    .map((row) =>
      row
        .map((v) => '"' + (safe && /^\s*[=+@-]/.test(v) ? "'" : "") + v.replaceAll('"', '""') + '"')
        .join(","),
    )
    .join("\r\n");
}
export function editionCsv(rows: Objective[]) {
  return csv(
    [
      template.split("\n")[0].split(","),
      ...rows.map((o) => [
        o.id,
        o.code,
        o.title,
        o.description,
        o.parent,
        o.uri,
        o.retired ? "retired" : "active",
      ]),
    ],
    false,
  );
}
/** Parse RFC-style quoted cells, including embedded newlines. Never infer IDs from names. */
export function importEdition(input: string, prior: Objective[] = []) {
  const rows: string[][] = [],
    issues: string[] = [],
    changes: string[] = [],
    objectives: Objective[] = [];
  let row: string[] = [],
    v = "",
    quoted = false,
    closed = false;
  const raw = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n") + "\n";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quoted) {
      if (c !== '"') v += c;
      else if (raw[i + 1] === '"') {
        i++;
        v += '"';
      } else {
        quoted = false;
        closed = true;
      }
      continue;
    }
    if (c === "," || c === "\n") {
      row.push(v.trim());
      closed = false;
      v = "";
      if (c === "\n") {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else if (c === '"' && !v && !closed) quoted = true;
    else if (c === '"' || closed) {
      issues.push(rows.length + 1 + " · quotes");
      break;
    } else v += c;
  }
  if (quoted) issues.push(rows.length + 1 + " · quotes");
  if (rows.shift()?.join(",") !== template.split("\n")[0] || !rows.length || rows.length > 2000)
    issues.push("1 · header");
  const seen = new Set<string>();
  for (const [n, cells] of rows.entries()) {
    const [id, code, title, description, parent, uri, status] = cells;
    const bad =
      cells.length !== 7 ||
      !id ||
      !code ||
      !title ||
      !["active", "retired"].includes(status) ||
      Object.hasOwn(Object.prototype, id) ||
      id.length > 200 ||
      cells.some((x) => x.length > 4000);
    if (bad || seen.has(id)) {
      issues.push(n + 2 + " · " + (bad ? "fields" : "duplicate") + " · " + (id ?? ""));
      continue;
    }
    seen.add(id);
    const objective = { id, code, title, description, parent, uri, retired: status === "retired" };
    objectives.push(objective);
    const old = prior.find((o) => o.id === id);
    if (
      !old ||
      Object.keys(objective).some(
        (k) => old[k as keyof Objective] !== objective[k as keyof Objective],
      )
    )
      changes.push(
        (old ? "Δ " : "+ ") + id + " · " + (old ? old.title + " → " : "") + title + " · " + status,
      );
  }
  const index = new Map(objectives.map((o) => [o.id, o]));
  for (const [n, o] of objectives.entries()) {
    const path = new Set([o.id]);
    let id = o.parent;
    while (id) {
      if (!index.has(id) || path.has(id)) {
        issues.push(
          (rows.findIndex((r) => r[0] === o.id) + 2 || n + 2) +
            " · " +
            (path.has(id) ? "cycle" : "parent") +
            " · " +
            id,
        );
        break;
      }
      path.add(id);
      id = index.get(id)!.parent;
    }
  }
  for (const o of prior) if (!seen.has(o.id)) changes.push("− " + o.id + " · " + o.title);
  return { issues, changes, objectives };
}
export function chooseForms(forms: Course[], alternates: string[]) {
  return forms
    .filter((f) => !f.alternative)
    .map(
      (f) =>
        forms.find((a) => a.alternative && a.family === f.family && alternates.includes(a.exam)) ??
        f,
    );
}
export function materialize(
  p: Program,
  exam: string,
  placements: { id: string; revisionId: string }[],
): Mapping {
  const active = new Map(p.objectives.filter((o) => !o.retired).map((o) => [o.id, o]));
  return {
    program: p.id,
    version: p.version,
    slots: placements.map(({ id, revisionId }) => {
      const decisions = p.decisions.filter(
        (d) => d.exam === exam && d.revision === revisionId && d.placement === id,
      );
      const final = new Map(decisions.map((d) => [d.objective, d]));
      const tags: Tag[] = [];
      for (const [oid, d] of final) {
        const o = active.get(oid);
        if (o && !p.requirements[o.id]?.external && d.kind === "confirm")
          tags.push({ id: oid, key: key(p, o), code: o.code, by: d.by, at: d.at });
      }
      return {
        placement: id,
        revision: revisionId,
        pilot: final.get("")?.kind === "pilot",
        tags: tags.sort((a, b) => a.id.localeCompare(b.id)),
      };
    }),
  };
}
export function conflicts(map: Mapping) {
  const seen = new Map<string, string>(),
    bad = new Set<string>();
  for (const slot of map.slots) {
    const signature = JSON.stringify([slot.pilot, slot.tags.map((t) => t.key)]);
    if (seen.has(slot.revision) && signature !== seen.get(slot.revision)) bad.add(slot.revision);
    seen.set(slot.revision, signature);
  }
  return bad;
}
export const itemPath = (u: Use) =>
  "items/" + (u.resource ?? "item-" + u.item + "-r" + u.number) + ".xml";

export function contribution(form: Form, u: Use, id: string | null, mode: Mode) {
  if (form.unavailable) return "unavailable";
  if (id !== null && form.missing?.includes(u.revision)) return "conflict";
  if (u.pilot || u.points === 0) return "pilot";
  if (id !== null && !u.tags.some((t) => t.id === id))
    return u.suggested.includes(id) ? "pending" : "unmapped";
  if (mode !== "scored") return "included";
  if (id === null) return "unavailable";
  if (!form.verified || !form.evidence) return "unavailable";
  const item = form.evidence.items.find((i) => i.href === itemPath(u));
  if (!item) return form.evidence.status === "Suppressed" ? "suppressed" : "unavailable";
  if (!item.learners) return item.excluded && !item.missing ? "excluded" : "missing";
  return "included";
}
/** A null objective counts each scored placement once across the entire fixed form. */
export function coverage(forms: Form[], id: string | null, mode: Mode, rule?: Requirement) {
  const questions = new Set<string>(),
    families = new Set<string>(),
    copies = new Map<string, string>();
  let placements = 0,
    points: number | null = 0,
    pending = 0,
    unknown = false,
    repeat = false,
    planned = false;
  for (const f of forms) {
    if (
      f.unavailable ||
      (mode === "scored" &&
        (!f.verified || (f.evidence && ["Suppressed", "No results"].includes(f.evidence.status))))
    )
      unknown = true;
    if (f.links.some((l) => l.objective === id)) planned = true;
    for (const u of f.uses) {
      const reason = contribution(f, u, id, mode);
      if (reason === "pending") pending++;
      if (["unavailable", "missing", "suppressed"].includes(reason)) unknown = true;
      if (reason !== "included") continue;
      if (u.identity) {
        if (copies.has(u.identity) && copies.get(u.identity) !== u.item) repeat = true;
        copies.set(u.identity, u.item);
      }
      questions.add(u.item);
      families.add(f.family);
      placements++;
      const observed = f.evidence?.items.find((i) => i.href === itemPath(u));
      const maximum =
        mode === "scored" && observed ? observed.possible / observed.learners : u.points;
      points = points === null || maximum === null ? null : points + maximum;
    }
  }
  const short = Math.max(0, (rule?.questions ?? 0) - questions.size),
    breadth = Math.max(0, (rule?.exams ?? 0) - families.size);
  const status = rule?.external
    ? "external"
    : unknown
      ? "unavailable"
      : short || breadth
        ? "below"
        : placements
          ? "confirmed"
          : pending
            ? "pending"
            : planned
              ? "planned"
              : "unplanned";
  if (rule?.external)
    return {
      questions: 0,
      exams: 0,
      placements: 0,
      points: 0,
      pending: 0,
      short: 0,
      breadth: 0,
      status,
      repeat: false,
    };
  return {
    questions: questions.size,
    exams: families.size,
    placements,
    points: unknown ? null : points,
    pending,
    short,
    breadth,
    status,
    repeat,
  };
}
export function breadcrumb(list: Objective[], o: Objective) {
  const labels = [o.code + " · " + o.title];
  let node = list.find((x) => x.id === o.parent);
  while (node && labels.length <= list.length) {
    labels.unshift(node.title);
    const parent = node.parent;
    node = list.find((x) => x.id === parent);
  }
  return labels.join(" / ");
}
/** Project the selected revisions on the same pathway before the placement transaction. */
export function projectedForms(
  packet: Packet,
  exam: string,
  replace: string | undefined,
  incoming: { itemId: string; revisionId: string; revision: number; points: number | null }[],
  alignments: import("./question_requests.ts").Alignment[],
) {
  return packet.forms.map((f) => {
    if (f.exam !== exam) return f;
    const uses = f.uses.filter((u) => u.placement !== replace);
    for (const item of incoming) {
      const tags = alignments
        .filter((a) => a.program === packet.program && a.revision === item.revisionId)
        .flatMap((a) => {
          const o = packet.objectives.find((x) => x.id === a.objective && !x.retired);
          return o ? [{ id: o.id, key: key(packet, o), code: o.code, by: "", at: "" }] : [];
        });
      uses.push({
        placement: replace ?? item.revisionId,
        revision: item.revisionId,
        item: item.itemId,
        position: uses.length + 1,
        number: item.revision,
        section: "",
        outcome: "",
        identity: null,
        points: item.points,
        pilot: false,
        tags,
        suggested: [],
      });
    }
    return { ...f, uses };
  });
}
