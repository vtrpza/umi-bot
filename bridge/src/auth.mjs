import { BufferJSON, initAuthCreds, proto } from "baileys";

const INTERNAL = "http://umi.internal";

export function authObjectKey(connectionId, type, id = "") {
  const value = id ? `${type}:${id}` : type;
  return `${connectionId}/state.${Buffer.from(value).toString("base64url")}`;
}

async function request(connectionId, type, id, init) {
  const object = authObjectKey(connectionId, type, id).split("/", 2)[1];
  const response = await fetch(`${INTERNAL}/auth/${connectionId}/${object}`, init);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`auth_store_${response.status}`);
  return response;
}

async function read(connectionId, type, id = "") {
  const response = await request(connectionId, type, id);
  return response ? JSON.parse(await response.text(), BufferJSON.reviver) : null;
}

async function write(connectionId, type, id, value) {
  await request(connectionId, type, id, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value, BufferJSON.replacer),
  });
}

async function remove(connectionId, type, id) {
  await request(connectionId, type, id, { method: "DELETE" });
}

export async function clearAuthState(connectionId) {
  const response = await fetch(`${INTERNAL}/auth/${connectionId}`, { method: "DELETE" });
  if (!response.ok) throw new Error(`auth_clear_${response.status}`);
}

export async function remoteAuthState(connectionId) {
  const creds = await read(connectionId, "creds") ?? initAuthCreds();
  if (!creds.registered) await write(connectionId, "creds", "", creds);
  let writes = Promise.resolve();
  const saveCreds = (update) => {
    if (update && typeof update === "object") Object.assign(creds, update);
    writes = writes.then(() => write(connectionId, "creds", "", creds));
    return writes;
  };
  return {
    state: {
      creds,
      keys: {
        async get(type, ids) {
          const values = await Promise.all(ids.map((id) => read(connectionId, type, id)));
          return Object.fromEntries(ids.flatMap((id, index) => {
            const value = values[index];
            if (value === null) return [];
            return [[id, type === "app-state-sync-key"
              ? proto.Message.AppStateSyncKeyData.fromObject(value)
              : value]];
          }));
        },
        async set(data) {
          await Promise.all(Object.entries(data).flatMap(([type, entries]) =>
            Object.entries(entries ?? {}).map(([id, value]) => value === null
              ? remove(connectionId, type, id)
              : write(connectionId, type, id, value))
          ));
        },
        async clear() {
          await clearAuthState(connectionId);
        },
      },
    },
    saveCreds,
  };
}
