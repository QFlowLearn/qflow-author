import { defineHttpRoute } from "../../route.ts";
import { requireAuthContext } from "../../../tenants.ts";
import { isCanonicalUuid } from "../../../uuid.ts";
import { parseMakeupCommand } from "../../../assessment_makeup.ts";
import { makeupExam } from "../../../services/assessment_makeup.ts";

export const makeupApiRoute = defineHttpRoute("/api/assessments/:id/makeup", {
  POST: async (ctx) => {
    const auth = requireAuthContext(ctx.state);
    const command = parseMakeupCommand(await ctx.req.json().catch(() => null));
    if (!command || !isCanonicalUuid(ctx.params.id)) return new Response(null, { status: 400 });
    const result = await makeupExam(auth, ctx.params.id, command);
    return Response.json(result.value, {
      status: result.status,
      headers: { "Cache-Control": "private, no-store" },
    });
  },
});
