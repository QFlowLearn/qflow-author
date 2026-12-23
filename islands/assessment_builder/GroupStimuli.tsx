import type { displayMaterial } from "../../lib/question_groups.ts";
export function GroupStimuli({ items }: { items: ReturnType<typeof displayMaterial> }) {
  return (
    <>
      {" "}
      {items.map((e, j) => (
        <div key={j} class="space-y-2">
          <h3 class="font-semibold">{e.label}</h3>
          {e.kind === "image" ? (
            e.src && <img src={e.src} alt={e.text} />
          ) : e.kind === "table" ? (
            <div class="overflow-auto">
              <table>
                {e.text.split("\n").map((line, r) => (
                  <tr key={r}>
                    {line.split("\t").map((cell, col) =>
                      r ? (
                        <td key={col} class="border p-2">
                          {cell}
                        </td>
                      ) : (
                        <th key={col} class="border p-2">
                          {cell}
                        </th>
                      ),
                    )}
                  </tr>
                ))}
              </table>
            </div>
          ) : e.kind === "code" ? (
            <pre class="overflow-auto">{e.text}</pre>
          ) : (
            <p class="whitespace-pre-wrap">{e.text}</p>
          )}
        </div>
      ))}
    </>
  );
}
