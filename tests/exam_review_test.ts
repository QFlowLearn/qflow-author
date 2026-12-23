import { expect, test } from "vitest";
import { UNSPECIFIED_ASSESSMENT_BLUEPRINT } from "../lib/assessment_blueprint.ts";
import {
  applyReview,
  carryForward,
  formChanges,
  parseReviewCommand,
  planProblems,
  reviewProgress,
  resolutionAt,
  type Assignments,
  type ReviewCommand,
  type ReviewForm,
  type ReviewHistory,
} from "../lib/exam_review.ts";

function fixture() {
  const author = crypto.randomUUID(),
    chen = crypto.randomUUID(),
    patel = crypto.randomUUID(),
    reed = crypto.randomUUID();
  const members = { [author]: "Director", [chen]: "Chen", [patel]: "Patel", [reed]: "Reed" };
  const time = "2026-01-05T00:00:00Z",
    partId = crypto.randomUUID();
  const form: ReviewForm = {
    id: crypto.randomUUID(),
    updatedAt: time,
    title: "Cases",
    canonical: "package",
    fingerprint: "first",
    blueprint: UNSPECIFIED_ASSESSMENT_BLUEPRINT,
    sections: [{ id: partId, title: "Systems", content: [], options: {} }],
    slots: Array.from({ length: 100 }, (_, n) => ({
      id: crypto.randomUUID(),
      partId,
      itemId: crypto.randomUUID(),
      revisionId: crypto.randomUUID(),
      revision: 4,
      author,
      title: "Case " + (n + 1),
      targetId: null,
      alignment: "resp",
      questionType: "single_select",
      points: 1,
      scoring: "default",
      fixed: false,
      material: "same",
      bank: "independent_review",
    })),
  };
  const ids = form.slots.map((s) => s.id);
  const plan: Assignments = {
    whole: reed,
    approver: author,
    due: "2027-04-01",
    content: Object.fromEntries(ids.map((id) => [id, [chen]])),
  };
  const history: ReviewHistory = { coordinator: author, rounds: [], threads: [], names: {} };
  function run(actor: string, cmd: Exclude<ReviewCommand, { action: "inspect" }>, copy = form) {
    return applyReview(history, copy, members, cmd, { actor, time });
  }
  function submit(copy = form, p = plan) {
    return run(
      author,
      { action: "submit", fingerprint: copy.fingerprint, plan: p, round: history.rounds.length },
      copy,
    );
  }
  return { author, chen, patel, reed, form, members, history, plan, ids, run, submit };
}

test("a two-reader assignment counts once, cannot be dropped and never overrides an uncovered question", () => {
  const { chen, patel, reed, form, members, history, plan, ids, run, submit } = fixture();
  plan.content[ids[0]].push(patel);
  plan.content[ids[99]] = [];
  expect(planProblems(form, plan, members)).toMatchObject({
    overlap: [ids[0]],
    gaps: [ids[99]],
    ok: false,
  });
  expect(submit()).toBe(false);
  plan.content[ids[99]] = [chen];
  expect(submit()).toBe(true);
  const progress = () => reviewProgress(history.rounds[0], history.threads);
  expect(run(chen, { action: "accept", round: 1, slots: ids })).toBe(true);
  expect(progress()).toMatchObject({ accepted: 99, pending: 1, changes: 0 });
  expect(
    run(patel, {
      action: "raise",
      round: 1,
      scope: ids[0],
      links: [],
      note: "Check key",
      required: true,
    }),
  ).toBe(true);
  expect(progress()).toMatchObject({ accepted: 99, changes: 1, pending: 0 });
  expect(submit(form, { ...plan, content: { ...plan.content, [ids[0]]: [chen] } })).toBe(false);
  expect(run(chen, { action: "resolve", id: history.threads[0].id, round: 1 })).toBe(false);
  expect(run(patel, { action: "resolve", id: history.threads[0].id, round: 1 })).toBe(true);
  expect(run(patel, { action: "accept", slots: [ids[0]], round: 1 })).toBe(true);
  expect(progress()).toMatchObject({ accepted: 100, ready: false });
  expect(
    run(reed, {
      action: "raise",
      round: 1,
      scope: "exam",
      links: [],
      note: "Editorial",
      required: false,
    }),
  ).toBe(true);
  expect(run(reed, { action: "accept", round: 1, slots: ["exam"] })).toBe(true);
  expect(progress().ready).toBe(true);
});

test("linked exam concerns keep original locations and prior resolution across replacement, movement and reassignment", () => {
  const { author, chen, reed, patel, form, history, plan, ids, run, submit } = fixture();
  expect(submit()).toBe(true);
  const links = [ids[87], ids[89]];
  expect(
    run(reed, { action: "raise", scope: "exam", links, required: true, note: "Clue", round: 1 }),
  ).toBe(true);
  const x = history.threads[0];
  expect(run(author, { action: "reply", id: x.id, note: "Reviewed", round: 1 })).toBe(true);
  expect(run(author, { action: "resolve", id: x.id, round: 1 })).toBe(false);
  expect(run(reed, { action: "resolve", id: x.id, round: 1 })).toBe(true);
  expect(run(chen, { action: "accept", slots: ids, round: 1 })).toBe(true);
  const copy = structuredClone(form);
  copy.fingerprint = "second";
  copy.slots[89].itemId = crypto.randomUUID();
  copy.slots.reverse();
  expect(submit(copy, { ...plan, whole: patel })).toBe(true);
  expect(history.rounds[0].form.slots[89].id).toBe(links[1]);
  expect(copy.slots[10].id).toBe(links[1]);
  expect(resolutionAt(x, 1)?.actor).toBe(reed);
  expect(resolutionAt(x, 2)).toBeUndefined();
  expect(x).toMatchObject({ links, owner: patel, actor: reed, responses: [{ actor: author }] });
  expect(reviewProgress(history.rounds[1], history.threads)).toMatchObject({
    accepted: 99,
    whole: "changes",
  });
  expect(run(reed, { action: "resolve", id: x.id, round: 2 }, copy)).toBe(false);
  expect(run(patel, { action: "accept", slots: ["exam"], round: 2 }, copy)).toBe(false);
  expect(run(patel, { action: "resolve", id: x.id, round: 2 }, copy)).toBe(true);
});

test("alignment, points, scoring and identity invalidate only their own decisions, even when titles match", () => {
  const { chen, form, history, plan, ids, run, submit } = fixture();
  expect(submit()).toBe(true);
  expect(run(chen, { action: "accept", slots: ids, round: 1 })).toBe(true);
  const copy = structuredClone(form);
  copy.slots[0].points = 0.25;
  copy.slots[1].scoring = "partial";
  copy.slots[2].alignment = "renal";
  copy.slots[3].revisionId = crypto.randomUUID();
  copy.slots[4].id = crypto.randomUUID();
  copy.slots[5].fixed = true;
  copy.slots[6].bank = "none";
  const changes = formChanges(form, copy);
  expect(changes.slots.map((s) => s.changes)).toEqual([
    ["points"],
    ["points"],
    ["alignment"],
    ["revision"],
    ["added"],
  ]);
  expect(changes.removed.map((s) => s.id)).toEqual([ids[4]]);
  expect(carryForward(history.rounds[0], copy, plan).map((a) => a.slot)).toEqual(ids.slice(5));
});

test("reject blank change reasons, duplicate identities, impossible due dates and empty approvals", () => {
  const { ids, plan } = fixture();
  const raise = {
    action: "raise",
    scope: "exam",
    round: 1,
    note: " key ",
    links: ids.slice(0, 2),
    required: true,
  };
  expect(parseReviewCommand(raise)).toEqual({ ...raise, note: "key" });
  for (const bad of [
    { ...raise, note: " " },
    { ...raise, links: [ids[0], ids[0]] },
    { ...raise, links: [12] },
    { action: "accept", slots: [], round: 1 },
    { action: "submit", round: 0, fingerprint: "copy", plan: { ...plan, due: "2027-02-29" } },
  ])
    expect(parseReviewCommand(bad)).toBeNull();
});
