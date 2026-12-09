/*
 * ARKAIOS · Cliente del Puente Rol Local 2-Jugadores (C.O. = jugador <-> Nina = Yukiho).
 * Se comunica únicamente con http://127.0.0.1:4411/api/roleplay/* y anima el mapa pixel art
 * mediante window.ApartmentMap. Mantiene aislamiento total de colecciones privadas.
 */
(function () {
  const ROOM_LABELS = {
    sala: '🛋️ Sala',
    comedor: '🍽️ Comedor',
    cocina: '🍵 Cocina',
    terraza: '🌧️ Terraza',
    recamara: '🛏️ Recámara',
    bano_tina: '🛁 Baño (Tina)',
    bano_recamara: '🚿 Baño Privado',
    azotehuela: '🧺 Azotehuela',
  };

  const PLAYER_MOVE_PATTERNS = [
    ['bano_recamara', /\bba[ñn]o\s+(?:de\s+(?:la|tu|su)\s+rec[aá]mara|privado)\b/i],
    ['bano_tina', /\b(?:bano_tina|ba[ñn]o\s+con\s+tina|tina|ba[ñn]era|regadera|ducha|ba[ñn]o)\b/i],
    ['recamara', /\b(?:rec[aá]mara|habitaci[oó]n|dormitorio|(?:mi|tu|su|el|al)\s+cuarto)\b/i],
    ['azotehuela', /\b(?:azotehuela|lavander[ií]a|lavadero)\b/i],
    ['cocina', /\b(?:cocina)\b/i],
    ['terraza', /\b(?:terraza|balc[oó]n)\b/i],
    ['comedor', /\b(?:comedor|mesa\s+de\s+comedor|desayunar|cenar|almorzar)\b/i],
    ['sala', /\b(?:sala)\b/i],
  ];
  const PLAYER_STANDALONE_MOVE_RE = /^\s*(?:a\s+la|al|a|hacia\s+la|hacia\s+el)?\s*(sala|comedor|cocina|terraza|balc[oó]n|rec[aá]mara|habitaci[oó]n|dormitorio|cuarto|azotehuela|ba[ñn]o(?:\s+(?:privado|con\s+tina|de\s+(?:la|tu|su)\s+rec[aá]mara))?)\s*[.!]?\s*$/i;
  const PLAYER_MOVE_VERB_RE = /\b(?:voy|me\s+voy|vamos|paso|me\s+paso|proceder[eé]?|me\s+retiro|retiro|entro|entramos|camino|caminamos|vuelvo|regreso|me\s+acerco|acerc[oó]|subo|bajo|salgo|me\s+meto|ir[eé]?|yendo|fui|muevo|moverme|te\s+(?:preparo|hago|traigo|sirvo)[^.?!]{0,40}\s+en\s+(?:la|el))\b/i;
  const PLAYER_MOVE_NEG_RE = /\b(?:no\s+(?:voy|vayas|vamos|me\s+voy|entres|entro|quiero\s+ir|ir[eé]|regreso|paso)|sin\s+ir|mejor\s+no|ni\s+ir)\b/i;

  function detectPlayerMoveIntent(text) {
    const raw = String(text || '').trim();
    if (!raw || PLAYER_MOVE_NEG_RE.test(raw)) return null;
    if (!PLAYER_MOVE_VERB_RE.test(raw) && !PLAYER_STANDALONE_MOVE_RE.test(raw)) return null;
    for (const [room, re] of PLAYER_MOVE_PATTERNS) {
      if (re.test(raw)) return room;
    }
    return null;
  }

  let active = false;
  let lastSeq = 0;
  let pollTimer = null;
  let coplayTickTimer = null;
  let pollingInFlight = false;
  let pendingLocalText = null;
  let pendingSinceMs = null;
  let waitingOnNina = false;
  let statusNotice = 'Listo · Rol con Nina desactivado.';
  let roles = {
    player_one: { displayName: 'Player One', originGender: 'masculino', kind: 'agent' },
    yukiho: { displayName: 'Nina', originGender: 'femenino', kind: 'agent' },
  };
  let presence = {
    playerOnline: true,
    agentOnline: false,
    bothOnline: false,
    coplaySeconds: 0,
    status: 'waiting_agent',
  };
  let chatStatus = {
    playerMessageReceipt: 'none',
    ninaMessageReceipt: 'none',
    playerTyping: false,
  };
  let lastTypingSentAt = 0;
  let lastTypingFlag = false;
  let typingIdleTimer = null;
  let typingTrackerBound = false;
  let autoPlayActionClips = true;
  try {
    const savedAuto = localStorage.getItem('yukiho_autoplay_clips');
    if (savedAuto === '0') autoPlayActionClips = false;
  } catch (_) {}
  let latestActionClip = null;
  const lastPlayedClipAt = {};

  function maybeTriggerActionClip(text, roomKey = null, forceOpen = false) {
    if (!window.ApartmentMap || typeof window.ApartmentMap.detectActionClip !== 'function') return null;
    const clip = window.ApartmentMap.detectActionClip(text, roomKey);
    if (!clip) return null;
    latestActionClip = clip;
    const nowMs = Date.now();
    const lastMs = lastPlayedClipAt[clip.id] || 0;
    if (forceOpen || (autoPlayActionClips && (nowMs - lastMs) > 90000)) {
      lastPlayedClipAt[clip.id] = nowMs;
      if (typeof window.ApartmentMap.playActionClip === 'function') {
        window.ApartmentMap.playActionClip(clip);
      }
    }
    renderHud();
    return clip;
  }

  function isLocalServerOrigin() {
    return window.location.protocol === 'http:' || window.location.protocol === 'https:';
  }

  function isLoopbackHost() {
    const h = window.location.hostname;
    return h === '127.0.0.1' || h === 'localhost';
  }

  function formatCoplay(totalSeconds) {
    const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}h ${mm}m ${ss}s` : `${mm}:${ss}`;
  }

  function sendTypingState(isTyping, draftLength = 0) {
    if (!active || !isLocalServerOrigin()) return;
    const nowMs = Date.now();
    const flag = Boolean(isTyping);
    if (flag === lastTypingFlag && (!flag || (nowMs - lastTypingSentAt) < 2000)) {
      return;
    }
    lastTypingFlag = flag;
    lastTypingSentAt = nowMs;
    fetch('/api/roleplay/typing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'player', typing: flag, draftLength }),
      cache: 'no-store',
    }).catch(() => {});
  }

  function bindTypingTracker() {
    if (typingTrackerBound) return;
    const inputEl = document.getElementById('customInput');
    if (inputEl) {
      typingTrackerBound = true;
      inputEl.addEventListener('input', () => {
        if (!active) return;
        const val = String(inputEl.value || '').trim();
        if (typingIdleTimer) clearTimeout(typingIdleTimer);
        if (!val) {
          sendTypingState(false, 0);
          return;
        }
        sendTypingState(true, val.length);
        typingIdleTimer = setTimeout(() => sendTypingState(false, 0), 4000);
      });
      inputEl.addEventListener('blur', () => {
        if (typingIdleTimer) clearTimeout(typingIdleTimer);
        sendTypingState(false, 0);
      });
    }
    const refreshOnReturn = () => {
      if (!active || !isLocalServerOrigin()) return;
      if (lastSeq > 0) {
        fetch('/api/roleplay/read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role: 'player', seq: lastSeq }),
          cache: 'no-store',
        }).catch(() => {});
      }
      pollOnce();
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshOnReturn();
    });
    window.addEventListener('focus', refreshOnReturn);
  }

  function updatePendingWaitEl() {
    const textEl = document.getElementById('rpPendingWaitText');
    const dotEl = document.getElementById('rpPendingWaitDot');
    if (!textEl) return;
    const since = pendingSinceMs || Date.now();
    const elapsed = formatCoplay(Math.max(0, Math.floor((Date.now() - since) / 1000)));
    if (chatStatus.playerMessageReceipt === 'seen' && presence.agentOnline) {
      if (dotEl) dotEl.className = 'rp-typing-dot';
      textEl.textContent = `✓✓ Nina (Yukiho) ya lo vio · respondiendo... (${elapsed})`;
    } else if (presence.agentOnline) {
      if (dotEl) dotEl.className = 'rp-typing-dot';
      textEl.textContent = `✓ Entregado · Nina (Yukiho) conectada · esperando lectura... (${elapsed})`;
    } else {
      if (dotEl) dotEl.className = 'rp-typing-dot is-wait';
      textEl.textContent = `✓ Entregado al puente y al Bus · esperando que Nina lo lea... (${elapsed})`;
    }
  }

  function roleBadgeText(slotObj, fallbackName) {
    const icon = (slotObj && slotObj.kind === 'agent') ? '🤖 ' : '';
    const gIcon = (slotObj && (slotObj.characterGender || slotObj.originGender) === 'femenino') ? '♀️' : '♂️';
    const name = (slotObj && (slotObj.characterName || slotObj.displayName)) || fallbackName;
    return `${icon}${gIcon} ${name}`;
  }

  function updateCoplayTimerEl() {
    const p1 = roles.player_one || { displayName: 'Player One', originGender: 'masculino', kind: 'agent' };
    const p2 = roles.yukiho || { displayName: 'Nina', originGender: 'femenino', kind: 'agent' };
    const pPill = document.getElementById('rpPlayerPill');
    if (pPill) {
      pPill.className = 'rp-pill' + (presence.playerOnline ? ' is-on' : '');
      pPill.textContent = (presence.playerOnline ? '🟢 ' : '⚪ ') + roleBadgeText(p1, 'Player One') + (presence.playerOnline ? '' : ' desconectado');
    }
    const aPill = document.getElementById('rpAgentPill');
    if (aPill) {
      aPill.className = 'rp-pill' + (presence.agentOnline ? ' is-on' : '');
      aPill.textContent = (presence.agentOnline ? '🟢 ' : '⏳ ') + roleBadgeText(p2, 'Nina') + (presence.agentOnline ? '' : ' en espera');
    }
    updatePendingWaitEl();
    const el = document.getElementById('rpCoplayTimer');
    if (!el) return;
    const label = formatCoplay(presence.coplaySeconds);
    el.textContent = presence.bothOnline
      ? `⏱️ Juntos: ${label} · EN VIVO`
      : `⏸️ Juntos: ${label} · en espera`;
    el.classList.toggle('is-live', Boolean(presence.bothOnline));
  }

  function injectStyles() {
    if (document.getElementById('rpHudStyles')) return;
    const css = document.createElement('style');
    css.id = 'rpHudStyles';
    css.textContent = `
      .rp-hud{margin-top:10px;padding:10px 12px;border-radius:12px;border:1px solid rgba(244,114,182,.35);background:rgba(24,14,36,.78);display:flex;flex-direction:column;gap:8px;font-size:12px}
      .rp-hud[hidden]{display:none}
      .rp-hud-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
      .rp-hud-badge{font-weight:700;color:#fbcfe8;display:flex;align-items:center;gap:6px}
      .rp-presence-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .rp-pill{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.05);color:#cbd5e1;font-weight:600}
      .rp-pill.is-on{border-color:rgba(45,212,191,.5);background:rgba(45,212,191,.16);color:#5eead4}
      .rp-timer-pill{font-size:11px;padding:2px 9px;border-radius:999px;border:1px solid rgba(251,191,36,.35);background:rgba(251,191,36,.1);color:#fde68a;font-weight:700}
      .rp-timer-pill.is-live{border-color:rgba(52,211,153,.55);background:rgba(16,185,129,.18);color:#6ee7b7}
      .rp-hud-sub{font-size:11px;color:#cbd5e1}
      .rp-hud-rooms{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
      .rp-room-btn{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);color:#e2e8f0;border-radius:999px;padding:4px 9px;font-size:11px;cursor:pointer;transition:all .15s}
      .rp-room-btn:hover{border-color:#2dd4bf;color:#fff}
      .rp-room-btn.is-here{background:rgba(45,212,191,.18);border-color:#2dd4bf;color:#5eead4;font-weight:700}
      .rp-room-btn.is-cancel{border-color:rgba(245,158,11,.45);color:#fde68a}
      .rp-typing-row{display:flex;align-items:center;gap:6px;margin-top:6px;font-size:11px;color:#fbcfe8}
      .rp-typing-dot{width:7px;height:7px;border-radius:50%;background:#34d399;display:inline-block;animation:rpPulse 1.2s infinite ease-in-out}
      .rp-typing-dot.is-wait{background:#fbbf24}
      @keyframes rpPulse{0%,100%{opacity:.35;transform:scale(.85)}50%{opacity:1;transform:scale(1.15)}}
      .rp-map-dock{margin:6px 0 8px 0;padding:8px 10px;border-radius:12px;border:1px solid rgba(45,212,191,.28);background:rgba(15,23,42,.82);display:flex;flex-direction:column;gap:6px;font-size:12px}
      .rp-map-dock[hidden]{display:none}
      .rp-map-dock-title{font-size:11px;font-weight:700;color:#99f6e4;display:flex;align-items:center;gap:6px}
      .rp-emote-btn{background:rgba(244,114,182,.1);border:1px solid rgba(244,114,182,.35);color:#fbcfe8;border-radius:999px;padding:3px 9px;font-size:11px;cursor:pointer;transition:all .15s}
      .rp-emote-btn:hover{background:rgba(244,114,182,.26);border-color:#f472b6;color:#fff;transform:translateY(-1px)}
    `;
    document.head.appendChild(css);
  }

  function getKnownPlaces() {
    const places = [...Object.keys(ROOM_LABELS)];
    try {
      const world = window.ApartmentMap && window.ApartmentMap.world;
      if (world && Array.isArray(world.areas)) {
        for (const area of world.areas) {
          if (!area || !area.id || !area.cuartos) continue;
          for (const rKey of Object.keys(area.cuartos)) {
            const fullKey = `${area.id}.${rKey}`;
            if (!places.includes(fullKey)) places.push(fullKey);
          }
        }
      }
    } catch (_) {}
    return places;
  }

  function labelForPlace(key) {
    if (ROOM_LABELS[key]) return ROOM_LABELS[key];
    return `📍 ${String(key || 'sala').replace(/\./g, ' · ')}`;
  }

  function getPlayerProfile() {
    const cu = typeof currentUser !== 'undefined' && currentUser ? currentUser : null;
    const playerName = typeof getProtagonistName === 'function' ? getProtagonistName() : 'djklmr';
    const profileId = (cu && (cu.id || cu.name)) || playerName || 'djklmr';
    return {
      profileId,
      playerName,
      originGender: 'masculino',
      kind: 'human',
    };
  }

  function collectSafeSnapshot() {
    const st = typeof userState !== 'undefined' && userState ? userState : {};
    const snapMap = window.ApartmentMap && typeof window.ApartmentMap.snapshot === 'function'
      ? window.ApartmentMap.snapshot()
      : null;
    const loc = {
      yukiho: (snapMap && snapMap.yukiho && snapMap.yukiho.key) || (st.location && st.location.yukiho) || 'sala',
      jugador: (snapMap && snapMap.jugador && snapMap.jugador.key) || (st.location && (st.location.jugador || st.location.saul)) || 'sala',
    };
    const areas = [];
    try {
      const world = window.ApartmentMap && window.ApartmentMap.world;
      if (world && Array.isArray(world.areas)) {
        for (const a of world.areas) {
          if (a && a.id) {
            areas.push({
              id: a.id,
              nombre: a.nombre || a.id,
              zona: a.zona || 'otra',
              rooms: a.cuartos ? Object.keys(a.cuartos) : [],
            });
          }
        }
      }
    } catch (_) {}

    const statusEl = document.getElementById('statStatus');
    const safeHistory = Array.isArray(st.history) ? st.history.slice(-12).map((h) => ({
      chapter: h.chapter,
      playerChoice: h.playerChoice || null,
      narration: h.narration || '',
      dialogue: h.dialogue || '',
      timestamp: h.timestamp || null,
    })) : [];

    const prof = getPlayerProfile();
    return {
      active,
      playerProfileId: prof.profileId,
      playerName: prof.playerName,
      playerOriginGender: prof.originGender,
      playerKind: prof.kind,
      chapter: st.chapter || 1,
      bondPercent: st.bondPercent ?? 20,
      statusText: statusEl ? statusEl.textContent.replace(/^☕\s*/, '') : 'Contigo',
      milestone: st.milestone || 'Llegada al Refugio',
      location: loc,
      availablePlaces: getKnownPlaces(),
      areas,
      flags: st.flags || {},
      recentHistory: safeHistory,
    };
  }

  function renderHud() {
    const btn = document.getElementById('btnRoleplayNina');
    if (btn && isLoopbackHost()) {
      btn.textContent = active ? '🌸 Rol con Nina: ON' : '🌸 Rol con Nina: OFF';
      btn.style.background = active ? 'rgba(244,114,182,.22)' : 'rgba(255,255,255,.05)';
      btn.style.color = active ? '#fff' : '#fbcfe8';
    }

    const hud = document.getElementById('roleplayHud');
    const dock = document.getElementById('roleplayMapDock');
    if (dock) {
      placeMapDock(dock);
      dock.hidden = !active;
    }
    if (!hud) return;
    hud.hidden = !active;
    if (!active) return;

    const st = typeof userState !== 'undefined' && userState ? userState : {};
    const curLoc = (st.location && (st.location.jugador || st.location.saul)) || 'sala';
    const yukiLoc = (st.location && st.location.yukiho) || 'sala';
    const places = getKnownPlaces();

    hud.innerHTML = '';
    const top = document.createElement('div');
    top.className = 'rp-hud-top';

    const p1 = roles.player_one || { displayName: 'Player One', originGender: 'masculino', kind: 'agent' };
    const p2 = roles.yukiho || { displayName: 'Nina', originGender: 'femenino', kind: 'agent' };
    const modeTag = (p1.kind === 'agent' && p2.kind === 'agent') ? 'AI vs AI' : 'Rol en vivo';
    const badge = document.createElement('div');
    badge.className = 'rp-hud-badge';
    badge.textContent = `🌸 ${modeTag} · ${roleBadgeText(p1, 'Player One')} (${curLoc}) ↔ ${roleBadgeText(p2, 'Yukiho')} (${yukiLoc})`;
    top.appendChild(badge);

    const sub = document.createElement('div');
    sub.className = 'rp-hud-sub';
    sub.textContent = statusNotice;

    const presRow = document.createElement('div');
    presRow.className = 'rp-presence-row';

    const pPill = document.createElement('span');
    pPill.id = 'rpPlayerPill';
    pPill.className = 'rp-pill' + (presence.playerOnline ? ' is-on' : '');
    pPill.textContent = (presence.playerOnline ? '🟢 ' : '⚪ ') + roleBadgeText(p1, 'Player One') + (presence.playerOnline ? '' : ' desconectado');

    const aPill = document.createElement('span');
    aPill.id = 'rpAgentPill';
    aPill.className = 'rp-pill' + (presence.agentOnline ? ' is-on' : '');
    aPill.textContent = (presence.agentOnline ? '🟢 ' : '⏳ ') + roleBadgeText(p2, 'Nina') + (presence.agentOnline ? '' : ' en espera');

    const tPill = document.createElement('span');
    tPill.id = 'rpCoplayTimer';
    tPill.className = 'rp-timer-pill' + (presence.bothOnline ? ' is-live' : '');

    presRow.append(pPill, aPill, tPill);

    const roomsBar = document.createElement('div');
    roomsBar.className = 'rp-hud-rooms';

    for (const p of places) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rp-room-btn' + (p === curLoc ? ' is-here' : '');
      b.textContent = labelForPlace(p);
      b.onclick = () => movePlayerTo(p);
      roomsBar.appendChild(b);
    }

    const ACTION_EMOTES = [
      { key: 'abrazo', label: '🤗 Abrazo', actionText: '*se acerca y te da un abrazo cálido*' },
      { key: 'beso', label: '💋 Beso', actionText: '*se acerca suavemente y te da un beso*' },
      { key: 'carino', label: '❤️ Cariño', actionText: '*te mira con cariño y se acerca a ti*' },
      { key: 'te', label: '☕ Té', actionText: '*te acerca una taza de té caliente*' },
      { key: 'sonrisa', label: '😊 Sonrisa', actionText: '*te sonríe con calidez*' },
      { key: 'sonrojo', label: '😳 Sonrojo', actionText: '*baja la mirada un poco sonrojado*' },
      { key: 'dormir_sillon', emoteKey: 'dormir', pose: 'sleep_sofa', room: 'sala', label: '🛋️ Dormir en sillón', actionText: '*se recuesta a dormir en el sillón de la sala*' },
      { key: 'dormir_cama', emoteKey: 'dormir', pose: 'sleep_bed', room: 'recamara', label: '🛏️ Dormir en cama', actionText: '*se recuesta a descansar en la cama de la recámara*' },
    ];

    const emotesBar = document.createElement('div');
    emotesBar.className = 'rp-hud-rooms';
    const eLabel = document.createElement('span');
    eLabel.style.color = '#f9a8d4';
    eLabel.textContent = '✨ Acciones:';
    emotesBar.appendChild(eLabel);
    for (const item of ACTION_EMOTES) {
      const eb = document.createElement('button');
      eb.type = 'button';
      eb.className = 'rp-emote-btn';
      eb.textContent = item.label;
      eb.onclick = () => triggerPlayerEmote(item);
      emotesBar.appendChild(eb);
    }

    const clipsBar = document.createElement('div');
    clipsBar.className = 'rp-hud-rooms';
    const autoBtn = document.createElement('button');
    autoBtn.type = 'button';
    autoBtn.className = 'rp-room-btn' + (autoPlayActionClips ? ' is-here' : '');
    autoBtn.textContent = autoPlayActionClips ? '🎬 Auto-video: ON' : '🎬 Auto-video: OFF';
    autoBtn.title = 'Abre automáticamente un video de la pareja cuando la historia completa una acción (cocinar, cenar, abrazo, etc.)';
    autoBtn.onclick = () => {
      autoPlayActionClips = !autoPlayActionClips;
      try { localStorage.setItem('yukiho_autoplay_clips', autoPlayActionClips ? '1' : '0'); } catch (_) {}
      renderHud();
    };
    clipsBar.appendChild(autoBtn);

    if (latestActionClip) {
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'rp-emote-btn';
      playBtn.textContent = `▶ Ver clip: ${latestActionClip.icon} ${latestActionClip.title}`;
      playBtn.onclick = () => {
        if (window.ApartmentMap && typeof window.ApartmentMap.playActionClip === 'function') {
          window.ApartmentMap.playActionClip(latestActionClip);
        }
      };
      clipsBar.appendChild(playBtn);
    }

    const endChapterBtn = document.createElement('button');
    endChapterBtn.type = 'button';
    endChapterBtn.className = 'rp-room-btn is-cancel';
    endChapterBtn.id = 'rpCloseChapterBtn';
    endChapterBtn.textContent = '🌙 Terminar capítulo';
    endChapterBtn.title = 'Guarda el punto de control, limpia turnos pendientes y avisa a Nina en el bus.';
    endChapterBtn.onclick = () => closeChapterNow();
    clipsBar.appendChild(endChapterBtn);

    hud.append(top, presRow, sub);
    if (dock) {
      dock.innerHTML = '';
      const dockTitle = document.createElement('div');
      dockTitle.className = 'rp-map-dock-title';
      dockTitle.textContent = `🧭 Mover en el mapa · automático al narrar o manual aquí (tú: ${labelForPlace(curLoc)} · Yukiho: ${labelForPlace(yukiLoc)}) · toca los círculos 📷/🎬 del mapa`;
      dock.append(dockTitle, roomsBar, emotesBar, clipsBar);
    } else {
      const label = document.createElement('span');
      label.style.color = '#94a3b8';
      label.textContent = 'Moverme a:';
      roomsBar.prepend(label);
      hud.append(roomsBar, emotesBar, clipsBar);
    }
    updateCoplayTimerEl();
  }

  async function triggerPlayerEmote(item) {
    if (!item) return;
    const emoteCode = item.emoteKey || item.key;
    const cleanLbl = item.label.replace(/^[^\wÀ-ÿ]+\s*/, '');
    if (item.pose && window.ApartmentMap && typeof window.ApartmentMap.setActorPose === 'function') {
      const st = typeof userState !== 'undefined' && userState ? userState : null;
      if (isLocalServerOrigin() && active && item.room) {
        const curLoc = (st && st.location && (st.location.jugador || st.location.saul)) || 'sala';
        if (curLoc !== item.room) {
          await movePlayerTo(item.room);
        }
      }
      window.ApartmentMap.setActorPose('jugador', item.pose, st);
      if (typeof saveUserStory === 'function') saveUserStory(false);
    }
    if (window.ApartmentMap && typeof window.ApartmentMap.showEmote === 'function') {
      window.ApartmentMap.showEmote('jugador', emoteCode, cleanLbl);
    }
    if (isLocalServerOrigin() && active) {
      const prof = getPlayerProfile();
      fetch('/api/roleplay/emote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role: 'player',
          profileId: prof.profileId,
          playerName: prof.playerName,
          originGender: prof.originGender,
          kind: prof.kind,
          emote: emoteCode,
          label: item.label,
        }),
        cache: 'no-store',
      }).catch(() => {});
      sendPlayerTurn(item.actionText);
    }
  }

  function placeMapDock(dock) {
    if (!dock) return;
    const aptLabel = document.querySelector('#aptMap .apt-label');
    if (aptLabel) {
      if (dock.previousElementSibling !== aptLabel) {
        aptLabel.insertAdjacentElement('afterend', dock);
      }
      return;
    }
    const aptMap = document.getElementById('aptMap');
    if (aptMap) {
      if (!dock.parentNode) aptMap.insertAdjacentElement('afterend', dock);
      return;
    }
    const fallbackPanel = document.querySelector('.control-panel');
    if (fallbackPanel && !dock.parentNode) {
      fallbackPanel.appendChild(dock);
    }
  }

  function ensureHudElement() {
    injectStyles();
    if (!document.getElementById('roleplayHud')) {
      const panel = document.querySelector('.control-panel');
      if (panel) {
        const hud = document.createElement('div');
        hud.id = 'roleplayHud';
        hud.className = 'rp-hud';
        hud.hidden = true;
        panel.appendChild(hud);
      }
    }
    let dock = document.getElementById('roleplayMapDock');
    if (!dock) {
      dock = document.createElement('div');
      dock.id = 'roleplayMapDock';
      dock.className = 'rp-map-dock';
      dock.hidden = true;
    }
    placeMapDock(dock);
    bindTypingTracker();
  }

  async function closeChapterNow() {
    const curChap = (typeof userState !== 'undefined' && userState && Number(userState.chapter)) || 1;
    const defaultTitle = `Fin del Capítulo ${curChap}`;
    let chosenTitle = defaultTitle;
    if (typeof window !== 'undefined' && typeof window.prompt === 'function') {
      const input = window.prompt(`Título para cerrar el Capítulo ${curChap}:`, defaultTitle);
      if (input === null) return;
      chosenTitle = String(input).trim() || defaultTitle;
    }

    if (typeof saveUserStory === 'function') saveUserStory(true);
    if (typeof saveToSlot === 'function') saveToSlot(1, true);

    if (!isLocalServerOrigin()) {
      statusNotice = `🌙 ${chosenTitle} guardado localmente (sin servidor 4411).`;
      renderHud();
      return;
    }

    try {
      const summary = typeof userState !== 'undefined' && userState ? String(userState.statusText || '') : '';
      const result = await apiJson('/api/roleplay/close-chapter', 'POST', {
        title: chosenTitle,
        summary,
        clearPending: true,
      });
      if (typeof userState !== 'undefined' && userState) {
        userState.milestone = result.title || chosenTitle;
        userState.statusText = `${result.title || chosenTitle} — Partida guardada`;
      }
      if (typeof saveUserStory === 'function') saveUserStory(true);
      if (typeof saveToSlot === 'function') saveToSlot(1, true);
      clearPendingPlayerBubble();
      pendingLocalText = '';
      waitingOnNina = false;
      if (typeof setBusy === 'function') setBusy(false);
      if (result && Number.isFinite(result.lastSeq) && result.lastSeq > lastSeq) {
        lastSeq = result.lastSeq;
      }
      statusNotice = result.savedFilename
        ? `🌙 ${result.title} guardado (${result.savedFilename}) · Nina avisada.`
        : `🌙 ${result.title} guardado · Nina avisada.`;
      renderHud();
    } catch (err) {
      statusNotice = `No se pudo cerrar el capítulo: ${err.message}`;
      renderHud();
    }
  }

  function cancelWait() {
    waitingOnNina = false;
    if (typeof setBusy === 'function') setBusy(false);
    statusNotice = 'Entrada desbloqueada · escribe tu siguiente turno cuando quieras.';
    renderHud();
  }

  async function apiJson(path, method = 'GET', body = null) {
    const res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async function syncState() {
    if (!isLocalServerOrigin()) return;
    try {
      const data = await apiJson('/api/roleplay/sync', 'POST', collectSafeSnapshot());
      if (data && Number.isFinite(data.lastSeq) && data.lastSeq > lastSeq) {
        lastSeq = data.lastSeq;
      }
    } catch (_) {}
  }

  async function movePlayerTo(placeKey) {
    if (!isLocalServerOrigin()) {
      statusNotice = 'Abre el juego con iniciar_rol_nina.bat (http://127.0.0.1:4411) para sincronizar con Nina.';
      renderHud();
      return;
    }
    try {
      const prof = getPlayerProfile();
      await apiJson('/api/roleplay/player-move', 'POST', {
        to: placeKey,
        profileId: prof.profileId,
        playerName: prof.playerName,
        originGender: prof.originGender,
        kind: prof.kind,
      });
      if (typeof userState !== 'undefined' && userState && window.ApartmentMap) {
        const yLoc = (userState.location && userState.location.yukiho) || 'sala';
        userState.location = window.ApartmentMap.track(
          userState,
          { ubicacion: { jugador: placeKey, yukiho: yLoc } },
          ''
        );
        if (typeof saveUserStory === 'function') saveUserStory(false);
      }
      statusNotice = `Te moviste a ${labelForPlace(placeKey)}.`;
      renderHud();
    } catch (err) {
      statusNotice = `No se pudo mover al jugador: ${err.message}`;
      renderHud();
    }
  }

  function clearPendingPlayerBubble() {
    pendingSinceMs = null;
    const existing = document.getElementById('rpPendingPlayerMsg');
    if (existing) existing.remove();
  }

  function renderPendingPlayerBubble(playerName, text, createdAtIso = null) {
    const cleanText = String(text || '').trim();
    if (!cleanText) return;
    const box = document.getElementById('dialogLog');
    if (!box) return;

    if (!pendingSinceMs) {
      const parsed = createdAtIso ? Date.parse(createdAtIso) : NaN;
      pendingSinceMs = Number.isFinite(parsed) ? parsed : Date.now();
    }

    let block = document.getElementById('rpPendingPlayerMsg');
    let linesBox = document.getElementById('rpPendingPlayerLines');
    if (!block || !linesBox) {
      block = document.createElement('div');
      block.id = 'rpPendingPlayerMsg';
      block.className = 'msg-block';

      const header = document.createElement('div');
      header.className = 'msg-header';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = 'TURNO ENVIADO A NINA · ESPERANDO A YUKIHO...';
      header.appendChild(titleSpan);

      linesBox = document.createElement('div');
      linesBox.id = 'rpPendingPlayerLines';

      const waitRow = document.createElement('div');
      waitRow.className = 'rp-typing-row';
      const waitDot = document.createElement('span');
      waitDot.id = 'rpPendingWaitDot';
      waitDot.className = 'rp-typing-dot';
      const waitText = document.createElement('span');
      waitText.id = 'rpPendingWaitText';
      waitRow.append(waitDot, waitText);

      block.append(header, linesBox, waitRow);
      box.appendChild(block);
    }

    const lines = cleanText.split('\n').map((l) => l.trim()).filter(Boolean);
    for (const lineText of lines) {
      const last = linesBox.lastElementChild;
      if (last && last.dataset && last.dataset.rawText === lineText) continue;
      const quote = document.createElement('div');
      quote.className = 'player-quote';
      quote.dataset.rawText = lineText;
      const arrow = document.createTextNode('▶ ');
      const strong = document.createElement('strong');
      strong.textContent = `${playerName || 'Jugador'}: `;
      const body = document.createTextNode(lineText);
      quote.append(arrow, strong, body);
      linesBox.appendChild(quote);
    }
    updatePendingWaitEl();
    box.scrollTop = box.scrollHeight;
  }

  function hasSceneInHistory(clean) {
    try {
      const hist = typeof userState !== 'undefined' && userState && Array.isArray(userState.history)
        ? userState.history
        : [];
      const dlg = String((clean && clean.dialogue) || '');
      const nar = String((clean && clean.narration) || '');
      return hist.some((h) => String(h.dialogue || '') === dlg && String(h.narration || '') === nar);
    } catch (_) {
      return false;
    }
  }

  async function sendPlayerTurn(text) {
    if (!isLocalServerOrigin()) {
      statusNotice = 'Modo local en vivo requiere iniciar_rol_nina.bat (http://127.0.0.1:4411).';
      if (typeof setBusy === 'function') setBusy(false);
      renderHud();
      return;
    }
    if (typingIdleTimer) clearTimeout(typingIdleTimer);
    sendTypingState(false, 0);
    waitingOnNina = false;
    pendingLocalText = pendingLocalText ? `${pendingLocalText}\n${text}` : text;
    if (typeof setBusy === 'function') setBusy(false);
    statusNotice = '💬 Enviando mensaje a Nina (como Yukiho)...';
    renderHud();

    try {
      const st = typeof userState !== 'undefined' && userState ? userState : {};
      const prof = getPlayerProfile();
      let pLoc = (st.location && (st.location.jugador || st.location.saul)) || 'sala';
      const yLoc = (st.location && st.location.yukiho) || 'sala';
      const autoMove = detectPlayerMoveIntent(text);
      if (autoMove && autoMove !== pLoc) {
        pLoc = autoMove;
        if (window.ApartmentMap && typeof window.ApartmentMap.track === 'function') {
          st.location = window.ApartmentMap.track(
            st,
            { ubicacion: { jugador: autoMove, yukiho: yLoc } },
            ''
          );
          if (typeof saveUserStory === 'function') saveUserStory(false);
        }
      }
      await apiJson('/api/roleplay/player-action', 'POST', {
        text,
        profileId: prof.profileId,
        playerName: prof.playerName,
        originGender: prof.originGender,
        kind: prof.kind,
        playerLocation: pLoc,
      });
      if (window.ApartmentMap && typeof window.ApartmentMap.detectEmoteFromText === 'function' && typeof window.ApartmentMap.showEmote === 'function') {
        const textEmote = window.ApartmentMap.detectEmoteFromText(text);
        if (textEmote) window.ApartmentMap.showEmote('jugador', textEmote);
      }
      if (window.ApartmentMap && typeof window.ApartmentMap.setActorPose === 'function') {
        if (/\b(?:duerm[eo]|dormir|acuest[oa]|recuest[oa])\b/i.test(text) && /\b(?:sill[oó]n|sof[aá]|sala)\b/i.test(text)) {
          window.ApartmentMap.setActorPose('jugador', 'sleep_sofa', st);
          if (typeof saveUserStory === 'function') saveUserStory(false);
        } else if (/\b(?:duerm[eo]|dormir|acuest[oa]|recuest[oa])\b/i.test(text) && /\b(?:cama|rec[aá]mara)\b/i.test(text)) {
          window.ApartmentMap.setActorPose('jugador', 'sleep_bed', st);
          if (typeof saveUserStory === 'function') saveUserStory(false);
        }
      }
      maybeTriggerActionClip(text, pLoc, false);
      renderPendingPlayerBubble(prof.playerName, text);
      statusNotice = autoMove
        ? `🚶 Te moviste a ${labelForPlace(autoMove)} y se envió tu mensaje a Nina · entrada libre.`
        : '💬 Mensaje enviado a Nina (como Yukiho) · entrada libre.';
      renderHud();
    } catch (err) {
      waitingOnNina = false;
      pendingLocalText = null;
      if (typeof setBusy === 'function') setBusy(false);
      statusNotice = `Error enviando turno al puente local: ${err.message}`;
      renderHud();
    }
  }

  function applyBridgeEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'role_bound') {
      roles = {
        ...roles,
        [ev.slot]: { ...ev },
      };
      renderHud();
      return;
    }
    if (ev.type === 'player_move') {
      if (typeof userState !== 'undefined' && userState && window.ApartmentMap) {
        const yLoc = (userState.location && userState.location.yukiho) || 'sala';
        userState.location = window.ApartmentMap.track(
          userState,
          { ubicacion: { yukiho: yLoc, jugador: ev.to } },
          ''
        );
        if (typeof saveUserStory === 'function') saveUserStory(false);
      }
      statusNotice = `🤖 ${ev.playerName || ev.actor || 'Jugador 1'} se movió a ${labelForPlace(ev.to)}.`;
      renderHud();
      return;
    }
    if (ev.type === 'character_emote') {
      const targetActor = (ev.role === 'yukiho' || ev.role === 'agent') ? 'yukiho' : 'jugador';
      if (window.ApartmentMap && typeof window.ApartmentMap.showEmote === 'function') {
        const cleanLbl = ev.label ? String(ev.label).replace(/^[^\wÀ-ÿ]+\s*/, '') : null;
        window.ApartmentMap.showEmote(targetActor, ev.emote, cleanLbl);
      }
      return;
    }
    if (ev.type === 'yukiho_move') {
      if (typeof userState !== 'undefined' && userState && window.ApartmentMap) {
        const jLoc = (userState.location && (userState.location.jugador || userState.location.saul)) || 'sala';
        userState.location = window.ApartmentMap.track(
          userState,
          { ubicacion: { yukiho: ev.to, jugador: jLoc }, mapa: Array.isArray(ev.mapa) ? ev.mapa : [] },
          ''
        );
        if (ev.status_text && typeof updateStatus === 'function') updateStatus(ev.status_text);
        if (typeof saveUserStory === 'function') saveUserStory(false);
      }
      statusNotice = `🌸 Nina movió a Yukiho a ${labelForPlace(ev.to)}.`;
      renderHud();
      return;
    }

    if (ev.type === 'yukiho_say' && ev.scene) {
      const rawScene = ev.scene;
      const clean = window.ApartmentMap && typeof window.ApartmentMap.cleanScene === 'function'
        ? window.ApartmentMap.cleanScene(rawScene)
        : rawScene;
      const choiceText = ev.playerChoice || pendingLocalText || null;
      pendingLocalText = null;
      waitingOnNina = false;
      clearPendingPlayerBubble();
      if (typeof applyScene === 'function') applyScene(clean, choiceText);
      if (typeof setBusy === 'function') setBusy(false);
      const yLoc = (userState && userState.location && userState.location.yukiho) || null;
      maybeTriggerActionClip(`${clean.narration || ''} ${clean.dialogue || ''} ${choiceText || ''}`, yLoc, false);
      statusNotice = '🟢 Nina respondió como Yukiho · Tu turno.';
      renderHud();
    }
  }

  async function pollOnce() {
    if (!active || pollingInFlight || !isLocalServerOrigin()) return;
    pollingInFlight = true;
    try {
      const readParam = document.visibilityState === 'visible' && lastSeq > 0 ? `&readSeq=${lastSeq}` : '';
      const pollRole = (roles.player_one && roles.player_one.kind === 'agent') ? 'spectator' : 'player';
      const data = await apiJson(`/api/roleplay/state?role=${pollRole}&since=${lastSeq}${readParam}`, 'GET');
      if (data.state && data.state.roles) {
        roles = { ...roles, ...data.state.roles };
      }
      if (data.chatStatus) {
        chatStatus = { ...chatStatus, ...data.chatStatus };
      }
      const nextPres = data.presence || (data.state && data.state.presence);
      if (nextPres) {
        const changedOnline = nextPres.bothOnline !== presence.bothOnline || nextPres.agentOnline !== presence.agentOnline;
        presence = { ...presence, ...nextPres };
        if (changedOnline) {
          if (presence.bothOnline) {
            statusNotice = '🟢 ¡Ambos en línea! Tú y Nina conectados · temporizador de juego activo.';
          } else if (presence.playerOnline) {
            statusNotice = '⏳ Esperando conexión de Nina (MCP) · temporizador en pausa.';
          }
          renderHud();
        } else {
          updateCoplayTimerEl();
        }
      } else {
        updatePendingWaitEl();
      }
      if (Array.isArray(data.events) && data.events.length) {
        for (const ev of data.events) {
          if (ev.seq > lastSeq) lastSeq = ev.seq;
          applyBridgeEvent(ev);
        }
      } else if (Number.isFinite(data.lastSeq) && data.lastSeq > lastSeq) {
        lastSeq = data.lastSeq;
      }
      if (data.state && data.state.pendingTurn && !document.getElementById('rpPendingPlayerMsg')) {
        renderPendingPlayerBubble(
          data.state.pendingTurn.playerName || 'Jugador',
          data.state.pendingTurn.playerText || '',
          data.state.pendingTurn.createdAt || null
        );
      } else if (data.state && !data.state.pendingTurn && document.getElementById('rpPendingPlayerMsg')) {
        pendingLocalText = null;
        waitingOnNina = false;
        clearPendingPlayerBubble();
      }
    } catch (_) {
    } finally {
      pollingInFlight = false;
    }
  }

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollOnce, 1200);
    if (coplayTickTimer) clearInterval(coplayTickTimer);
    coplayTickTimer = setInterval(() => {
      if (active && presence.bothOnline) {
        presence.coplaySeconds = (Number(presence.coplaySeconds) || 0) + 1;
        updateCoplayTimerEl();
      } else if (active && pendingSinceMs) {
        updatePendingWaitEl();
      }
    }, 1000);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (coplayTickTimer) {
      clearInterval(coplayTickTimer);
      coplayTickTimer = null;
    }
  }

  function adoptServerStateIfAhead(catchup) {
    if (typeof userState === 'undefined' || !userState || !catchup || !catchup.state) return false;
    const srv = catchup.state;
    const srvChap = Number(srv.chapter) || 1;
    const curChap = Number(userState.chapter) || 1;
    if (srvChap <= curChap) return false;

    userState.chapter = srvChap;
    if (Number.isFinite(Number(srv.bondPercent))) userState.bondPercent = Number(srv.bondPercent);
    if (srv.milestone) userState.milestone = srv.milestone;
    if (srv.statusText) userState.statusText = srv.statusText;
    if (srv.location && typeof srv.location === 'object') {
      userState.location = {
        yukiho: srv.location.yukiho || 'sala',
        jugador: srv.location.jugador || srv.location.saul || 'sala',
      };
    }
    if (srv.flags && typeof srv.flags === 'object') {
      userState.flags = { ...(userState.flags || {}), ...srv.flags };
    }
    if (Array.isArray(srv.recentHistory) && srv.recentHistory.length > 0) {
      userState.history = srv.recentHistory.map((h) => ({
        chapter: Number(h.chapter) || 0,
        timestamp: h.timestamp || new Date().toISOString(),
        playtimeOffset: null,
        milestone: srv.milestone || null,
        playerChoice: h.playerChoice || null,
        narration: String(h.narration || ''),
        dialogue: String(h.dialogue || ''),
        bondAfter: userState.bondPercent,
        options: Array.isArray(h.options) ? h.options.slice(0, 4) : [],
      }));
    }
    const coplaySecs = Math.max(0, Math.floor(Number((catchup.presence && catchup.presence.coplaySeconds) || 0)));
    if (coplaySecs > 0) {
      userState.playtimeSeconds = Math.max(Number(userState.playtimeSeconds) || 0, coplaySecs);
    }
    userState.busy = false;
    if (typeof renderAllHistory === 'function') renderAllHistory();
    if (typeof checkUnlocks === 'function') checkUnlocks();
    if (typeof updateStatus === 'function') updateStatus(userState.statusText);
    if (typeof saveUserStory === 'function') saveUserStory(true);
    return true;
  }

  async function setActive(nextActive) {
    active = Boolean(nextActive);
    try { localStorage.setItem('yukiho_roleplay_nina', active ? '1' : '0'); } catch (_) {}

    if (active) {
      if (!isLocalServerOrigin()) {
        statusNotice = '⚠️ Abre iniciar_rol_nina.bat (http://127.0.0.1:4411) para conectar el puente en vivo.';
        renderHud();
        return;
      }
      if (typeof switchVisualView === 'function') switchVisualView('map');
      statusNotice = '🟢 Conectado con Nina · mueve tu personaje o escribe tu turno.';
      renderHud();
      try {
        const catchup = await apiJson('/api/roleplay/state?role=spectator&since=0', 'GET');
        if (catchup && catchup.state && catchup.state.roles) {
          roles = { ...roles, ...catchup.state.roles };
        }
        if (catchup && catchup.presence) {
          presence = { ...presence, ...catchup.presence };
        }
        adoptServerStateIfAhead(catchup);
        if (catchup && Array.isArray(catchup.events)) {
          for (const ev of catchup.events) {
            if (ev.seq > lastSeq) lastSeq = ev.seq;
            if (ev.type === 'yukiho_say' && ev.scene) {
              const clean = window.ApartmentMap && typeof window.ApartmentMap.cleanScene === 'function'
                ? window.ApartmentMap.cleanScene(ev.scene)
                : ev.scene;
              if (!hasSceneInHistory(clean)) {
                applyBridgeEvent(ev);
              }
            }
          }
        }
        if (catchup && Number.isFinite(catchup.lastSeq) && catchup.lastSeq > lastSeq) {
          lastSeq = catchup.lastSeq;
        }
        if (catchup && catchup.state && catchup.state.pendingTurn && !document.getElementById('rpPendingPlayerMsg')) {
          renderPendingPlayerBubble(
            catchup.state.pendingTurn.playerName || 'Jugador',
            catchup.state.pendingTurn.playerText || '',
            catchup.state.pendingTurn.createdAt || null
          );
        }
        renderHud();
      } catch (_) {}
      await syncState();
      await apiJson('/api/roleplay/mode', 'POST', { active: true }).catch(() => {});
      startPolling();
    } else {
      stopPolling();
      cancelWait();
      if (isLocalServerOrigin()) {
        await apiJson('/api/roleplay/mode', 'POST', { active: false }).catch(() => {});
      }
      statusNotice = 'Rol con Nina desactivado (usando IA integrada).';
      renderHud();
    }
  }

  function toggle() {
    return setActive(!active);
  }

  function init() {
    if (!isLoopbackHost()) {
      active = false;
      return;
    }
    ensureHudElement();
    const params = new URLSearchParams(window.location.search);
    const paramOn = params.get('roleplay') === 'nina';
    let savedOn = false;
    try { savedOn = localStorage.getItem('yukiho_roleplay_nina') === '1'; } catch (_) {}

    if (paramOn) {
      setActive(true);
    } else if (savedOn && isLocalServerOrigin()) {
      setActive(true);
    } else {
      renderHud();
    }
  }

  window.RoleplayBridge = {
    isActive: () => active,
    setActive,
    toggle,
    init,
    syncState,
    sendPlayerTurn,
    movePlayerTo,
    closeChapterNow,
    cancelWait,
  };
})();
