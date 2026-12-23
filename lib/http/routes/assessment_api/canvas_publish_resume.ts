import { getAssessment } from "../../../services/assessment_records.ts";
import { findCanvasPublishAttempt } from "../../../lms/canvas_publish_store.ts";
import {
  publicationReview,
  bindSignedExport,
  reuseBlocked,
  reviewRequired,
} from "../../../services/exam_review_publication.ts";
import { defineHttpRoute } from "../../route.ts";

import { parseCanvasPublishId } from "../../../lms/canvas_publish_contract.ts";
import { canvasPublishHttpStatus, canvasPublishView } from "../../../lms/canvas_publish_http.ts";
import { advanceCanvasPublish } from "../../../lms/canvas_publish_service.ts";
import { resolveStorage } from "../../../storage.ts";
import { requireAuthContext } from "../../../tenants.ts";

export const canvasPublishResumeApiRoute = defineHttpRoute(
  "/api/assessments/:id/canvas-publishes/:publishId/resume",
  {
    "*": async (ctx) => {
      if (ctx.req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      const publishId = parseCanvasPublishId(ctx.params.publishId);
      if (!publishId) {
        return Response.json(
          { error: "CanvasPublishIdInvalid", message: "The Canvas publish ID is invalid." },
          { status: 400 },
        );
      }
      const auth = requireAuthContext(ctx.state);
      const assessment = await getAssessment(auth, ctx.params.id);
      if (!assessment) return new Response(null, { status: 404 });
      const gate = await publicationReview(auth, assessment);
      if (gate.status === "held") return reuseBlocked(assessment.id);
      if (gate.status === "required") return reviewRequired(assessment.id, gate.standard);
      if (gate.canonical) {
        const found = await findCanvasPublishAttempt(auth, assessment.id, publishId, ctx);
        if (!found.ok || !(await bindSignedExport(auth, gate, found.attempt.exportReceiptId)))
          return gate.status === "optional"
            ? reuseBlocked(assessment.id)
            : reviewRequired(assessment.id);
      }
      const result = await advanceCanvasPublish(
        requireAuthContext(ctx.state),
        { assessmentId: ctx.params.id, publishId, storage: resolveStorage(ctx), runtime: ctx },
        { signal: ctx.req.signal },
      );
      if (!result.ok) {
        const status = result.error._tag === "CanvasPublishNotFound" ? 404 : 503;
        return Response.json(
          { error: result.error._tag, message: result.error.message },
          { status },
        );
      }
      return Response.json(
        { publish: canvasPublishView(result.attempt, ctx.url.origin) },
        {
          status: canvasPublishHttpStatus(result.attempt.state),
          headers: { "cache-control": "private, no-store" },
        },
      );
    },
  },
);
