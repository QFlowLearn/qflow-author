import { isCanonicalUuid } from "../uuid.ts";
import { and, arrayContains, eq } from "drizzle-orm";
import { programMaps } from "../db/schema.ts";
import type { DbReadConnection } from "../db.ts";
import { conflicts, materialize, standard, standardKey, type Program } from "../program_map.ts";
import type { CurriculumStandardAlignment as Alignment } from "../standards.ts";

export async function programsForExam(db: DbReadConnection, tenant: string, id: string) {
  if (!isCanonicalUuid(id)) return [];
  const programs = await db
    .select({ plan: programMaps.document })
    .from(programMaps)
    .where(and(eq(programMaps.tenantId, tenant), arrayContains(programMaps.exams, [id])))
    .orderBy(programMaps.id);
  return programs.map((p) => p.plan);
}
/** Resolve the same form-specific decisions for review, preflight and publication. */
export function bindPrograms(
  programs: Program[],
  exam: string,
  placements: { id: string; revisionId: string }[],
) {
  const maps = programs.map((p) => materialize(p, exam, placements));
  const ambiguous = new Set(maps.flatMap((m) => [...conflicts(m)]));
  function standards(revision: string, existing: Alignment[]) {
    const included = existing.filter(
      (s) => !programs.some((p) => s.providerId === p.provider && s.standardVersion === p.version),
    );
    const unique = new Map(
      included.map((s) => [s.standardId ? standardKey(s) : JSON.stringify(s), s]),
    );
    if (!ambiguous.has(revision))
      for (const [index, map] of maps.entries()) {
        const slot = map.slots.find((s) => s.revision === revision);
        if (!slot || slot.pilot) continue;
        const plan = programs[index];
        for (const tag of slot.tags) {
          const objective = plan.objectives.find((o) => o.id === tag.id);
          if (objective) unique.set(tag.key, standard(plan, objective));
        }
      }
    return [...unique.values()];
  }
  return { maps, standards, ambiguous };
}
