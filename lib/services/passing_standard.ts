import { activity, plans, overlap } from "../follow_up.ts";
import { availableChecks, safeCopy } from "./follow_up.ts";
import { db } from "../db.ts";
import { passingStandards } from "../db/schema.ts";
import type { RequestContext } from "../tenants.ts";
import { isCanonicalUuid } from "../uuid.ts";
import { hasWorkspaceCapability, lockWorkspace } from "./workspace_authorization.ts";
import { standardRecord } from "./standard_bindings.ts";
import { faculty, captureReview } from "./exam_review.ts";
import { getAssessment } from "./assessment_records.ts";
import { loadAssessmentItemExports } from "../export/assessment_loader.ts";
import { toAssessmentExportSelectionDocument } from "../export/assessment.ts";
import {
  type RecordBook,
  type Rule,
  type Round,
  type StandardView,
  maximum,
  eligible,
  binary,
  sameJudgment,
  statistics,
  scopes,
} from "../passing_standard.ts";

class Invalid extends Error {}
function check(value: unknown, reason = "invalid"): asserts value {
  if (!value) throw new Invalid(reason);
}
function text(value: unknown) {
  check(typeof value === "string" && value.trim() && value.length <= 4000, "reason");
  return value.trim();
}
function visible(round: Round, user: string, director: boolean, approver?: string) {
  const detailed = director || round.chair === user || user === approver;
  if (round.closed && detailed) return round;
  const ratings: Round["ratings"] = {};
  for (const [judge, rows] of Object.entries(round.ratings)) {
    if (judge === user) ratings[judge] = rows;
    else if (!round.closed && detailed)
      ratings[judge] = Object.fromEntries(
        Object.entries(rows).map(([id, r]) => [
          id,
          { ...r, note: "", value: null, submitted: r.value !== null },
        ]),
      );
  }
  if (round.closed)
    return {
      ...round,
      ratings,
      aggregate: statistics(round).rows.map((row) => ({
        ...row,
        values: row.values.sort((a, b) => a - b),
      })),
    };
  return { ...round, ratings };
}
export async function standardWorkspace(ctx: RequestContext, command: unknown) {
  try {
    const view = await db.transaction(async (tx) => {
      check(command && typeof command === "object");
      const c = command as Record<string, unknown>,
        id = c.exam,
        user = ctx.userId,
        at = new Date().toISOString();
      check(isCanonicalUuid(id));
      check(
        (c.action === "read" || (await lockWorkspace(tx, ctx.tenantId))) &&
          (await hasWorkspaceCapability(ctx, "manage_content", tx)),
        "denied",
      );
      const exam = await getAssessment(ctx, id, tx);
      check(
        exam &&
          !exam.adaptivePlan &&
          exam.parts.some((p) => p.placements.some((x) => "itemId" in x)),
        "fixed",
      );
      const names = await faculty(tx, ctx),
        director = await hasWorkspaceCapability(ctx, "manage_members", tx);
      check(names[user], "denied");
      const form = await captureReview(tx, ctx, exam);
      const { standardSignature: signature } = await loadAssessmentItemExports(
        tx,
        ctx,
        toAssessmentExportSelectionDocument(exam),
        true,
      );
      check(signature);
      const book: RecordBook = (await standardRecord(tx, ctx.tenantId, id)) ?? {
        history: [],
        rounds: [],
      };
      const checks = await availableChecks(tx, ctx, id);
      const round = book.rounds.at(-1),
        proposal = book.proposal;
      const owner = proposal?.author ?? round?.chair;
      const chair = director || !owner || owner === user;
      if (c.action !== "read") {
        check(c.signature === signature, "stale");
        if (c.action === "withdraw") {
          check(director || (owner === user && !book.history.length), "denied");
          (book.withdrawals ??= []).push({ at, by: user, reason: text(c.reason) });
          delete book.active;
          delete book.copy;
          delete book.proposal;
          book.rounds = [];
        } else {
          check(eligible(form), "fixed");
          switch (c.action) {
            case "privateNote": {
              check(
                director || user === (proposal?.author ?? book.history.at(-1)?.author),
                "denied",
              );
              book.privateNote = text(c.note);
              break;
            }
            case "round": {
              check(chair, "denied");
              check(form.slots.every(binary), "binary");
              const judges = c.judges,
                minimum = Number(c.minimum);
              check(
                Array.isArray(judges) &&
                  judges.every((j) => typeof j === "string" && Object.hasOwn(names, j)) &&
                  new Set(judges).size === judges.length &&
                  Number.isInteger(minimum) &&
                  minimum >= 1 &&
                  minimum <= judges.length,
                "judges",
              );
              const next: Round = {
                signature,
                chair: user,
                form,
                description: text(c.description),
                calibration: text(c.calibration),
                judges,
                minimum,
                ratings: {},
              };
              const prior = round ?? book.history.at(-1)?.rounds.at(-1);
              if (round && !round.closed)
                check(
                  round.signature !== signature || round.judges.some((j) => !names[j]),
                  "incomplete",
                );
              if ((prior && prior.signature !== signature) || (round && !round.closed)) {
                if (
                  prior &&
                  prior.description === next.description &&
                  prior.calibration === next.calibration
                )
                  for (const j of judges)
                    for (const s of form.slots) {
                      const old = prior.ratings[j]?.[s.id];
                      if (old && sameJudgment(prior.form, form, s))
                        (next.ratings[j] ??= {})[s.id] = {
                          ...old,
                          sourceRound: book.rounds.length,
                        };
                    }
              }
              book.rounds.push(next);
              delete book.proposal;
              delete book.active;
              break;
            }
            case "rate": {
              check(round && !round.closed && round.judges.includes(user), "denied");
              check(round.signature === signature, "stale");
              const slot = c.slot;
              check(typeof slot === "string" && form.slots.some((s) => s.id === slot));
              const conflict = c.conflict === true,
                value = conflict ? null : c.value;
              check(
                value === null ||
                  (typeof value === "number" &&
                    Number.isInteger(value) &&
                    value >= 0 &&
                    value <= 100),
              );
              const note = conflict || c.note ? text(c.note) : "";
              (round.ratings[user] ??= {})[slot] = { value, conflict, at, note };
              break;
            }
            case "close": {
              check(round && !round.closed && round.chair === user, "denied");
              check(round.signature === signature, "stale");
              check(
                round.judges.every((j) => names[j]) && statistics(round).total !== null,
                "incomplete",
              );
              round.discussion = text(c.reason);
              round.closed = at;
              break;
            }
            case "propose": {
              check(chair, "denied");
              check(
                typeof c.approver === "string" &&
                  Object.hasOwn(names, c.approver) &&
                  c.approver !== user,
                "separate",
              );
              const rules = c.rules,
                options = scopes(form);
              check(
                Array.isArray(rules) &&
                  rules.length <= 100 &&
                  rules[0]?.scope === "overall" &&
                  new Set(rules.map((r) => r?.scope)).size === rules.length,
                "rule",
              );
              const valid: Rule[] = rules.map((r) => {
                const target = options.find((o) => o.scope === r?.scope);
                check(
                  target &&
                    target.label.trim() &&
                    target.label.length <= 250 &&
                    ["percent", "points"].includes(r.unit) &&
                    typeof r.value === "string" &&
                    /^\d{1,9}(\.\d{1,6})?$/.test(r.value) &&
                    Number(r.value) > 0 &&
                    Number(r.value) <= (r.unit === "percent" ? 100 : maximum(form, target)),
                  "rule",
                );
                const followUp =
                  r.followUp === undefined ? undefined : activity(r.followUp, form, checks);
                check(followUp !== null, "followUp");
                return {
                  ...(followUp ? { followUp } : {}),
                  scope: r.scope,
                  unit: r.unit,
                  value: r.value,
                };
              });
              check(await safeCopy(tx, ctx, id, valid, checks), "followUp");
              check(!round || round.closed || round.signature !== signature, "incomplete");
              if (c.panel === true)
                check(
                  round?.closed &&
                    round.signature === signature &&
                    round.judges.every((j) => names[j]),
                  "incomplete",
                );
              book.proposal = {
                form,
                signature,
                author: user,
                approver: c.approver,
                reason: text(c.reason),
                rules: valid,
                at,
                panel: c.panel === true,
              };
              delete book.active;
              delete book.copy;
              break;
            }
            case "approve": {
              check(
                proposal &&
                  proposal.author !== user &&
                  proposal.approver === user &&
                  names[proposal.author],
                "separate",
              );
              check(proposal.signature === signature && proposal.at === c.proposedAt, "stale");
              check(
                plans(proposal.rules).every((p) => activity(p.activity, form, checks)),
                "followUp",
              );
              if (proposal.panel)
                check(round?.closed && round.judges.every((j) => names[j]), "incomplete");
              const edition = crypto.randomUUID();
              book.history.push({
                ...proposal,
                names: Object.fromEntries(
                  [
                    ...new Set([user, proposal.author, ...book.rounds.flatMap((r) => r.judges)]),
                  ].map((j) => [j, names[j] ?? j]),
                ),
                edition,
                approved: at,
                rounds: book.rounds,
              });
              book.active = edition;
              book.rounds = [];
              delete book.proposal;
              break;
            }
            default:
              throw new Invalid("invalid");
          }
        }
        await tx
          .insert(passingStandards)
          .values({ assessmentId: id, tenantId: ctx.tenantId, document: book })
          .onConflictDoUpdate({ target: passingStandards.assessmentId, set: { document: book } });
      }
      return {
        user,
        director,
        checks: checks.map(({ form: target, ...info }) => ({
          ...info,
          conflicts: overlap(form, target),
        })),
        faculty: names,
        form,
        signature,
        book: {
          ...book,
          privateNote:
            director || user === (book.proposal?.author ?? book.history.at(-1)?.author)
              ? book.privateNote
              : undefined,
          rounds: book.rounds.map((r) => visible(r, user, director, book.proposal?.approver)),
          history: book.history.map((e) => ({
            ...e,
            rounds: e.rounds.map((r) => visible(r, user, director, e.approver)),
          })),
        },
      } satisfies StandardView;
    });
    return { view, status: 200 } as const;
  } catch (e) {
    if (e instanceof Invalid)
      return { status: e.message === "denied" ? 403 : 409, reason: e.message } as const;
    throw e;
  }
}
