import { teamEdition, teamMarker } from "../services/team_rules.ts";
import { inventory } from "../access_content.ts";
import { handoff } from "../follow_up.ts";
import { accessBook, currentReview, applyAccess } from "../services/access_bindings.ts";
import { faculty } from "../services/exam_review.ts";
import type { AccessTarget } from "../access_review.ts";
import { marker, standardRecord } from "../services/standard_bindings.ts";
import { sha256Hex } from "../sha256.ts";
import { canonicalJsonStringify, projectJsonPersistenceObject } from "../canonical_json.ts";
import { bindings as groupBindings, intact } from "../services/group_bindings.ts";
import { embed, groupResource } from "../question_groups.ts";
import { bindPrograms, programsForExam } from "../services/program_bindings.ts";
import { AssessmentExportError } from "./assessment_export_error.ts";
import { assessmentQuestionPlacements } from "../assessment_content.ts";
import { loadOrganizationTransfers } from "../services/question_organization_transfer.ts";
import type { OrganizationByItem } from "../organization_transfer.ts";
import { and, eq, inArray, or } from "drizzle-orm";
import {
  QflowQti3WriterExportError,
  exportQti3AssessmentItemXml,
} from "../types/qti3_authoring.ts";
import { parsePersistedDraft } from "../persisted_draft.ts";
import {
  inspectQtiBinaryChoice,
  parseQtiXml,
  scoreQtiItemServerSide,
} from "@longsightgroup/qti3-core";

import type { DbReadConnection } from "../db.ts";
import { questionRevisions, questions } from "../db/schema.ts";
import { normalizePlacementRevisionSelectors } from "../placement_question_views.ts";
import { toPackageIdentifier } from "../qti_identifiers.ts";
import { extractCurriculumStandards, type StandardsByItem } from "../standards.ts";
import type { RequestContext } from "../tenants.ts";
import type { AssessmentExportDocument, AssessmentExportSelectionDocument } from "./assessment.ts";
import { parseQuestionTags, type TagsByItem } from "../question_tags.ts";

/** Revision-resolved assessment document and item resources ready for package construction. */
export type AssessmentItemExportMapResult = {
  readonly access?: Awaited<ReturnType<typeof currentReview>>;
  readonly programMaps?: import("../program_map.ts").Mapping[];
  readonly teamCompatible?: boolean;
  readonly standardSignature?: string;
  readonly approvedStandard?: string;
  readonly groupWarnings?: string[];
  readonly programWarnings?: string[];
  readonly document: AssessmentExportDocument;
  readonly itemsXml: Record<string, string>;
  readonly standardsByItem: StandardsByItem;
  readonly tagsByItem: TagsByItem;
  readonly organizationByItem: OrganizationByItem;
  readonly omittedOrganizationItemIds: readonly string[];
};

type AssessmentItemRevisionRow = {
  readonly itemId: string;
  readonly latestRevisionId: string | null;
  readonly revisionId: string;
  readonly revision: number;
  readonly body: Record<string, unknown>;
  readonly metadata: Record<string, unknown> | null;
  readonly qtiXml: string;
};

const assessmentItemRevisionColumns = {
  itemId: questions.id,
  latestRevisionId: questions.latestRevisionId,
  revisionId: questionRevisions.id,
  revision: questionRevisions.revision,
  body: questionRevisions.body,
  metadata: questionRevisions.metadata,
  qtiXml: questionRevisions.qtiXml,
};

/** Loads the canonical QTI 3 item revisions and standards metadata used by every export target. */
export async function loadAssessmentItemExports(
  connection: DbReadConnection,
  auth: RequestContext,
  selectionDocument: AssessmentExportSelectionDocument,
  signing = false,
  target: AccessTarget = "Deliver",
  inspect = false,
): Promise<AssessmentItemExportMapResult> {
  const groups = await groupBindings(connection, auth.tenantId, selectionDocument.assessment.id);
  if (groups.length && (selectionDocument.adaptivePlan || !intact(groups, selectionDocument.parts)))
    throw new AssessmentExportError("Repair the question group in the saved form before export.");
  const references = selectionDocument.parts.flatMap((part) =>
    assessmentQuestionPlacements(part.placements).map((placement) => ({
      itemId: placement.itemId,
      revision: placement.snapshotRev,
    })),
  );
  const selection = normalizePlacementRevisionSelectors(references);
  const rows = await loadAssessmentItemRevisionRows(connection, auth.tenantId, selection);
  const mixedPoints =
    !selectionDocument.adaptivePlan &&
    rows.some((row) => typeof row.body.maximumScore === "number");
  const rowsByItemId = new Map<string, AssessmentItemRevisionRow[]>();
  for (const row of rows) {
    const itemRows = rowsByItemId.get(row.itemId) ?? [];
    itemRows.push(row);
    rowsByItemId.set(row.itemId, itemRows);
  }

  const programs = await programsForExam(
    connection,
    auth.tenantId,
    selectionDocument.assessment.id,
  );
  const placements = selectionDocument.parts.flatMap((part) =>
    assessmentQuestionPlacements(part.placements).flatMap((p) => {
      const r = findSelectedRevision(rowsByItemId, p.itemId, p.snapshotRev);
      return r ? [{ id: p.id, revisionId: r.revisionId }] : [];
    }),
  );
  const bindings = bindPrograms(programs, selectionDocument.assessment.id, placements);
  const programWarnings = new Set<string>();
  const { transfers, omittedRevisionIds } = await loadOrganizationTransfers(
    connection,
    auth.tenantId,
    rows.map((row) => ({ questionId: row.itemId, revisionId: row.revisionId })),
  );
  const omittedOrganizationItemIds = new Set<string>();
  const organizationByItem: Record<string, OrganizationByItem[string]> = {};
  const saved = await accessBook(connection, auth, selectionDocument.assessment.id);
  const resourceFor = placementResource(Boolean(saved || inspect));
  const itemsXml: Record<string, string> = {};
  const resourcesByRevision = new Map<string, string[]>();

  const standardsByItem: StandardsByItem = {};
  const tagsByItem: Record<string, readonly string[]> = {};
  const document: AssessmentExportDocument = {
    adaptivePlan: selectionDocument.adaptivePlan,
    assessment: selectionDocument.assessment,
    parts: selectionDocument.parts.map((part) => ({
      id: part.id,
      title: part.title,
      placements: part.placements.map((placement) => {
        if ("content" in placement) return { ...placement, content: { ...placement.content } };
        const row = findSelectedRevision(rowsByItemId, placement.itemId, placement.snapshotRev);
        if (!row) {
          throw new AssessmentExportError(`Missing revision for item ${placement.itemId}`);
        }
        if (
          selectionDocument.adaptivePlan &&
          (placement.snapshotRev === null || !inspectQtiBinaryChoice(row.qtiXml).ok)
        ) {
          throw new AssessmentExportError(
            "Adaptive questions must be pinned single-choice revisions with 0/1 scoring.",
          );
        }
        const group = groups.find((g) => g.placements.includes(placement.id));
        const index = group?.placements.indexOf(placement.id) ?? -1;
        const resourceId = group
          ? groupResource(group, index)
          : resourceFor(row.itemId, row.revision, placement.id);
        if (!group)
          resourcesByRevision.set(row.revisionId, [
            ...(resourcesByRevision.get(row.revisionId) ?? []),
            resourceId,
          ]);
        // An imported question can retain comments from its original exam.
        // Only the approval for this exact form can supply an executable standard.
        const source = row.qtiXml.replace(/<!--qflow-(?:standard|teams):[\s\S]*?-->/g, "");
        if (source !== row.qtiXml) programWarnings.add("qflow.export.unapproved_standard");
        const assembled = group
          ? embed(source, group, index, resourceId)
          : mixedPoints
            ? explicitBinaryMaximum(row, source)
            : source;
        const xml = resourceId.startsWith("placement-")
          ? assembled.replace(
              /(<qti-assessment-item\b[^>]*?\sidentifier=)["'][^"']*["']/,
              '$1"' + resourceId + '"',
            )
          : assembled;
        if (!group && assembled !== source)
          programWarnings.add("qflow.export.explicit_one_point_maximum." + resourceId);
        if (omittedRevisionIds.includes(row.revisionId)) omittedOrganizationItemIds.add(resourceId);
        const existingXml = itemsXml[resourceId];
        if (existingXml !== undefined && existingXml !== xml) {
          throw new AssessmentExportError(`Conflicting package resource ${resourceId}`);
        }
        itemsXml[resourceId] = xml;
        const organization = transfers.get(row.revisionId);
        if (organization) organizationByItem[resourceId] = organization;
        const original = extractCurriculumStandards(row.body, row.metadata);
        if (source.includes("qflow-figure-")) programWarnings.add("qflow.export.figure_tools");
        const standards = programs.length ? bindings.standards(row.revisionId, original) : original;
        if (bindings.ambiguous.has(row.revisionId))
          programWarnings.add("qflow.export.conflicting_program_mapping." + resourceId);
        else if (
          programs.length &&
          !bindings.maps.some((m) =>
            m.slots.some((s) => s.revision === row.revisionId && (s.tags.length || s.pilot)),
          )
        )
          programWarnings.add("qflow.export.unmapped_program_item." + resourceId);
        if (standards.length) standardsByItem[resourceId] = standards;
        const tags = parseQuestionTags(row.body.tags);
        if (tags.length) tagsByItem[resourceId] = tags;
        return { id: placement.id, itemId: resourceId, fixed: placement.fixed };
      }),
      options: part.options,
    })),
  };

  const book = await standardRecord(connection, auth.tenantId, document.assessment.id);
  const team = await teamEdition(connection, auth.tenantId, document.assessment.id);
  const standardSignature =
    book || signing || team
      ? await sha256Hex(
          new TextEncoder().encode(
            canonicalJsonStringify(
              projectJsonPersistenceObject({ document, itemsXml, placements, maps: bindings.maps }),
            ),
          ),
        )
      : undefined;
  const approved = book?.history.find(
    (e) => e.edition === book.active && e.signature === standardSignature,
  );
  const ordered = document.parts.flatMap((p) =>
    p.placements.flatMap((s) => ("itemId" in s ? [s.itemId] : [])),
  );
  const teamCompatible =
    !!(team || signing) &&
    !document.adaptivePlan &&
    ordered.length > 0 &&
    new Set(ordered).size === ordered.length &&
    rows.every(
      (r) => r.body.type === "single_select" && (r.body.maximumScore ?? 1) === 1 && teamChoice(r),
    ) &&
    document.parts.every((p) => !p.options?.shuffleQuestions && !p.options?.feedback?.length);
  const ready = team && team.signature === standardSignature && teamCompatible;
  if (approved || ready) {
    const resources = ordered;
    // Deliver needs declared maxima even when every question was written as
    // an implicit one-point choice. Preserve the signed source for comparison.
    if (!mixedPoints)
      for (const row of rows) {
        for (const id of resourcesByRevision.get(row.revisionId) ?? []) {
          const xml = itemsXml[id];
          if (!xml) continue;
          const weighted = explicitBinaryMaximum(row, xml);
          if (weighted !== xml) {
            itemsXml[id] = weighted;
            programWarnings.add("qflow.export.explicit_one_point_maximum." + id);
          }
        }
      }
    const key = resources[0];
    const policy =
      (ready
        ? teamMarker(
            team.id,
            team.rules,
            resources.map((id) => "items/" + id + ".xml"),
          )
        : "") +
      (approved
        ? marker(
            approved,
            resources.map((id) => "items/" + id + ".xml"),
          )
        : "");
    itemsXml[key] = itemsXml[key].replace(
      "</qti-assessment-item>",
      policy + "</qti-assessment-item>",
    );
    if (!itemsXml[key].includes(policy))
      throw new AssessmentExportError("Cannot bind the passing standard to this item.");
    if (approved) programWarnings.add("qflow.export.passing_standard_requires_deliver");
    if (approved?.rules.some((r) => r.followUp))
      programWarnings.add("qflow.export.follow_up_requires_deliver." + approved.edition);
  }
  if (team)
    programWarnings.add(
      ready ? "qflow.export.teams_requires_deliver." + team.id : "qflow.export.teams_review",
    );
  if (!approved && (book?.active || book?.proposal || book?.copy || book?.rounds.length))
    programWarnings.add("qflow.export.unapproved_standard");

  let access: AssessmentItemExportMapResult["access"];
  if (saved || inspect) {
    const slots = await inventory(
      document,
      itemsXml,
      new Map(placements.map((p) => [p.id, p.revisionId])),
      approved ? handoff(approved) : undefined,
    );
    access = await currentReview(
      slots,
      target,
      saved ?? { events: [] },
      await faculty(connection, auth),
    );
    if (!inspect) applyAccess(document, itemsXml, access.rows);
  }
  return {
    ...(access ? { access } : {}),
    ...(team || signing ? { teamCompatible } : {}),
    ...(standardSignature ? { standardSignature } : {}),
    ...(approved ? { approvedStandard: approved.edition } : {}),
    document,
    itemsXml,
    ...(groups.length
      ? {
          groupWarnings: [
            "qflow.export.shared_material_inline",
            ...(groups.some((g) => g.version.mode === "staged")
              ? ["qflow.export.stage_lock_requires_deliver"]
              : []),
          ],
        }
      : {}),
    ...(programs.length ? { programMaps: bindings.maps } : {}),
    ...(programs.length || programWarnings.size ? { programWarnings: [...programWarnings] } : {}),
    standardsByItem,
    tagsByItem,
    organizationByItem,
    omittedOrganizationItemIds: [...omittedOrganizationItemIds].sort(),
  };
}

async function loadAssessmentItemRevisionRows(
  connection: DbReadConnection,
  tenantId: string,
  selection: ReturnType<typeof normalizePlacementRevisionSelectors>,
): Promise<readonly AssessmentItemRevisionRow[]> {
  const [latestRows, pinnedRows] = await Promise.all([
    loadLatestAssessmentItemRevisionRows(connection, tenantId, selection.latestItemIds),
    loadPinnedAssessmentItemRevisionRows(connection, tenantId, selection.pinnedRevisions),
  ]);
  const rowsByRevisionId = new Map<string, AssessmentItemRevisionRow>();
  for (const row of [...latestRows, ...pinnedRows]) {
    rowsByRevisionId.set(row.revisionId, row);
  }
  return Array.from(rowsByRevisionId.values());
}

async function loadLatestAssessmentItemRevisionRows(
  connection: DbReadConnection,
  tenantId: string,
  itemIds: readonly string[],
): Promise<readonly AssessmentItemRevisionRow[]> {
  if (itemIds.length === 0) return [];
  return await connection
    .select(assessmentItemRevisionColumns)
    .from(questions)
    .innerJoin(
      questionRevisions,
      and(
        eq(questionRevisions.id, questions.latestRevisionId),
        eq(questionRevisions.questionId, questions.id),
        eq(questionRevisions.tenantId, tenantId),
      ),
    )
    .where(and(eq(questions.tenantId, tenantId), inArray(questions.id, itemIds)));
}

async function loadPinnedAssessmentItemRevisionRows(
  connection: DbReadConnection,
  tenantId: string,
  selectors: ReturnType<typeof normalizePlacementRevisionSelectors>["pinnedRevisions"],
): Promise<readonly AssessmentItemRevisionRow[]> {
  if (selectors.length === 0) return [];
  return await connection
    .select(assessmentItemRevisionColumns)
    .from(questions)
    .innerJoin(
      questionRevisions,
      and(eq(questionRevisions.questionId, questions.id), eq(questionRevisions.tenantId, tenantId)),
    )
    .where(
      and(
        eq(questions.tenantId, tenantId),
        or(
          ...selectors.map((selector) =>
            and(
              eq(questions.id, selector.itemId),
              eq(questionRevisions.revision, selector.revision),
            ),
          ),
        ),
      ),
    );
}

function findSelectedRevision(
  rowsByItemId: ReadonlyMap<string, readonly AssessmentItemRevisionRow[]>,
  itemId: string,
  revision: number | null,
): AssessmentItemRevisionRow | undefined {
  const rows = rowsByItemId.get(itemId) ?? [];
  return revision === null
    ? rows.find((row) => row.revisionId === row.latestRevisionId)
    : rows.find((row) => row.revision === revision);
}

export function assessmentItemResourceId(itemId: string, revision: number): string {
  return toPackageIdentifier(`item-${itemId}-r${revision}`, "item");
}

/** Deliver totals declared maxima. Only rewrite exact writer output with proven 0/1 scoring.
 * Preserve custom programs, media rewrites and noncanonical source XML byte for byte. */
// An explicit one-point Author question uses a match-correct branch instead of the QTI template.
function teamChoice(row: AssessmentItemRevisionRow) {
  const parsed = parseQtiXml(row.qtiXml);
  if (!parsed.ok || !parsed.document) return false;
  const { interactions, responseDeclarations, identifier } = parsed.document.item;
  const choice = interactions[0],
    key = responseDeclarations[0]?.correctResponse;
  if (
    interactions.length !== 1 ||
    choice?.type !== "choice" ||
    choice.responseIdentifier !== "RESPONSE" ||
    typeof key !== "string" ||
    !choice.choices.every((c) => c.text.trim())
  )
    return false;
  if (inspectQtiBinaryChoice(row.qtiXml).ok) return true;
  if (
    row.body.maximumScore !== 1 ||
    row.body.preserveSourceXml ||
    row.body.customResponseProcessingXml ||
    row.body.responseMode === "custom"
  )
    return false;
  const saved = parsePersistedDraft(row.body, "single_select");
  if (exportQti3AssessmentItemXml("single_select", saved, { identifier }) !== row.qtiXml)
    return false;
  return [null, ...choice.choices.map((c) => c.identifier)].every((value) => {
    const score = scoreQtiItemServerSide({
      itemXml: row.qtiXml,
      trustedResponses: { RESPONSE: value },
    });
    return score.ok && score.score === (value === key ? 1 : 0);
  });
}
function explicitBinaryMaximum(row: AssessmentItemRevisionRow, source: string) {
  try {
    return verifiedBinaryMaximum(row, source);
  } catch (error) {
    if (error instanceof QflowQti3WriterExportError) return source;
    throw error;
  }
}
function verifiedBinaryMaximum(row: AssessmentItemRevisionRow, source: string) {
  if (
    row.body.type !== "single_select" ||
    row.body.maximumScore !== undefined ||
    row.body.preserveSourceXml ||
    row.body.customResponseProcessingXml ||
    row.body.responseMode === "custom" ||
    !inspectQtiBinaryChoice(source).ok
  )
    return source;
  const parsed = parseQtiXml(source);
  if (!parsed.ok || !parsed.document) return source;
  const identifier = parsed.document.item.identifier;
  const saved = parsePersistedDraft(row.body, "single_select");
  // The importer may synthesize an empty body paragraph for prompt-only sources.
  const draft = [saved, { ...saved, bodyHtml: "" }].find(
    (candidate) =>
      exportQti3AssessmentItemXml("single_select", candidate, { identifier }) === source,
  );
  if (!draft) return source;
  const weighted = exportQti3AssessmentItemXml(
    "single_select",
    { ...draft, maximumScore: 1 },
    { identifier },
  );
  const choice = parsed.document.item.interactions[0];
  if (choice.type !== "choice" || !choice.responseIdentifier) return source;
  for (const value of [null, ...choice.choices.map((c) => c.identifier)]) {
    const trustedResponses = { [choice.responseIdentifier]: value };
    const before = scoreQtiItemServerSide({ itemXml: source, trustedResponses });
    const after = scoreQtiItemServerSide({ itemXml: weighted, trustedResponses });
    if (!before.ok || !after.ok || before.score !== after.score) return source;
  }
  return weighted;
}

// Preserve existing identities until a reviewed form needs distinct uses of one revision.
export function placementResource(reviewing: boolean) {
  const used = new Set<string>();
  return (question: string, revision: number, placement: string) => {
    const id = assessmentItemResourceId(question, revision);
    if (reviewing && used.has(id)) return "placement-" + placement;
    used.add(id);
    return id;
  };
}
