import { defineHttpRoute } from "../../route.ts";
import { getEnv } from "../../../config.ts";
import { campusVerificationFor } from "../../../services/campus_verification.ts";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export async function verifyCampusRequest(req: Request, secret: string | undefined) {
  const query = req.headers.get("x-qflow-campus") ?? "";
  const signature = req.headers.get("x-qflow-campus-signature") ?? "";
  if (!secret || query.length > 512 || !/^[a-f0-9]{64}$/.test(signature)) return null;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const bytes = Uint8Array.from({ length: 32 }, (_, i) =>
    parseInt(signature.slice(i * 2, i * 2 + 2), 16),
  );
  if (!(await crypto.subtle.verify("HMAC", key, bytes, encoder.encode("campus-v1:" + query))))
    return null;
  const [at, workspace, publication, user, extra] = query.split("/");
  if (
    !at ||
    !/^\d{13}$/.test(at) ||
    Math.abs(Date.now() - Number(at)) > 60000 ||
    !workspace ||
    !uuid.test(workspace) ||
    !publication ||
    !publication.startsWith("qflow-") ||
    !uuid.test(publication.slice(6)) ||
    user === undefined ||
    (user && !uuid.test(user)) ||
    extra !== undefined
  )
    return null;
  return { workspace, publication, user: user || null };
}
export const campusVerification = defineHttpRoute("/api/campus/verification", {
  GET: async ({ req }) => {
    const input = await verifyCampusRequest(req, getEnv("QFLOW_DELIVERY_SIGNING_SECRET")?.trim());
    const headers = { "Cache-Control": "private, no-store" };
    if (!input) return new Response(null, { status: 401, headers });
    const proof = await campusVerificationFor(input.workspace, input.publication, input.user);
    return Response.json(proof, { status: proof ? 200 : 404, headers });
  },
});
