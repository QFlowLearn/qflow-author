# Teaching access for a published exam

Author keeps responsibility for workspace membership and the approved export. Deliver manages course enrollment, the assigned edition, attempts and grade return. Author can still run independently.

1. Configure the existing signed publication connection and link the Author workspace to the intended Deliver institution. Keep `QFLOW_DELIVERY_SIGNING_SECRET` in the secret store. Configure Deliver's `QFLOW_AUTHOR_ORIGIN` with the HTTPS origin of this Author instance. The matching Deliver secret is `QFLOW_HANDOFF_SECRET`.
2. Complete the assessment export review and publish to Deliver. A draft, incomplete handoff or export into a different workspace cannot authorize a course.
3. A workspace administrator can find the lecturer under **Settings → Members → Details**. Use the stable member ID. Review the instructor's verified platform subject, school and course in **Deliver → Institution → Integrations** before linking it. Never infer the relationship from matching email addresses.
4. A current owner, administrator or instructor may teach. A teaching assistant with view access alone cannot. Remove or downgrade the member in Author to stop new checks from authorizing that person's linked teaching access. Revoke the course grant in Deliver when ending the assignment. Review unrelated local grants separately.

Deliver asks `GET /api/campus/verification` for the exact workspace, publish ID and member. Only signed service requests are accepted. The HMAC input starts with `campus-v1:` and includes the timestamp in milliseconds, workspace UUID, publish ID and member UUID separated by slashes. The maximum clock difference is one minute. The request uses the `x-qflow-campus` and `x-qflow-campus-signature` headers. Neither belongs in diagnostic logs. The response is private and non-cacheable. Run both services with synchronized clocks.

A publication record identifies the historical export receipt and immutable delivery version. The service reads the current role independently on every check. It does not issue browser sessions, create members, transfer ownership or open a student attempt. An unavailable service blocks linked teaching access. Existing grades and submissions remain in Deliver.
