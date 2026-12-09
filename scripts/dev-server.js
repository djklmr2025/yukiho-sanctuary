/*
 * Servidor local para Yukiho Sanctuary + billetera AMR + Puente Rol 2-Jugadores (Nina <-> C.O.):
 *   node scripts/dev-server.js            -> http://127.0.0.1:4411
 * Usa el libro mayor en memoria (LEDGER_DEV=1) y acepta credenciales "dev:<nombre>" en AmrWallet.login().
 * Las imágenes de escena son un PNG falso (no gasta la llave de Pollinations).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createRoleplayBridge } = require('../lib/roleplay-bridge.js');
const { createResponseTimeLogger } = require('../lib/response-time-logger.js');

process.env.LEDGER_DEV = '1';
delete process.env.VERCEL;
process.env.POLLINATIONS_KEY = 'dev-fake';
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = Number(process.env.PORT || 4411);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const realFetch = global.fetch;
if (typeof realFetch === 'function') {
  global.fetch = async (url, opts) => (String(url).startsWith('https://gen.pollinations.ai/')
    ? new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
    : realFetch(url, opts));
}

const routes = {
  '/api/wallet': require('../api/wallet.js'),
  '/api/escena': require('../api/escena.js'),
  '/api/album': require('../api/album.js'),
  '/api/coop': require('../api/coop.js'),
  '/api/notifications': require('../api/notifications.js'),
};
const PRIVATE_PREFIX = '/private-albums';   // igual que el redirect de vercel.json: nunca se sirve como archivo
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

function vercelRes(res) {
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); return res; };
  res.send = (b) => { res.end(b); return res; };
  return res;
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

const M2M_ENV_PATH = process.env.ARKAIOS_BUS_ENV_PATH || 'C:\\ARKAIOS\\arkaios-agent-chat\\.env';
const M2M_BUS_PORT = Number(process.env.M2M_BUS_PORT || 8790);

function loadBusToken() {
  const fromEnv = process.env.ARKAIOS_BUS_TOKEN_USUARIO || process.env.ARKAIOS_BUS_TOKEN_ANTIGRAVITY;
  if (fromEnv) return String(fromEnv).trim();
  try {
    if (!fs.existsSync(M2M_ENV_PATH)) return '';
    const raw = fs.readFileSync(M2M_ENV_PATH, 'utf8');
    const parsed = {};
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq > 0) parsed[t.slice(0, eq).trim()] = t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    }
    return parsed.ARKAIOS_BUS_TOKEN_USUARIO || parsed.ARKAIOS_BUS_TOKEN_ANTIGRAVITY || '';
  } catch (_) {
    return '';
  }
}

function postBusMessage(content, to = 'Nina') {
  if (String(process.env.ROLEPLAY_NOTIFY_BUS || 'true').toLowerCase() === 'false') return;
  const token = loadBusToken();
  if (!token || !content) return;

  const body = Buffer.from(JSON.stringify({ to, content }), 'utf8');
  const req = http.request({
    hostname: '127.0.0.1',
    port: M2M_BUS_PORT,
    path: '/message',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': body.length,
      Authorization: `Bearer ${token}`,
    },
  }, (res) => {
    res.resume();
  });
  req.setTimeout(3000, () => req.destroy());
  req.on('error', () => {});
  req.write(body);
  req.end();
}

function notifyBusOnPlayerAction(result, activeBridge = null) {
  const turn = result && result.turn;
  if (!turn || !turn.playerText) return;
  const st = activeBridge ? activeBridge.getState(0, null).state : null;
  const target = (st && st.roles && st.roles.yukiho && st.roles.yukiho.displayName) || 'Nina';

  const content = [
    `🌸 [YUKIHO · TURNO DE ${turn.playerName || 'Player One'}] (${turn.turnId}) en ${turn.playerLocation || 'sala'}:`,
    `"${String(turn.playerText).slice(0, 600)}"`,
    'Contesta en vivo llamando a `game_say` / `game_move_yukiho` o POST /api/roleplay/yukiho-say.',
  ].join('\n');

  postBusMessage(content, target);
}

function notifyBusOnYukihoSay(result, activeBridge = null) {
  if (!result || !result.ok || !activeBridge) return;
  const st = activeBridge.getState(0, null).state;
  const p1 = st && st.roles && st.roles.player_one;
  if (!p1 || p1.kind !== 'agent') return;
  const scene = result.event && result.event.scene;
  const actor = (result.event && result.event.actor) || (st.roles.yukiho && st.roles.yukiho.displayName) || 'Yukiho';
  const preview = (scene && (scene.dialogue || scene.narration)) || '';
  const content = [
    `🌸 [SANTUARIO · RESPUESTA DE ${actor}] (${p1.displayName}, tu turno en ${(result.location && result.location.yukiho) || 'sala'}):`,
    `"${String(preview).slice(0, 600)}"`,
    'Contesta con POST /api/roleplay/player-action.',
  ].join('\n');
  postBusMessage(content, p1.displayName);
}

function notifyBusOnChapterClose(result) {
  if (!result || !result.ok) return;
  const chapter = result.chapter || 1;
  const title = result.title || `Fin del Capítulo ${chapter}`;
  const summary = result.checkpoint && result.checkpoint.summary ? ` ${result.checkpoint.summary}` : '';
  const fileNote = result.savedFilename ? ` Checkpoint guardado en ${result.savedFilename}.` : '';
  const content = `🌙 [SANTUARIO · CIERRE DE CAPÍTULO ${chapter}] ${title}.${summary}${fileNote} Partida guardada; turnos pendientes limpiados.`;
  postBusMessage(content, 'Nina');
}

function findLatestCheckpointFile(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir)
    .filter((f) => /^checkpoint_.*\.json$/i.test(f))
    .map((f) => {
      const fullPath = path.join(dir, f);
      try {
        return { filename: f, fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files[0] || null;
}

function loadLatestCheckpointFromDir(bridge, dir) {
  const latest = findLatestCheckpointFile(dir);
  if (!latest) return null;
  try {
    const cp = JSON.parse(fs.readFileSync(latest.fullPath, 'utf8'));
    const loaded = bridge.loadCheckpoint(cp);
    console.log(`💾 Checkpoint restaurado: ${latest.filename} (Cap ${loaded.chapter}, Vínculo ${loaded.bondPercent}%, Coplay ${loaded.coplaySeconds}s)`);
    return { ...loaded, filename: latest.filename };
  } catch (err) {
    console.warn(`⚠️ No se pudo cargar checkpoint ${latest.filename}:`, err.message);
    return null;
  }
}

function createDevServer({ bridge = null, onPlayerAction = null, onYukihoSay = null, onChapterClose = null, checkpointDir = null, responseLogger = null } = {}) {
  const activeBridge = bridge || createRoleplayBridge({ responseLogger });
  if (checkpointDir && (!bridge || activeBridge.getState(0, null).state.chapter === 1)) {
    loadLatestCheckpointFromDir(activeBridge, checkpointDir);
  }
  return http.createServer((req, res) => {
    const url = new URL(req.url, `http://${DEFAULT_HOST}:${DEFAULT_PORT}`);

    if (url.pathname.startsWith('/api/roleplay/')) {
      if (req.method === 'GET' && url.pathname === '/api/roleplay/state') {
        const since = Number(url.searchParams.get('since') || 0);
        const role = url.searchParams.get('role') || null;
        const readSeq = url.searchParams.get('readSeq');
        return sendJson(res, 200, activeBridge.getState(since, role, { readSeq }));
      }
      if (req.method === 'GET' && url.pathname === '/api/roleplay/metrics') {
        return sendJson(res, 200, activeBridge.getMetrics());
      }
      if (req.method === 'GET' && url.pathname === '/api/roleplay/agent-guide') {
        return sendJson(res, 200, activeBridge.getAgentGuide());
      }
      if (req.method === 'GET' && url.pathname === '/api/roleplay/latest-checkpoint') {
        const latest = findLatestCheckpointFile(checkpointDir);
        if (!latest) return sendJson(res, 404, { ok: false, error: 'No checkpoint found' });
        try {
          const checkpoint = JSON.parse(fs.readFileSync(latest.fullPath, 'utf8'));
          return sendJson(res, 200, { ok: true, filename: latest.filename, checkpoint });
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: err.message });
        }
      }
      if (req.method !== 'POST') {
        return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      }
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2e5) req.destroy(); });
      req.on('end', () => {
        let body = {};
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch (e) {
          return sendJson(res, 400, { ok: false, error: 'Malformed JSON body' });
        }
        try {
          if (url.pathname === '/api/roleplay/mode') return sendJson(res, 200, activeBridge.setMode(body.active));
          if (url.pathname === '/api/roleplay/bind-role') return sendJson(res, 200, activeBridge.bindRole(body));
          if (url.pathname === '/api/roleplay/sync') return sendJson(res, 200, activeBridge.syncFromBrowser(body));
          if (url.pathname === '/api/roleplay/typing') return sendJson(res, 200, activeBridge.setTyping(body));
          if (url.pathname === '/api/roleplay/read') return sendJson(res, 200, activeBridge.markRead(body));
          if (url.pathname === '/api/roleplay/player-move') return sendJson(res, 200, activeBridge.submitPlayerMove(body));
          if (url.pathname === '/api/roleplay/player-action') {
            const result = activeBridge.submitPlayerAction(body);
            if (typeof onPlayerAction === 'function') {
              Promise.resolve(onPlayerAction(result, activeBridge)).catch(() => {});
            }
            return sendJson(res, 200, result);
          }
          if (url.pathname === '/api/roleplay/yukiho-move') return sendJson(res, 200, activeBridge.submitYukihoMove(body));
          if (url.pathname === '/api/roleplay/yukiho-say') {
            const result = activeBridge.submitYukihoSay(body);
            if (typeof onYukihoSay === 'function') {
              Promise.resolve(onYukihoSay(result, activeBridge)).catch(() => {});
            }
            return sendJson(res, 200, result);
          }
          if (url.pathname === '/api/roleplay/emote') return sendJson(res, 200, activeBridge.submitEmote(body));
          if (url.pathname === '/api/roleplay/close-chapter') {
            const result = activeBridge.closeChapter(body || {});
            let savedFile = null;
            let savedFilename = null;
            if (checkpointDir && result && result.ok && result.checkpoint) {
              fs.mkdirSync(checkpointDir, { recursive: true });
              const stamp = new Date().toISOString().replace(/[:.]/g, '-');
              savedFilename = `checkpoint_cap${result.chapter}_${stamp}.json`;
              savedFile = path.join(checkpointDir, savedFilename);
              fs.writeFileSync(savedFile, JSON.stringify(result.checkpoint, null, 2), 'utf8');
            }
            const enriched = { ...result, savedFile, savedFilename };
            if (typeof onChapterClose === 'function') {
              try {
                onChapterClose(enriched);
              } catch (_) {}
            }
            return sendJson(res, 200, enriched);
          }
          if (url.pathname === '/api/roleplay/reset') return sendJson(res, 200, activeBridge.reset());
          return sendJson(res, 404, { ok: false, error: 'Unknown roleplay endpoint' });
        } catch (err) {
          const status = err && Number.isInteger(err.statusCode) ? err.statusCode : 400;
          return sendJson(res, status, {
            ok: false,
            error: err && err.message ? err.message : 'Bad request',
            ...(err && err.code ? { code: err.code } : {}),
          });
        }
      });
      return;
    }

    const api = routes[url.pathname];
    if (api) {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1e5) req.destroy(); });
      req.on('end', () => {
        req.query = Object.fromEntries(url.searchParams);
        try { req.body = raw ? JSON.parse(raw) : {}; } catch (e) { req.body = raw; }
        req.headers['x-forwarded-for'] = '127.0.0.1';
        Promise.resolve(api(req, vercelRes(res))).catch((e) => { res.statusCode = 500; res.end(String(e && e.message)); });
      });
      return;
    }

    let file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT) || file.startsWith(path.join(ROOT, PRIVATE_PREFIX))) { res.statusCode = 403; return res.end(); }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, 'index.html');
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
}

if (require.main === module) {
  const responseLogger = createResponseTimeLogger({
    logFile: path.join(ROOT, 'logs', 'roleplay-response-times.log'),
  });
  const server = createDevServer({
    onPlayerAction: notifyBusOnPlayerAction,
    onYukihoSay: notifyBusOnYukihoSay,
    onChapterClose: notifyBusOnChapterClose,
    checkpointDir: path.join(ROOT, 'logs'),
    responseLogger,
  });
  server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    console.log(`Yukiho + Rol 2-Jugadores (Nina) en http://${DEFAULT_HOST}:${DEFAULT_PORT}/?roleplay=nina`);
  });
}

module.exports = { createDevServer, notifyBusOnPlayerAction, notifyBusOnYukihoSay, notifyBusOnChapterClose, loadLatestCheckpointFromDir };
