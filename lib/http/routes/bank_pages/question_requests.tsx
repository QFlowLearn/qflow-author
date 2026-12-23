import { mountIsland } from "../../../rendering/mount_island.ts";
import View from "../../../../islands/QuestionRequests.tsx";
import { defineHttpRoute, type HttpHandler } from "../../route.ts";
import { createI18nPayload } from "../../../i18n/payload.ts";
import { playerMessageCatalogForLocale } from "../../../i18n/player_messages/catalogs.ts";
import { requireAuthContext } from "../../../tenants.ts";
import { hasWorkspaceCapability } from "../../../services/workspace_authorization.ts";
import { parseRequest } from "../../../question_requests.ts";
import { questionRequest } from "../../../services/question_requests.ts";

const Panel = mountIsland({ component: "QuestionRequests", View });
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
export const requestPage = defineHttpRoute("/items/requests", { GET: page, HEAD: page });
export const requestApi = defineHttpRoute("/api/items/requests", {
  POST: async (ctx) => {
    const command = parseRequest(await ctx.req.json().catch(() => null));
    if (!command) return new Response(null, { status: 400 });
    const result = await questionRequest(requireAuthContext(ctx.state), command);
    return Response.json("view" in result ? result.view : { reason: result.reason }, {
      status: result.status,
      headers: { "cache-control": "private, no-store" },
    });
  },
});
