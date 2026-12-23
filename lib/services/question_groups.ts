import { and, eq, inArray, sql, asc } from "drizzle-orm";
import { db, type QflowDatabaseTransaction } from "../db.ts";
import {
  assessmentGroups as pins,
  questionGroups as groups,
  assessments,
  assessmentPlacements as slots,
  questions,
  questionRevisions as revisions,
} from "../db/schema.ts";
import { hasWorkspaceCapability, lockWorkspace } from "./workspace_authorization.ts";
import type { RequestContext } from "../tenants.ts";
import { parseValidPersistedDraft } from "../persisted_draft.ts";
import { revisionPoints } from "./blueprint_bank.ts";
import { getAssessment } from "./assessment_records.ts";
import { examUses, restrictions } from "./post_exam_identity.ts";
import { held } from "../post_exam.ts";
import { getUpload, uploadIdFromUrl } from "../uploads.ts";
import { insertBankRevisions } from "./assessment_bank_selection.ts";
import {
  validatePlacementBlueprintTargets,
  AssessmentStructureError,
} from "./assessment_structure.ts";
import { isCanonicalUuid } from "../uuid.ts";
import {
  total,
  type BankGroup,
  type Version,
  type Exhibit,
  type GroupView,
} from "../question_groups.ts";
import { bindings, intact } from "./group_bindings.ts";

class Invalid extends Error {}
function check(ok: unknown, reason = "invalid"): asserts ok {
  if (!ok) throw new Invalid(reason);
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function field(v: unknown, length = 200, optional = false) {
  check(
    typeof v === "string" &&
      v.length <= length &&
      (optional || v.trim()) &&
      !/[\p{Cc}]/u.test(v.replace(/[\t\r\n]/g, "")),
  );
  return v;
}
async function available(tx: QflowDatabaseTransaction, ctx: RequestContext, ids?: string[]) {
  const rows = await tx
    .select({
      itemId: questions.id,
      revision: revisions.revision,
      revisionId: revisions.id,
      body: revisions.body,
    })
    .from(questions)
    .innerJoin(
      revisions,
      ids ? eq(revisions.questionId, questions.id) : eq(revisions.id, questions.latestRevisionId),
    )
    .where(
      and(
        eq(questions.tenantId, ctx.tenantId),
        eq(revisions.tenantId, ctx.tenantId),
        eq(questions.lifecycleState, "active"),
        ids ? inArray(revisions.id, ids) : undefined,
      ),
    )
    .orderBy(asc(questions.title));
  const rules = await restrictions(tx, ctx.tenantId);
  return rows.flatMap(({ body, ...m }) => {
    if (rules.some((t) => held(t, m.itemId, m.revision))) return [];
    const draft = parseValidPersistedDraft(body);
    return [{ ...m, title: draft.title, points: revisionPoints(draft) }];
  });
}
async function members(tx: QflowDatabaseTransaction, ctx: RequestContext, ids: unknown) {
  check(
    Array.isArray(ids) &&
      ids.length >= 2 &&
      ids.length <= 100 &&
      ids.every(isCanonicalUuid) &&
      new Set(ids).size === ids.length,
  );
  const bank = await available(tx, ctx, ids);
  return ids.map((id) => {
    const m = bank.find((x) => x.revisionId === id);
    check(m, "unavailable");
    return m;
  });
}
async function verifyImage(ctx: RequestContext, src: string) {
  const id = uploadIdFromUrl(src);
  check(isCanonicalUuid(id), "imageError");
  const file = await getUpload(ctx, id);
  check(
    file.status === "ok" && file.upload.url === src && file.upload.type.startsWith("image/"),
    "imageError",
  );
}
async function version(
  tx: QflowDatabaseTransaction,
  ctx: RequestContext,
  c: Record<string, unknown>,
  bank?: BankGroup,
): Promise<Version> {
  const list = await members(tx, ctx, c.members);
  check(c.mode === "shared" || c.mode === "staged");
  check(Array.isArray(c.exhibits) && c.exhibits.length > 0 && c.exhibits.length <= 30);
  const exhibits: Exhibit[] = [];
  for (const e of c.exhibits as unknown[]) {
    check(record(e));
    const { kind, visible } = e;
    check(kind === "text" || kind === "table" || kind === "code" || kind === "image");
    const text = field(e.text, 50000),
      label = field(e.label);
    if (kind === "table") {
      const lines = text.split("\n");
      check(
        lines.length > 1 &&
          lines.every(
            (l) => l.includes("\t") && l.split("\t").length === lines[0].split("\t").length,
          ),
        "tableError",
      );
    }
    const src = kind === "image" ? field(e.src, 2048) : "";
    if (src) await verifyImage(ctx, src);
    check(
      Array.isArray(visible) &&
        visible.every((n) => Number.isInteger(n) && n > 0 && n <= list.length) &&
        new Set(visible).size === visible.length,
    );
    check(c.mode === "staged" || !visible.length || visible.length === list.length, "visibility");
    const prior = bank?.versions.flatMap((v) => v.exhibits).findLast((x) => x.id === e.id);
    const id = prior?.id ?? crypto.randomUUID();
    check(!exhibits.some((x) => x.id === id));
    const same =
      prior &&
      prior.kind === kind &&
      prior.label === label &&
      prior.text === text &&
      prior.src === src;
    const revision = (prior?.revision ?? 0) + (same ? 0 : 1);
    exhibits.push({
      id,
      revision,
      source: field(e.source ?? "", 1000, true),
      kind,
      text,
      label,
      src,
      visible,
    });
  }
  check(
    exhibits.some((e) => e.visible.includes(1)),
    "visibility",
  );
  return {
    title: field(c.title),
    mode: c.mode,
    members: list,
    exhibits,
    note: field(c.note ?? "", 4000, true),
  };
}
async function execute(
  tx: QflowDatabaseTransaction,
  ctx: RequestContext,
  c: Record<string, unknown>,
): Promise<GroupView> {
  const tenant = ctx.tenantId,
    action = c.action;
  check(
    (await lockWorkspace(tx, tenant)) && (await hasWorkspaceCapability(ctx, "manage_content", tx)),
    "forbidden",
  );
  const all = (await tx.select().from(groups).where(eq(groups.tenantId, tenant))).map(
    (g) => g.document,
  );
  const group = all.find((g) => g.id === c.id);
  if (action === "save") {
    check(!c.id || group);
    const v = await version(tx, ctx, c, group);
    if (group) {
      check(!group.hold, "unavailable");
      group.versions.push(v);
      await tx.update(groups).set({ document: group }).where(eq(groups.id, group.id));
    } else {
      const document: BankGroup = { id: crypto.randomUUID(), versions: [v] };
      await tx.insert(groups).values({ id: document.id, document, tenantId: tenant });
      all.push(document);
    }
  } else if (action === "hold") {
    check(group);
    if (c.reason === "") {
      delete group.hold;
      delete group.owner;
    } else {
      group.hold = field(c.reason, 1000);
      group.owner = ctx.userId;
    }
    await tx.update(groups).set({ document: group }).where(eq(groups.id, group.id));
  } else if (action !== "list") {
    check(isCanonicalUuid(c.exam) && group);
    const exam = await getAssessment(ctx, c.exam, tx);
    check(exam && !exam.adaptivePlan);
    const existing = await bindings(tx, tenant, c.exam),
      old = existing.find((g) => g.instance === c.instance && g.groupId === group.id);
    if (action === "move") {
      check(old && intact(existing, exam.parts), "split");
      const part = exam.parts.find((p) => p.id === c.part);
      check(part && part.placements.some((p) => p.id === old.placements[0]), "split");
      const start = part.placements.findIndex((p) => p.id === old.placements[0]);
      const finish = c.before
        ? part.placements.findIndex((p) => p.id === c.before)
        : part.placements.length;
      check(
        finish >= 0 &&
          !existing.some((g) => g.placements.slice(1).includes(String(c.before))) &&
          !part.placements
            .slice(Math.min(start, finish), Math.max(start + old.placements.length, finish))
            .some((p) => p.fixed),
        "split",
      );
      const next = part.placements.map((p) => p.id).filter((id) => !old.placements.includes(id));
      next.splice(finish > start ? finish - old.placements.length : finish, 0, ...old.placements);
      await tx.execute(
        sql`update ${slots} as s set position=o.n from jsonb_array_elements_text(${JSON.stringify(next)}::jsonb) with ordinality as o(id,n) where s.id=o.id::uuid and s.assessment_part_id=${part.id}`,
      );
      await tx
        .update(assessments)
        .set({ updatedAt: sql`now()` })
        .where(eq(assessments.id, exam.id));
    } else if (action === "remove") {
      check(old);
      await tx.delete(pins).where(eq(pins.instance, old.instance));
      await tx.delete(slots).where(
        and(
          inArray(slots.id, old.placements),
          inArray(
            slots.assessmentPartId,
            exam.parts.map((p) => p.id),
          ),
        ),
      );
      await tx
        .update(assessments)
        .set({
          updatedAt: sql`now()`,
          targetCount: sql`greatest(0,${assessments.targetCount}-${old.placements.length})`,
        })
        .where(eq(assessments.id, exam.id));
    } else {
      check(!group.hold, "unavailable");
      check(typeof c.revision === "number" && Number.isInteger(c.revision));
      const v = group.versions[c.revision - 1];
      check(v);
      const list = await members(
        tx,
        ctx,
        v.members.map((m) => m.revisionId),
      );
      for (const e of v.exhibits) if (e.src && e.visible.length) await verifyImage(ctx, e.src);
      check(intact(existing, exam.parts), "split");
      const part = exam.parts.find((p) => p.id === c.part);
      check(part);
      const start = part.placements.findIndex((p) => p.id === c.before);
      const present = part.placements.slice(start, start + list.length);
      if (action === "attach") {
        const uses = await examUses(tx, ctx, exam);
        check(
          start >= 0 &&
            list.every((m, i) => {
              const p = present[i];
              return (
                p &&
                uses.some((u) => u.placement === p.id && u.revisionId === m.revisionId) &&
                !!p.fixed === !!present[0].fixed &&
                !existing.some((g) => g.placements.includes(p.id))
              );
            }),
          "split",
        );
      }
      const targets =
        action === "attach"
          ? present.map((p) => ("content" in p ? null : p.blueprintTargetId))
          : (c.targets ?? list.map(() => null));
      check(
        Array.isArray(targets) &&
          targets.length === list.length &&
          targets.every((t) => !t || typeof t === "string"),
      );
      const items = list.map((m, i) => ({
        ...m,
        placementId: action === "attach" ? present[i].id : crypto.randomUUID(),
        snapshotRev: m.revision,
        blueprintTargetId: targets[i] || null,
      }));
      await validatePlacementBlueprintTargets(tx, ctx, exam.blueprint, items);
      if (action === "attach") {
        await tx.insert(pins).values({
          assessmentId: exam.id,
          groupId: group.id,
          instance: crypto.randomUUID(),
          revision: c.revision,
          placements: items.map((m) => m.placementId),
        });
        await tx
          .update(assessments)
          .set({ updatedAt: sql`now()` })
          .where(eq(assessments.id, exam.id));
      } else if (action === "insert") {
        check(
          !c.before ||
            (isCanonicalUuid(c.before) &&
              part.placements.some((p) => p.id === c.before) &&
              !existing.some((g) => g.placements.slice(1).includes(String(c.before)))),
          "split",
        );
        check(
          await insertBankRevisions(
            tx,
            exam.id,
            part.id,
            items,
            typeof c.before === "string" ? c.before : undefined,
          ),
        );
        await tx.insert(pins).values({
          assessmentId: exam.id,
          groupId: group.id,
          instance: crypto.randomUUID(),
          revision: c.revision,
          placements: items.map((i) => i.placementId),
        });
      } else {
        check(
          action === "adopt" &&
            old &&
            old.placements.length === list.length &&
            part.placements.some((p) => p.id === old.placements[0]),
        );
        await tx.update(pins).set({ revision: c.revision }).where(eq(pins.instance, old.instance));
        await tx
          .update(assessments)
          .set({ updatedAt: sql`now()` })
          .where(eq(assessments.id, exam.id));
      }
      for (const [index, m] of items.entries()) {
        const placement = action === "adopt" ? old!.placements[index] : m.placementId;
        await tx
          .update(slots)
          .set({
            questionId: m.itemId,
            pinnedRevision: m.revision,
            blueprintTargetId: m.blueprintTargetId,
          })
          .where(eq(slots.id, placement));
      }
    }
  }
  const linked = await tx
    .select({ id: pins.groupId, exam: pins.assessmentId, revision: pins.revision })
    .from(pins)
    .innerJoin(assessments, eq(assessments.id, pins.assessmentId))
    .where(eq(assessments.tenantId, tenant));
  const view: GroupView = {
    linked,
    groups: all,
    bank: await available(tx, ctx),
    exams: await tx
      .select({ id: assessments.id, title: assessments.title })
      .from(assessments)
      .where(eq(assessments.tenantId, tenant))
      .orderBy(asc(assessments.title)),
  };
  if (c.exam) {
    check(isCanonicalUuid(c.exam));
    const exam = await getAssessment(ctx, c.exam, tx);
    check(exam && !exam.adaptivePlan, "fixed");
    const uses = await examUses(tx, ctx, exam),
      bp = exam.blueprint;
    const rows = uses.length
      ? await tx
          .select()
          .from(revisions)
          .where(
            and(
              eq(revisions.tenantId, tenant),
              inArray(
                revisions.id,
                uses.map((u) => u.revisionId),
              ),
            ),
          )
      : [];
    const drafts = new Map(rows.map((r) => [r.id, parseValidPersistedDraft(r.body)]));
    view.exam = {
      id: exam.id,
      count: uses.length,
      points: total(uses.map((u) => ({ points: revisionPoints(drafts.get(u.revisionId)!) }))),
      targets:
        bp._tag === "Defined"
          ? bp.targets.map((t) => ({
              id: t.id,
              count: t.count,
              title: bp.outcomes.find((o) => o.id === t.outcomeId)?.title ?? t.id,
            }))
          : [],
      parts: exam.parts.map((p) => ({
        id: p.id,
        title: p.title,
        placements: p.placements.map((m) => ({
          id: m.id,
          ...("content" in m
            ? m.content.kind === "image"
              ? {
                  material: {
                    kind: "image" as const,
                    src: m.content.src,
                    text: m.content.alt,
                    label: m.content.alt.slice(0, 200),
                    visible: [],
                  },
                }
              : m.content.kind === "text"
                ? {
                    material: {
                      kind: "text" as const,
                      text: m.content.text,
                      label: p.title,
                      src: "",
                      visible: [],
                    },
                  }
                : {}
            : (() => {
                const u = uses.find((u) => u.placement === m.id)!;
                const draft = drafts.get(u.revisionId)!;
                return {
                  revisionId: u.revisionId,
                  member: {
                    itemId: m.itemId,
                    revision: u.revision,
                    revisionId: u.revisionId,
                    title: draft.title,
                    points: revisionPoints(draft),
                  },
                };
              })()),
          title:
            "content" in m
              ? "—"
              : drafts.get(uses.find((u) => u.placement === m.id)!.revisionId)!.title,
          target: "content" in m ? "" : (m.blueprintTargetId ?? ""),
        })),
      })),
      instances: await tx.select().from(pins).where(eq(pins.assessmentId, exam.id)),
    };
  }
  return view;
}
export async function groupWorkspace(ctx: RequestContext, c: unknown) {
  try {
    check(record(c));
    return { status: 200, view: await db.transaction((tx) => execute(tx, ctx, c)) } as const;
  } catch (error) {
    if (error instanceof AssessmentStructureError)
      return { status: 409, reason: "targetError" } as const;
    if (error instanceof Invalid)
      return { status: error.message === "forbidden" ? 403 : 409, reason: error.message } as const;
    throw error;
  }
}
