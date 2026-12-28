import { geometry, visualErrors, type FigureDraft, type Visual } from "../../lib/types/visual.ts";
import { useI18n } from "../../lib/i18n/context.tsx";
import ImageAssetEditor from "../../components/ui/ImageAssetEditor.tsx";
export function VisualSettings({
  draft: d,
  change,
}: {
  draft: FigureDraft;
  change: (v?: Visual) => void;
}) {
  const t = useI18n().t;
  const v = d.visual;
  const tr = (k: string) => t("editor.figure." + k);
  function set(fields: Partial<Visual>) {
    if (v) change({ ...v, ...fields, review: undefined });
  }
  function field(k: "caption" | "comparison" | "width" | "height" | "pixels" | "unit") {
    const numeric = typeof v![k] === "number";
    return (
      <label class="grid gap-1">
        {tr(k)}
        <input
          class="input w-full"
          type={numeric ? "number" : "text"}
          step={k === "pixels" ? "any" : undefined}
          value={v![k] || ""}
          onInput={(e) =>
            set({ [k]: numeric ? Number(e.currentTarget.value) : e.currentTarget.value })
          }
        />
      </label>
    );
  }
  function check(k: "aligned" | "stack" | "partial") {
    return (
      <label>
        <input
          type="checkbox"
          checked={v![k]}
          onChange={(e) => set({ [k]: e.currentTarget.checked })}
        />{" "}
        {tr(k)}
      </label>
    );
  }
  const issues = v ? visualErrors({ ...d, visual: { ...v, review: geometry(d) } }) : [];
  return (
    <details class="mb-4 border-b py-3">
      <summary class="cursor-pointer font-semibold">
        {tr("title")}
        {v && " · " + tr(v.review === geometry(d) ? "approved" : "review")}
      </summary>
      <div class="grid gap-3 py-3">
        <label>
          <input
            type="checkbox"
            checked={!!v}
            onChange={(e) =>
              change(
                e.currentTarget.checked
                  ? {
                      source: "",
                      alt: "",
                      caption: "",
                      comparison: "",
                      width: d.selectPointImageWidth ?? 0,
                      height: d.selectPointImageHeight ?? 0,
                      aligned: false,
                      stack: false,
                      partial: false,
                      pixels: 0,
                      unit: "",
                    }
                  : undefined,
              )
            }
          />{" "}
          {tr("enable")}
        </label>
        {v && (
          <>
            {field("caption")}
            <div class="grid grid-cols-2 gap-3">
              {field("width")}
              {field("height")}
            </div>
            {!!d.selectPointTargets && <p>{tr("edges")}</p>}
            {!!d.correctPairs && check("partial")}
            <ImageAssetEditor
              labels={{
                source: tr("reference"),
                alt: t("editor.imageAlt"),
                altPlaceholder: t("editor.imageAltPlaceholder"),
              }}
              value={{ source: v.source, alt: v.alt }}
              fields={[]}
              onChange={(a) =>
                set({ source: a.source, alt: a.alt, aligned: a.source ? v.aligned : false })
              }
            />
            {v.source && (
              <>
                {field("comparison")}
                {check("stack")}
                {check("aligned")}
              </>
            )}
            <div class="grid grid-cols-2 gap-3">
              {field("pixels")}
              {field("unit")}
            </div>
            {issues.map((msg) => (
              <p role="alert" key={msg}>
                {msg}
              </p>
            ))}
            <label>
              <input
                type="checkbox"
                disabled={!!issues.length}
                checked={v.review === geometry(d)}
                onChange={(e) =>
                  change({ ...v, review: e.currentTarget.checked ? geometry(d) : undefined })
                }
              />{" "}
              {tr("confirm")}
            </label>
          </>
        )}
      </div>
    </details>
  );
}
