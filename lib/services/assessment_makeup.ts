import { accessBook } from "./access_bindings.ts";
import { bindings, replaceMembers } from "./group_bindings.ts";
import { displayMaterial } from "../question_groups.ts";

import { eligibleForAutomaticSelection } from "./request_selection.ts";
import { restrictions } from "./post_exam_identity.ts";
import { held } from "../post_exam.ts";
import { and, eq, desc, inArray, notInArray, sql } from "drizzle-orm";
import { db, type QflowDatabaseTransaction } from "../db.ts";
import {
  assessmentMakeups,
  assessmentPlacements,
  assessments,
  questions,
  questionRevisions,
} from "../db/schema.ts";
import { parseValidPersistedDraft } from "../persisted_draft.ts";
import type { RequestContext } from "../tenants.ts";
import {
  assessBlueprintCoverage,
  requireDefinedAssessmentBlueprint,
} from "../assessment_blueprint.ts";
import {
  type MakeupCommand,
  type MakeupReference,
  type MakeupResponse,
  type Revision,
  type Slot,
  type ReviewDecision,
  overlap,
  sameQuestion,
  aligned,
} from "../assessment_makeup.ts";
import { getAssessment, copyAssessmentDraft, type AssessmentRecord } from "./assessment_records.ts";
import {
  activeBankRevisions,
  bankSearchTerm,
  revisionPoints,
  confirmationSignature,
} from "./blueprint_bank.ts";
import {
  assessmentSelectionRevisions,
  loadQuestionSelectionIdentities,
} from "./bank_question_identity.ts";
import { hasWorkspaceCapability, lockWorkspace } from "./workspace_authorization.ts";

function revision(
  row: { itemId: string; revision: number; body: unknown },
  revisionId: string,
  identities: ReadonlyMap<string, string | null>,
): Revision {
  const draft = parseValidPersistedDraft(row.body);
  return {
    itemId: row.itemId,
    revision: row.revision,
    revisionId,
    title: draft.title,
    questionType: draft.type,
    points: revisionPoints(draft),
    identity: identities.get(revisionId) ?? null,
  };
}

export async function captureFixedForm(
  tx: QflowDatabaseTransaction,
  ctx: RequestContext,
  exam: AssessmentRecord,
): Promise<MakeupReference> {
  const access = await accessBook(tx, ctx, exam.id);
  const rows = await assessmentSelectionRevisions(tx, ctx.tenantId, exam.id);
  if (!rows) throw Error("Missing assessment revision");
  const identities = await loadQuestionSelectionIdentities(
    tx,
    ctx.tenantId,
    rows.map((r) => r.revisionId),
  );
  const groups = await bindings(tx, ctx.tenantId, exam.id);
  const slots: Slot[] = [];
  for (const part of exam.parts) {
    for (const p of part.placements) {
      if ("content" in p) continue;
      const row = rows.find(
        (r) =>
          r.itemId === p.itemId &&
          (p.snapshotRev === null
            ? r.latestRevisionId === r.revisionId
            : r.revision === p.snapshotRev),
      );
      if (!row) throw Error("Missing placement revision");
      const group = groups.find((g) => g.placements.includes(p.id));
      const exhibits = group
        ? await Promise.all(
            displayMaterial(group.version, group.placements.indexOf(p.id) + 1).map(async (e) => {
              const bytes = await crypto.subtle.digest(
                "SHA-256",
                new TextEncoder().encode(e.src || e.text.trim()),
              );
              return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join(
                "",
              );
            }),
          )
        : undefined;
      const event = access?.events.findLast((e) => e.target === "Deliver" && e.slot === p.id);
      slots.push({
        ...(event ? { accessDecision: event.id + (event.signed ?? "") } : {}),
        ...(group ? { exhibits, groupId: group.groupId } : {}),
        ...revision(row, row.revisionId, identities),
        id: p.id,
        section: part.title,
        sectionId: part.id,
        blueprintTargetId: p.blueprintTargetId ?? undefined,
      });
    }
  }
  return {
    id: exam.id,
    title: exam.title,
    updatedAt: exam.updatedAt,
    blueprint: requireDefinedAssessmentBlueprint(exam.blueprint),
    slots,
  };
}

type Result =
  | { status: 403 | 404 | 409; value: { kind: "invalid"; id?: string } }
  | { status: 200; value: MakeupResponse };
function invalid(id?: string): Result {
  return { status: 409, value: { kind: "invalid", id } };
}
function success(value: MakeupResponse): Result {
  return { status: 200, value };
}

export function makeupExam(
  ctx: RequestContext,
  assessmentId: string,
  command: MakeupCommand,
): Promise<Result> {
  return db.transaction(async (tx): Promise<Result> => {
    const write = command.action !== "inspect" && command.action !== "search";
    if (
      (write && !(await lockWorkspace(tx, ctx.tenantId))) ||
      !(await hasWorkspaceCapability(ctx, "manage_content", tx))
    )
      return { status: 403, value: { kind: "invalid" } };
    const exam = await getAssessment(ctx, assessmentId, tx);
    if (!exam) return { status: 404, value: { kind: "invalid" } };
    if (exam.adaptivePlan || exam.blueprint._tag !== "Defined") return invalid();
    const [saved] = await tx
      .select()
      .from(assessmentMakeups)
      .where(eq(assessmentMakeups.assessmentId, assessmentId));
    const current = await captureFixedForm(tx, ctx, exam);
    if (command.action === "create") {
      if (saved || !command.title.trim() || !current.slots.length) return invalid();
      const coverage = assessBlueprintCoverage(current.blueprint, current.slots);
      if (coverage.unknownTarget || coverage.incompatibleQuestionType) return invalid();
      const pins = new Map(current.slots.map((s) => [s.id, s.revision]));
      const source = {
        ...exam,
        parts: exam.parts.map((p) => ({
          ...p,
          placements: p.placements.map((slot) => {
            if ("content" in slot) return slot;
            const snapshotRev = pins.get(slot.id);
            if (snapshotRev === undefined) throw Error("Missing makeup reference revision");
            return { ...slot, snapshotRev };
          }),
        })),
      };
      const id = await copyAssessmentDraft(tx, ctx, source, command.title, {});
      await tx.insert(assessmentMakeups).values({ assessmentId: id, reference: current });
      return success({ kind: "created", id });
    }
    if (!saved)
      return command.action === "inspect"
        ? success({ kind: "source", source: current })
        : invalid();
    const { reference, decisions } = saved;
    const view = { reference, current, decisions };
    if (command.action === "inspect") return success({ kind: "view", view });
    if (command.action === "review") {
      const slot = current.slots.find(
        (s) => s.id === command.id && s.revisionId === command.revisionId,
      );
      if (!slot || !command.reason.trim()) return invalid(command.id);
      const kind = overlap(reference.slots, slot);
      if (kind === "distinct") return invalid(slot.id);
      const decision: ReviewDecision = {
        ...(slot.accessDecision ? { accessDecision: slot.accessDecision } : {}),
        ...(slot.exhibits ? { exhibits: slot.exhibits } : {}),
        id: slot.id,
        revisionId: slot.revisionId,
        actor: ctx.userId,
        at: new Date().toISOString(),
        kind,
        reason: command.reason,
      };
      const next = [...decisions, decision];
      await tx
        .update(assessmentMakeups)
        .set({ decisions: next })
        .where(eq(assessmentMakeups.assessmentId, assessmentId));
      return success({ kind: "view", view: { ...view, decisions: next } });
    }
    const rules = await restrictions(tx, ctx.tenantId);
    const { bank, scope } = activeBankRevisions(tx, ctx.tenantId);
    const targets = assessBlueprintCoverage(current.blueprint, current.slots).targets;
    const prior = exam.metadata.blueprintConfirmations;
    const confirmations: Record<string, unknown> =
      prior && typeof prior === "object" && !Array.isArray(prior) ? { ...prior } : {};
    const blocked: Revision[] = [...reference.slots, ...current.slots];
    if (command.action === "search") {
      const target = targets.find((t) => t.id === command.targetId);
      if (!target) return invalid();
      const size = 100;
      const rows = await bank
        .where(
          and(
            scope,
            bankSearchTerm(command.query),
            eligibleForAutomaticSelection(ctx.tenantId, questions.id, questionRevisions.id),
            sql`${questionRevisions.body}->>'type' = ${target.questionType}`,
            notInArray(questions.id, [...new Set(blocked.map((s) => s.itemId))]),
          ),
        )
        .orderBy(desc(questions.updatedAt), questions.id, desc(questionRevisions.revision))
        .limit(size + 1)
        .offset(command.page * size);
      const page = rows.slice(0, size);
      const ids = await loadQuestionSelectionIdentities(
        tx,
        ctx.tenantId,
        page.map((r) => r.id),
      );
      const signature = confirmationSignature(assessmentId, target);
      const items = page
        .map((r) => ({
          ...revision(r, r.id, ids),
          ...(rules.some((t) => held(t, r.itemId, r.revision)) ? { held: true } : {}),
          verified: confirmations[r.id] === signature,
        }))
        .filter((c) => !blocked.some((row) => sameQuestion(row, c)))
        .sort((a, b) => Number(b.verified) - Number(a.verified));
      return success({ kind: "bank", items, more: rows.length > size });
    }
    const rows = await bank.where(
      and(
        scope,
        inArray(
          questionRevisions.id,
          command.changes.map((c) => c.revisionId),
        ),
      ),
    );
    const ids = await loadQuestionSelectionIdentities(
      tx,
      ctx.tenantId,
      rows.map((r) => r.id),
    );
    const replacements = new Map<string, Revision>();
    for (const change of command.changes) {
      const slot = current.slots.find(
        (s) => s.id === change.id && s.revisionId === change.original,
      );
      const target = slot && targets.find((t) => aligned(slot, t));
      const row = rows.find((r) => r.id === change.revisionId);
      if (!slot || !target || !row || !change.confirmed || replacements.has(slot.id))
        return invalid(change.id);
      const candidate = revision(row, row.id, ids);
      if (
        rules.some((t) => held(t, candidate.itemId, candidate.revision)) ||
        candidate.questionType !== target.questionType ||
        blocked.some((r) => sameQuestion(r, candidate))
      )
        return invalid(slot.id);
      replacements.set(slot.id, candidate);
      confirmations[row.id] = confirmationSignature(assessmentId, target);
      blocked.push(candidate);
    }
    if (!(await replaceMembers(tx, ctx.tenantId, exam.id, replacements))) return invalid();
    // Only validated slots participate. Keep the placement identity, order, target and fixed flag.
    const changes = Array.from(replacements, ([id, r]) => ({
      id,
      item: r.itemId,
      rev: r.revision,
    }));
    await tx.execute(sql`update ${assessmentPlacements} as p set question_id=c.item,pinned_revision=c.rev,updated_at=now()
    from jsonb_to_recordset(${JSON.stringify(changes)}::jsonb) as c(id uuid,item uuid,rev integer)
    where p.id=c.id`);
    await tx
      .update(assessments)
      .set({
        updatedAt: sql`now()`,
        metadata: { ...exam.metadata, blueprintConfirmations: confirmations },
      })
      .where(eq(assessments.id, assessmentId));
    return success({
      kind: "view",
      view: {
        ...view,
        current: {
          ...current,
          slots: current.slots.map((s) => ({ ...s, ...replacements.get(s.id) })),
        },
      },
    });
  });
}
