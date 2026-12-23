import { and, eq, inArray } from "drizzle-orm";
import { db, type DbReadConnection } from "../db.ts";
import { postExamReviews, questions, questionRevisions } from "../db/schema.ts";
import { fetchReviewEvidence } from "../delivery_launch.ts";
import {
  catalog,
  disposition,
  held,
  ingest,
  readSnapshot,
  sameSource,
  type Change,
  type Command,
  type Entry,
  type RecordBook,
  type Source,
  type Workspace,
  type BookView,
} from "../post_exam.ts";
import { parseQuestionProvenanceEntry } from "../question_provenance.ts";
import type { RequestContext } from "../tenants.ts";
import type { ObjectReader } from "../storage_contract.ts";
import { getAssessment } from "./assessment_records.ts";
import { faculty } from "./exam_review.ts";
import { blockedPlacements, matchUses, publishedUses } from "./post_exam_identity.ts";
import {
  hasWorkspaceCapability,
  lockWorkspaceAndRequireAuthority,
} from "./workspace_authorization.ts";

type Scope = { exam?: string; item?: string; revision?: number };
type Outcome = { status: 200; view: Workspace } | { status: 403 | 404 | 409 | 503 };

async function latest(database: DbReadConnection, tenant: string, ids: string[]) {
  if (!ids.length) return {};
  const rows = await database
    .select({
      id: questions.id,
      revision: questionRevisions.revision,
      title: questions.title,
      provenance: questionRevisions.provenance,
      revisionId: questionRevisions.id,
    })
    .from(questions)
    .innerJoin(
      questionRevisions,
      and(
        eq(questions.latestRevisionId, questionRevisions.id),
        eq(questionRevisions.tenantId, tenant),
      ),
    )
    .where(and(eq(questions.tenantId, tenant), inArray(questions.id, ids)));
  return Object.fromEntries(
    rows.map(({ id, revision, title, provenance, revisionId }) => [
      id,
      {
        revision,
        title,
        revisionId,
        author: parseQuestionProvenanceEntry(provenance).event.author.id,
      },
    ]),
  );
}

function authorizedBook(book: RecordBook, sources: Source[], item?: string): BookView | null {
  const source = sources.find((s) => sameSource(s, book.source));
  if (!source) return null;
  const history = book.history.map((e) => {
    const hide = e.minimum < source.minimum;
    const items = e.items.filter((r) => !item || r.uses.some((u) => u.question === item));
    return {
      ...e,
      attempts: hide ? null : e.attempts,
      items: hide ? items.map((r) => ({ ...r, statistics: null })) : items,
    };
  });
  if (item && !history.some((h) => h.items.length)) return null;
  return {
    ...book,
    source,
    history,
    latest: {},
    tasks: book.tasks.filter((t) => !item || t.question === item),
  };
}
function applyChange(view: Workspace, command: Change) {
  const { action, ids, note, owner, due, target } = command;
  const selected = view.books.flatMap((book) =>
    book.tasks.filter((t) => ids.includes(t.id)).map((task) => ({ task, book })),
  );
  if (selected.length !== ids.length) return false;
  const steward = view.steward;
  for (const { task, book } of selected) {
    const done = disposition(task);
    const assignee = task.entries.findLast((e) => e.action === "assign")?.owner;
    const entry: Entry = {
      action,
      by: view.actor,
      at: new Date().toISOString(),
      event: task.event,
      note,
    };
    if (action === "exception") {
      if (
        !steward ||
        !target ||
        !view.blocked.some(
          (b) =>
            b.id === task.id &&
            !b.retired &&
            b.target.assessment === target.assessment &&
            b.target.placement === target.placement &&
            b.target.revisionId === target.revisionId,
        )
      )
        return false;
      entry.target = target;
    } else if (action === "reinstate") {
      if (!steward || done?.action !== "retire") return false;
    } else {
      if (
        (done && !(action === "approve" && done.action === "approve")) ||
        task.decision === "retain"
      )
        return false;
      if (action === "assign") {
        if (!steward || !owner || !view.members[owner] || !due) return false;
        entry.owner = owner;
        entry.due = due;
      } else if (action === "teach") {
        if (task.decision !== "reteach" || (!steward && assignee !== view.actor)) return false;
      } else if (action === "approve") {
        const next = book.latest[task.question];
        if (
          task.decision !== "revise" ||
          !next ||
          next.revision <= task.revision ||
          next.author === view.actor ||
          next.revisionId !== command.revisionId ||
          done?.replacement?.revisionId === next.revisionId
        )
          return false;
        entry.replacement = { revision: next.revision, revisionId: next.revisionId };
      } else if (!steward || (action === "retire" && task.decision !== "retire")) return false;
    }
    task.entries.push(entry);
  }
  return true;
}

/** Remote authorization is checked before projecting any stored source data or accepting work. */
export async function postExam(
  ctx: RequestContext,
  scope: Scope,
  command: Command,
  storage: ObjectReader,
  read = fetchReviewEvidence,
): Promise<Outcome> {
  if (!(await hasWorkspaceCapability(ctx, "manage_content"))) return { status: 403 };
  let sources: Source[] = [],
    offline = false;
  try {
    sources = catalog(await read(ctx));
  } catch {
    offline = true;
  }
  if (offline && command.action !== "inspect") return { status: 503 };
  const selection =
    "assignment" in command
      ? sources.find((s) => s.assignment === command.assignment && s.publish === command.publish)
      : undefined;
  let review: Awaited<ReturnType<typeof readSnapshot>> | undefined;
  let mapping: Awaited<ReturnType<typeof publishedUses>> = null;
  if ("assignment" in command) {
    if (!selection || scope.item || (scope.exam && scope.exam !== selection.assessment))
      return { status: 403 };
    mapping = await publishedUses(ctx, selection, storage);
    if (!mapping) return { status: 409 };
    try {
      review = readSnapshot(await read(ctx, command), selection);
    } catch {
      return { status: 503 };
    }
    if (command.action === "import" && review?.id !== command.snapshot) return { status: 409 };
  }
  return db.transaction(async (tx): Promise<Outcome> => {
    const writing = command.action !== "inspect" && command.action !== "preview";
    if (
      !(writing
        ? await lockWorkspaceAndRequireAuthority(tx, ctx, { capability: "manage_content" })
        : await hasWorkspaceCapability(ctx, "manage_content", tx))
    )
      return { status: 403 };
    const exam = scope.exam ? await getAssessment(ctx, scope.exam, tx) : null;
    if (scope.exam && !exam) return { status: 404 };
    const all = (
      await tx.select().from(postExamReviews).where(eq(postExamReviews.tenantId, ctx.tenantId))
    ).map((r) => r.document);
    const books = all.flatMap((book) => {
      const b = authorizedBook(book, sources, scope.item);
      return b ? [b] : [];
    });
    const details = await latest(tx, ctx.tenantId, [
      ...new Set(books.flatMap((b) => b.tasks.map((t) => t.question))),
    ]);
    for (const b of books) b.latest = details;
    const tasks = all.flatMap((b) => b.tasks);
    const view: Workspace = {
      actor: ctx.userId,
      steward: await hasWorkspaceCapability(ctx, "manage_members", tx),
      members: await faculty(tx, ctx),
      sources: sources.filter((s) => !scope.item && (!scope.exam || scope.exam === s.assessment)),
      books,
      offline,
      restricted:
        !!scope.item &&
        all.some(
          (b) =>
            !sources.some((s) => sameSource(s, b.source)) &&
            b.history.some((h) =>
              h.items.some((row) => row.uses.some((u) => u.question === scope.item)),
            ),
        ),
      blocked: exam ? await blockedPlacements(tx, ctx, exam, tasks) : [],
    };
    if (scope.item) view.used = books.length > 0;
    const save = new Set<RecordBook>();
    if (selection && mapping && review !== undefined) {
      const prior = all.find(
        (b) =>
          b.source.assignment === selection.assignment && b.source.version === selection.version,
      );
      if (prior && !sameSource(prior.source, selection)) return { status: 409 };
      if (review) {
        const evidence = matchUses(review, mapping.uses, ctx.userId, selection.minimum);
        if (command.action === "preview") view.preview = evidence;
        if (command.action === "import") {
          const book: RecordBook = prior ?? {
            source: selection,
            receipt: mapping.receipt,
            checked: evidence.at,
            reopened: false,
            history: [],
            tasks: [],
          };
          if (!ingest(book, evidence)) return { status: 409 };
          save.add(book);
        }
      } else if (prior) {
        prior.reopened = true;
        prior.checked = new Date().toISOString();
        save.add(prior);
      }
    } else if ("ids" in command) {
      if (!applyChange(view, command)) return { status: 409 };
      for (const book of all) {
        const visible = books.find((b) => sameSource(book.source, b.source));
        if (!visible) continue;
        // Projected tasks reference the transaction-local records. Never persist filtered history.
        if (visible.tasks.some((t) => command.ids.includes(t.id))) save.add(book);
      }
    }
    for (const document of save) {
      const { assignment, version } = document.source;
      await tx
        .insert(postExamReviews)
        .values({ tenantId: ctx.tenantId, assignmentId: assignment, versionId: version, document })
        .onConflictDoUpdate({
          target: [
            postExamReviews.tenantId,
            postExamReviews.assignmentId,
            postExamReviews.versionId,
          ],
          set: { document },
        });
      const idx = all.findIndex((b) => sameSource(b.source, document.source));
      if (idx < 0) all.push(document);
    }
    if (save.size) {
      view.books = all.flatMap((b) => {
        const visible = authorizedBook(b, sources, scope.item);
        return visible ? [visible] : [];
      });
      const current = await latest(tx, ctx.tenantId, [
        ...new Set(view.books.flatMap((b) => b.tasks.map((t) => t.question))),
      ]);
      for (const b of view.books) b.latest = current;
      if (exam)
        view.blocked = await blockedPlacements(
          tx,
          ctx,
          exam,
          all.flatMap((b) => b.tasks),
        );
    }
    if (scope.item && scope.revision) {
      const { item, revision } = scope;
      view.itemHeld = all.some((b) => b.tasks.some((t) => held(t, item, revision)));
    }
    return { status: 200, view };
  });
}
