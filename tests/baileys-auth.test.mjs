import assert from "node:assert/strict";
import test from "node:test";
import { decryptBaileysAuth, encryptBaileysAuth } from "../worker/baileys-auth.ts";

test("AES-256-GCM round-trip binds auth data to connection and object key", async () => {
  const secret = Buffer.alloc(32, 7).toString("base64");
  const clear = new TextEncoder().encode('{"buffer":{"type":"Buffer","data":[1,2,3]}}');
  const encrypted = await encryptBaileysAuth(clear, secret, "connection-a", "creds");
  assert.notDeepEqual(encrypted, clear);
  assert.deepEqual(
    await decryptBaileysAuth(encrypted, secret, "connection-a", "creds"),
    clear,
  );
  await assert.rejects(
    decryptBaileysAuth(encrypted, secret, "connection-b", "creds"),
    /não pôde ser aberto/,
  );
  await assert.rejects(
    decryptBaileysAuth(encrypted, secret, "connection-a", "session"),
    /não pôde ser aberto/,
  );
});
