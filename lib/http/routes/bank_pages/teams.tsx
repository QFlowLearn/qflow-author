import { teamActivity } from "../../../services/team_activity.ts";
import { defineHttpRoute, type HttpHandler } from "../../route.ts";
import { requireAuthContext } from "../../../tenants.ts";
import { hasWorkspaceCapability } from "../../../services/workspace_authorization.ts";
import { getAssessment } from "../../../services/assessment_records.ts";
import { isCanonicalUuid } from "../../../uuid.ts";

const page: HttpHandler = async (ctx) => {
  const user = requireAuthContext(ctx.state);
  if (!(await hasWorkspaceCapability(user, "manage_content")))
    return new Response(null, { status: 403 });
  const id = ctx.url.searchParams.get("exam");
  if (!isCanonicalUuid(id)) return new Response(null, { status: 404 });
  const exam = await getAssessment(user, id);
  if (!exam) return new Response(null, { status: 404 });
  const result = await teamActivity(
    user,
    exam,
    ctx.req.method === "POST" ? await ctx.req.formData() : null,
  );
  if (result.changed)
    return new Response(null, {
      status: 303,
      headers: { location: ctx.url.pathname + ctx.url.search },
    });
  const t = (key: string) => ctx.state.i18n.t("items.teams." + key);
  const { saved, weight, preview, rules, error, loaded, count, token } = result;
  return ctx.render(
    <section class="mx-auto max-w-2xl space-y-6 py-6">
      <a class="ds-link" href={"/assessments/" + id}>
        {exam.title}
      </a>
      <h1 class="text-2xl font-semibold">{t("title")}</h1>
      {saved && <p>{t(saved.signature === loaded?.standardSignature ? "approved" : "renew")}</p>}
      {!loaded?.teamCompatible && <p role="alert">{t("unsupported")}</p>}
      {error && <p role="alert">{t(error)}</p>}
      <form method="post" class="space-y-4">
        {loaded?.teamCompatible && (
          <>
            <input type="hidden" name="signature" value={token} />
            <div class="grid gap-4 sm:grid-cols-2">
              <label>
                {t("credit")}
                <input
                  class="ds-input block w-full"
                  name="credit"
                  required
                  readOnly={!!preview}
                  value={rules.credit.join(", ")}
                />
              </label>
              <label>
                {t("weight")}
                <input
                  class="ds-input block w-full"
                  name="individual"
                  type="number"
                  min="1"
                  max="99"
                  readOnly={!!preview}
                  value={weight ?? ""}
                />
              </label>
            </div>
            {(["feedback", "explain"] as const).map((k) => (
              <label key={k} class="block">
                <input type="checkbox" checked={rules[k]} disabled={!!preview} name={k} />
                {preview && rules[k] && <input type="hidden" name={k} />} {t(k)}
              </label>
            ))}
            <dl class="divide-y divide-base-300">
              {["student", "recorder", "teacher"].map((k, i) => (
                <div class="py-3" key={k}>
                  <dt class="font-semibold">
                    {t(k)}{" "}
                    {i === 0 ? count + " × 1" : i === 1 ? count + " × " + rules.credit[0] : ""}
                  </dt>
                  <dd>{t(k + "View")}</dd>
                </div>
              ))}
            </dl>
            {preview && (
              <details>
                <summary class="cursor-pointer">
                  {t("student")} · {count}
                </summary>
                {result.questions.map((q, i) => (
                  <fieldset key={q.id} disabled class="mt-4">
                    <legend>
                      {i + 1}. {q.prompt || q.title}
                    </legend>
                    {q.choices.map((choice, n) => (
                      <label key={n} class="block">
                        <input type="radio" name={q.id} /> {choice}
                      </label>
                    ))}
                  </fieldset>
                ))}
              </details>
            )}
            <p>{rules.credit.join(" → ")} → 0</p>
            {weight !== null && (
              <p>
                70% × {weight}% + 85% × {100 - weight}% ={" "}
                {Number((0.7 * weight + 0.85 * (100 - weight)).toFixed(2))}%
              </p>
            )}
            <button
              type="submit"
              class="ds-btn ds-btn-primary"
              name="action"
              value={preview ? "approve" : "preview"}
            >
              {t(preview ? "approve" : "preview")}
            </button>
            {preview && (
              <a class="ds-link ml-4" href={ctx.url.search}>
                {t("edit")}
              </a>
            )}
          </>
        )}
        {saved && (
          <button type="submit" class="ds-btn ml-3" name="action" value="remove" formNoValidate>
            {t("remove")}
          </button>
        )}
      </form>
    </section>,
  );
};
export const teamPage = defineHttpRoute("/items/teams", { GET: page, POST: page });
