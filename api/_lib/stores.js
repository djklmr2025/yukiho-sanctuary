/*
 * Stores para el libro mayor: memoria (pruebas y servidor local) y Firestore (Vercel, Admin SDK).
 * Interfaz: runTransaction(async (tx) => { await tx.get(path); tx.set(path, data); })
 * En Firestore todas las lecturas van antes que las escrituras; ledger.js respeta ese orden.
 */
function createMemoryStore(initial = {}) {
  const docs = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]));
  let chain = Promise.resolve();
  return {
    docs,
    async get(p) {
      return docs.has(p) ? structuredClone(docs.get(p)) : null;
    },
    runTransaction(fn) {
      const run = chain.then(async () => {
        const writes = new Map();
        const tx = {
          get: async (p) => (docs.has(p) ? structuredClone(docs.get(p)) : null),
          set: (p, d) => { writes.set(p, structuredClone(d)); },
        };
        const out = await fn(tx);
        for (const [p, d] of writes) docs.set(p, d);
        return out;
      });
      chain = run.catch(() => {});
      return run;
    },
  };
}

const crypto = require('crypto');

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { nullValue: null };
    return Number.isInteger(val) && Number.isSafeInteger(val)
      ? { integerValue: String(val) }
      : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFirestoreValue) } };
  if (typeof val === 'object') return { mapValue: { fields: toFirestoreFields(val) } };
  return { stringValue: String(val) };
}

function toFirestoreFields(obj) {
  const fields = {};
  if (!obj || typeof obj !== 'object') return fields;
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  return fields;
}

function fromFirestoreValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return String(v.stringValue);
  if ('timestampValue' in v) return String(v.timestampValue);
  if ('arrayValue' in v) {
    const vals = (v.arrayValue && v.arrayValue.values) || [];
    return vals.map(fromFirestoreValue);
  }
  if ('mapValue' in v) {
    return fromFirestoreFields((v.mapValue && v.mapValue.fields) || {});
  }
  return null;
}

function fromFirestoreFields(fields) {
  const out = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

function encodeDocPath(p) {
  return String(p || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

let firestoreStore = null;
function getFirestoreStore() {
  if (firestoreStore) return firestoreStore;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  const database = process.env.LEDGER_DATABASE || '(default)';   // proyecto Firebase aparte: yukiho-ledger
  if (!raw) throw new Error('falta FIREBASE_SERVICE_ACCOUNT');
  const sa = JSON.parse(raw);
  const projectId = sa.project_id;
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const docPrefix = `projects/${projectId}/databases/${database}/documents`;
  const docsBase = `https://firestore.googleapis.com/v1/${docPrefix}`;

  let cachedToken = null;
  let tokenExpiresAt = 0;

  async function getAccessToken() {
    const nowSec = Math.floor(Date.now() / 1000);
    if (cachedToken && nowSec < tokenExpiresAt - 300) return cachedToken;
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    })).toString('base64url');
    const signInput = `${header}.${payload}`;
    const sig = crypto.createSign('RSA-SHA256').update(signInput).sign(sa.private_key, 'base64url');
    const assertion = `${signInput}.${sig}`;
    const res = await fetch(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      throw new Error(`OAuth token error (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
    }
    const json = await res.json();
    cachedToken = json.access_token;
    tokenExpiresAt = nowSec + Number(json.expires_in || 3600);
    return cachedToken;
  }

  async function restJson(url, method, token, body = null) {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== null ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) {}
    return { status: res.status, ok: res.ok, data, text };
  }

  firestoreStore = {
    async get(p) {
      const token = await getAccessToken();
      const r = await restJson(`${docsBase}/${encodeDocPath(p)}`, 'GET', token);
      if (r.status === 404) return null;
      if (!r.ok) {
        throw new Error(`Firestore get failed (HTTP ${r.status}): ${r.text}`);
      }
      return fromFirestoreFields((r.data && r.data.fields) || {});
    },
    async runTransaction(fn) {
      const token = await getAccessToken();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const begin = await restJson(`${docsBase}:beginTransaction`, 'POST', token, { options: { readWrite: {} } });
        if (!begin.ok || !begin.data || !begin.data.transaction) {
          throw new Error(`Firestore beginTransaction failed (HTTP ${begin.status}): ${begin.text}`);
        }
        const txId = begin.data.transaction;
        const writes = new Map();
        const tx = {
          async get(p) {
            if (writes.has(p)) return structuredClone(writes.get(p));
            const r = await restJson(`${docsBase}/${encodeDocPath(p)}?transaction=${encodeURIComponent(txId)}`, 'GET', token);
            if (r.status === 404) return null;
            if (!r.ok) {
              throw new Error(`Firestore tx.get failed (HTTP ${r.status}): ${r.text}`);
            }
            return fromFirestoreFields((r.data && r.data.fields) || {});
          },
          set(p, d) {
            writes.set(p, structuredClone(d));
          },
        };
        let out;
        try {
          out = await fn(tx);
        } catch (err) {
          restJson(`${docsBase}:rollback`, 'POST', token, { transaction: txId }).catch(() => {});
          throw err;
        }
        if (writes.size === 0) {
          restJson(`${docsBase}:rollback`, 'POST', token, { transaction: txId }).catch(() => {});
          return out;
        }
        const commitWrites = [];
        for (const [p, d] of writes.entries()) {
          commitWrites.push({
            update: {
              name: `${docPrefix}/${p}`,
              fields: toFirestoreFields(d),
            },
          });
        }
        const committed = await restJson(`${docsBase}:commit`, 'POST', token, {
          transaction: txId,
          writes: commitWrites,
        });
        if (committed.status === 409 && attempt < 3) continue;
        if (!committed.ok) {
          throw new Error(`Firestore commit failed (HTTP ${committed.status}): ${committed.text}`);
        }
        return out;
      }
      throw new Error('Firestore transaction aborted after retries');
    },
  };
  return firestoreStore;
}

// Servidor local de pruebas: LEDGER_DEV=1 fuera de Vercel usa memoria.
let devStore = null;
function getStore() {
  if (process.env.LEDGER_DEV === '1' && !process.env.VERCEL) return (devStore = devStore || createMemoryStore());
  return getFirestoreStore();
}

module.exports = { createMemoryStore, getFirestoreStore, getStore, toFirestoreFields, fromFirestoreFields };

// Instancia compartida del libro mayor (las pruebas la reemplazan con _setLedger).
let ledgerOverride = null;
// Saldo del sistema viejo: documento users/usr_* de la base compartida de arkaios-world, leído por la API REST
// pública (sus reglas permiten leer un documento, no listar). null = no existe; un error de red corta la operación
// para no perder la importación.
const LEGACY_URL = 'https://firestore.googleapis.com/v1/projects/arkaios-world/databases/'
  + `${process.env.LEGACY_DATABASE || 'ai-studio-arkaioscentralbu-6a109dde-5c44-4c0a-8ce7-4afaa1c95d6c'}/documents/users/`;
const LEGACY_KEY = process.env.LEGACY_API_KEY || 'AIzaSyD-ceCiJPVnLlepVBcMBhLABJEC771uypM';

async function legacyBalance(email, fetchImpl = fetch) {
  if (!email) return null;
  const { legacyDocId } = require('./ledger.js');
  const r = await fetchImpl(`${LEGACY_URL}${legacyDocId(email)}?key=${LEGACY_KEY}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`saldo viejo no disponible (HTTP ${r.status})`);
  const f = (await r.json()).fields || {};
  const num = (v) => (v ? Number(v.integerValue ?? v.doubleValue ?? 0) : 0);
  const total = Math.floor(num(f.amrBlue) + num(f.amrDorado));
  return Number.isFinite(total) && total >= 0 ? total : null;
}

function getLedger() {
  if (ledgerOverride) return ledgerOverride;
  const dev = process.env.LEDGER_DEV === '1' && !process.env.VERCEL;
  return require('./ledger.js').createLedger(getStore(), dev ? {} : { legacyBalance });
}
module.exports.legacyBalance = legacyBalance;
module.exports.getLedger = getLedger;
module.exports._setLedger = (l) => { ledgerOverride = l; };
