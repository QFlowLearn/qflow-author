import { mountIsland } from "../../../rendering/mount_island.ts";
import View from "../../../../islands/PostExam.tsx";
import { defineHttpRoute, type HttpHandler } from "../../route.ts";
import { createI18nPayload } from "../../../i18n/payload.ts";
import { playerMessageCatalogForLocale } from "../../../i18n/player_messages/catalogs.ts";
import { requireAuthContext } from "../../../tenants.ts";
import { hasWorkspaceCapability } from "../../../services/workspace_authorization.ts";
import { parseCommand } from "../../../post_exam.ts";
import { postExam } from "../../../services/post_exam.ts";
import { resolveStorage } from "../../../storage.ts";
import { isCanonicalUuid } from "../../../uuid.ts";

const Panel = mountIsland({ component: "PostExam", View });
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
export const followUpPage = defineHttpRoute("/items/follow-up", { GET: page, HEAD: page });
export const followUpApi = defineHttpRoute("/api/items/follow-up", {
  POST: async (ctx) => {
    const command = parseCommand(await ctx.req.json().catch(() => null));
    const revision = Number(ctx.url.searchParams.get("revision"));
    const exam = ctx.url.searchParams.get("exam") ?? undefined,
      item = ctx.url.searchParams.get("item") ?? undefined;
    if (
      !command ||
      (exam !== undefined && !isCanonicalUuid(exam)) ||
      (item !== undefined && !isCanonicalUuid(item)) ||
      (item && exam)
    )
      return new Response(null, { status: 400 });
    const result = await postExam(
      requireAuthContext(ctx.state),
      {
        exam,
        item,
        revision: Number.isSafeInteger(revision) && revision > 0 ? revision : undefined,
      },
      command,
      resolveStorage(ctx),
    );
    return Response.json("view" in result ? result.view : null, {
      status: result.status,
      headers: { "cache-control": "private, no-store" },
    });
  },
});
