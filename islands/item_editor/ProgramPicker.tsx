import { useState } from "preact/hooks";
import { useI18n } from "../../lib/i18n/context.tsx";
import { uiEvent } from "../../lib/client/ui_event.ts";
import { standard, type Workspace, breadcrumb } from "../../lib/program_map.ts";
import Button from "../../components/ui/Button.tsx";
import Input from "../../components/ui/Input.tsx";
export default function ProgramPicker({ add }: { add: (s: ReturnType<typeof standard>) => void }) {
  const i = useI18n(),
    [schools, set] = useState<Workspace["programs"]>(),
    [search, change] = useState("");
  const load = uiEvent(async () => {
    if (schools) {
      set(undefined);
      return;
    }
    try {
      const res = await fetch("/api/items/programs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "picker" }),
      });
      if (res.ok) {
        const v: Workspace = await res.json();
        set(v.programs);
        return;
      }
    } catch {
      /* Render an unavailable state. */
    }
    set([]);
  });
  return (
    <div>
      <Button size="sm" type="button" aria-expanded={!!schools} onClick={load}>
        {i.t("authoring.program.open")}
      </Button>
      {schools && (
        <div class="max-h-80 space-y-2 overflow-auto">
          {!schools.length && i.t("authoring.program.empty")}
          <Input
            aria-label={i.t("authoring.program.search")}
            value={search}
            onInput={(e) => change(e.currentTarget.value)}
          />
          {schools.map((p) => {
            const objectives = p.objectives ?? [];
            return objectives.map((o) => {
              const text = [
                p.name,
                p.provider,
                p.version,
                p.period,
                breadcrumb(objectives, o),
                o.description,
                o.id,
              ].join(" · ");
              return (
                text.toLowerCase().includes(search.toLowerCase()) && (
                  <button
                    key={p.id + o.id}
                    class="block border-b py-2 text-left hover:underline"
                    type="button"
                    onClick={() => {
                      add(standard({ ...p, objectives }, o));
                      set(undefined);
                    }}
                  >
                    {text}
                  </button>
                )
              );
            });
          })}
        </div>
      )}
    </div>
  );
}
