import { defineHttpRoute } from "../../route.ts";
import { requireAuthContext } from "../../../tenants.ts";
import { isCanonicalUuid } from "../../../uuid.ts";
import { accessReview } from "../../../services/access_review.ts";
import { AssessmentExportError } from "../../../export/assessment_export_error.ts";
export const accessReviewApiRoute = defineHttpRoute("/api/assessments/:id/access-review", {
  POST: async (ctx) => {
    const input = await ctx.req.json().catch(() => null);
    if (!input || typeof input !== "object" || !isCanonicalUuid(ctx.params.id))
      return new Response(null, { status: 400 });
    try {
      const result = await accessReview(requireAuthContext(ctx.state), ctx.params.id, { ...input });
      return Response.json(result.view ?? null, {
        status: result.status,
        headers: { "cache-control": "private, no-store" },
      });
    } catch (error) {
      if (error instanceof AssessmentExportError) return new Response(null, { status: 422 });
      throw error;
    }
  },
});
