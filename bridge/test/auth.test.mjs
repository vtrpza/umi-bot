import assert from "node:assert/strict";
import test from "node:test";
import { BufferJSON } from "baileys";
import { authObjectKey, remoteAuthState } from "../src/auth.mjs";

test("auth objects stay isolated per connection and preserve binary values", () => {
  assert.notEqual(authObjectKey("connection-a", "session", "same"), authObjectKey("connection-b", "session", "same"));
  const original = {
    buffer: Buffer.from([1, 2, 3]),
    bytes: Uint8Array.from([4, 5, 6]),
  };
  const restored = JSON.parse(JSON.stringify(original, BufferJSON.replacer), BufferJSON.reviver);
  assert.deepEqual([...restored.buffer], [1, 2, 3]);
  assert.deepEqual([...restored.bytes], [4, 5, 6]);
});

test("creds.update is merged before remote persistence", async () => {
  const originalFetch = globalThis.fetch;
  const saved = [];
  globalThis.fetch = async (_url, init = {}) => {
    if (!init.method) return new Response(null, { status: 404 });
    if (init.method === "PUT") {
      saved.push(JSON.parse(String(init.body), BufferJSON.reviver));
      return Response.json({ saved: true });
    }
    return Response.json({ deleted: true });
  };
  try {
    const auth = await remoteAuthState("861fdf4f-6024-4e91-801d-3666dfb56d6b");
    await auth.saveCreds({ me: { id: "5511999999999:1@s.whatsapp.net" } });
    assert.equal(saved.at(-1).me.id, "5511999999999:1@s.whatsapp.net");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
