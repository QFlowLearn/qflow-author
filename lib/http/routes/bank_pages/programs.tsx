import { programCompanionCsv } from "../../../services/program_companion.ts";
import { isCanonicalUuid } from "../../../uuid.ts";
import { mountIsland } from "../../../rendering/mount_island.ts";
import View from "../../../../islands/ProgramMap.tsx";
import { defineHttpRoute, type HttpHandler } from "../../route.ts";
import { createI18nPayload } from "../../../i18n/payload.ts";
import { playerMessageCatalogForLocale } from "../../../i18n/player_messages/catalogs.ts";
import { requireAuthContext } from "../../../tenants.ts";
import { hasWorkspaceCapability } from "../../../services/workspace_authorization.ts";

import { programWorkspace } from "../../../services/programs.ts";

const Panel = mountIsland({ component: "ProgramMap", View });
const page: HttpHandler = async (ctx) => {
  if (!(await hasWorkspaceCapability(requireAuthContext(ctx.state), "view_content")))
    return new Response(null, { status: 403 });
  return ctx.render(
    <Panel
      query={ctx.url.search}
      payload={createI18nPayload(ctx.state.interfaceLocale, ctx.state.catalog, [
        "items",
        "assessments",
        "authoring",
      ])}
      playerCatalog={playerMessageCatalogForLocale(ctx.state.interfaceLocale)}
    />,
  );
};
export const programPage = defineHttpRoute("/items/programs", { GET: page, HEAD: page });
export const programApi = defineHttpRoute("/api/items/programs", {
  POST: async (ctx) => {
    const command = await ctx.req.json().catch(() => null);
    const result = await programWorkspace(requireAuthContext(ctx.state), command);
    return Response.json("view" in result ? result.view : { reason: result.reason }, {
      status: result.status,
      headers: { "cache-control": "private, no-store" },
    });
  },
});

/** A download always resolves the same canonical revision as the visible preflight. */
export const programCompanion = defineHttpRoute("/api/items/programs/companion", {
  GET: async (ctx) => {
    const auth = requireAuthContext(ctx.state);
    const id = ctx.url.searchParams.get("exam");
    if (!isCanonicalUuid(id) || !(await hasWorkspaceCapability(auth, "manage_content")))
      return new Response(null, { status: 403 });
    const result = await programCompanionCsv(auth, id, ctx.url.searchParams.get("revision"));
    if (typeof result === "number") return new Response(null, { status: result });
    return new Response(result, {
      headers: {
        "content-type": "text/csv;charset=utf-8",
        "content-disposition": 'attachment; filename="mappings.csv"',
        "cache-control": "private, no-store",
      },
    });
  },
});
