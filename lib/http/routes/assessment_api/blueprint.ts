import { blueprintBank } from "../../../services/blueprint_bank.ts";
import { parseBlueprintBankCommand } from "../../../blueprint_bank.ts";
import { isCanonicalUuid } from "../../../uuid.ts";
import { defineHttpRoute, type HttpRequest } from "../../route.ts";

import { saveAssessmentBlueprintResponse } from "../../assessment_blueprint_request.ts";
import { updateAssessmentBlueprint } from "../../../services/assessment_structure.ts";
import { requireAuthContext } from "../../../tenants.ts";

export const blueprintApiRoute = defineHttpRoute("/api/assessments/:id/blueprint", {
  PUT: handle,
  POST: async (ctx: HttpRequest) => {
    const auth = requireAuthContext(ctx.state);
    const command = parseBlueprintBankCommand(await ctx.req.json().catch(() => null));
    if (!command || !isCanonicalUuid(ctx.params.id)) return new Response(null, { status: 400 });
    const result = await blueprintBank(auth, ctx.params.id, command);
    return "value" in result
      ? Response.json(result.value, { status: result.status })
      : new Response(null, { status: result.status });
  },
});

function handle(ctx: HttpRequest) {
  const auth = requireAuthContext(ctx.state);
  return saveAssessmentBlueprintResponse({
    request: ctx.req,
    operation: "assessment-blueprint-update",
    resourceId: ctx.params.id,
    save: (blueprint) => updateAssessmentBlueprint(auth, ctx.params.id, blueprint),
  });
}
