import { BufferJSON, initAuthCreds, proto } from "baileys";

const INTERNAL = "http://umi.internal";
const TOKEN = process.env.BAILEYS_BRIDGE_TOKEN?.trim() || "";
const INTERNAL_TIMEOUT_MS = 15_000;

/** Shared-secret auth on every umi.internal call (P1-1). */
export async function internalFetch(path, init = {}) {
  const headers = new Headers(init?.headers);
  if (TOKEN) headers.set("authorization", `Bearer ${TOKEN}`);
  const signal = init.signal ?? AbortSignal.timeout(INTERNAL_TIMEOUT_MS);
  return fetch(`${INTERNAL}${path}`, { ...init, headers, signal });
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
  const loading = new Map();
  let queue = Promise.resolve();
  let closed = false;
  let clearPromise = null;
  const enqueue = (task) => {
    const run = queue.catch(() => undefined).then(task);
    queue = run.catch(() => undefined);
    return run;
  };
  async function doc(type) {
    if (closed) return { data: {} };
    let entry = docs.get(type);
    if (!entry) {
      const pending = loading.get(type);
      if (pending) return pending;
      const load = (async () => {
        const loaded = { data: (await read(connectionId, type)) ?? {} };
        if (!closed) docs.set(type, loaded);
        return loaded;
      })();
      loading.set(type, load);
      try {
        entry = await load;
      } finally {
        if (loading.get(type) === load) loading.delete(type);
      }
    }
    return entry;
  }
  const saveCreds = (update) => {
    if (closed) return Promise.resolve();
    if (update && typeof update === "object") Object.assign(creds, update);
    return enqueue(() => closed ? undefined : write(connectionId, "creds", "", creds));
  };
  const retire = async () => {
    closed = true;
    docs.clear();
    loading.clear();
    await queue;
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
          if (closed) return;
          const types = Object.entries(data);
          const pendingEntries = [];
          for (const [type, values] of types) {
            const entry = await doc(type);
            for (const [id, value] of Object.entries(values ?? {})) {
              if (value === null) delete entry.data[id];
              else entry.data[id] = value;
            }
            pendingEntries.push([type, entry.data]);
          }
          if (closed) return;
          return enqueue(async () => {
            if (closed) return;
            for (const [type, value] of pendingEntries) {
              await write(connectionId, type, "", value);
            }
          });
        },
        async clear() {
          if (clearPromise) return clearPromise;
          closed = true;
          docs.clear();
          loading.clear();
          const attempt = enqueue(() => clearAuthState(connectionId));
          clearPromise = attempt.catch((error) => {
            clearPromise = null;
            throw error;
          });
          return clearPromise;
        },
      },
    },
    saveCreds,
    retire,
  };
}
