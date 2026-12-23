import { db as database } from "../db.ts";
import { and, eq, sql } from "drizzle-orm";
import { assessmentGroups as pins, questionGroups as groups } from "../db/schema.ts";
import type { DbReadConnection, QflowDatabaseTransaction } from "../db.ts";
import type { Bound } from "../question_groups.ts";
import { isCanonicalUuid } from "../uuid.ts";

export async function bindings(db: DbReadConnection, tenant: string, exam: string) {
  if (!isCanonicalUuid(exam)) return [];
  const rows = await db
    .select({ pin: pins, document: groups.document })
    .from(pins)
    .innerJoin(groups, eq(groups.id, pins.groupId))
    .where(and(eq(pins.assessmentId, exam), eq(groups.tenantId, tenant)));
  return rows.map(({ pin, document }): Bound => ({
    ...pin,
    version: document.versions[pin.revision - 1],
    ...(document.hold ? { hold: document.hold } : {}),
  }));
}
type Part = {
  placements?: readonly {
    id?: string;
    itemId?: string;
    snapshotRev?: number | null;
    fixed?: boolean;
  }[];
};
export function intact(groups: Bound[], parts: readonly Part[]) {
  return groups.every(
    (g) =>
      g.version.members.length === g.placements.length &&
      parts.some((part) => {
        const list = part.placements ?? [],
          i = list.findIndex((p) => p.id === g.placements[0]);
        return (
          i >= 0 &&
          g.placements.every((id, j) => {
            const p = list[i + j],
              m = g.version.members[j];
            return (
              p?.id === id &&
              p.itemId === m.itemId &&
              p.snapshotRev === m.revision &&
              !!p.fixed === !!list[i].fixed
            );
          })
        );
      }),
  );
}
export async function copyGroups(
  tx: QflowDatabaseTransaction,
  tenant: string,
  source: string,
  destination: string,
  from: readonly Part[],
  to: readonly Part[],
) {
  const groups = await bindings(tx, tenant, source);
  if (!groups.length) return;
  const original = from.flatMap((p) => p.placements ?? []),
    copy = to.flatMap((p) => p.placements ?? []);
  const copies = groups.map((g) => ({
    ...g,
    instance: crypto.randomUUID(),
    placements: g.placements.map((id) => copy[original.findIndex((p) => p.id === id)]?.id ?? ""),
  }));
  if (!intact(copies, to)) throw Error("Invalid question group copy");
  await tx.insert(pins).values(
    copies.map(({ instance, revision, groupId, placements }) => ({
      instance,
      revision,
      groupId,
      placements,
      assessmentId: destination,
    })),
  );
}

export async function replaceMembers(
  tx: QflowDatabaseTransaction,
  tenant: string,
  examId: string,
  replacements: ReadonlyMap<string, import("../question_groups.ts").Member>,
) {
  // Preserve the original bank revision when a makeup changes a group member.
  const matched = (await bindings(tx, tenant, examId)).filter((g) =>
    g.placements.some((id) => replacements.has(id)),
  );
  if (matched.some((g) => g.hold)) return false;
  for (const g of matched) {
    const [bank] = await tx.select().from(groups).where(eq(groups.id, g.groupId));

    const members = g.placements.map((id, i) => {
      const next = replacements.get(id);
      if (!next) return g.version.members[i];
      const { itemId, revision, revisionId, title, points } = next;
      return { itemId, revision, revisionId, title, points };
    });
    const number = bank.document.versions.push({ ...g.version, members });
    await tx.update(groups).set({ document: bank.document }).where(eq(groups.id, g.groupId));
    await tx.update(pins).set({ revision: number }).where(eq(pins.instance, g.instance));
  }
  return true;
}

export async function previewGroup(tenantId: string, itemId: string, revision: number) {
  const [related] = await database
    .select({ id: groups.id })
    .from(groups)
    .where(
      and(
        eq(groups.tenantId, tenantId),
        sql`${groups.document}->'versions' @> ${JSON.stringify([{ members: [{ itemId, revision }] }])}::jsonb`,
      ),
    )
    .limit(1);
  return related;
}
export function assessmentGroups(tenantId: string, id: string) {
  return bindings(database, tenantId, id);
}
