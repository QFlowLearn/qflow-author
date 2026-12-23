import { inArray } from "drizzle-orm";
import { db } from "../../lib/db.ts";
import { authSessions, organizationMemberships, users } from "../../lib/db/schema.ts";
import type { RequestContext } from "../../lib/tenants.ts";
import { saveUserSettings } from "../../lib/services/user_settings.ts";
import { createInitialUserSettings } from "../../lib/settings.ts";

export async function facultyAccounts(ctx: RequestContext) {
  const accounts: RequestContext[] = [];
  for (const displayName of ["Dr Chen", "Dr Patel", "Dr Reed"]) {
    const userId = crypto.randomUUID(),
      email = userId + "@example.com";
    const account = { tenantId: ctx.tenantId, userId, role: "instructor" as const };
    await db.insert(users).values({ id: userId, email, emailNormalized: email, displayName });
    await db.insert(organizationMemberships).values({ ...account, id: crypto.randomUUID() });
    await saveUserSettings(userId, createInitialUserSettings("en-US"));
    accounts.push(account);
  }
  return {
    accounts,
    async cleanup() {
      const ids = accounts.map((a) => a.userId);
      await db.delete(authSessions).where(inArray(authSessions.userId, [ctx.userId, ...ids]));
      await db.delete(organizationMemberships).where(inArray(organizationMemberships.userId, ids));
      await db.delete(users).where(inArray(users.id, ids));
    },
  };
}
