'use strict';

const fs = require('fs');
const path = require('path');

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'inicio';
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs}h ${String(remMins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

function sanitizeText(value, maxLen = 120) {
  return String(value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function createStatsBucket() {
  return {
    turns: 0,
    measuredTurns: 0,
    totalResponseMs: 0,
    minResponseMs: null,
    maxResponseMs: null,
    lastResponseMs: null,
    lastResponseHuman: null,
    lastAt: null,
  };
}

function updateBucket(bucket, responseMs, isoAt) {
  bucket.turns += 1;
  bucket.lastAt = isoAt;
  if (Number.isFinite(responseMs) && responseMs >= 0) {
    const cleanMs = Math.round(responseMs);
    bucket.measuredTurns += 1;
    bucket.totalResponseMs += cleanMs;
    bucket.lastResponseMs = cleanMs;
    bucket.lastResponseHuman = formatDuration(cleanMs);
    bucket.minResponseMs = bucket.minResponseMs === null ? cleanMs : Math.min(bucket.minResponseMs, cleanMs);
    bucket.maxResponseMs = bucket.maxResponseMs === null ? cleanMs : Math.max(bucket.maxResponseMs, cleanMs);
  }
}

function summarizeBucket(bucket) {
  const avgResponseMs = bucket.measuredTurns > 0
    ? Math.round(bucket.totalResponseMs / bucket.measuredTurns)
    : null;
  return {
    turns: bucket.turns,
    measuredTurns: bucket.measuredTurns,
    avgResponseMs,
    avgResponseHuman: avgResponseMs !== null ? formatDuration(avgResponseMs) : null,
    minResponseMs: bucket.minResponseMs,
    minResponseHuman: bucket.minResponseMs !== null ? formatDuration(bucket.minResponseMs) : null,
    maxResponseMs: bucket.maxResponseMs,
    maxResponseHuman: bucket.maxResponseMs !== null ? formatDuration(bucket.maxResponseMs) : null,
    lastResponseMs: bucket.lastResponseMs,
    lastResponseHuman: bucket.lastResponseHuman,
    lastAt: bucket.lastAt,
  };
}

function createResponseTimeLogger({
  logFile = null,
  now = Date.now,
  maxRecent = 50,
} = {}) {
  let stats = {
    player: createStatsBucket(),
    agent: createStatsBucket(),
  };
  let recent = [];
  let dirReady = false;

  function ensureHeader() {
    if (!logFile) return;
    if (!dirReady) {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      dirReady = true;
    }
    if (!fs.existsSync(logFile) || fs.statSync(logFile).size === 0) {
      const header = [
        '# ARKAIOS Roleplay Response-Time History (.log)',
        '# timestamp_iso | role | actor | turnId | response_ms | response_human | chapter | bond | preview',
        '',
      ].join('\n');
      fs.appendFileSync(logFile, header, 'utf8');
    }
  }

  function record({
    role,
    actor,
    turnId = null,
    responseMs = null,
    at = null,
    chapter = null,
    bond = null,
    preview = '',
  } = {}) {
    const key = role === 'agent' ? 'agent' : 'player';
    const tsMs = at ? Date.parse(at) : Number(now());
    const isoAt = Number.isFinite(tsMs) ? new Date(tsMs).toISOString() : new Date(Number(now())).toISOString();
    const cleanMs = Number.isFinite(responseMs) && responseMs >= 0 ? Math.round(responseMs) : null;
    const human = cleanMs !== null ? formatDuration(cleanMs) : 'inicio';

    updateBucket(stats[key], cleanMs, isoAt);

    const entry = {
      at: isoAt,
      role: key,
      actor: sanitizeText(actor || (key === 'agent' ? 'Nina (Yukiho)' : 'Jugador'), 60),
      turnId: turnId ? sanitizeText(turnId, 48) : null,
      responseMs: cleanMs,
      responseHuman: human,
      chapter: chapter !== null && chapter !== undefined ? Number(chapter) : null,
      bond: bond !== null && bond !== undefined ? Number(bond) : null,
      preview: sanitizeText(preview, 100),
    };

    recent.push(entry);
    if (recent.length > maxRecent) {
      recent = recent.slice(-maxRecent);
    }

    if (logFile) {
      ensureHeader();
      const line = [
        entry.at,
        entry.role === 'agent' ? 'NINA' : 'PLAYER',
        entry.actor,
        entry.turnId || '-',
        entry.responseMs !== null ? `${entry.responseMs}ms` : '-',
        entry.responseHuman,
        entry.chapter !== null ? `ch=${entry.chapter}` : 'ch=-',
        entry.bond !== null ? `bond=${entry.bond}%` : 'bond=-',
        entry.preview ? JSON.stringify(entry.preview) : '""',
      ].join(' | ') + '\n';
      fs.appendFileSync(logFile, line, 'utf8');
    }

    return entry;
  }

  function getMetrics() {
    return {
      logFile: logFile || null,
      player: summarizeBucket(stats.player),
      nina: summarizeBucket(stats.agent),
      recent: recent.slice(),
    };
  }

  function reset() {
    stats = {
      player: createStatsBucket(),
      agent: createStatsBucket(),
    };
    recent = [];
  }

  return {
    record,
    getMetrics,
    reset,
  };
}

module.exports = {
  formatDuration,
  createResponseTimeLogger,
};
