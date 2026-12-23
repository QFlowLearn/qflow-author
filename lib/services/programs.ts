import { and, eq, desc } from "drizzle-orm";
import { db, type QflowDatabaseTransaction as Tx } from "../db.ts";
import {
  assessments,
  programMaps,
  programPackets,
  organizationMemberships,
  users,
} from "../db/schema.ts";
import {
  chooseForms,
  importEdition,
  type Workspace,
  type Program,
  type Packet,
  type Selection,
  type Course,
  type Decision,
} from "../program_map.ts";
import { catalog, sameSource, type Source } from "../post_exam.ts";
import { fetchReviewEvidence } from "../delivery_launch.ts";
import { isCanonicalUuid as uuid } from "../uuid.ts";
import type { RequestContext } from "../tenants.ts";
import { faculty } from "./exam_review.ts";
import { getAssessment } from "./assessment_records.ts";
import { programForm, refreshEvidence } from "./program_forms.ts";
import {
  hasWorkspaceCapability,
  lockWorkspaceAndRequireAuthority,
} from "./workspace_authorization.ts";

type Input = Record<string, unknown>;
class Denied extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
  ) {
    super(reason);
  }
}
function check(v: unknown, reason = "invalid", status = 409): asserts v {
  if (!v) throw new Denied(status, reason);
}
function access(v: unknown): asserts v {
  check(v, "denied", 403);
}
function object(v: unknown): v is Input {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function text(v: unknown, empty = false, max = 500) {
  check(typeof v === "string" && (empty || v.trim()) && v.length <= max, "invalid", 400);
  return v.trim();
}
function date(v: unknown) {
  const d = text(v);
  check(
    /^\d{4}-\d\d-\d\d$/.test(d) &&
      Number.isFinite(Date.parse(d)) &&
      new Date(d).toISOString().startsWith(d),
  );
  return d;
}
function minimum(v: unknown) {
  if (v === null) return null;
  check(typeof v === "number" && Number.isSafeInteger(v) && v >= 0);
  return v;
}
export function selection(v: unknown, p: Program): Selection {
  const input = object(v) ? v : {};
  const mode = input.mode ?? "draft";
  check(mode === "draft" || mode === "signed" || mode === "published" || mode === "scored");
  const alternates = input.alternates ?? [];
  check(
    Array.isArray(alternates) &&
      alternates.every((id) => p.courses.some((c) => c.alternative && c.exam === id)),
  );
  check(
    new Set(alternates.map((id) => p.courses.find((c) => c.exam === id)?.family)).size ===
      alternates.length,
  );
  const assignments: Record<string, string> = {};
  if (object(input.assignments))
    for (const c of p.courses) {
      const id = input.assignments[c.exam];
      if (id) assignments[c.exam] = text(id);
    }
  const from = date(input.from ?? "2000-01-01"),
    to = date(input.to ?? "2099-12-31");
  check(from <= to && (!input.policy || input.policy === "first" || input.policy === "latest"));
  const objective = text(
    input.objective || p.objectives.find((o) => !o.retired)?.id || p.objectives[0].id,
  );
  check(p.objectives.some((o) => o.id === objective));
  return {
    mode,
    alternates,
    assignments,
    objective,
    policy: input.policy === "first" ? "first" : "latest",
    from,
    to,
  };
}
async function apply(tx: Tx, ctx: RequestContext, p: Program, c: Input, lead: boolean) {
  const by = ctx.userId,
    at = new Date().toISOString();
  const action = text(c.action);
  const objective = () => {
    const id = text(c.objective);
    check(p.objectives.some((o) => o.id === id && !o.retired));
    return id;
  };
  let details = "";
  if (action === "requirement") {
    access(lead);
    const id = objective();
    const owner = text(c.owner, true),
      reference = text(c.reference, true),
      task = text(c.task, true, 2000);
    check(
      typeof c.external === "boolean" &&
        (!c.external || (owner && reference)) &&
        (!task || (owner && c.due)),
    );
    const saved = (p.requirements[id] = {
      questions: minimum(c.questions),
      exams: minimum(c.exams),
      external: c.external,
      owner,
      reference,
      action: task,
      due: c.due ? date(c.due) : "",
      at,
      by,
    });
    details = JSON.stringify([id, saved]);
  } else if (action === "reader") {
    access(lead);
    check(uuid(c.reader) && typeof c.grant === "boolean");
    const [member] = await tx
      .select()
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.tenantId, ctx.tenantId),
          eq(organizationMemberships.userId, c.reader),
        ),
      );
    check(member || !c.grant);
    p.readers = p.readers.filter((x) => x !== c.reader);
    if (c.grant) p.readers.push(c.reader);
    details = JSON.stringify([c.reader, c.grant]);
  } else {
    check(uuid(c.exam));
    const course = p.courses.find((a) => a.exam === c.exam);
    if (action === "removeCourse") {
      access(lead && course);
      check(
        !p.courses.some((a) => a.family === course.family && a.alternative && !course.alternative),
        "familyError",
      );
      p.courses = p.courses.filter((a) => a !== course);
      details = course.exam;
    } else if (action === "course") {
      access(lead);
      const exam = await getAssessment(ctx, c.exam, tx);
      check(
        exam &&
          !exam.adaptivePlan &&
          uuid(c.instructor) &&
          (await faculty(tx, ctx))[c.instructor] &&
          typeof c.alternative === "boolean",
        "fixed",
      );
      check(
        !(await tx
          .select()
          .from(programMaps)
          .where(eq(programMaps.tenantId, ctx.tenantId))
          .then((rows) =>
            rows.some(
              (r) =>
                r.id !== p.id &&
                r.exams.includes(exam.id) &&
                r.document.provider === p.provider &&
                r.document.version === p.version,
            ),
          )),
        "exists",
      );
      const family = text(c.family);
      const others = p.courses.filter((a) => a.exam !== c.exam);
      check(
        c.alternative
          ? others.some((a) => a.family === family && !a.alternative)
          : !others.some((a) => a.family === family && !a.alternative),
        "familyError",
      );
      const next: Course = {
        exam: c.exam,
        course: text(c.course),
        family,
        alternative: c.alternative,
        instructor: c.instructor,
        links: course?.links ?? [],
      };
      p.courses = course ? p.courses.map((x) => (x === course ? next : x)) : [...others, next];
      check(
        p.courses.every(
          (a) => !a.alternative || p.courses.some((b) => b.family === a.family && !b.alternative),
        ),
        "familyError",
      );
      details = JSON.stringify(next);
    } else {
      access(course && (lead || course.instructor === by));
      const current = await programForm(tx, ctx, p, course, selection(null, p));
      check(!current.unavailable);
      if (action === "link") {
        const id = objective(),
          outcome = text(c.outcome);
        check(current.targets.some((t) => t.outcome === outcome) && typeof c.include === "boolean");
        course.links = course.links.filter((l) => l.objective !== id || l.outcome !== outcome);
        if (c.include) course.links.push({ objective: id, outcome });
        details = JSON.stringify([course.exam, outcome, id, c.include]);
      } else {
        check(action === "map");
        const kind = c.kind;
        check(
          kind === "confirm" ||
            kind === "reject" ||
            kind === "propose" ||
            kind === "pilot" ||
            kind === "score",
        );
        const id = kind === "pilot" || kind === "score" ? "" : objective();
        check(kind !== "confirm" || !p.requirements[id]?.external);
        const reason = text(c.reason, false, 2000);
        check(Array.isArray(c.rows) && c.rows.length > 0 && c.rows.length <= 1000);
        const pending: Decision[] = [];
        for (const row of c.rows) {
          check(object(row) && uuid(row.placement) && uuid(row.revision));
          check(
            current.uses.some(
              (u) => u.placement === row.placement && u.revision === row.revision,
            ) && !pending.some((d) => d.placement === row.placement),
            "changed",
          );
          pending.push({
            exam: c.exam,
            placement: row.placement,
            revision: row.revision,
            objective: id,
            by,
            at,
            reason,
            kind,
          });
        }
        p.decisions.push(...pending);
        details = JSON.stringify([course.exam, id, kind, pending.length]);
      }
    }
  }
  p.history.push({ by, at, action, details });
}
export async function readProgramForPlacement(
  tx: Tx,
  ctx: RequestContext,
  p: Program,
  exam: string,
) {
  const c = p.courses.find((a) => a.exam === exam);
  return (
    await manage(tx, ctx, {
      action: "inspect",
      id: p.id,
      selection: { alternates: c?.alternative ? [exam] : [] },
    })
  ).packet!;
}
async function manage(tx: Tx, ctx: RequestContext, c: Input): Promise<Workspace> {
  const actor = ctx.userId,
    action = text(c.action),
    write = !["list", "inspect", "preview", "packet", "picker"].includes(action);
  access(
    write
      ? await lockWorkspaceAndRequireAuthority(tx, ctx, { capability: "manage_content" })
      : await hasWorkspaceCapability(ctx, "view_content", tx),
  );
  const lead = await hasWorkspaceCapability(ctx, "manage_members", tx),
    editor = await hasWorkspaceCapability(ctx, "manage_content", tx);
  const view: Workspace = {
    actor,
    lead,
    members: {},
    programs: [],
    assessments: [],
    archives: [],
    sources: [],
  };
  const rows = await tx.select().from(programMaps).where(eq(programMaps.tenantId, ctx.tenantId));
  const visible = rows
    .map((r) => r.document)
    .filter(
      (p) =>
        lead ||
        p.readers.includes(actor) ||
        (editor && p.courses.some((a) => a.instructor === actor)),
    );
  view.programs = visible.map(({ id, name, period, provider, version }) => ({
    id,
    name,
    period,
    provider,
    version,
  }));
  if (action === "picker") {
    access(editor);
    return {
      ...view,
      programs: visible
        .filter((p) => lead || p.courses.some((c) => c.instructor === actor))
        .map(({ id, name, period, provider, version, objectives }) => ({
          id,
          name,
          period,
          provider,
          version,
          objectives: objectives.filter((o) => !o.retired),
        })),
    };
  }
  if (lead) {
    const roster = await tx
      .select({ id: users.id, name: users.displayName, email: users.email })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .where(eq(organizationMemberships.tenantId, ctx.tenantId));
    view.members = Object.fromEntries(roster.map((m) => [m.id, m.name || m.email]));
    view.assessments = await tx
      .select({ id: assessments.id, title: assessments.title })
      .from(assessments)
      .where(eq(assessments.tenantId, ctx.tenantId))
      .orderBy(assessments.title);
  }
  if (action === "list") return view;
  if (action === "preview" || action === "import") {
    access(lead);
    const prior = c.prior ? visible.find((p) => p.id === c.prior) : undefined;
    check(!c.prior || prior);
    const name = text(c.name),
      period = text(c.period),
      provider = text(c.provider),
      version = text(c.version);
    check(
      !rows.some(
        (r) =>
          r.document.provider === provider &&
          r.document.version === version &&
          r.document.period === period,
      ),
      "exists",
    );
    const { issues, objectives, changes } = importEdition(
      text(c.csv, false, 1000000),
      prior?.objectives,
    );
    const existing = rows.find(
      (r) => r.document.provider === provider && r.document.version === version,
    )?.document;
    if (existing && importEdition(text(c.csv, false, 1000000), existing.objectives).changes.length)
      issues.push("exists");
    view.issues = issues;
    view.changes = changes;
    if (prior)
      view.changes.push(
        ...prior.courses.map(
          (a) =>
            a.course +
            " · " +
            a.family +
            " · " +
            (view.assessments.find((e) => e.id === a.exam)?.title ?? a.exam) +
            " · " +
            [
              ...new Set(prior.decisions.filter((d) => d.exam === a.exam).map((d) => d.revision)),
            ].join(", "),
        ),
      );
    if (action === "preview" || issues.length) return view;
    check(c.confirmed === true);
    const id = crypto.randomUUID();
    const plan: Program = {
      id,
      name,
      period,
      provider,
      version,
      objectives,
      prior: prior?.id,
      courses: [],
      decisions: [],
      requirements: {},
      readers: [],
      history: [{ action, by: actor, at: new Date().toISOString(), details: version }],
    };
    await tx.insert(programMaps).values({ id, tenantId: ctx.tenantId, document: plan, exams: [] });
    view.plan = plan;
    view.programs.push({ id, name, period, provider, version });
    return view;
  }
  const p = visible.find((x) => x.id === c.id);
  access(p);
  const instructor = editor && p.courses.some((a) => a.instructor === actor);
  const reader = !lead && !instructor;
  const courses = p.courses.filter((a) => lead || (instructor && a.instructor === actor));
  const ids = courses.map((a) => a.exam);
  if (lead || p.readers.includes(actor)) {
    const archives = await tx
      .select()
      .from(programPackets)
      .where(eq(programPackets.programId, p.id))
      .orderBy(desc(programPackets.createdAt));
    const allowed = archives.filter(
      (a) => a.document.selection.mode !== "scored" || (lead && a.actor === actor),
    );
    view.archives = allowed.map((a) => ({
      id: a.id,
      at: a.document.at,
      mode: a.document.selection.mode,
    }));
    if (action === "packet") {
      const snapshot = allowed.find((a) => a.id === c.packet);
      access(snapshot);
      view.packet = snapshot.document;
      return view;
    }
  }
  access(action !== "packet");
  if (reader) {
    access(action === "inspect");
    return view;
  }
  if (write && action !== "archive") {
    await apply(tx, ctx, p, c, lead);
    await tx
      .update(programMaps)
      .set({ exams: p.courses.map((a) => a.exam), document: p })
      .where(and(eq(programMaps.id, p.id), eq(programMaps.tenantId, ctx.tenantId)));
  }
  view.limited = !lead;
  view.plan = lead
    ? p
    : {
        ...p,
        courses,
        requirements: {},
        readers: [],
        decisions: p.decisions.filter((d) => ids.includes(d.exam)),
        history: [],
      };
  const selected = selection(action === "removeCourse" ? null : c.selection, view.plan);
  if (!lead && selected.mode !== "draft") access(false);
  const forms = [];
  for (const course of !lead ? courses : chooseForms(view.plan.courses, selected.alternates)) {
    forms.push(await programForm(tx, ctx, p, course, selected));
  }
  const packet: Packet = {
    id: crypto.randomUUID(),
    program: p.id,
    name: p.name,
    version: p.version,
    period: p.period,
    provider: p.provider,
    at: new Date().toISOString(),
    selection: selected,
    objectives: p.objectives,
    requirements: view.plan.requirements,
    forms,
  };
  view.packet = packet;
  if (action === "archive") {
    access(lead);
    check(forms.length > 0, "archiveError");
    if (selected.mode === "scored") return view;
    // Committee copies contain references only. Never store results or a reviewer discussion.
    const copy = packetCopy(packet);
    await tx
      .insert(programPackets)
      .values({ id: packet.id, programId: p.id, actor, document: copy });
    view.archives.unshift({ id: packet.id, at: packet.at, mode: selected.mode });
  }
  return view;
}
function packetCopy(packet: Packet): Packet {
  // Snapshot-local groups preserve the copy warning without sharing content fingerprints.
  const groups = new Map<string, string>();
  function group(value: string | null) {
    if (!value) return null;
    if (!groups.has(value)) groups.set(value, String(groups.size + 1));
    return groups.get(value)!;
  }
  return {
    ...packet,
    forms: packet.forms.map((f) => ({
      ...f,
      instructor: "",
      targets: [],
      uses: f.uses.map((u) => ({
        ...u,
        legacy: [],
        matchKinds: [],
        identity: group(u.identity),
        tags: u.tags.map((t) => ({ ...t, by: "" })),
      })),
    })),
  };
}
export async function programWorkspace(
  ctx: RequestContext,
  input: unknown,
  read = fetchReviewEvidence,
) {
  try {
    check(object(input), "invalid", 400);
    const view = await db.transaction((tx) => manage(tx, ctx, input));
    const packet = view.packet,
      p = view.plan;
    if (packet && !p && packet.selection.mode === "scored") {
      // Only the original lead may reopen scored exports, and only with current grants.
      let sources: Source[];
      try {
        sources = catalog(await read(ctx));
      } catch {
        throw new Denied(403, "offline");
      }
      for (const f of packet.forms) {
        const expected = f.authorization;
        access(
          expected && sources.some((x) => sameSource(x, expected) && x.minimum <= expected.minimum),
        );
      }
    }
    if (packet && p && view.lead && packet.selection.mode === "scored") {
      let sources: Source[] = [];
      try {
        sources = catalog(await read(ctx));
      } catch {
        return { status: 200, view: { ...view, issues: ["offline"] } };
      }
      view.sources = sources
        .filter((s) => p.courses.some((c) => c.exam === s.assessment))
        .map((s) => ({ id: s.assignment, title: s.title + " · " + s.date, exam: s.assessment }));
      for (const [n, f] of packet.forms.entries()) {
        const s = packet.selection;
        const source = sources.find(
          (x) => x.assessment === f.exam && x.assignment === s.assignments[f.exam],
        );
        if (!source) continue;
        const course = p.courses.find((c) => c.exam === f.exam)!;
        const exact = await programForm(db, ctx, p, course, s, source);
        packet.forms[n] = exact;
        try {
          await refreshEvidence(ctx, p, exact, source, s, read);
          if (exact.verified) exact.authorization = source;
        } catch {
          exact.verified = false;
        }
      }
      if (input.action === "archive") {
        check(
          packet.forms.every((f) => f.verified && f.evidence && f.authorization),
          "archiveError",
        );
        const copy = packetCopy({
          ...packet,
          objectives: packet.objectives.filter((o) => o.id === packet.selection.objective),
        });
        await db
          .insert(programPackets)
          .values({ id: copy.id, programId: p.id, actor: ctx.userId, document: copy });
        view.archives.unshift({ id: copy.id, at: copy.at, mode: "scored" });
      }
    }
    return { status: 200, view };
  } catch (e) {
    if (e instanceof Denied) return { status: e.status, reason: e.reason };
    throw e;
  }
}
