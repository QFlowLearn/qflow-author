import { parseAssessmentBlueprintId, type BlueprintPlacement } from "./assessment_blueprint.ts";
import { isCanonicalUuid } from "./uuid.ts";
import type { BankSelectionResult } from "./assessment_bank_selection.ts";

export type BlueprintDestination = {
  partId: string;
  beforePlacementId?: string;
  replaceId?: string;
};
export type BlueprintBankCommand = { targetId: string } & (
  | { action: "search"; query: string; page: number }
  | {
      action: "place";
      itemId: string;
      revision: number;
      confirmed: true;
      destination: BlueprintDestination;
    }
);
export type BlueprintCandidate = Pick<BlueprintPlacement, "itemId" | "questionType" | "points"> & {
  revision: number;
  title: string;
  status: "held" | "verified" | "review" | "duplicate" | "incompatible";
};
export type BlueprintSearch = {
  placements: BlueprintPlacement[];
  candidates: BlueprintCandidate[];
  more: boolean;
};
export type BlueprintSaved = {
  selection: BankSelectionResult;
  targetId: string;
  destination: BlueprintDestination;
};

export function parseBlueprintBankCommand(input: unknown): BlueprintBankCommand | null {
  if (!input || typeof input !== "object" || !("targetId" in input) || !("action" in input))
    return null;
  const targetId = parseAssessmentBlueprintId(input.targetId);
  if (!targetId) return null;
  if (
    input.action === "search" &&
    "query" in input &&
    typeof input.query === "string" &&
    input.query.length <= 200 &&
    "page" in input &&
    typeof input.page === "number" &&
    Number.isInteger(input.page) &&
    input.page >= 0 &&
    input.page <= 100000
  )
    return { action: "search", targetId, query: input.query.trim(), page: input.page };
  if (
    input.action !== "place" ||
    !("confirmed" in input) ||
    input.confirmed !== true ||
    !("revision" in input) ||
    typeof input.revision !== "number" ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 1 ||
    !("itemId" in input) ||
    !isCanonicalUuid(input.itemId) ||
    !("destination" in input)
  )
    return null;
  const d = input.destination;
  if (!d || typeof d !== "object" || !("partId" in d) || !isCanonicalUuid(d.partId)) return null;
  const destination: BlueprintDestination = { partId: d.partId };
  if ("replaceId" in d) {
    if ("beforePlacementId" in d || !isCanonicalUuid(d.replaceId)) return null;
    destination.replaceId = d.replaceId;
  } else if ("beforePlacementId" in d) {
    if (!isCanonicalUuid(d.beforePlacementId)) return null;
    destination.beforePlacementId = d.beforePlacementId;
  }
  return {
    action: "place",
    targetId,
    itemId: input.itemId,
    revision: input.revision,
    confirmed: true,
    destination,
  };
}
