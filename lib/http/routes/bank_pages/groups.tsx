import { mountIsland } from "../../../rendering/mount_island.ts";
import View from "../../../../islands/QuestionGroups.tsx";
import { defineHttpRoute, type HttpHandler } from "../../route.ts";
import { createI18nPayload } from "../../../i18n/payload.ts";
import { playerMessageCatalogForLocale } from "../../../i18n/player_messages/catalogs.ts";
import { requireAuthContext } from "../../../tenants.ts";
import { hasWorkspaceCapability } from "../../../services/workspace_authorization.ts";

import { groupWorkspace } from "../../../services/question_groups.ts";

const Panel = mountIsland({ component: "QuestionGroups", View });
const page: HttpHandler = async (ctx) => {
  if (!(await hasWorkspaceCapability(requireAuthContext(ctx.state), "manage_content")))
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
export const groupPage = defineHttpRoute("/items/groups", { GET: page, HEAD: page });
export const groupApi = defineHttpRoute("/api/items/groups", {
  POST: async (ctx) => {
    const command = await ctx.req.json().catch(() => null);
    const result = await groupWorkspace(requireAuthContext(ctx.state), command);
    return Response.json("view" in result ? result.view : { reason: result.reason }, {
      status: result.status,
      headers: { "cache-control": "private, no-store" },
    });
  },
});
