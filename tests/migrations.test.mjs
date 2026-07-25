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

test("migrations 0006 e 0007 preservam mensagens e isolam SKUs por workspace", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    for (const name of [
      "0000_glamorous_norrin_radd.sql",
      "0001_graceful_katie_power.sql",
      "0002_silly_aqueduct.sql",
      "0003_chemical_purple_man.sql",
      "0004_lucky_skreet.sql",
      "0005_chunky_nightshade.sql",
    ]) db.exec(await migration(name));

    db.exec(`
      INSERT INTO user (id, name, email) VALUES
        ('user-a', 'A', 'a@example.test'),
        ('user-b', 'B', 'b@example.test');
      INSERT INTO workspaces (id, owner_id, name) VALUES
        ('workspace-a', 'user-a', 'A'),
        ('workspace-b', 'user-b', 'B');
      INSERT INTO bots (id, workspace_id) VALUES
        ('bot-a', 'workspace-a'),
        ('bot-b', 'workspace-b');
      INSERT INTO conversations (id, workspace_id, wa_contact_id) VALUES
        ('conversation-a', 'workspace-a', '5511999999999');
      INSERT INTO messages
        (id, workspace_id, conversation_id, direction, type, body, status)
      VALUES
        ('message-a', 'workspace-a', 'conversation-a', 'inbound', 'text', 'preservar', 'received');
    `);

    db.exec(await migration("0006_productive_queen_noir.sql"));
    db.exec(await migration("0007_wakeful_stark_industries.sql"));

    assert.deepEqual(
      { ...db.prepare(
        "SELECT body, provider_media_id, provider_media_sha256, media_key, media_type FROM messages WHERE id = ?",
      ).get("message-a") },
      {
        body: "preservar",
        provider_media_id: null,
        provider_media_sha256: null,
        media_key: null,
        media_type: null,
      },
    );
    db.prepare(`INSERT INTO products
      (id, workspace_id, sku, name, price_cents, image_key, image_media_type)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run("product-a", "workspace-a", "SKU-1", "Vestido", 19990, "workspace/workspace-a/products/a.jpg", "image/jpeg");
    db.prepare(`INSERT INTO products
      (id, workspace_id, sku, name, price_cents, image_key, image_media_type)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run("product-b", "workspace-b", "SKU-1", "Vestido", 20990, "workspace/workspace-b/products/b.jpg", "image/jpeg");
    assert.throws(
      () => db.prepare(`INSERT INTO products
        (id, workspace_id, sku, name, price_cents, image_key, image_media_type)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run("product-duplicate", "workspace-a", "SKU-1", "Outro", 100, "workspace/workspace-a/products/c.jpg", "image/jpeg"),
      /UNIQUE constraint failed/,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("migration 0008 backfills Meta and 0009 accepts Baileys events", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    for (const name of [
      "0000_glamorous_norrin_radd.sql",
      "0001_graceful_katie_power.sql",
      "0002_silly_aqueduct.sql",
      "0003_chemical_purple_man.sql",
      "0004_lucky_skreet.sql",
      "0005_chunky_nightshade.sql",
      "0006_productive_queen_noir.sql",
      "0007_wakeful_stark_industries.sql",
    ]) db.exec(await migration(name));
    db.exec(`
      INSERT INTO user (id, name, email) VALUES ('user-a', 'A', 'a@example.test');
      INSERT INTO workspaces (id, owner_id, name) VALUES ('workspace-a', 'user-a', 'A');
      INSERT INTO whatsapp_connections
        (id, workspace_id, waba_id, phone_number_id, display_phone, status)
      VALUES ('connection-a', 'workspace-a', '12345', '67890', '+55 11 99999-9999', 'connected');
    `);
    db.exec(await migration("0008_cloudy_captain_universe.sql"));
    assert.equal(db.prepare("SELECT provider FROM whatsapp_connections WHERE id = ?").get("connection-a").provider, "meta");
    assert.throws(() => db.prepare(
      "UPDATE whatsapp_connections SET provider = 'unknown' WHERE id = ?",
    ).run("connection-a"), /CHECK constraint failed/);
    db.exec(await migration("0009_abnormal_scarlet_witch.sql"));
    db.prepare(`INSERT INTO webhook_events
      (id, workspace_id, provider, event_id, kind, entity_id)
      VALUES (?, ?, 'baileys', ?, 'baileys.message.received', ?)`)
      .run("event-a", "workspace-a", "baileys:event-a", "message-a");
    assert.equal(db.prepare("SELECT provider FROM webhook_events WHERE id = ?").get("event-a").provider, "baileys");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("migration 0011 adiciona controle de leitura e motivo de handoff", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const name of [
      "0000_glamorous_norrin_radd.sql",
      "0001_graceful_katie_power.sql",
      "0002_silly_aqueduct.sql",
      "0003_chemical_purple_man.sql",
      "0004_lucky_skreet.sql",
      "0005_chunky_nightshade.sql",
      "0006_productive_queen_noir.sql",
      "0007_wakeful_stark_industries.sql",
      "0008_cloudy_captain_universe.sql",
      "0009_abnormal_scarlet_witch.sql",
      "0010_rainy_cannonball.sql",
    ]) db.exec(await migration(name));

    db.exec(await migration("0011_conversation_control.sql"));
    const columns = db.prepare("PRAGMA table_info(conversations)").all().map((row) => row.name);
    assert.ok(columns.includes("last_read_at"));
    assert.ok(columns.includes("handoff_reason"));
  } finally {
    db.close();
  }
});
