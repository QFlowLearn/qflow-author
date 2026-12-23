import { GroupStimuli } from "./assessment_builder/GroupStimuli.tsx";
import { useState, useEffect, useRef } from "preact/hooks";
import { I18nProvider, useI18n } from "../lib/i18n/context.tsx";
import Button from "../components/ui/Button.tsx";
import Input from "../components/ui/Input.tsx";
import Select from "../components/ui/Select.tsx";
import Textarea from "../components/ui/Textarea.tsx";
import { uiEvent } from "../lib/client/ui_event.ts";
import { uploadFile } from "../lib/client/upload_file.ts";
import {
  displayMaterial,
  total,
  exposure,
  type GroupView,
  type Version,
  type Exhibit,
  type BankGroup,
} from "../lib/question_groups.ts";
import BankQuestionPreview, {
  type BankPreviewContext,
} from "./assessment_builder/BankQuestionPreview.tsx";
type Props = BankPreviewContext & { query: string };
const empty: Version = { title: "", mode: "shared", members: [], exhibits: [], note: "" };
export default function QuestionGroups(props: Props) {
  return (
    <I18nProvider payload={props.payload}>
      <Panel {...props} />
    </I18nProvider>
  );
}
function Panel(props: Props) {
  const i = useI18n(),
    t = (k: string) => i.t("items.group." + k);
  const [data, set] = useState<GroupView>(),
    [busy, wait] = useState(false),
    [status, tell] = useState(""),
    [search, filter] = useState(""),
    [id, select] = useState(""),
    [revision, choose] = useState(0),
    [draft, edit] = useState(empty),
    [stage, preview] = useState(1),
    [part, place] = useState(""),
    [before, anchor] = useState(""),
    [targets, assign] = useState<string[]>([]),
    [reason, hold] = useState("");
  const group = data?.groups.find((g) => g.id === id),
    exam = data?.exam,
    section = exam?.parts.find((p) => p.id === part) ?? exam?.parts[0];
  const current = draft.members[stage - 1],
    points = total(draft.members);
  const [changed, dirty] = useState(true),
    [keys, reveal] = useState(false);
  function open(g?: BankGroup, n = g?.versions.length ?? 0) {
    dirty(!g);
    reveal(false);
    select(g?.id ?? "");
    choose(n);
    edit(g?.versions[n - 1] ?? empty);
    preview(1);
    assign([]);
    hold(g?.hold ?? "");
    tell("");
  }
  const run = uiEvent(async (action: string, more: Record<string, unknown> = {}) => {
    wait(true);
    tell("");
    try {
      const response = await fetch("/api/items/groups", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action,
          id,
          revision,
          exam: exam?.id,
          part: section?.id,
          before: before || undefined,
          ...more,
        }),
      });
      if (!response.ok) {
        tell(((await response.json()) as { reason?: string }).reason ?? "invalid");
        return;
      }
      const v: GroupView = await response.json();
      set(v);
      if (action === "save") open(id ? v.groups.find((g) => g.id === id) : v.groups.at(-1));
      if (action === "list") {
        const linked = new URLSearchParams(props.query).get("id");
        if (!id && linked) {
          const query = new URLSearchParams(props.query),
            target = v.groups.find((g) => g.id === linked);
          const revision = Number(query.get("revision")),
            stage = Number(query.get("stage"));
          if (target?.versions[revision - 1]) {
            open(target, revision);
            if (target.versions[revision - 1].members[stage - 1]) preview(stage);
          } else open(target);
        }
        place("");
        anchor("");
        assign([]);
      }
      if (action !== "list") tell("saved");
    } catch {
      tell("invalid");
    } finally {
      wait(false);
    }
  });
  const start = useRef(() =>
    run("list", { exam: new URLSearchParams(props.query).get("exam") ?? "" }),
  );
  useEffect(() => start.current(), []);
  const patch = (v: Partial<Version>) => {
    dirty(true);
    edit({ ...draft, ...v });
    tell("");
  };
  const exhibit = (index: number, fields: Partial<Exhibit>) =>
    patch({ exhibits: draft.exhibits.map((e, n) => (n === index ? { ...e, ...fields } : e)) });
  const startAt = section?.placements.findIndex((p) => p.id === before) ?? -1;
  const attach =
    startAt >= 0 &&
    draft.members.every((m, j) => section?.placements[startAt + j]?.revisionId === m.revisionId);
  const numbers = draft.members.map((_, j) => j + 1);
  const resize = (members: Version["members"], removed?: number) => {
    patch({
      members,
      exhibits: draft.exhibits.map((e) => ({
        ...e,
        visible:
          e.visible.length === numbers.length
            ? members.map((_, j) => j + 1)
            : removed
              ? e.visible.filter((n) => n !== removed).map((n) => (n > removed ? n - 1 : n))
              : e.visible,
      })),
    });
    preview(1);
    assign([]);
  };
  const options = data?.bank
    .filter(
      (m) =>
        !draft.members.some((a) => a.itemId === m.itemId) &&
        m.title.toLowerCase().includes(search.toLowerCase()),
    )
    .slice(0, 20);
  return (
    <main class="mx-auto max-w-7xl space-y-6 p-4 md:p-8">
      <header class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-3xl font-semibold">{t("title")}</h1>
        <Button href={exam ? "/assessments/" + exam.id : "/items"}>
          {t(exam ? "back" : "bank")}
        </Button>
      </header>
      <div role="status" aria-live="polite" class="sticky top-0 z-10 bg-base-100 font-semibold">
        {status && t(status)}
      </div>
      <fieldset disabled={busy} class="min-w-0 space-y-6">
        <div class="flex flex-wrap items-end gap-3">
          <label class="grow">
            {t("library")}
            <Select
              value={id}
              onChange={(e) => open(data?.groups.find((g) => g.id === e.currentTarget.value))}
            >
              <option value="">{t("new")}</option>
              {data?.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.versions.at(-1)?.title}
                </option>
              ))}
            </Select>
          </label>
          {group && (
            <label>
              {t("revision")}
              <Select value={revision} onChange={(e) => open(group, +e.currentTarget.value)}>
                {group.versions.map((_, j) => (
                  <option key={j} value={j + 1}>
                    {j + 1}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <Button onClick={() => open()}>{t("new")}</Button>
        </div>
        <div class="grid min-w-0 gap-8 lg:grid-cols-2">
          <section class="min-w-0 space-y-4">
            <label class="block">
              {t("name")}
              <Input value={draft.title} onInput={(e) => patch({ title: e.currentTarget.value })} />
            </label>
            <label class="block">
              {t("mode")}
              <Select
                value={draft.mode}
                onChange={(e) => patch({ mode: e.currentTarget.value as Version["mode"] })}
              >
                <option value="shared">{t("shared")}</option>
                <option value="staged">{t("staged")}</option>
              </Select>
            </label>
            {exam && !group && (
              <details>
                <summary>{t("attach")}</summary>
                {exam.parts.map((p) => (
                  <fieldset key={p.id} class="max-h-52 overflow-auto">
                    <legend>{p.title}</legend>
                    {p.placements.map((m, n) => {
                      const member = m.member,
                        material = m.material;
                      if (member)
                        return (
                          <Button
                            key={m.id}
                            variant="text"
                            disabled={draft.members.some((x) => x.revisionId === member.revisionId)}
                            onClick={() => {
                              if (!draft.members.length) {
                                place(p.id);
                                anchor(m.id);
                              }
                              resize([...draft.members, member]);
                            }}
                          >
                            {n + 1}. {member.title}
                          </Button>
                        );
                      if (material)
                        return (
                          <Button
                            key={m.id}
                            variant="text"
                            onClick={() =>
                              patch({
                                exhibits: [...draft.exhibits, { ...material, visible: numbers }],
                              })
                            }
                          >
                            {n + 1}. {material.label} · {material.text.slice(0, 60)}
                          </Button>
                        );
                      return null;
                    })}
                  </fieldset>
                ))}
              </details>
            )}
            <h2 class="text-lg font-semibold">
              {t("questions")} · {draft.members.length} · {points ?? "—"} {t("points")}
            </h2>
            <ol>
              {draft.members.map((m, j) => (
                <li key={m.revisionId} class="flex flex-wrap items-center gap-2 border-b py-2">
                  <button
                    type="button"
                    class="flex-1 text-start underline"
                    onClick={() => preview(j + 1)}
                  >
                    {j + 1}. {m.title} · {t("revision")} {m.revision}
                  </button>
                  <Button
                    size="sm"
                    disabled={!j}
                    onClick={() => {
                      const a = [...draft.members];
                      a.splice(j - 1, 0, ...a.splice(j, 1));
                      patch({ members: a });
                      preview(j);
                    }}
                  >
                    {t("up")}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() =>
                      resize(
                        draft.members.filter((x) => x !== m),
                        j + 1,
                      )
                    }
                  >
                    {t("remove")}
                  </Button>
                </li>
              ))}
            </ol>
            <details open={!id}>
              <summary class="cursor-pointer font-medium">{t("bank")}</summary>
              <label>
                {t("search")}
                <Input value={search} onInput={(e) => filter(e.currentTarget.value)} />
              </label>
              <ul class="max-h-52 overflow-auto">
                {options?.map((m) => (
                  <li
                    key={m.revisionId}
                    class="flex items-center justify-between gap-2 border-b py-2"
                  >
                    {m.title} · {m.points ?? "—"}
                    <Button size="sm" onClick={() => resize([...draft.members, m])}>
                      {t("add")}
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
            {group &&
              data?.linked
                .filter((link) => link.id === id)
                .map((link, j) => (
                  <a class="block underline" key={j} href={"/items/groups?exam=" + link.exam}>
                    {data.exams.find((e) => e.id === link.exam)?.title} · r{link.revision}
                  </a>
                ))}
            <h2 class="text-lg font-semibold">{t("material")}</h2>
            {draft.exhibits.map((e, j) => (
              <fieldset key={j} class="min-w-0 space-y-3 border-s-2 border-primary ps-4">
                <legend>
                  {j + 1}. {t(e.kind)} {e.revision && " · r" + e.revision}
                </legend>
                <label class="block">
                  {t("label")}
                  <Input
                    value={e.label}
                    onInput={(ev) => exhibit(j, { label: ev.currentTarget.value })}
                  />
                </label>
                <label class="block">
                  {t("source")}
                  <Input
                    value={e.source ?? ""}
                    onInput={(ev) => exhibit(j, { source: ev.currentTarget.value })}
                  />
                </label>
                {e.kind === "image" && (
                  <input
                    type="file"
                    accept="image/*"
                    aria-label={t("image")}
                    onChange={uiEvent(async (ev: Event) => {
                      const file = (ev.currentTarget as HTMLInputElement).files?.[0];
                      if (!file) return;
                      wait(true);
                      try {
                        exhibit(j, { src: (await uploadFile(file)).url });
                      } catch {
                        tell("imageError");
                      } finally {
                        wait(false);
                      }
                    })}
                  />
                )}
                <label class="block">
                  {t(e.kind === "image" ? "alt" : e.kind === "table" ? "rows" : "body")}
                  <Textarea
                    class="w-full"
                    rows={4}
                    value={e.text}
                    onInput={(ev) => exhibit(j, { text: ev.currentTarget.value })}
                  />
                </label>
                <fieldset class="flex flex-wrap items-center gap-3">
                  <legend>{t("visible")}</legend>
                  {numbers.map((n) => (
                    <label key={n}>
                      <input
                        type="checkbox"
                        checked={e.visible.includes(n)}
                        onChange={(ev) =>
                          exhibit(j, {
                            visible: ev.currentTarget.checked
                              ? [...e.visible, n]
                              : e.visible.filter((a) => a !== n),
                          })
                        }
                      />{" "}
                      {n}
                    </label>
                  ))}
                  <Button size="sm" onClick={() => exhibit(j, { visible: numbers })}>
                    {t("all")}
                  </Button>
                  <Button size="sm" onClick={() => exhibit(j, { visible: [] })}>
                    {t("private")}
                  </Button>
                </fieldset>
                <Button
                  size="sm"
                  onClick={() => patch({ exhibits: draft.exhibits.filter((x) => x !== e) })}
                >
                  {t("remove")}
                </Button>
              </fieldset>
            ))}
            <div class="flex flex-wrap gap-2">
              {(["text", "code", "table", "image"] as const).map((kind) => (
                <Button
                  key={kind}
                  size="sm"
                  onClick={() =>
                    patch({
                      exhibits: [
                        ...draft.exhibits,
                        { kind, label: "", text: "", src: "", visible: numbers },
                      ],
                    })
                  }
                >
                  + {t(kind)}
                </Button>
              ))}
            </div>
            <label class="block">
              {t("note")}
              <Textarea
                value={draft.note}
                onInput={(e) => patch({ note: e.currentTarget.value })}
              />
            </label>
            <Button
              variant="primary"
              disabled={
                !!group?.hold ||
                !changed ||
                draft.members.length < 2 ||
                !draft.title.trim() ||
                !draft.exhibits.length
              }
              onClick={() =>
                run("save", { ...draft, members: draft.members.map((m) => m.revisionId) })
              }
            >
              {t(id ? "revise" : "save")}
            </Button>
            {group && (
              <details>
                <summary>{group.hold ? group.hold + " · " + group.owner : t("hold")}</summary>
                <label>
                  {t("reason")}
                  <Input value={reason} onInput={(e) => hold(e.currentTarget.value)} />
                </label>
                <Button
                  disabled={!reason.trim()}
                  onClick={() => run("hold", { reason: group.hold ? "" : reason })}
                >
                  {t(group.hold ? "release" : "hold")}
                </Button>
              </details>
            )}
          </section>
          <section class="min-w-0 space-y-5">
            <h2 class="text-lg font-semibold">{t("preview")}</h2>
            <label>
              <input
                type="checkbox"
                checked={keys}
                onChange={(e) => reveal(e.currentTarget.checked)}
              />{" "}
              {t("keys")}
            </label>
            {draft.exhibits.length > 0 && (
              <div class="overflow-auto">
                <table class="w-full text-sm">
                  <thead>
                    <tr>
                      <th>{t("material")}</th>
                      {numbers.map((n) => (
                        <th key={n}>{n}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {draft.exhibits.map((e, j) => (
                      <tr key={j}>
                        <th class="text-start">
                          {e.label || t(e.kind)} {!e.visible.length && t("private")}
                        </th>
                        {numbers.map((n) => (
                          <td
                            class="p-2 text-center"
                            key={n}
                            aria-label={t(e.visible.includes(n) ? "shown" : "hidden")}
                          >
                            {e.visible.includes(n) ? "✓" : "—"}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {current && (
              <>
                <div class="flex flex-wrap gap-2">
                  {numbers.map((n) => (
                    <Button
                      key={n}
                      size="sm"
                      aria-pressed={stage === n}
                      variant={stage === n ? "primary" : "default"}
                      onClick={() => preview(n)}
                    >
                      {n}
                    </Button>
                  ))}
                </div>
                <div aria-live="polite" class="min-w-0 space-y-4 border-y py-5">
                  <GroupStimuli items={displayMaterial(draft, stage)} />
                  <BankQuestionPreview
                    key={current.revisionId + String(keys)}
                    {...props}
                    hideAnswer={!keys}
                    itemId={current.itemId}
                    revision={current.revision}
                  />
                  {draft.mode === "staged" && stage < numbers.length && <p>{t("locks")}</p>}
                </div>
              </>
            )}
            <label class="block">
              {t("exam")}
              <Select
                value={exam?.id ?? ""}
                onChange={(e) => run("list", { exam: e.currentTarget.value })}
              >
                <option value="">—</option>
                {data?.exams.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title}
                  </option>
                ))}
              </Select>
            </label>
            {exam && (
              <>
                <p>
                  {exam.count} {t("questions")} · {exam.points ?? "—"} {t("points")}
                </p>
                {exam.instances.map((pin) => {
                  const saved = data.groups.find((g) => g.id === pin.groupId)!,
                    old = saved.versions[pin.revision - 1];
                  const p = exam.parts.find((s) =>
                    s.placements.some((m) => m.id === pin.placements[0]),
                  );
                  const overlap = exposure(old, draft);
                  return (
                    <div key={pin.instance} class="space-y-2 border-b pb-4">
                      <button
                        type="button"
                        class="underline"
                        onClick={() => open(saved, pin.revision)}
                      >
                        {old.title} · {t("revision")} {pin.revision} · {p?.title}
                      </button>
                      {id === pin.groupId &&
                        revision === pin.revision &&
                        p &&
                        !changed &&
                        p.placements.find((m) => m.id === pin.placements[stage - 1])?.target && (
                          <Button
                            size="sm"
                            href={
                              "/items/requests?" +
                              new URLSearchParams({
                                exam: exam.id,
                                target: p.placements.find(
                                  (m) => m.id === pin.placements[stage - 1],
                                )!.target,
                                placement: pin.placements[stage - 1],
                                short: "1",
                                objective: old.title + " · r" + revision + " · #" + stage,
                              })
                            }
                          >
                            {t("request")} {stage}
                          </Button>
                        )}
                      {id === pin.groupId && p?.id === section?.id && !changed && (
                        <Button size="sm" onClick={() => run("move", { instance: pin.instance })}>
                          {t("move")}
                        </Button>
                      )}
                      {id === pin.groupId && revision !== pin.revision && !changed && (
                        <>
                          <p>
                            {t("affected")} ·{" "}
                            {numbers
                              .filter(
                                (n) =>
                                  draft.mode !== old.mode ||
                                  draft.members[n - 1]?.revisionId !==
                                    old.members[n - 1]?.revisionId ||
                                  JSON.stringify(displayMaterial(old, n)) !==
                                    JSON.stringify(displayMaterial(draft, n)),
                              )
                              .join(", ") || "—"}
                            <br />
                            {t("overlap")} · {overlap.questions} {t("questions")} ·{" "}
                            {overlap.exhibits} {t("material")}
                          </p>
                          <p>
                            {total(old.members) ?? "—"} → {points ?? "—"} {t("points")}
                          </p>
                          <Button
                            disabled={
                              !!group?.hold || draft.members.length !== pin.placements.length
                            }
                            onClick={() =>
                              run("adopt", {
                                instance: pin.instance,
                                part: p?.id,
                                targets: pin.placements.map(
                                  (key) => p?.placements.find((m) => m.id === key)?.target,
                                ),
                              })
                            }
                          >
                            {t("adopt")} {revision}
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="danger-ghost"
                        onClick={() => {
                          if (confirm(t("confirm")))
                            run("remove", { id: pin.groupId, instance: pin.instance });
                        }}
                      >
                        {t("removeGroup")}
                      </Button>
                    </div>
                  );
                })}
                {group && section && !changed && (
                  <>
                    <label class="block">
                      {t("part")}
                      <Select
                        value={section.id}
                        onChange={(e) => {
                          place(e.currentTarget.value);
                          anchor("");
                        }}
                      >
                        {exam.parts.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title}
                          </option>
                        ))}
                      </Select>
                    </label>
                    <label class="block">
                      {t("before")}
                      <Select value={before} onChange={(e) => anchor(e.currentTarget.value)}>
                        <option value="">{t("end")}</option>
                        {section.placements.map((m, j) => (
                          <option
                            key={m.id}
                            disabled={exam.instances.some((pin) =>
                              pin.placements.slice(1).includes(m.id),
                            )}
                            value={m.id}
                          >
                            {j + 1}. {m.title}
                          </option>
                        ))}
                      </Select>
                    </label>
                    {attach && (
                      <Button disabled={!!group.hold} onClick={() => run("attach")}>
                        {t("attach")}
                      </Button>
                    )}
                    {exam.targets.length > 0 &&
                      draft.members.map((m, j) => (
                        <label key={m.revisionId} class="block">
                          {j + 1}. {m.title}
                          <Select
                            value={targets[j] ?? ""}
                            onChange={(e) => {
                              const a = [...targets];
                              a[j] = e.currentTarget.value;
                              assign(a);
                            }}
                          >
                            <option value="">—</option>
                            {exam.targets.map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.title} · {o.id}
                              </option>
                            ))}
                          </Select>
                        </label>
                      ))}
                    <p>
                      {exam.targets
                        .filter((target) => targets.includes(target.id))
                        .map((target) => {
                          const assigned = exam.parts
                            .flatMap((p) => p.placements)
                            .filter((m) => m.target === target.id).length;
                          const gain = draft.members.filter(
                            (_, index) => targets[index] === target.id,
                          );
                          return (
                            <span class="block" key={target.id}>
                              {target.title} · {target.id} · {assigned} → {assigned + gain.length} /{" "}
                              {target.count} · +{total(gain) ?? "—"} {t("points")}
                            </span>
                          );
                        })}
                      {exam.count} → {exam.count + draft.members.length} {t("questions")} ·{" "}
                      {exam.points ?? "—"} →{" "}
                      {points === null || exam.points === null ? "—" : points + exam.points}{" "}
                      {t("points")}
                    </p>
                    <Button
                      variant="primary"
                      disabled={!!group.hold}
                      onClick={() =>
                        run("insert", { targets: numbers.map((n) => targets[n - 1] ?? null) })
                      }
                    >
                      {t("insert")}
                    </Button>
                  </>
                )}
              </>
            )}
          </section>
        </div>
      </fieldset>
    </main>
  );
}
