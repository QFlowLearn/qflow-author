import { useMemo, useCallback } from "preact/hooks";
import type { AssessmentBlueprint } from "../../lib/assessment_blueprint.ts";
import type { ItemMeta, Part } from "./types.ts";
import type { BlueprintBankContext } from "./BankQuestionChooser.tsx";
import { itemMetaFromDraft } from "./assessment_questions.ts";
import { assessmentQuestionPlacements } from "../../lib/assessment_content.ts";
import { insertAssessmentPlacements } from "../../lib/assessment_insertion.ts";
import type { BankSelectionResult } from "../../lib/assessment_bank_selection.ts";
import { collectBlueprintAlignmentSuggestions } from "../../lib/question_review.ts";
import { newAuthoringItemLanguage } from "../../lib/types/item_language.ts";

/** Apply confirmed bank and blueprint edits to the same placement and review state. */
export function useBankUpdates({
  parts,
  setParts,
  setItemMeta,
  blueprint,
  setBlueprint,
  before,
}: {
  parts: Part[];
  setParts: (update: (current: Part[]) => Part[]) => void;
  setItemMeta: (update: (current: Record<string, ItemMeta>) => Record<string, ItemMeta>) => void;
  blueprint: AssessmentBlueprint;
  setBlueprint: (blueprint: AssessmentBlueprint) => void;
  before?: string;
}) {
  const existingBankItemIds = useMemo(
    () =>
      new Set(
        parts.flatMap((part) =>
          assessmentQuestionPlacements(part.placements).map((placement) => placement.itemId),
        ),
      ),
    [parts],
  );
  const bankQuestionsAdded = useCallback(
    (result: BankSelectionResult) => {
      setItemMeta((current) => {
        const next = { ...current };
        for (const item of result.items) {
          if (!next[item.placementId]) {
            next[item.placementId] = itemMetaFromDraft(
              item.placementId,
              item.itemId,
              item.revision,
              item.draft,
              { blueprint },
            );
          }
        }
        return next;
      });
      setParts((current) =>
        current.map((part) =>
          part.id === result.partId
            ? {
                ...part,
                placements: insertAssessmentPlacements(
                  part.placements,
                  [
                    ...result.items
                      .filter(
                        (item) =>
                          !part.placements.some((placement) => placement.id === item.placementId),
                      )
                      .map((item) => ({
                        id: item.placementId,
                        itemId: item.itemId,
                        snapshotRev: item.revision,
                      })),
                  ],
                  before,
                ),
              }
            : part,
        ),
      );
    },
    [blueprint, setParts, setItemMeta, before],
  );

  const onSaved: BlueprintBankContext["onSaved"] = ({ selection, targetId, destination }) => {
    const [item] = selection.items;
    const placement = {
      id: item.placementId,
      itemId: item.itemId,
      snapshotRev: item.revision,
      blueprintTargetId: targetId,
    };
    setItemMeta((current) => ({
      ...current,
      [placement.id]: itemMetaFromDraft(placement.id, item.itemId, item.revision, item.draft, {
        blueprint,
        blueprintTargetId: targetId,
      }),
    }));
    setParts((current) =>
      current.map((part) =>
        part.id !== selection.partId
          ? part
          : {
              ...part,
              placements: destination.replaceId
                ? part.placements.map((p) =>
                    p.id === destination.replaceId && "itemId" in p ? { ...p, ...placement } : p,
                  )
                : insertAssessmentPlacements(
                    part.placements,
                    [placement],
                    destination.beforePlacementId,
                  ),
            },
      ),
    );
  };
  const onBlueprintSaved = (savedBlueprint: AssessmentBlueprint) => {
    setBlueprint(savedBlueprint);
    setItemMeta((current) =>
      Object.fromEntries(
        Object.entries(current).map(([placementId, meta]) => [
          placementId,
          {
            ...meta,
            reviewSuggestions: [
              ...meta.reviewSuggestions.filter((suggestion) => suggestion.category !== "alignment"),
              ...collectBlueprintAlignmentSuggestions(
                {
                  type: meta.questionTypeId,
                  itemLanguage: newAuthoringItemLanguage(),
                },
                {
                  blueprint: savedBlueprint,
                  blueprintTargetId: meta.blueprintTargetId,
                },
              ),
            ],
          },
        ]),
      ),
    );
  };
  return { existingBankItemIds, bankQuestionsAdded, onSaved, onBlueprintSaved };
}
