import { defineHttpRoute } from "../../route.ts";
import { requireAuthContext } from "../../../tenants.ts";
import { isCanonicalUuid } from "../../../uuid.ts";
import { parseReviewCommand } from "../../../exam_review.ts";
import { examReview } from "../../../services/exam_review.ts";
import { resolveStorage } from "../../../storage.ts";

export const examReviewApiRoute = defineHttpRoute("/api/assessments/:id/faculty-review", {
  POST: async (ctx) => {
    const command = parseReviewCommand(await ctx.req.json().catch(() => null));
    if (!command || !isCanonicalUuid(ctx.params.id)) return new Response(null, { status: 400 });
    const result = await examReview(
      requireAuthContext(ctx.state),
      ctx.params.id,
      command,
      resolveStorage(ctx),
    );
    return Response.json("view" in result ? result.view : null, {
      status: result.status,
      headers: { "cache-control": "private, no-store" },
    });
  },
});
