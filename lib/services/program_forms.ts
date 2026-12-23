import { and, desc, eq, inArray } from "drizzle-orm";
import type { DbReadConnection } from "../db.ts";
import {
  assessmentDeliveryPublishAttempts as attempts,
  postExamPublications,
  questionRevisions,
  assessmentExportReceipts,
} from "../db/schema.ts";
import { getAssessment } from "./assessment_records.ts";
import { examUses } from "./post_exam_identity.ts";
import { reviewRecord } from "./exam_review.ts";
import { parseDeliveryPublishAttemptRow } from "./delivery_publish_attempt_state.ts";
import { parseAssessmentExportReceiptEvidence } from "../export/assessment_export_receipt_evidence.ts";
import { parseValidPersistedDraft } from "../persisted_draft.ts";
import { extractCurriculumStandards } from "../standards.ts";
import { revisionPoints } from "./blueprint_bank.ts";
import { loadQuestionSelectionIdentities } from "./bank_question_identity.ts";
import {
  conflicts,
  materialize,
  standardKey,
  matchKind,
  key,
  itemPath,
  type Evidence,
  type Selection,
  type Program,
  type Form,
  type Course,
  type Mapping,
} from "../program_map.ts";
import type { RequestContext } from "../tenants.ts";
import { sameSource, type Source, type Use } from "../post_exam.ts";
import type { fetchReviewEvidence } from "../delivery_launch.ts";

export async function programForm(
  db: DbReadConnection,
  ctx: RequestContext,
  p: Program,
  c: Course,
  selection: Selection,
  source?: Source,
) {
  const exam = await getAssessment(ctx, c.exam, db);
  const f: Form = {
    ...c,
    title: exam?.title ?? c.exam,
    reference: "",
    unavailable: true,
    uses: [],
    targets: [],
  };
  if (!exam || exam.adaptivePlan) return f;
  let positions: Use[] = [];
  let map: Mapping | undefined;
  if (selection.mode === "draft") {
    const bp = exam.blueprint;
    if (bp._tag === "Defined")
      f.targets = bp.targets.map((t) => ({
        id: t.id,
        outcome: t.outcomeId,
        title: bp.outcomes.find((o) => o.id === t.outcomeId)?.title ?? t.id,
      }));
    positions = await examUses(db, ctx, exam);
    map = materialize(
      p,
      c.exam,
      positions.map((u) => ({ id: u.placement!, revisionId: u.revisionId })),
    );
    f.reference = exam.updatedAt;
  } else if (selection.mode === "signed") {
    const round = (await reviewRecord(db, ctx, c.exam))?.document.rounds.findLast(
      (r) => r.signature && r.form.programMaps?.some((m) => m.program === p.id),
    );
    if (!round) return f;
    f.title = round.form.title;
    f.reference = round.form.fingerprint;
    map = round.form.programMaps?.find((m) => m.program === p.id);
    positions = round.form.slots.map((s, n) => ({
      ...(s.resource ? { resource: s.resource, group: s.group } : {}),
      question: s.itemId,
      revision: s.revision,
      revisionId: s.revisionId,
      placement: s.id,
      position: n + 1,
      outcome: null,
      section: round.form.sections.find((a) => a.id === s.partId)?.title ?? "",
    }));
  } else {
    const rows = await db
      .select({
        attempt: attempts,
        publication: postExamPublications,
        receipt: assessmentExportReceipts.receipt,
      })
      .from(attempts)
      .innerJoin(postExamPublications, eq(attempts.exportReceiptId, postExamPublications.receiptId))
      .innerJoin(
        assessmentExportReceipts,
        and(
          eq(attempts.exportReceiptId, assessmentExportReceipts.id),
          eq(assessmentExportReceipts.tenantId, ctx.tenantId),
          eq(assessmentExportReceipts.assessmentId, c.exam),
        ),
      )
      .where(
        and(
          eq(attempts.tenantId, ctx.tenantId),
          eq(attempts.assessmentId, c.exam),
          eq(attempts.phase, "published"),
        ),
      )
      .orderBy(desc(attempts.publishedAt));
    for (const row of rows) {
      const a = parseDeliveryPublishAttemptRow(row.attempt);
      if (a.phase !== "published" || (source && a.response.publishId !== source.publish)) continue;
      const proof = parseAssessmentExportReceiptEvidence(JSON.parse(row.receipt));
      if (
        !proof.ok ||
        proof.value.receiptId !== row.publication.receiptId ||
        proof.value.target.id !== "qti3-conformant" ||
        (source &&
          (source.digest !== proof.value.package.sha256 ||
            source.version !== a.response.version.assessmentVersionId ||
            source.assessment !== exam.id))
      )
        return f;
      map = row.publication.programMaps?.find((m) => m.program === p.id);
      if (!map) return f;
      f.reference = row.publication.receiptId;
      positions = row.publication.uses;
      break;
    }
  }
  if (!map) return f;
  const line = map;
  const ids = positions.map((u) => u.revisionId);
  const revisions = ids.length
    ? await db
        .select({
          id: questionRevisions.id,
          body: questionRevisions.body,
          metadata: questionRevisions.metadata,
        })
        .from(questionRevisions)
        .where(
          and(eq(questionRevisions.tenantId, ctx.tenantId), inArray(questionRevisions.id, ids)),
        )
    : [];
  const identities = await loadQuestionSelectionIdentities(db, ctx.tenantId, ids);
  const ambiguous = conflicts(map);
  f.missing = [...ambiguous];
  for (const u of positions) {
    const r = revisions.find((x) => x.id === u.revisionId);
    const slot = line.slots.find((s) => s.placement === u.placement && s.revision === u.revisionId);
    if (!r || !slot) return f;
    const suggestions = new Set<string>(),
      matchKinds = new Set<string>(),
      legacy: string[] = [];
    if (selection.mode === "draft") {
      for (const s of extractCurriculumStandards(r.body, r.metadata)) {
        matchKinds.add(matchKind(p, s));
        const match = p.objectives.find((o) => !o.retired && key(p, o) === standardKey(s));
        if (match) suggestions.add(match.id);
        else
          legacy.push(
            [s.providerId, s.standardId || s.label, s.standardVersion, s.uri]
              .filter(Boolean)
              .join(" · "),
          );
      }
      const placement = exam.parts
        .flatMap((part) => part.placements)
        .find((pl) => pl.id === u.placement);
      const outcome =
        placement && "itemId" in placement
          ? f.targets.find((t) => t.id === placement.blueprintTargetId)?.outcome
          : null;
      for (const link of c.links) if (link.outcome === outcome) suggestions.add(link.objective);
      for (const d of p.decisions)
        if (
          d.exam === c.exam &&
          d.placement === slot.placement &&
          d.revision === r.id &&
          d.objective
        ) {
          if (d.kind === "propose") suggestions.add(d.objective);
          else suggestions.delete(d.objective);
        }
    }
    f.uses.push({
      placement: slot.placement,
      item: u.question,
      revision: u.revisionId,
      ...(u.resource ? { resource: u.resource, group: u.group } : {}),
      number: u.revision,
      position: u.position,
      points: revisionPoints(parseValidPersistedDraft(r.body)),
      section: u.section ?? "",
      outcome: u.outcome ?? "",
      identity: identities.get(r.id) ?? null,
      pilot: slot.pilot,
      tags: ambiguous.has(slot.revision) ? [] : slot.tags,
      suggested: [...suggestions],
      legacy,
      matchKinds: [...matchKinds],
      stale:
        selection.mode === "draft" &&
        p.decisions.some(
          (d) => d.exam === c.exam && d.placement === slot.placement && d.revision !== r.id,
        ) &&
        !p.decisions.some(
          (d) => d.exam === c.exam && d.placement === slot.placement && d.revision === r.id,
        ),
    });
  }
  f.unavailable = false;
  return f;
}
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function count(v: unknown) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw Error("Invalid evidence");
  return v;
}
function number(v: unknown) {
  if (typeof v !== "number" || !Number.isFinite(v)) throw Error("Invalid score");
  return v;
}
function readEvidence(v: unknown, minimum: number): Evidence {
  if (
    !record(v) ||
    typeof v.status !== "string" ||
    !["Scored", "Missing scores", "Excluded", "Suppressed", "No results"].includes(v.status) ||
    typeof v.at !== "string" ||
    !Array.isArray(v.items)
  )
    throw Error("Invalid evidence");
  const status = v.status,
    at = v.at;
  if (!record(v.counts) || status === "Suppressed") return { status, at, counts: null, items: [] };
  const read = (x: Record<string, unknown>) => {
    const learners = count(x.learners);
    if (learners > 0 && learners < minimum) throw Error("Suppressed");
    return {
      learners,
      possible: number(x.possible),
      earned: number(x.earned),
      missing: count(x.missing),
      excluded: count(x.excluded),
    };
  };
  return {
    status,
    at,
    counts: { ...read(v.counts), observations: count(v.counts.observations) },
    items: v.items.map((x: unknown) => {
      if (!record(x) || typeof x.href !== "string" || !Array.isArray(x.revisions))
        throw Error("Invalid item");
      return {
        href: x.href,
        ...read(x),
        revisions: x.revisions.map((r: unknown) => {
          if (
            !record(r) ||
            typeof r.action !== "string" ||
            typeof r.status !== "string" ||
            typeof r.date !== "string"
          )
            throw Error("Invalid correction");
          return { action: r.action, status: r.status, date: r.date };
        }),
      };
    }),
  };
}
/** The trusted issuer still has to prove the package and all occurrence mappings. */
export async function refreshEvidence(
  ctx: RequestContext,
  p: Program,
  f: Form,
  source: Source,
  s: Selection,
  read: typeof fetchReviewEvidence,
) {
  if (f.unavailable || !f.reference) return;
  const o = p.objectives.find((o) => o.id === s.objective);
  if (!o) return;
  const competency = key(p, o);
  const raw = await read(ctx, {
    assignment: source.assignment,
    publish: source.publish,
    program: { competency, from: s.from, to: s.to, policy: s.policy },
  });
  if (
    !record(raw) ||
    raw.schema !== "qflow.program-evidence.v1" ||
    !record(raw.source) ||
    !sameSource(source, raw.source as Source) ||
    raw.source.minimum !== source.minimum ||
    !Array.isArray(raw.items)
  )
    return;
  const files = new Map<string, string[]>();
  const managed = new Set(p.objectives.map((x) => key(p, x)));
  for (const item of raw.items) {
    if (
      !record(item) ||
      typeof item.href !== "string" ||
      files.has(item.href) ||
      !Array.isArray(item.keys) ||
      !item.keys.every((k) => typeof k === "string")
    )
      return;
    files.set(item.href, item.keys.filter((k) => managed.has(k)).sort());
  }
  if (files.size !== new Set(f.uses.map(itemPath)).size) return;
  for (const u of f.uses) {
    const expected = u.pilot ? [] : u.tags.map((t) => t.key).sort();
    if (JSON.stringify(files.get(itemPath(u))) !== JSON.stringify(expected)) return;
  }
  f.source = source.assignment;
  f.verified = true;
  if (raw.evidence) {
    const e = readEvidence(raw.evidence, source.minimum);
    if (e.items.some((x) => !files.get(x.href)?.includes(competency))) return;
    f.evidence = e;
  }
}
