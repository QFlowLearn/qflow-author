import { displayMaterial } from "../question_groups.ts";
import { bindings, replaceMembers } from "./group_bindings.ts";
import { programsForExam } from "./program_bindings.ts";
import { readProgramForPlacement } from "./programs.ts";
import { programMaps } from "../db/schema.ts";
import { and, eq, sql, arrayContains, or } from "drizzle-orm";
import { db, type QflowDatabaseTransaction as Tx } from "../db.ts";
import {
  questionRequests as requests,
  questionReviewRequests,
  assessments,
  assessmentPlacements,
} from "../db/schema.ts";
import type { RequestContext } from "../tenants.ts";
import type {
  Command,
  Plan,
  Contribution,
  Workspace,
  Brief,
  Target,
  Event,
} from "../question_requests.ts";
import { getAssessment } from "./assessment_records.ts";
import {
  hasWorkspaceCapability,
  lockWorkspaceAndRequireAuthority,
} from "./workspace_authorization.ts";
import { faculty, reviewRecord } from "./exam_review.ts";
import { captureFixedForm } from "./assessment_makeup.ts";
import { assessBlueprintCoverage } from "../assessment_blueprint.ts";
import { confirmationSignature } from "./blueprint_bank.ts";
import { insertBankRevisions } from "./assessment_bank_selection.ts";
import {
  candidates,
  drafts,
  currentTarget,
  evaluate,
  missingAssets,
} from "./request_eligibility.ts";
import {
  requestQuestionReviewInTransaction,
  decideQuestionReviewInTransaction,
} from "./question_reviews.ts";
import { createBankDraftInTransaction } from "./bank_drafts.ts";
import { createDraftSessionId } from "../draft_session_id.ts";

type Outcome = { status: 200; view: Workspace } | { status: 403 | 404 | 409; reason: string };
class Invalid extends Error {
  constructor(
    readonly reason: string,
    readonly status: 403 | 404 | 409 = 409,
  ) {
    super(reason);
  }
}
function check(ok: unknown, reason = "invalid", status: 403 | 404 | 409 = 409): asserts ok {
  if (!ok) throw new Invalid(reason, status);
}
function access(ok: unknown): asserts ok {
  check(ok, "denied", 403);
}
function participants(p: Plan) {
  return p.issued ? [...new Set(p.slots.flatMap((s) => [s.writer, s.reviewer]))] : [];
}
function valid(members: Record<string, string>, b: Brief) {
  return members[b.writer] && members[b.reviewer] && b.writer !== b.reviewer;
}
function makePlan(
  c: Extract<Command, { action: "plan" }>,
  target: Target,
  members: Record<string, string>,
): Plan {
  const slots = c.allocations.flatMap(({ count, ...b }) => {
    check(valid(members, b), "members");
    return Array.from({ length: count }, () => ({
      ...b,
      id: crypto.randomUUID(),
      attempts: [],
      placements: [],
      spare: false,
    }));
  });
  return { ...c.settings, target, issued: false, slots, events: [] };
}
async function inbox(tx: Tx, ctx: RequestContext, view: Workspace) {
  const actor = ctx.userId;
  const rows = await tx
    .select({ request: requests, title: assessments.title })
    .from(requests)
    .innerJoin(
      assessments,
      and(eq(assessments.id, requests.assessmentId), eq(assessments.tenantId, ctx.tenantId)),
    )
    .where(
      and(
        eq(requests.tenantId, ctx.tenantId),
        or(eq(requests.coordinatorId, actor), arrayContains(requests.participants, [actor])),
      ),
    );
  view.inbox = rows
    .map(({ request: r, title }) => {
      const slots = r.document.slots.filter(
        (s) => r.coordinatorId === actor || s.writer === actor || s.reviewer === actor,
      );
      return {
        id: r.id,
        exam: r.assessmentId,
        title: title ?? "",
        target: r.document.target.outcomeTitle,
        issued: r.document.issued,
        coordinator: r.coordinatorId,
        due:
          slots
            .filter((s) => !s.withdrawn && s.attempts.at(-1)?.decision?.kind !== "approve")
            .map((s) => s.due)
            .sort()[0] ??
          slots
            .map((s) => s.due)
            .sort()
            .at(-1) ??
          "",
        count: slots.filter((s) => !s.withdrawn).length,
        reviewing: slots.some((s) => s.reviewer === actor),
      };
    })
    .sort((a, b) => a.due.localeCompare(b.due));
}
async function submit(
  tx: Tx,
  ctx: RequestContext,
  c: Extract<Command, { action: "submit" }>,
  p: Plan,
  s: Contribution,
  view: Workspace,
) {
  const previous = s.attempts.at(-1);
  const [prior] = previous
    ? await tx
        .select()
        .from(questionReviewRequests)
        .where(
          and(
            eq(questionReviewRequests.id, previous.reviewId),
            eq(questionReviewRequests.tenantId, ctx.tenantId),
          ),
        )
    : [];
  check(
    !previous ||
      previous.decision?.kind === "return" ||
      previous.decision?.kind === "decline" ||
      prior?.state === "changes_requested",
  );
  check(valid(view.members, s), "members");
  check(!p.rationale || c.rationale.trim(), "rationale");
  const [found] = await candidates(tx, ctx, { ids: [c.revisionId] });
  check(found, "inactive");
  const item = found.candidate;
  const published = s.draft ? (await drafts(tx, ctx, [s])).get(s.draft) : null;
  check(p.reuse || published === item.itemId, "originalOnly");
  check(!s.attempts.some((a) => a.revisionId === c.revisionId), "newRevision");
  check(item.author !== s.reviewer && ctx.userId !== s.reviewer, "independent");
  check(item.type === p.target.questionType, "type");
  check(p.points === null || item.points === p.points, "points");
  check(!(await missingAssets(tx, ctx, found.assets)).size, "media");
  const [review] = await tx
    .select()
    .from(questionReviewRequests)
    .where(
      and(
        eq(questionReviewRequests.tenantId, ctx.tenantId),
        eq(questionReviewRequests.revisionId, c.revisionId),
      ),
    );
  let reviewId = review?.id;
  if (review) {
    check(review.state !== "changes_requested", "newRevision");
    check(review.state !== "approved" || review.decidedBy !== item.author, "independent");
  } else {
    const result = await requestQuestionReviewInTransaction(
      tx,
      ctx,
      item.itemId,
      s.reviewer,
      "",
      item.revisionId,
    );
    check(result.ok);
    reviewId = result.requestId;
  }
  s.attempts.push({
    revisionId: item.revisionId,
    revision: item.revision,
    itemId: item.itemId,
    title: item.title,
    points: item.points,
    author: item.author,
    by: ctx.userId,
    at: new Date().toISOString(),
    rationale: c.rationale,
    reference: c.reference,
    reviewId,
  });
}
async function execute(tx: Tx, ctx: RequestContext, c: Command): Promise<Workspace> {
  const actor = ctx.userId;
  const write = !["list", "inspect", "form", "search"].includes(c.action);
  access(
    write
      ? await lockWorkspaceAndRequireAuthority(tx, ctx, { capability: "manage_content" })
      : await hasWorkspaceCapability(ctx, "manage_content", tx),
  );
  const members = await faculty(tx, ctx);
  const view: Workspace = { actor, members, inbox: [] };
  if (c.action === "list") {
    await inbox(tx, ctx, view);
    return view;
  }
  const [saved] =
    "id" in c
      ? await tx
          .select()
          .from(requests)
          .where(and(eq(requests.tenantId, ctx.tenantId), eq(requests.id, c.id)))
      : [];
  const examId = "exam" in c ? c.exam : saved?.assessmentId;
  check(examId, "denied", 404);
  const manager = !saved || saved.coordinatorId === actor;
  access(manager || saved?.participants.includes(actor));
  const exam = await getAssessment(ctx, examId, tx);
  check(exam, "denied", 404);
  check(!exam.adaptivePlan, "fixed");
  const form = exam.blueprint._tag === "Defined" ? await captureFixedForm(tx, ctx, exam) : null;
  const targets = form ? [...assessBlueprintCoverage(form.blueprint, form.slots).targets] : [];
  if (manager)
    view.form = {
      id: examId,
      title: exam.title,
      count: form?.slots.length ?? 0,
      targets,
      parts: exam.parts.map((p) => ({ id: p.id, title: p.title })),
      replace: [],
      reviewed: !!(await reviewRecord(tx, ctx, examId)),
    };
  if (c.action === "form") {
    check(form, "fixed");
    await inbox(tx, ctx, view);
    return view;
  }
  const id = saved?.id ?? crypto.randomUUID();
  let plan: Plan;
  if (c.action === "plan") {
    const target = targets.find((t) => t.id === c.target);
    check(target, "remap");
    plan = makePlan(c, target, members);
    if (c.stagePlacement) {
      const placement = c.stagePlacement;
      const group = (await bindings(tx, ctx.tenantId, examId)).find((g) =>
        g.placements.includes(placement),
      );
      check(
        group && form?.slots.some((s) => s.id === placement && s.blueprintTargetId === c.target),
        "remap",
      );
      const index = group.placements.indexOf(placement) + 1;
      plan.context = {
        placement,
        index,
        title: group.version.title,
        revision: group.revision,
        stimuli: displayMaterial(group.version, index),
      };
    }
  } else {
    check(saved);
    plan = saved.document;
  }
  const event: Event = { action: c.action, by: actor, at: new Date().toISOString() };
  if (c.action === "issue") {
    access(manager);
    check(!plan.issued && plan.slots.every((s) => valid(members, s)), "members");
    check(currentTarget(examId, targets, plan), "remap");
    plan.issued = true;
  }
  if (c.action === "remap") {
    access(manager);
    const next = targets.find((t) => t.id === c.target);
    check(next && !currentTarget(examId, targets, plan), "remap");
    event.target = plan.target;
    plan.target = next;
    for (const s of plan.slots) {
      const sub = s.attempts.at(-1);
      if (sub?.decision?.kind === "approve") {
        plan.events.push({
          ...event,
          slot: s.id,
          action: "priorFit",
          at: sub.decision.at,
          by: sub.decision.by,
          note: sub.decision.note,
          revisionId: sub.revisionId,
        });
        delete sub.decision;
        s.spare = false;
      }
    }
  }
  const target = currentTarget(examId, targets, plan);
  const replacements =
    form?.slots.filter(
      (p) => p.blueprintTargetId === target?.id && p.questionType === target?.questionType,
    ) ?? [];
  if (view.form)
    view.form.replace = replacements.map((p) => ({
      id: p.id,
      title: p.title,
      points: p.points,
      part: p.sectionId,
    }));
  if ("slot" in c) {
    const slot = plan.slots.find((s) => s.id === c.slot);
    check(slot && (!slot.withdrawn || c.action === "revise"));
    event.slot = slot.id;
    const writer = actor === slot.writer;
    if (c.action === "revise") {
      access(manager);
      check(valid(members, c.brief), "members");
      const { writer, reviewer, due, instructions } = slot;
      check(
        !slot.attempts.length ||
          (writer === c.brief.writer &&
            instructions === c.brief.instructions &&
            reviewer === c.brief.reviewer),
        "locked",
      );
      event.previous = { writer, reviewer, due, instructions };
      if (writer !== c.brief.writer) delete slot.draft;
      delete slot.withdrawn;
      Object.assign(slot, c.brief);
    } else {
      check(plan.issued);
      if (c.action === "withdraw") {
        access(writer || manager);
        check(!slot.attempts.length);
        slot.withdrawn = c.note;
        event.note = c.note;
      } else if (c.action === "reserve") {
        access(manager);
        check(slot.attempts.at(-1)?.decision?.kind === "approve");
        slot.spare = !slot.spare;
        event.action = slot.spare ? "reserve" : "restore";
      } else if (c.action === "decide") {
        access(actor === slot.reviewer);
        const sub = slot.attempts.at(-1);
        check(sub && sub.revisionId === c.revisionId && !sub.decision);
        check(sub.author !== actor && sub.by !== actor && slot.writer !== actor, "independent");
        const [r] = await tx
          .select()
          .from(questionReviewRequests)
          .where(
            and(
              eq(questionReviewRequests.id, sub.reviewId),
              eq(questionReviewRequests.tenantId, ctx.tenantId),
            ),
          );
        check(r);
        if (c.kind === "approve") {
          check(form && target, "remap");
          const row = (await evaluate(tx, ctx, plan, form, target)).rows.find(
            (s) => s.id === slot.id,
          );
          check(row && !row.reason, row?.reason);
          check(
            (r.state === "approved" && r.decidedBy !== sub.author) ||
              (r.state === "open" && r.reviewerUserId === actor),
            "bankPending",
          );
        }
        if (c.kind !== "decline" && r.state === "open" && r.reviewerUserId === actor) {
          const response = await decideQuestionReviewInTransaction(
            tx,
            ctx,
            sub.itemId,
            r.id,
            c.kind === "approve" ? "approved" : "changes_requested",
            c.note,
          );
          check(response.ok);
        }
        sub.decision = { kind: c.kind, by: actor, at: event.at, note: c.note };
        event.action = c.kind;
        event.revisionId = sub.revisionId;
      } else if (c.action === "search") {
        access(writer || manager);
        const item = slot.draft ? (await drafts(tx, ctx, [slot])).get(slot.draft) : null;
        check(plan.reuse || item, "originalOnly");
        view.candidates = (
          await candidates(tx, ctx, {
            query: c.query,
            page: c.page,
            item: !plan.reuse && item ? item : undefined,
          })
        ).map((x) => x.candidate);
      } else if (c.action === "start") {
        access(writer);
        check(target && !slot.draft && !slot.attempts.length);
        const draft = createDraftSessionId();
        check(
          (
            await createBankDraftInTransaction(tx, ctx, {
              id: draft,
              type: target.questionType,
              collectionId: null,
            })
          ).ok,
        );
        slot.draft = draft;
      } else if (c.action === "submit") {
        access(writer || manager);
        check(target, "remap");
        await submit(tx, ctx, c, plan, slot, view);
        event.revisionId = c.revisionId;
      }
    }
  }
  if (c.action === "place") {
    access(manager);
    check(target && form && view.form && exam.parts.some((p) => p.id === c.part));
    const { rows, bank } = await evaluate(tx, ctx, plan, form, target);
    const replace = replacements.find((p) => p.id === c.replace && p.sectionId === c.part);
    check(
      c.replace ? replace && c.slots.length === 1 : c.slots.length <= target.remaining,
      "capacity",
    );
    if (plan.context) {
      const pinned = plan.context;
      check(
        replace?.id === pinned.placement &&
          (await bindings(tx, ctx.tenantId, examId)).some(
            (g) =>
              g.revision === pinned.revision && g.placements[pinned.index - 1] === pinned.placement,
          ),
        "remap",
      );
    }
    const confirmations = exam.metadata.blueprintConfirmations;
    const updated: Record<string, unknown> =
      confirmations && typeof confirmations === "object" ? { ...confirmations } : {};
    const pending = c.slots.map((key) => {
      const row = rows.find((r) => r.id === key);
      check(row?.stage === "ready", row?.reason);
      const sub = row.attempts.at(-1);
      const source = bank.find((b) => b.candidate.revisionId === sub?.revisionId);
      check(sub && source);
      updated[sub.revisionId] = confirmationSignature(examId, target);
      const placementId = replace?.id ?? crypto.randomUUID();
      row.placements.push(placementId);
      plan.events.push({ ...event, slot: key, placement: placementId, revisionId: sub.revisionId });
      return {
        placementId,
        revisionId: sub.revisionId,
        itemId: sub.itemId,
        revision: sub.revision,
        draft: source.draft,
      };
    });
    if (c.alignments?.length) {
      access(await hasWorkspaceCapability(ctx, "manage_members", tx));
      const programs = await programsForExam(tx, ctx.tenantId, examId);
      for (const a of c.alignments) {
        const p = programs.find((x) => x.id === a.program);
        const placement = pending.find((x) => x.revisionId === a.revision);
        check(
          p &&
            placement &&
            !p.requirements[a.objective]?.external &&
            p.objectives.some((o) => !o.retired && o.id === a.objective) &&
            a.reason.trim(),
        );
        p.decisions.push({
          exam: examId,
          placement: placement.placementId,
          revision: a.revision,
          objective: a.objective,
          by: actor,
          at: event.at,
          kind: "confirm",
          reason: a.reason,
        });
      }
      for (const p of programs.filter((p) => c.alignments?.some((a) => a.program === p.id)))
        await tx
          .update(programMaps)
          .set({ document: p })
          .where(and(eq(programMaps.id, p.id), eq(programMaps.tenantId, ctx.tenantId)));
    }
    if (replace) {
      const item = pending[0];
      const approved = rows.find((r) => r.id === c.slots[0])!.attempts.at(-1)!;
      check(
        await replaceMembers(
          tx,
          ctx.tenantId,
          examId,
          new Map([[replace.id, { ...item, title: approved.title, points: approved.points }]]),
        ),
      );
      await tx
        .update(assessmentPlacements)
        .set({ questionId: item.itemId, pinnedRevision: item.revision, updatedAt: sql`now()` })
        .where(eq(assessmentPlacements.id, replace.id));
    } else check(await insertBankRevisions(tx, examId, c.part, pending, undefined, target.id));
    await tx
      .update(assessments)
      .set({
        metadata: { ...exam.metadata, blueprintConfirmations: updated },
        updatedAt: sql`now()`,
      })
      .where(and(eq(assessments.id, examId), eq(assessments.tenantId, ctx.tenantId)));
  }
  if (write) {
    if (c.action !== "place") plan.events.push(event);
    const data = { document: plan, participants: participants(plan) };
    if (saved)
      await tx
        .update(requests)
        .set(data)
        .where(and(eq(requests.id, id), eq(requests.tenantId, ctx.tenantId)));
    else
      await tx.insert(requests).values({
        ...data,
        id,
        tenantId: ctx.tenantId,
        coordinatorId: actor,
        assessmentId: examId,
      });
    if (c.action === "place") return execute(tx, ctx, { action: "inspect", id });
  }
  const own = plan.slots.filter((s) => manager || s.writer === actor || s.reviewer === actor);
  const sessions = await drafts(tx, ctx, own);
  // Determine duplicates across the whole request, then remove other faculty's work.
  const rows: import("../question_requests.ts").Row[] = form
    ? (await evaluate(tx, ctx, plan, form, target)).rows.filter(
        (r) => manager || r.writer === actor || r.reviewer === actor,
      )
    : own.map((s) => ({ ...s, stage: "blocked" as const, reason: "remap" }));
  if (
    view.form &&
    manager &&
    rows.some((r) => r.stage === "ready") &&
    (await hasWorkspaceCapability(ctx, "manage_members", tx))
  ) {
    for (const p of await programsForExam(tx, ctx.tenantId, examId)) {
      (view.form.programs ??= []).push(await readProgramForPlacement(tx, ctx, p, examId));
    }
  }
  view.detail = {
    ...plan,
    id,
    title: exam.title,
    coordinator: saved?.coordinatorId ?? actor,
    manager,
    current: target,
    events: manager ? plan.events : [],
    slots: rows.map(({ draft, duplicate, ...s }) => ({
      ...(manager && duplicate ? { duplicate } : {}),
      ...s,
      ...(draft && s.writer === actor
        ? { draft, published: sessions.get(draft) ?? undefined }
        : {}),
    })),
  };
  return view;
}
export async function questionRequest(ctx: RequestContext, c: Command): Promise<Outcome> {
  try {
    return { status: 200, view: await db.transaction((tx) => execute(tx, ctx, c)) };
  } catch (error) {
    if (error instanceof Invalid) return { status: error.status, reason: error.reason };
    throw error;
  }
}
