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

test("key types persist as a single document per type", async () => {
  const originalFetch = globalThis.fetch;
  const puts = [];
  let gets = 0;
  globalThis.fetch = async (url, init = {}) => {
    if (!init.method) {
      gets += 1;
      return new Response(null, { status: 404 });
    }
    if (init.method === "PUT") {
      puts.push({ url: String(url), value: JSON.parse(String(init.body), BufferJSON.reviver) });
      return Response.json({ saved: true });
    }
    return Response.json({ deleted: true });
  };
  try {
    const auth = await remoteAuthState("861fdf4f-6024-4e91-801d-3666dfb56d6b");
    gets = 0;
    puts.length = 0;
    const preKeys = Object.fromEntries(Array.from({ length: 812 }, (_, index) => [
      `${index + 1}`,
      { private: Buffer.from([index % 256]), public: Buffer.from([index % 255]) },
    ]));
    await auth.state.keys.set({ "pre-key": preKeys });
    assert.equal(puts.length, 1, "812 pre-keys must persist in one write");
    assert.match(puts[0].url, /state\.cHJlLWtleQ$/);
    assert.equal(Object.keys(puts[0].value).length, 812);

    gets = 0;
    const values = await auth.state.keys.get("pre-key", ["1", "812", "missing"]);
    assert.deepEqual(Object.keys(values).sort(), ["1", "812"]);
    assert.equal(gets, 0, "cached document must serve reads without new fetches");

    puts.length = 0;
    await auth.state.keys.set({ "pre-key": { "1": null } });
    assert.equal(puts.length, 1);
    assert.equal(Object.keys(puts[0].value).length, 811);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
