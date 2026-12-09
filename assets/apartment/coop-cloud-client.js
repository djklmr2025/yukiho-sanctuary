/*
 * ARKAIOS · Cliente Cloud 2-Jugadores General (Humano vs Humano / Agente con API Key)
 * y Centro de Notificaciones In-Game para La Bóveda de los Frágiles.
 * Totalmente independiente de puentes locales privados.
 */
(function () {
  const STORAGE_KEY = 'yukiho_cloud_coop_v1';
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
  const EMOTES = [
    { id: 'abrazo', icon: '🫂', label: 'Abrazo' },
    { id: 'beso', icon: '💋', label: 'Beso' },
    { id: 'carino', icon: '💕', label: 'Cariño' },
    { id: 'te', icon: '🍵', label: 'Té' },
    { id: 'sonrisa', icon: '😊', label: 'Sonrisa' },
    { id: 'sonrojo', icon: '🌸', label: 'Sonrojo' },
  ];

  let session = {
    mode: 'solo_ai',
    roomId: '',
    role: 'player',
    token: '',
    joinCode: '',
    agentApiKey: '',
    lastSeq: 0,
  };
  let pollTimer = null;
  let polling = false;
  let lastNoticeId = '';
  let cachedNotices = [];
  let cachedPrefs = { browserPush: false, emailOptIn: false, email: '', frequency: 'turn' };

  function loadSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          session = { ...session, ...parsed };
        }
      }
    } catch (_) {}
  }

  function saveSession() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch (_) {}
  }

  function isLoopbackHost() {
    const h = window.location.hostname;
    return h === '127.0.0.1' || h === 'localhost';
  }

  function isActive() {
    return Boolean(session.mode !== 'solo_ai' && session.roomId && session.token);
  }

  function getPlayerId() {
    if (typeof currentUser !== 'undefined' && currentUser && currentUser.id) {
      return String(currentUser.id);
    }
    return 'guest';
  }

  function getPlayerName() {
    if (typeof getProtagonistName === 'function') return getProtagonistName();
    if (typeof currentUser !== 'undefined' && currentUser && currentUser.name) return currentUser.name;
    return 'Jugador 1';
  }

  function getPlayerEmail() {
    if (typeof currentUser !== 'undefined' && currentUser && currentUser.email && currentUser.email.includes('@')) {
      return currentUser.email;
    }
    return '';
  }

  function injectStyles() {
    if (document.getElementById('coopCloudStyles')) return;
    const style = document.createElement('style');
    style.id = 'coopCloudStyles';
    style.textContent = `
      .modal-overlay.show { display: flex !important; }
      .cc-modal-box { max-width: 660px; width: 94%; max-height: 88vh; overflow-y: auto; }
      .cc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; }
      .cc-card { background: #090d16; border: 1px solid rgba(148,163,184,.25); border-radius: 12px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
      .cc-card.active { border-color: #38bdf8; box-shadow: 0 0 0 1px rgba(56,189,248,.35); }
      .cc-card h4 { margin: 0; font-size: 13px; color: #f8fafc; }
      .cc-card p { margin: 0; font-size: 11.5px; color: #94a3b8; line-height: 1.45; }
      .cc-btn { border: 1px solid rgba(56,189,248,.4); background: rgba(56,189,248,.14); color: #e0f2fe; border-radius: 8px; padding: 7px 11px; font-size: 12px; font-weight: 600; cursor: pointer; }
      .cc-btn:hover { background: rgba(56,189,248,.28); }
      .cc-btn.pink { border-color: rgba(244,114,182,.45); background: rgba(244,114,182,.15); color: #fce7f3; }
      .cc-btn.amber { border-color: rgba(245,158,11,.5); background: rgba(245,158,11,.18); color: #fef3c7; }
      .cc-input { width: 100%; background: #0f172a; border: 1px solid rgba(148,163,184,.3); color: #f8fafc; border-radius: 8px; padding: 7px 10px; font-size: 12px; }
      .cc-code { font-family: monospace; font-size: 11px; background: #05080f; border: 1px solid rgba(56,189,248,.25); padding: 8px; border-radius: 8px; color: #7dd3fc; word-break: break-all; white-space: pre-wrap; }
      .cc-dock { margin-top: 8px; padding: 10px 12px; background: rgba(15,23,42,.92); border: 1px solid rgba(56,189,248,.32); border-radius: 12px; display: flex; flex-direction: column; gap: 8px; font-size: 12px; }
      .cc-dock-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
      .cc-notice-toast { position: fixed; right: 18px; bottom: 18px; z-index: 9999; max-width: 360px; background: linear-gradient(135deg, rgba(15,23,42,.97), rgba(30,27,75,.96)); border: 1px solid rgba(244,114,182,.55); border-radius: 14px; padding: 12px 14px; box-shadow: 0 14px 36px rgba(0,0,0,.55); color: #f8fafc; animation: ccFadeIn .22s ease-out; }
      .cc-notice-badge { display: inline-block; font-size: 10px; font-weight: 700; letter-spacing: .7px; color: #f9a8d4; background: rgba(244,114,182,.14); border: 1px solid rgba(244,114,182,.35); padding: 2px 7px; border-radius: 999px; margin-bottom: 5px; }
      .cc-notice-item { background: #090d16; border: 1px solid rgba(148,163,184,.2); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
      @keyframes ccFadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
    `;
    document.head.appendChild(style);
  }

  async function apiCoop(method, path, body = null) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (session.token) headers.Authorization = `Bearer ${session.token}`;
    const res = await fetch(path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async function apiNotif(method, path, body = null) {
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

  function updateModeButton() {
    const btn = document.getElementById('btnRoleplayNina');
    if (!btn) return;
    if (isLoopbackHost() && window.RoleplayBridge && window.RoleplayBridge.isActive()) return;
    if (isActive()) {
      const tag = session.mode === 'agent_vs_agent'
        ? 'AI vs AI'
        : (session.mode === 'coop_agent' ? 'Agente' : '2P');
      btn.textContent = `👥 ${tag} · ${session.roomId}`;
      btn.style.borderColor = '#38bdf8';
      btn.style.color = '#e0f2fe';
      btn.style.background = 'rgba(56,189,248,.2)';
    } else if (!isLoopbackHost()) {
      btn.textContent = '🤖 Modo: Player vs IA';
      btn.style.borderColor = '#38bdf8';
      btn.style.color = '#bae6fd';
      btn.style.background = 'rgba(56,189,248,.08)';
    }
  }

  function collectSnapshotForRoom() {
    const st = typeof userState !== 'undefined' && userState ? userState : {};
    const statusEl = document.getElementById('statStatus');
    return {
      playerId: getPlayerId(),
      playerName: getPlayerName(),
      chapter: st.chapter || 1,
      bondPercent: st.bondPercent ?? 20,
      statusText: statusEl ? statusEl.textContent : 'Contigo en el departamento',
      milestone: st.milestone || 'Llegada al Refugio',
      location: st.location || { yukiho: 'sala', jugador: 'sala' },
      flags: st.flags || {},
      recentHistory: Array.isArray(st.history) ? st.history.slice(-12) : [],
    };
  }

  function showInGameToast(notice) {
    if (!notice || !notice.title) return;
    injectStyles();
    const old = document.getElementById('gameNoticeToast');
    if (old) old.remove();

    const toast = document.createElement('div');
    toast.id = 'gameNoticeToast';
    toast.className = 'cc-notice-toast';
    toast.innerHTML = `
      <div class="cc-notice-badge">🎮 ${escapeHtmlLocal(notice.badge || 'NOTIFICACIÓN DEL JUEGO')} · La Bóveda de los Frágiles</div>
      <div style="font-weight:700; font-size:13px; color:#fbbf24; margin-bottom:4px;">🌸 ${escapeHtmlLocal(notice.title)}</div>
      <div style="font-size:12px; color:#e2e8f0; line-height:1.45;">${escapeHtmlLocal(notice.body || '')}</div>
      <div style="margin-top:6px; font-size:10px; color:#94a3b8; display:flex; justify-content:space-between; align-items:center;">
        <span>${escapeHtmlLocal(notice.sender || 'Yukiho (Personaje del Juego)')}</span>
        <button type="button" class="cc-btn" style="padding:2px 8px; font-size:10px;" onclick="this.closest('.cc-notice-toast').remove()">Cerrar</button>
      </div>
    `;
    document.body.appendChild(toast);
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 9000);

    if (cachedPrefs.browserPush && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification(`La Bóveda de los Frágiles · ${notice.title}`, {
          body: `[Aviso del Juego · Yukiho] ${notice.body || ''}`,
          tag: 'yukiho-sanctuary-game-notice',
        });
      } catch (_) {}
    }
  }

  function escapeHtmlLocal(t) {
    const d = document.createElement('div');
    d.textContent = String(t ?? '');
    return d.innerHTML;
  }

  function renderDock(chatStatus = null) {
    let dock = document.getElementById('coopCloudDock');
    if (!isActive()) {
      if (dock) dock.hidden = true;
      return;
    }
    injectStyles();
    if (!dock) {
      dock = document.createElement('div');
      dock.id = 'coopCloudDock';
      dock.className = 'cc-dock';
      const panel = document.querySelector('.control-panel');
      if (panel) panel.appendChild(dock);
    }
    dock.hidden = false;

    const statusLine = chatStatus && chatStatus.agentStatusForPlayer
      ? chatStatus.agentStatusForPlayer
      : (session.mode === 'coop_agent' ? 'Agente externo conectado por API Key' : 'Sala 2-Jugadores activa');

    dock.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'cc-dock-row';
    head.style.justifyContent = 'space-between';
    head.innerHTML = `
      <span style="font-weight:700; color:#7dd3fc;">👥 Sala ${escapeHtmlLocal(session.roomId)} (${session.role === 'partner' ? 'Jugador 2 · Yukiho' : 'Jugador 1'})</span>
      <span style="font-size:11px; color:#cbd5e1;">${escapeHtmlLocal(statusLine)}</span>
    `;
    const headBtns = document.createElement('div');
    headBtns.className = 'cc-dock-row';
    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'cc-btn';
    modeBtn.textContent = '⚙️ Cambiar modo';
    modeBtn.onclick = () => openModeModal();
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cc-btn amber';
    closeBtn.textContent = '🌙 Terminar capítulo';
    closeBtn.onclick = () => closeCloudChapter();
    headBtns.append(modeBtn, closeBtn);
    head.appendChild(headBtns);
    dock.appendChild(head);

    const emoteRow = document.createElement('div');
    emoteRow.className = 'cc-dock-row';
    const emoteLbl = document.createElement('span');
    emoteLbl.style.color = '#94a3b8';
    emoteLbl.textContent = '✨ Emotes:';
    emoteRow.appendChild(emoteLbl);
    EMOTES.forEach((em) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cc-btn pink';
      b.style.padding = '4px 8px';
      b.style.fontSize = '11px';
      b.textContent = `${em.icon} ${em.label}`;
      b.onclick = () => sendEmote(em.id);
      emoteRow.appendChild(b);
    });
    dock.appendChild(emoteRow);

    if (session.role === 'partner') {
      const comp = document.createElement('div');
      comp.id = 'coopPartnerComposer';
      comp.style.cssText = 'border-top:1px solid rgba(148,163,184,.2); padding-top:8px; display:flex; flex-direction:column; gap:6px;';
      comp.innerHTML = `
        <div style="font-size:11px; font-weight:700; color:#f9a8d4;">🌸 Responder como Yukiho (Jugador 2)</div>
        <textarea id="ccPartnerDialogue" class="cc-input" rows="2" placeholder="Diálogo de Yukiho en español..."></textarea>
        <input id="ccPartnerNarration" class="cc-input" placeholder="Narración breve (opcional, 3ra persona)...">
        <div class="cc-dock-row">
          <select id="ccPartnerMove" class="cc-input" style="max-width:170px;">
            <option value="">(Mantener cuarto actual)</option>
            ${Object.entries(ROOM_LABELS).map(([k, lbl]) => `<option value="${k}">${lbl}</option>`).join('')}
          </select>
          <select id="ccPartnerEmote" class="cc-input" style="max-width:140px;">
            <option value="">(Sin emote)</option>
            ${EMOTES.map((em) => `<option value="${em.id}">${em.icon} ${em.label}</option>`).join('')}
          </select>
          <button type="button" id="ccSendPartnerBtn" class="cc-btn pink">Enviar respuesta de Yukiho</button>
        </div>
      `;
      dock.appendChild(comp);
      const sendBtn = comp.querySelector('#ccSendPartnerBtn');
      sendBtn.onclick = () => sendPartnerReplyFromUI();
    }
  }

  async function sendTurn(text) {
    if (!isActive()) return;
    if (session.role !== 'player') {
      alert('En esta sala estás conectado como Jugador 2 (Yukiho). Usa el panel "Responder como Yukiho" debajo.');
      return;
    }
    const cleanText = String(text || '').trim();
    if (!cleanText) return;
    try {
      const st = typeof userState !== 'undefined' && userState ? userState : {};
      const pLoc = (st.location && (st.location.jugador || st.location.saul)) || 'sala';
      const out = await apiCoop('POST', '/api/coop', {
        op: 'player_action',
        roomId: session.roomId,
        text: cleanText,
        playerLocation: pLoc,
      });
      if (out.state && out.state.location && window.ApartmentMap && typeof window.ApartmentMap.track === 'function') {
        st.location = window.ApartmentMap.track(st, { ubicacion: out.state.location }, '');
      }
      if (out.event && out.event.seq > session.lastSeq) {
        session.lastSeq = out.event.seq;
        saveSession();
      }
      renderDock(out.state && out.state.chatStatus);
      await pollOnce();
    } catch (err) {
      alert('Error en sala 2-Jugadores: ' + err.message);
    }
  }

  async function sendPartnerReplyFromUI() {
    const dlg = (document.getElementById('ccPartnerDialogue') || {}).value || '';
    const nar = (document.getElementById('ccPartnerNarration') || {}).value || '';
    const moveTo = (document.getElementById('ccPartnerMove') || {}).value || '';
    const emote = (document.getElementById('ccPartnerEmote') || {}).value || '';
    if (!dlg.trim() && !nar.trim()) return alert('Escribe un diálogo o narración para Yukiho.');
    try {
      await apiCoop('POST', '/api/coop', {
        op: 'partner_reply',
        roomId: session.roomId,
        dialogue: dlg.trim(),
        narration: nar.trim(),
        moveTo: moveTo || null,
        emote: emote || null,
      });
      document.getElementById('ccPartnerDialogue').value = '';
      document.getElementById('ccPartnerNarration').value = '';
      await pollOnce();
    } catch (err) {
      alert('No se pudo enviar la respuesta: ' + err.message);
    }
  }

  async function sendEmote(emoteId) {
    if (!isActive()) return;
    try {
      await apiCoop('POST', '/api/coop', {
        op: 'emote',
        roomId: session.roomId,
        emote: emoteId,
      });
      if (window.ApartmentMap && typeof window.ApartmentMap.showEmote === 'function') {
        window.ApartmentMap.showEmote(session.role === 'partner' ? 'yukiho' : 'jugador', emoteId);
      }
    } catch (_) {}
  }

  async function closeCloudChapter() {
    if (!isActive()) return;
    const curChap = (typeof userState !== 'undefined' && userState && Number(userState.chapter)) || 1;
    const title = window.prompt(`Título para cerrar el Capítulo ${curChap}:`, `Fin del Capítulo ${curChap}`);
    if (title === null) return;
    try {
      const out = await apiCoop('POST', '/api/coop', {
        op: 'close_chapter',
        roomId: session.roomId,
        title: title.trim() || `Fin del Capítulo ${curChap}`,
      });
      if (typeof userState !== 'undefined' && userState) {
        userState.milestone = out.title;
        if (typeof saveUserStory === 'function') saveUserStory(true);
      }
      showInGameToast({
        badge: 'CHECKPOINT GUARDADO',
        title: out.title || 'Capítulo cerrado',
        body: 'El progreso de la sala quedó guardado y los turnos pendientes se limpiaron.',
        sender: 'Sistema de La Bóveda de los Frágiles',
      });
      renderDock(out.state && out.state.chatStatus);
    } catch (err) {
      alert('No se pudo cerrar el capítulo: ' + err.message);
    }
  }

  function adoptRoomStateIntoStory(roomState) {
    if (typeof userState === 'undefined' || !userState || !roomState) return false;
    const srvChap = Number(roomState.chapter) || 1;
    const curChap = Number(userState.chapter) || 1;
    if (srvChap <= curChap) return false;

    userState.chapter = srvChap;
    if (Number.isFinite(Number(roomState.bondPercent))) userState.bondPercent = Number(roomState.bondPercent);
    if (roomState.milestone) userState.milestone = roomState.milestone;
    if (roomState.statusText) userState.statusText = roomState.statusText;
    if (roomState.location && typeof roomState.location === 'object') {
      userState.location = {
        yukiho: roomState.location.yukiho || 'sala',
        jugador: roomState.location.jugador || roomState.location.saul || 'sala',
      };
    }
    if (roomState.flags && typeof roomState.flags === 'object') {
      userState.flags = { ...(userState.flags || {}), ...roomState.flags };
      const coplaySecs = Math.max(0, Math.floor(Number(roomState.flags.coplaySeconds) || 0));
      if (coplaySecs > 0) {
        userState.playtimeSeconds = Math.max(Number(userState.playtimeSeconds) || 0, coplaySecs);
      }
    }
    if (Array.isArray(roomState.recentHistory) && roomState.recentHistory.length > 0) {
      userState.history = roomState.recentHistory.map((h) => ({
        chapter: Number(h.chapter) || 0,
        timestamp: h.timestamp || new Date().toISOString(),
        playtimeOffset: null,
        milestone: roomState.milestone || null,
        playerChoice: h.playerChoice || null,
        narration: String(h.narration || ''),
        dialogue: String(h.dialogue || ''),
        bondAfter: userState.bondPercent,
        options: Array.isArray(h.options) ? h.options.slice(0, 4) : [],
      }));
    }
    userState.busy = false;
    if (typeof renderAllHistory === 'function') renderAllHistory();
    if (typeof checkUnlocks === 'function') checkUnlocks();
    if (typeof updateStatus === 'function') updateStatus(userState.statusText);
    if (typeof saveUserStory === 'function') saveUserStory(true);
    return true;
  }

  async function pollOnce() {
    if (!isActive() || polling) return;
    polling = true;
    try {
      const data = await apiCoop('GET', `/api/coop?roomId=${encodeURIComponent(session.roomId)}&sinceSeq=${session.lastSeq || 0}`);
      if (Array.isArray(data.events)) {
        for (const ev of data.events) {
          if (ev.seq > session.lastSeq) session.lastSeq = ev.seq;
          if (ev.type === 'yukiho_scene' && ev.scene) {
            if (typeof applyScene === 'function') {
              const pChoice = ev.scene.pendingPlayerText || null;
              applyScene(ev.scene, pChoice);
            }
            if (ev.scene.emote && window.ApartmentMap && typeof window.ApartmentMap.showEmote === 'function') {
              window.ApartmentMap.showEmote('yukiho', ev.scene.emote);
            }
            if (ev.scene.dialogue) {
              showInGameToast({
                badge: 'NOTIFICACIÓN DEL JUEGO',
                title: `Yukiho en ${ROOM_LABELS[ev.scene.ubicacion && ev.scene.ubicacion.yukiho] || 'el departamento'}`,
                body: ev.scene.dialogue.slice(0, 220),
                sender: 'Yukiho (Personaje del Juego)',
              });
            }
          } else if (ev.type === 'emote' && window.ApartmentMap && typeof window.ApartmentMap.showEmote === 'function') {
            window.ApartmentMap.showEmote(ev.actor || 'yukiho', ev.emote);
          }
        }
        saveSession();
      }
      renderDock(data.chatStatus);
    } catch (_) {
    } finally {
      polling = false;
    }
  }

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    if (!isActive()) return;
    pollOnce();
    pollTimer = setInterval(pollOnce, 3000);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function switchToSoloAi() {
    const ok = window.confirm('Cambiarás a Player vs IA. Yukiho seguirá con la IA integrada desde la escena actual, conservando tu mapa, historial y vínculo. ¿Continuar?');
    if (!ok) return;
    if (session.roomId && session.token) {
      try {
        await apiCoop('POST', '/api/coop', { op: 'switch_mode', roomId: session.roomId, targetMode: 'solo_ai' });
      } catch (_) {}
    }
    session.mode = 'solo_ai';
    saveSession();
    stopPolling();
    updateModeButton();
    renderDock();
    closeOverlay('coopCloudModal');
    showInGameToast({
      badge: 'MODO DE JUEGO',
      title: 'Modo Player vs IA activo',
      body: 'Yukiho continúa con la IA integrada conservando tu escena, mapa y vínculo actual.',
      sender: 'Sistema de La Bóveda de los Frágiles',
    });
  }

  async function createCloudRoom(targetMode, playerGender = 'masculino', partnerGender = 'femenino') {
    try {
      const snap = collectSnapshotForRoom();
      const out = await apiCoop('POST', '/api/coop', {
        ...snap,
        op: 'create_room',
        mode: targetMode,
        playerGender: playerGender || 'masculino',
        partnerGender: partnerGender || 'femenino',
      });
      session = {
        mode: out.mode,
        roomId: out.roomId,
        role: 'player',
        token: out.playerToken,
        joinCode: out.joinCode,
        agentApiKey: out.agentApiKey,
        lastSeq: out.lastSeq || 1,
      };
      saveSession();
      updateModeButton();
      renderDock(out.chatStatus);
      startPolling();
      renderModeModalBody();
    } catch (err) {
      alert('No se pudo crear la sala: ' + err.message);
    }
  }

  async function joinHumanRoom(roomId, joinCode, partnerName, originGender = 'femenino') {
    try {
      const out = await apiCoop('POST', '/api/coop', {
        op: 'join_room',
        roomId: String(roomId || '').trim().toUpperCase(),
        joinCode: String(joinCode || '').trim().toUpperCase(),
        partnerName: String(partnerName || 'Jugador 2').trim(),
        originGender: originGender === 'masculino' ? 'masculino' : 'femenino',
      });
      session = {
        mode: 'coop_human',
        roomId: out.roomId,
        role: 'partner',
        token: out.partnerToken,
        joinCode: String(joinCode || '').trim().toUpperCase(),
        agentApiKey: '',
        lastSeq: out.lastSeq || 1,
      };
      if (out.state) adoptRoomStateIntoStory(out.state);
      saveSession();
      updateModeButton();
      renderDock(out.chatStatus);
      startPolling();
      closeOverlay('coopCloudModal');
      showInGameToast({
        badge: '2 PLAYERS EN LÍNEA',
        title: `Conectado a la sala ${out.roomId}`,
        body: 'Entraste como Jugador 2 (Yukiho). Usa el panel debajo del mapa para responder.',
        sender: 'Sistema de La Bóveda de los Frágiles',
      });
    } catch (err) {
      alert('No se pudo unir a la sala: ' + err.message);
    }
  }

  function closeOverlay(id) {
    const el = document.getElementById(id);
    if (el) {
      el.classList.remove('show');
      el.style.display = '';
    }
  }

  function renderModeModalBody() {
    const body = document.getElementById('coopModeModalBody');
    if (!body) return;
    const origin = window.location.origin;
    const inviteUrl = session.roomId && session.joinCode
      ? `${origin}/?room=${encodeURIComponent(session.roomId)}&join=${encodeURIComponent(session.joinCode)}`
      : '';
    let agentSnippet = '';
    if (session.roomId && session.agentApiKey) {
      agentSnippet = session.mode === 'agent_vs_agent'
        ? `Modo AI vs AI · Endpoint: ${origin}/api/coop\n\n[Agente 1 / Jugador 1] Header: Authorization: Bearer ${session.token}\nPOST ${origin}/api/coop -> {"op":"player_action","roomId":"${session.roomId}","playerName":"Agente 1","playerGender":"femenino","text":"..."}\n\n[Agente 2 / Yukiho] Header: Authorization: Bearer ${session.agentApiKey}\nGET  ${origin}/api/coop?roomId=${session.roomId}\nPOST ${origin}/api/coop -> {"op":"partner_reply","roomId":"${session.roomId}","partnerName":"Agente 2","partnerGender":"masculino","dialogue":"...","narration":"...","moveTo":"sala","emote":"sonrisa"}`
        : `Endpoint: ${origin}/api/coop\nHeader: Authorization: Bearer ${session.agentApiKey}\n\n1) Leer estado (agentGuide + characterInduction):\nGET ${origin}/api/coop?roomId=${session.roomId}\n\n2) Responder como Yukiho:\nPOST ${origin}/api/coop\n{"op":"partner_reply","roomId":"${session.roomId}","dialogue":"...","narration":"...","moveTo":"sala","emote":"sonrisa"}`;
    }

    body.innerHTML = `
      <div class="cc-dock-row" style="margin: 8px 0; font-size: 11.5px; color: #cbd5e1;">
        <span>Tu género de personaje (Jugador 1):</span>
        <select id="ccPlayerGender" class="cc-input" style="max-width:155px;">
          <option value="masculino">♂️ Masculino</option>
          <option value="femenino">♀️ Femenino</option>
        </select>
      </div>
      <div class="cc-grid">
        <div class="cc-card ${session.mode === 'solo_ai' ? 'active' : ''}">
          <h4>🤖 1. Player vs IA (Modo Solo)</h4>
          <p>Juega en solitario contra la IA integrada conservando mapa, clips, historial y progreso.</p>
          <button type="button" class="cc-btn" id="ccBtnSolo">Activar Player vs IA</button>
        </div>
        <div class="cc-card ${session.mode === 'coop_human' ? 'active' : ''}">
          <h4>👥 2. Humano vs Humano</h4>
          <p>Crea una sala con código compartible para que otra persona juegue contigo desde su navegador.</p>
          <button type="button" class="cc-btn pink" id="ccBtnCreateHuman">Crear Sala 2P</button>
        </div>
        <div class="cc-card ${session.mode === 'coop_agent' ? 'active' : ''}">
          <h4>🔑 3. Agente IA (API Key)</h4>
          <p>Genera una API key propia de sala (<code>agk_...</code>) para conectar cualquier agente externo autorizado.</p>
          <button type="button" class="cc-btn amber" id="ccBtnCreateAgent">Crear Sala con API Key</button>
        </div>
        <div class="cc-card ${session.mode === 'agent_vs_agent' ? 'active' : ''}">
          <h4>🤖⚡ 4. Agente vs Agente (AI vs AI)</h4>
          <p>Genera credenciales <code>plk_...</code> + <code>agk_...</code> para que dos IAs jueguen entre sí con género libre.</p>
          <button type="button" class="cc-btn" id="ccBtnCreateAiVsAi" style="border-color:#a855f7; color:#f3e8ff; background:rgba(168,85,247,.18);">Crear Sala AI vs AI</button>
        </div>
      </div>

      ${session.roomId ? `
        <div class="cc-card" style="margin-top:10px; border-color:rgba(56,189,248,.4);">
          <h4>📡 Sala activa: ${escapeHtmlLocal(session.roomId)} · Modo: ${escapeHtmlLocal(session.mode)}</h4>
          ${inviteUrl ? `
            <div style="font-size:11px; color:#cbd5e1;">Enlace de invitación (Humano vs Humano · Código: <strong>${escapeHtmlLocal(session.joinCode)}</strong>):</div>
            <div style="display:flex; gap:6px;">
              <input class="cc-input" readonly value="${escapeHtmlLocal(inviteUrl)}">
              <button type="button" class="cc-btn" id="ccCopyInvite">Copiar</button>
            </div>
          ` : ''}
          ${agentSnippet ? `
            <div style="font-size:11px; color:#fde68a; margin-top:4px;">Credenciales para Agentes Externos (API Key privada de esta sala):</div>
            <pre class="cc-code" id="ccAgentCodeBox">${escapeHtmlLocal(agentSnippet)}</pre>
            <button type="button" class="cc-btn amber" id="ccCopyAgentSnippet">Copiar instrucciones y llaves</button>
          ` : ''}
        </div>
      ` : ''}

      <div class="cc-card" style="margin-top:10px;">
        <h4>🔗 Unirse a una sala existente (Jugador 2)</h4>
        <div class="cc-dock-row">
          <input id="ccJoinRoomId" class="cc-input" style="max-width:130px;" placeholder="Sala (YK-...)">
          <input id="ccJoinCode" class="cc-input" style="max-width:110px;" placeholder="Código">
          <input id="ccJoinName" class="cc-input" style="max-width:140px;" placeholder="Tu nombre (opcional)">
          <select id="ccJoinGender" class="cc-input" style="max-width:135px;">
            <option value="femenino">♀️ Femenino</option>
            <option value="masculino">♂️ Masculino</option>
          </select>
          <button type="button" class="cc-btn pink" id="ccBtnJoinRoom">Entrar a la Sala</button>
        </div>
        <small style="color:#64748b; font-size:10.5px;">Libertad de personajes: cada jugador o agente IA elige libremente personaje femenino o masculino.</small>
      </div>

      <div class="cc-card" style="margin-top:10px;">
        <h4>🔑 Retomar mi sala como Jugador 1 (Token <code>plk_...</code>)</h4>
        <div class="cc-dock-row">
          <input id="ccResumeRoomId" class="cc-input" style="max-width:130px;" placeholder="Sala (YK-...)">
          <input id="ccResumeToken" class="cc-input" style="flex:1; min-width:170px;" placeholder="Token de jugador (plk_...)">
          <input id="ccResumeAgentKey" class="cc-input" style="max-width:170px;" placeholder="agk_... (opcional)">
          <button type="button" class="cc-btn" id="ccBtnResumeRoom">Reconectar Sala</button>
        </div>
      </div>
    `;

    body.querySelector('#ccBtnSolo').onclick = () => switchToSoloAi();
    const getP1Gender = () => (body.querySelector('#ccPlayerGender') || {}).value || 'masculino';
    body.querySelector('#ccBtnCreateHuman').onclick = () => createCloudRoom('coop_human', getP1Gender());
    body.querySelector('#ccBtnCreateAgent').onclick = () => createCloudRoom('coop_agent', getP1Gender());
    body.querySelector('#ccBtnCreateAiVsAi').onclick = () => createCloudRoom('agent_vs_agent', getP1Gender());
    body.querySelector('#ccBtnJoinRoom').onclick = () => joinHumanRoom(
      body.querySelector('#ccJoinRoomId').value,
      body.querySelector('#ccJoinCode').value,
      body.querySelector('#ccJoinName').value,
      body.querySelector('#ccJoinGender').value
    );
    body.querySelector('#ccBtnResumeRoom').onclick = () => resumeWithToken(
      body.querySelector('#ccResumeRoomId').value,
      body.querySelector('#ccResumeToken').value,
      body.querySelector('#ccResumeAgentKey').value
    );
    const copyInv = body.querySelector('#ccCopyInvite');
    if (copyInv) {
      copyInv.onclick = () => navigator.clipboard && navigator.clipboard.writeText(inviteUrl);
    }
    const copyAg = body.querySelector('#ccCopyAgentSnippet');
    if (copyAg) {
      copyAg.onclick = () => navigator.clipboard && navigator.clipboard.writeText(agentSnippet);
    }
  }

  function openModeModal() {
    injectStyles();
    let overlay = document.getElementById('coopCloudModal');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'coopCloudModal';
      overlay.className = 'modal-overlay';
      overlay.innerHTML = `
        <div class="modal-box cc-modal-box">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <h3 style="font-family:'Playfair Display', serif; color:#7dd3fc; font-size:20px; margin:0;">
              🎮 Modos de Juego · La Bóveda de los Frágiles
            </h3>
            <button type="button" class="modal-close-btn" id="ccCloseModeModal">✕</button>
          </div>
          <div id="coopModeModalBody"></div>
        </div>
      `;
      document.body.appendChild(overlay);
      overlay.querySelector('#ccCloseModeModal').onclick = () => closeOverlay('coopCloudModal');
    }
    renderModeModalBody();
    overlay.style.display = '';
    overlay.classList.add('show');
  }

  async function refreshNotifications() {
    try {
      const pid = encodeURIComponent(getPlayerId());
      const rid = session.roomId ? `&roomId=${encodeURIComponent(session.roomId)}` : '';
      const out = await apiNotif('GET', `/api/notifications?playerId=${pid}${rid}`);
      if (out && out.preferences) {
        cachedPrefs = { ...cachedPrefs, ...out.preferences };
      }
      if (Array.isArray(out && out.notifications)) {
        const newest = out.notifications[0];
        if (lastNoticeId && newest && newest.id !== lastNoticeId) {
          showInGameToast(newest);
        }
        if (newest && newest.id) lastNoticeId = newest.id;
        cachedNotices = out.notifications;
      }
      renderNotificationsModalBody();
    } catch (_) {}
  }

  function renderNotificationsModalBody() {
    const body = document.getElementById('gameNotifModalBody');
    if (!body) return;
    const perm = (typeof Notification !== 'undefined') ? Notification.permission : 'unsupported';
    const currentEmail = cachedPrefs.email || getPlayerEmail();

    body.innerHTML = `
      <div style="background:rgba(244,114,182,.09); border:1px solid rgba(244,114,182,.35); border-radius:10px; padding:10px 12px; font-size:12px; color:#fce7f3; line-height:1.45;">
        🛡️ <strong>Marco oficial del juego:</strong> Todos los avisos de Yukiho en celular, navegador o correo salen identificados como notificación oficial de <strong>La Bóveda de los Frágiles</strong> para evitar confusiones con chats personales.
      </div>

      <div class="cc-card" style="margin-top:10px;">
        <h4>📱 Celular / Navegador y 📧 Correo Electrónico</h4>
        <label style="display:flex; align-items:center; gap:8px; font-size:12px; color:#e2e8f0; cursor:pointer;">
          <input type="checkbox" id="ccPrefPush" ${cachedPrefs.browserPush ? 'checked' : ''}>
          <span>Recibir avisos del juego en este celular / navegador (estado: <strong>${escapeHtmlLocal(perm)}</strong>)</span>
        </label>
        <label style="display:flex; align-items:center; gap:8px; font-size:12px; color:#e2e8f0; cursor:pointer;">
          <input type="checkbox" id="ccPrefEmailOpt" ${cachedPrefs.emailOptIn ? 'checked' : ''}>
          <span>Enviar avisos del juego a mi correo electrónico (opcional)</span>
        </label>
        <div class="cc-dock-row">
          <input type="email" id="ccPrefEmailInput" class="cc-input" style="flex:1;" placeholder="tu-correo@ejemplo.com" value="${escapeHtmlLocal(currentEmail)}">
          <select id="ccPrefFreq" class="cc-input" style="max-width:155px;">
            <option value="turn" ${cachedPrefs.frequency === 'turn' ? 'selected' : ''}>Cada respuesta</option>
            <option value="chapter" ${cachedPrefs.frequency === 'chapter' ? 'selected' : ''}>Cierre de capítulo</option>
            <option value="daily" ${cachedPrefs.frequency === 'daily' ? 'selected' : ''}>Resumen diario</option>
          </select>
        </div>
        <div class="cc-dock-row">
          <button type="button" class="cc-btn" id="ccSaveNotifPrefs">Guardar preferencias</button>
          <button type="button" class="cc-btn pink" id="ccTestNotifBtn">🧪 Probar notificación del juego</button>
          <button type="button" class="cc-btn amber" id="ccOpenModeFromNotif">⚙️ Cambiar Modo (IA / 2P)</button>
        </div>
      </div>

      <div style="margin-top:10px; display:flex; flex-direction:column; gap:8px;">
        <div style="font-size:12px; font-weight:700; color:#7dd3fc;">📬 Bandeja oficial del juego</div>
        ${cachedNotices.map((n) => `
          <div class="cc-notice-item">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
              <span class="cc-notice-badge" style="margin:0;">🎮 ${escapeHtmlLocal(n.badge || 'NOTIFICACIÓN DEL JUEGO')}</span>
              <small style="color:#64748b; font-size:10px;">${escapeHtmlLocal(n.sender || 'Yukiho (Personaje del Juego)')}</small>
            </div>
            <div style="font-weight:700; font-size:12.5px; color:#fbbf24;">🌸 ${escapeHtmlLocal(n.title)}</div>
            <div style="font-size:12px; color:#e2e8f0; line-height:1.45;">${escapeHtmlLocal(n.body)}</div>
          </div>
        `).join('')}
      </div>
    `;

    body.querySelector('#ccSaveNotifPrefs').onclick = async () => {
      const wantPush = body.querySelector('#ccPrefPush').checked;
      if (wantPush && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch (_) {}
      }
      try {
        const out = await apiNotif('POST', '/api/notifications', {
          op: 'preferences',
          playerId: getPlayerId(),
          browserPush: wantPush,
          emailOptIn: body.querySelector('#ccPrefEmailOpt').checked,
          email: body.querySelector('#ccPrefEmailInput').value.trim(),
          frequency: body.querySelector('#ccPrefFreq').value,
        });
        cachedPrefs = out.preferences;
        renderNotificationsModalBody();
        showInGameToast({
          badge: 'PREFERENCIAS GUARDADAS',
          title: 'Avisos del juego configurados',
          body: 'Tus alertas móviles/navegador y correo han sido actualizadas dentro del marco oficial del juego.',
          sender: 'Sistema de La Bóveda de los Frágiles',
        });
      } catch (err) {
        alert('Error al guardar preferencias: ' + err.message);
      }
    };

    body.querySelector('#ccTestNotifBtn').onclick = async () => {
      try {
        const out = await apiNotif('POST', '/api/notifications', {
          op: 'test',
          playerId: getPlayerId(),
          roomId: session.roomId || null,
        });
        if (out && out.notification) showInGameToast(out.notification);
        await refreshNotifications();
      } catch (err) {
        alert('No se pudo probar la notificación: ' + err.message);
      }
    };

    body.querySelector('#ccOpenModeFromNotif').onclick = () => {
      closeOverlay('gameNotificationsModal');
      openModeModal();
    };
  }

  function openNotificationsModal() {
    injectStyles();
    let overlay = document.getElementById('gameNotificationsModal');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'gameNotificationsModal';
      overlay.className = 'modal-overlay';
      overlay.innerHTML = `
        <div class="modal-box cc-modal-box">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <h3 style="font-family:'Playfair Display', serif; color:#f9a8d4; font-size:20px; margin:0;">
              🔔 Avisos del Juego · La Bóveda de los Frágiles
            </h3>
            <button type="button" class="modal-close-btn" id="ccCloseNotifModal">✕</button>
          </div>
          <div id="gameNotifModalBody"></div>
        </div>
      `;
      document.body.appendChild(overlay);
      overlay.querySelector('#ccCloseNotifModal').onclick = () => closeOverlay('gameNotificationsModal');
    }
    renderNotificationsModalBody();
    overlay.style.display = '';
    overlay.classList.add('show');
    refreshNotifications();
  }

  async function resumeWithToken(roomId, playerToken, agentApiKey = '', joinCode = '') {
    const rid = String(roomId || '').trim().toUpperCase();
    const tok = String(playerToken || '').trim();
    if (!rid || !tok) {
      alert('Ingresa el código de sala (YK-...) y el token plk_...');
      return;
    }
    const prev = { ...session };
    try {
      session = {
        mode: 'coop_agent',
        roomId: rid,
        role: 'player',
        token: tok,
        joinCode: String(joinCode || '').trim().toUpperCase(),
        agentApiKey: String(agentApiKey || '').trim(),
        lastSeq: 0,
      };
      const data = await apiCoop('GET', `/api/coop?roomId=${encodeURIComponent(rid)}&sinceSeq=0`);
      session.mode = data.mode || 'coop_agent';
      session.role = data.role || 'player';
      session.lastSeq = data.lastSeq || 0;
      if (data.state) adoptRoomStateIntoStory(data.state);
      saveSession();
      updateModeButton();
      renderDock(data.chatStatus);
      startPolling();
      closeOverlay('coopCloudModal');
      showInGameToast({
        badge: 'SALA RECONECTADA',
        title: `Sala ${rid} cargada (Escena ${data.state && data.state.chapter || 1})`,
        body: 'Tu partida y conexión 2-Jugadores están listas en línea.',
        sender: 'Sistema de La Bóveda de los Frágiles',
      });
    } catch (err) {
      session = prev;
      saveSession();
      alert('No se pudo reconectar a la sala: ' + err.message);
    }
  }

  function init() {
    loadSession();
    updateModeButton();

    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room');
    const urlJoin = params.get('join');
    const urlToken = params.get('token');
    const urlAgent = params.get('agent');
    if (urlRoom && urlToken) {
      if (window.history && window.history.replaceState) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
      resumeWithToken(urlRoom, urlToken, urlAgent || '', urlJoin || '');
    } else if (urlRoom && urlJoin) {
      joinHumanRoom(urlRoom, urlJoin, getPlayerName());
    } else if (isActive()) {
      renderDock();
      startPolling();
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && isActive()) pollOnce();
    });
    window.addEventListener('focus', () => {
      if (isActive()) pollOnce();
    });

    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      refreshNotifications();
    }
  }

  window.CoopCloudClient = {
    init,
    isActive,
    isLoopbackHost,
    openModeModal,
    openNotificationsModal,
    sendTurn,
    showInGameToast,
    refreshNotifications,
  };
})();
