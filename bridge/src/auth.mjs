import { BufferJSON, initAuthCreds, proto } from "baileys";

const INTERNAL = "http://umi.internal";
const TOKEN = process.env.BAILEYS_BRIDGE_TOKEN?.trim() || "";

/** Shared-secret auth on every umi.internal call (P1-1). */
export async function internalFetch(path, init) {
  const headers = new Headers(init?.headers);
  if (TOKEN) headers.set("authorization", `Bearer ${TOKEN}`);
  return fetch(`${INTERNAL}${path}`, { ...init, headers });
}

export function authObjectKey(connectionId, type, id = "") {
  const value = id ? `${type}:${id}` : type;
  return `${connectionId}/state.${Buffer.from(value).toString("base64url")}`;
}

async function request(connectionId, type, id, init) {
  const object = authObjectKey(connectionId, type, id).split("/", 2)[1];
  const response = await internalFetch(`/auth/${connectionId}/${object}`, init);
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

export async function clearAuthState(connectionId) {
  const response = await internalFetch(`/auth/${connectionId}`, { method: "DELETE" });
  if (!response.ok) throw new Error(`auth_clear_${response.status}`);
}

function wrapAppStateKey(type, value) {
  if (type !== "app-state-sync-key" || value == null) return value;
  return value instanceof proto.Message.AppStateSyncKeyData
    ? value
    : proto.Message.AppStateSyncKeyData.fromObject(value);
}

// Auth objects are stored as one document per key type (plus the creds
// document). Baileys uploads up to 812 pre-keys on login; one object per key
// id would fire hundreds of encrypted writes through the outbound binding and
// starve the login handshake. Documents are cached in memory and every
// persistence call is serialized through a single queue per connection.
export async function remoteAuthState(connectionId) {
  const creds = await read(connectionId, "creds") ?? initAuthCreds();
  if (!creds.registered) await write(connectionId, "creds", "", creds);
  const docs = new Map();
  let queue = Promise.resolve();
  const enqueue = (task) => {
    queue = queue.then(task);
    return queue;
  };
  async function doc(type) {
    let entry = docs.get(type);
    if (!entry) {
      entry = { data: (await read(connectionId, type)) ?? {} };
      docs.set(type, entry);
    }
    return entry;
  }
  const saveCreds = (update) => {
    if (update && typeof update === "object") Object.assign(creds, update);
    return enqueue(() => write(connectionId, "creds", "", creds));
  };
  return {
    state: {
      creds,
      keys: {
        async get(type, ids) {
          const { data } = await doc(type);
          return Object.fromEntries(ids.flatMap((id) => {
            const value = data[id];
            return value == null ? [] : [[id, wrapAppStateKey(type, value)]];
          }));
        },
        async set(data) {
          const types = Object.entries(data);
          for (const [type, entries] of types) {
            const entry = await doc(type);
            for (const [id, value] of Object.entries(entries ?? {})) {
              if (value === null) delete entry.data[id];
              else entry.data[id] = value;
            }
          }
          return enqueue(async () => {
            for (const [type] of types) {
              await write(connectionId, type, "", docs.get(type).data);
            }
          });
        },
        async clear() {
          docs.clear();
          await enqueue(() => clearAuthState(connectionId));
        },
      },
    },
    saveCreds,
  };
}
