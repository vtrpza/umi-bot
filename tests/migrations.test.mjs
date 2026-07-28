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

test("migration 0012 classifica ofertas e corrige o onboarding legado com evidência", async () => {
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
      "0008_cloudy_captain_universe.sql",
      "0009_abnormal_scarlet_witch.sql",
      "0010_rainy_cannonball.sql",
      "0011_conversation_control.sql",
    ]) db.exec(await migration(name));

    for (const suffix of ["identity", "tested", "connected", "product"]) {
      db.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)")
        .run(`user-${suffix}`, suffix, `${suffix}@example.test`);
      db.prepare("INSERT INTO workspaces (id, owner_id, name) VALUES (?, ?, ?)")
        .run(`workspace-${suffix}`, `user-${suffix}`, suffix);
    }
    db.exec(`
      INSERT INTO bots
        (id, workspace_id, company_name, business_description, onboarded_at)
      VALUES
        ('bot-identity', 'workspace-identity', 'Identity', 'Somente identidade', 111),
        ('bot-tested', 'workspace-tested', 'Tested', 'Teste concluído', NULL),
        ('bot-connected', 'workspace-connected', 'Connected', 'Conexão concluída', 222),
        ('bot-product', 'workspace-product', 'Product', 'Tem catálogo', NULL);
      INSERT INTO audit_events (id, workspace_id, kind, metadata, created_at)
      VALUES ('audit-tested', 'workspace-tested', 'agent.test.completed', '{}', 333);
      INSERT INTO whatsapp_connections
        (id, workspace_id, waba_id, phone_number_id, display_phone, status, connected_at)
      VALUES
        ('connection-connected', 'workspace-connected', 'waba-connected', 'phone-connected',
         '+55 11 99999-9999', 'connected', 444);
      INSERT INTO products
        (id, workspace_id, name, price_cents, image_key, image_media_type)
      VALUES
        ('product-one', 'workspace-product', 'Produto', 100,
         'workspace/workspace-product/products/one.jpg', 'image/jpeg');
    `);

    db.exec(await migration("0012_milky_synch.sql"));
    const rows = db.prepare(
      "SELECT id, offering_type, onboarded_at FROM bots ORDER BY id",
    ).all().map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { id: "bot-connected", offering_type: "services", onboarded_at: 222 },
      { id: "bot-identity", offering_type: "services", onboarded_at: null },
      { id: "bot-product", offering_type: "products", onboarded_at: null },
      { id: "bot-tested", offering_type: "services", onboarded_at: 333 },
    ]);
    assert.deepEqual(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'bots_touch_after_%' ORDER BY name")
        .all().map((row) => row.name),
      [
        "bots_touch_after_knowledge_delete",
        "bots_touch_after_knowledge_insert",
        "bots_touch_after_knowledge_update",
        "bots_touch_after_product_delete",
        "bots_touch_after_product_insert",
        "bots_touch_after_product_update",
      ],
    );
    const previousUpdate = db.prepare("SELECT updated_at FROM bots WHERE id = ?").get("bot-product").updated_at;
    db.prepare(`INSERT INTO products
      (id, workspace_id, name, price_cents, image_key, image_media_type)
      VALUES (?, ?, ?, ?, ?, ?)`).run(
      "product-two",
      "workspace-product",
      "Outro produto",
      200,
      "workspace/workspace-product/products/two.jpg",
      "image/jpeg",
    );
    assert.ok(db.prepare("SELECT updated_at FROM bots WHERE id = ?").get("bot-product").updated_at > previousUpdate);
    assert.throws(
      () => db.prepare("UPDATE bots SET offering_type = 'invalid' WHERE id = ?")
        .run("bot-product"),
      /CHECK constraint failed/,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("migration 0013 aceita ready e preserva todos os dados dos estágios de lead existentes", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(await migration("0000_glamorous_norrin_radd.sql"));
    db.exec(`
      INSERT INTO user (id, name, email)
      VALUES ('user-leads', 'Leads', 'leads@example.test');
      INSERT INTO workspaces (id, owner_id, name)
      VALUES ('workspace-leads', 'user-leads', 'Leads');
    `);

    const expected = ["new", "collecting", "qualified", "handoff"].map((stage, index) => ({
      id: `lead-${stage}`,
      workspace_id: "workspace-leads",
      conversation_id: `conversation-${stage}`,
      stage,
      answers: JSON.stringify({ [`q${index + 1}`]: `answer-${stage}` }),
      summary: `summary-${stage}`,
      created_at: 100 + index,
      updated_at: 200 + index,
    }));
    for (const row of expected) {
      db.prepare(`INSERT INTO conversations (id, workspace_id, wa_contact_id)
        VALUES (?, ?, ?)`)
        .run(row.conversation_id, row.workspace_id, `contact-${row.stage}`);
      db.prepare(`INSERT INTO lead_records
        (id, workspace_id, conversation_id, stage, answers, summary, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(...Object.values(row));
    }

    for (const name of [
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
      "0011_conversation_control.sql",
      "0012_milky_synch.sql",
    ]) db.exec(await migration(name));
    db.exec(await migration("0013_whole_tyger_tiger.sql"));

    const ready = {
      id: "lead-ready",
      workspace_id: "workspace-leads",
      conversation_id: "conversation-ready",
      stage: "ready",
      answers: JSON.stringify({ q5: "answer-ready" }),
      summary: "summary-ready",
      created_at: 104,
      updated_at: 204,
    };
    db.prepare(`INSERT INTO conversations (id, workspace_id, wa_contact_id)
      VALUES (?, ?, ?)`)
      .run(ready.conversation_id, ready.workspace_id, "contact-ready");
    db.prepare(`INSERT INTO lead_records
      (id, workspace_id, conversation_id, stage, answers, summary, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(...Object.values(ready));
    expected.push(ready);

    const actual = db.prepare(`SELECT
      id, workspace_id, conversation_id, stage, answers, summary, created_at, updated_at
      FROM lead_records ORDER BY created_at`).all().map((row) => ({ ...row }));
    assert.deepEqual(actual, expected);
    assert.throws(
      () => db.prepare(`INSERT INTO lead_records
        (id, workspace_id, conversation_id, stage)
        VALUES ('lead-paid', 'workspace-leads', 'conversation-ready', 'paid')`).run(),
      /CHECK constraint failed/,
    );
    db.exec(`
      INSERT INTO user (id, name, email)
      VALUES ('user-other', 'Other', 'other@example.test');
      INSERT INTO workspaces (id, owner_id, name)
      VALUES ('workspace-other', 'user-other', 'Other');
      INSERT INTO conversations (id, workspace_id, wa_contact_id)
      VALUES ('conversation-other', 'workspace-other', 'contact-other');
    `);
    assert.throws(
      () => db.prepare(`INSERT INTO lead_records
        (id, workspace_id, conversation_id, stage)
        VALUES ('lead-cross-workspace', 'workspace-leads', 'conversation-other', 'new')`).run(),
      /FOREIGN KEY constraint failed/,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});
