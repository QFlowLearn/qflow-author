import { isCanonicalUuid } from "../uuid.ts";
import { sql } from "drizzle-orm";
import type { DbReadConnection } from "../db.ts";
export type TeamRules = {
  credit: number[];
  individual: number | null;
  feedback: boolean;
  explain: boolean;
};
export function teamRules(
  raw: string,
  weight: string,
  feedback: boolean,
  explain: boolean,
): TeamRules {
  const credit = raw.split(",").map(Number);
  if (
    !credit.length ||
    credit.length > 5 ||
    credit.some((p, i) => !Number.isInteger(p) || p < 1 || p > 100 || (i > 0 && p >= credit[i - 1]))
  )
    throw Error("credit");
  const individual = weight.trim() === "" ? null : Number(weight);
  if (individual !== null && (!Number.isInteger(individual) || individual < 1 || individual > 99))
    throw Error("weight");
  return { credit, individual, feedback, explain };
}
export async function teamEdition(db: DbReadConnection, tenant: string, id: string) {
  if (!isCanonicalUuid(id)) return null;
  const [row] = await db
    .select({
      id: sql<string>`id`,
      signature: sql<string>`signature`,
      rules: sql<TeamRules | null>`rules`,
    })
    .from(sql`team_activity_editions`)
    .where(sql`tenant_id=${tenant} and assessment_id=${id}`)
    .orderBy(sql`recorded_at desc`)
    .limit(1);
  return row?.rules ? { ...row, rules: row.rules } : null;
}
export function teamMarker(edition: string, rules: TeamRules, hrefs: string[]) {
  const data = JSON.stringify({ edition, ...rules, hrefs });
  return (
    "<!--qflow-teams:" +
    btoa(Array.from(new TextEncoder().encode(data), (b) => String.fromCharCode(b)).join("")) +
    "-->"
  );
}
