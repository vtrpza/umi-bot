import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const root = new URL("../drizzle/", import.meta.url);

async function migration(name) {
  return (await readFile(new URL(name, root), "utf8")).replaceAll("--> statement-breakpoint", "");
}

test("migration 0005 vincula billing legado ao checkout atual e sinaliza ambiguidades", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const name of [
      "0000_glamorous_norrin_radd.sql",
      "0001_graceful_katie_power.sql",
      "0002_silly_aqueduct.sql",
      "0003_chemical_purple_man.sql",
      "0004_lucky_skreet.sql",
    ]) db.exec(await migration(name));

    for (const suffix of ["active", "pending", "unresolved"]) {
      db.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)")
        .run(`user-${suffix}`, suffix, `${suffix}@example.test`);
      db.prepare("INSERT INTO workspaces (id, owner_id, name) VALUES (?, ?, ?)")
        .run(`workspace-${suffix}`, `user-${suffix}`, suffix);
    }
    db.exec(`
      INSERT INTO checkout_sessions
        (id, workspace_id, external_reference, plan_code, billing_cycle, status, created_at, updated_at)
      VALUES
        ('checkout-old', 'workspace-active', 'checkout-old', 'essential', 'monthly', 'paid', 100, 100),
        ('checkout-current', 'workspace-active', 'checkout-current', 'pro', 'monthly', 'paid', 200, 200),
        ('checkout-pending', 'workspace-pending', 'checkout-pending', 'scale', 'annual', 'pending', 300, 300),
        ('checkout-failed', 'workspace-unresolved', 'checkout-failed', 'essential', 'monthly', 'failed', 400, 400);
      INSERT INTO billing_accounts
        (id, workspace_id, plan_code, billing_cycle, status)
      VALUES
        ('billing-active', 'workspace-active', 'pro', 'monthly', 'active'),
        ('billing-pending', 'workspace-pending', 'scale', 'annual', 'pending'),
        ('billing-unresolved', 'workspace-unresolved', 'essential', 'monthly', 'active');
    `);

    db.exec(await migration("0005_chunky_nightshade.sql"));
    const rows = db.prepare(
      "SELECT workspace_id, checkout_session_id FROM billing_accounts ORDER BY workspace_id",
    ).all().map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { workspace_id: "workspace-active", checkout_session_id: "checkout-current" },
      { workspace_id: "workspace-pending", checkout_session_id: "checkout-pending" },
      { workspace_id: "workspace-unresolved", checkout_session_id: null },
    ]);
    assert.equal(
      db.prepare("SELECT kind FROM audit_events WHERE workspace_id = ?")
        .get("workspace-unresolved").kind,
      "billing.migration_manual_review",
    );
  } finally {
    db.close();
  }
});
