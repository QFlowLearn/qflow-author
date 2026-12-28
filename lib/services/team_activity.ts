import { parseQtiXml } from "@longsightgroup/qti3-core";
import { sql } from "drizzle-orm";
import { db } from "../db.ts";
import { sha256Hex } from "../sha256.ts";
import { teamEdition, teamRules, type TeamRules } from "./team_rules.ts";
import type { RequestContext } from "../tenants.ts";
import type { AssessmentRecord } from "./assessment_records.ts";
import { loadAssessmentItemExports } from "../export/assessment_loader.ts";
import { toAssessmentExportSelectionDocument } from "../export/assessment.ts";

export function currentTeam(tenant: string, id: string) {
  return teamEdition(db, tenant, id);
}
function reviewToken(signature: string | undefined, rules: TeamRules) {
  return sha256Hex(new TextEncoder().encode(JSON.stringify({ signature, rules })));
}
export async function teamActivity(
  user: RequestContext,
  exam: AssessmentRecord,
  input: FormData | null,
) {
  const id = exam.id;
  const saved = await teamEdition(db, user.tenantId, id);
  const form = input;

  const count = exam.parts.reduce(
    (n, p) => n + p.placements.filter((s) => "itemId" in s).length,
    0,
  );
  const loaded =
    count && !exam.adaptivePlan
      ? await loadAssessmentItemExports(db, user, toAssessmentExportSelectionDocument(exam), true)
      : null;
  let rules = saved?.rules ?? teamRules("4,2,1", "60", true, false);
  let error = "";
  if (form) {
    const action = form.get("action");
    try {
      rules = teamRules(
        String(form.get("credit")),
        String(form.get("individual")),
        form.has("feedback"),
        form.has("explain"),
      );
    } catch {
      error = "invalid";
    }
    if (
      (action === "remove" && saved) ||
      (action === "approve" &&
        !error &&
        loaded?.teamCompatible &&
        (await reviewToken(loaded.standardSignature, rules)) === form.get("signature"))
    ) {
      await db.execute(
        sql`insert into team_activity_editions(id,tenant_id,assessment_id,signature,rules,approved_by) values(${crypto.randomUUID()},${user.tenantId},${id},${loaded?.standardSignature ?? ""},${action === "remove" ? null : JSON.stringify(rules)}::jsonb,${user.userId})`,
      );
      return { changed: true } as const;
    }
  }
  const weight = rules.individual;
  const preview = form && !error && loaded?.teamCompatible;
  return {
    changed: false,
    saved,
    weight,
    preview: !!preview,
    rules,
    error,
    loaded,
    count,
    questions:
      preview && loaded
        ? loaded.document.parts.flatMap((p) =>
            p.placements.flatMap((slot) => {
              if (!("itemId" in slot)) return [];
              const result = parseQtiXml(loaded.itemsXml[slot.itemId]);
              if (!result.ok || !result.document) return [];
              const interaction = result.document.item.interactions[0];
              return [
                {
                  id: slot.id,
                  title: result.document.item.title,
                  prompt: interaction.prompt,
                  choices: interaction.choices.map((c) => c.text),
                },
              ];
            }),
          )
        : [],
    token: await reviewToken(loaded?.standardSignature, rules),
  } as const;
}
