/**
 * liveScore.js — Monitor de placar AO VIVO do Atlético-GO com notificações
 * push (OneSignal) de gol e eventos da partida.
 *
 * Como funciona:
 *   - A cada LIVE_POLL_INTERVAL_S (padrão 60s) o servidor consulta o
 *     liveScraper (placardefutebol.com.br, grátis e sem API key).
 *   - Uma máquina de estados simples compara o placar da última checagem
 *     com o atual: se algum lado aumentou, é GOL → envia push.
 *   - Também notifica: começo do jogo, intervalo, 2º tempo e fim de jogo.
 *   - Quando não há jogo ao vivo, o polling cai para LIVE_IDLE_INTERVAL_S
 *     (padrão 10 min) — e volta a 60s dentro da janela do próximo jogo
 *     (2h antes até 3h depois, via gameScraper).
 *
 * Configuração (variáveis de ambiente):
 *   ONESIGNAL_APP_ID       — App ID do OneSignal (dashboard → Settings → Keys & IDs)
 *   ONESIGNAL_REST_API_KEY — REST API Key do OneSignal (dashboard → Settings → Keys & IDs)
 *   LIVE_SCORE_ENABLED     — 'false' desliga o monitor (padrão: ligado)
 *   LIVE_POLL_INTERVAL_S   — intervalo durante jogo ao vivo (padrão: 60)
 *   LIVE_IDLE_INTERVAL_S   — intervalo sem jogo (padrão: 600)
 *
 * Fail-open: sem chave do OneSignal, sem internet ou com o scraper quebrado,
 * o servidor continua de pé e apenas registra o evento no log — o app nunca
 * fica refém do placar ao vivo.
 */
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const liveScraper = require('./fetchers/liveScraper');
const gameScraper = require('./fetchers/gameScraper');

const ONESIGNAL_API = 'https://onesignal.com/api/v1/notifications';
const STATE_FILE = path.join(__dirname, '..', 'data', 'liveScoreState.json');

const POLL_INTERVAL_MS = Number(process.env.LIVE_POLL_INTERVAL_S || 60) * 1000;
const IDLE_INTERVAL_MS = Number(process.env.LIVE_IDLE_INTERVAL_S || 600) * 1000;
/** Janela ao redor do próximo jogo em que o polling fica rápido (2h antes → 3h depois) */
const PRE_WINDOW_MS = 2 * 60 * 60 * 1000;
const POST_WINDOW_MS = 3 * 60 * 60 * 1000;
/** Janela para considerar que o jogo "começou há pouco" (push de começo sem spam pós-restart) */
const START_WINDOW_MS = 25 * 60 * 1000;

// ─── Estado (resiste a restart do servidor via arquivo) ─────────────
let state = null; // { matchKey, homeGoals, awayGoals, statusLabel, phase, sentStart }
let lastLiveMatch = null; // snapshot do último jogo ao vivo visto (para o endpoint)
let lastCheckAt = 0;
let timer = null;
let checking = false;

// ─── Persistência do estado ─────────────────────────────────────────
function persist() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ state, lastLiveMatch, savedAt: new Date().toISOString() }));
  } catch (err) {
    // Arquivo é só conveniência — nunca derruba o monitor
  }
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
      if (raw && raw.state) state = raw.state;
      if (raw && raw.lastLiveMatch) lastLiveMatch = raw.lastLiveMatch;
      console.log('[liveScore] Estado restaurado do arquivo.');
    }
  } catch (err) {
    // Sem estado anterior — o primeiro avistamento vira baseline (sem push)
  }
}

// ─── Fases do jogo (para detectar intervalo / 2º tempo) ─────────────
function phaseOf(label) {
  if (!label) return 'LIVE';
  const s = String(label).toLowerCase();
  if (s.includes('intervalo') || s.includes('int') || s.includes('-')) {
    if (s.includes('intervalo') || s.includes('int')) return 'INT';
  }
  const m = String(label).match(/(\d{1,3})/);
  if (m) {
    const min = parseInt(m[1], 10);
    return min <= 45 ? '1T' : '2T';
  }
  return 'LIVE';
}

// ─── OneSignal push ─────────────────────────────────────────────────
async function sendPush(headings, contents, data) {
  const appId = process.env.ONESIGNAL_APP_ID;
  const restKey = process.env.ONESIGNAL_REST_API_KEY;
  if (!appId || !restKey) {
    console.warn('[liveScore] Push não enviado — configure ONESIGNAL_APP_ID e ONESIGNAL_REST_API_KEY. Evento: ' + contents);
    return;
  }
  try {
    await axios.post(ONESIGNAL_API, {
      app_id: appId,
      included_segments: ['Active Subscriptions'],
      headings: { en: headings, pt: headings },
      contents: { en: contents, pt: contents },
      data: data || {},
    }, {
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Basic ' + restKey,
      },
      timeout: 15000,
    });
    console.log('[liveScore] ✅ Push enviado:', contents);
  } catch (err) {
    const detail = err.response && err.response.data
      ? JSON.stringify(err.response.data) : err.message;
    console.error('[liveScore] Falha ao enviar push:', detail);
  }
}

function scoreText(m) {
  return `${m.homeTeam} ${m.homeGoals}×${m.awayGoals} ${m.awayTeam}`;
}

function roomUrl(m) {
  // Toque na notificação de gol → abre direto o chat da partida
  return m.room ? `maisatleticogo://chat/${m.room}` : 'maisatleticogo://live';
}

// ─── Eventos ────────────────────────────────────────────────────────
async function notifyGoal(match, homeScored) {
  const scorerIsAtletico = homeScored ? match.atleticoIsHome : !match.atleticoIsHome;
  const minute = match.minute > 0 ? ` (${match.minute}')` : '';
  if (scorerIsAtletico) {
    await sendPush(
      '⚽ GOOOL DO ATLÉTICO-GO!',
      `GOOOOOL! ${scoreText(match)}${minute}. Comente com a torcida!`,
      { url: roomUrl(match) }
    );
  } else {
    await sendPush(
      'Gol do adversário 😤',
      `${scoreText(match)}${minute}. Bora reagir, Dragão!`,
      { url: roomUrl(match) }
    );
  }
}

async function notifyStart(match) {
  await sendPush(
    '🔴 COMEÇOU!',
    `${match.homeTeam} × ${match.awayTeam} em andamento. Acompanhe ao vivo!`,
    { url: 'maisatleticogo://live' }
  );
}

async function notifyInterval(match) {
  await sendPush(
    '⏸️ Intervalo',
    `${scoreText(match)}. Volta que o Dragão precisa de você no chat!`,
    { url: 'maisatleticogo://live' }
  );
}

async function notifySecondHalf(match) {
  await sendPush(
    '▶️ 2º TEMPO',
    `${scoreText(match)}. Segundo tempo rolando!`,
    { url: 'maisatleticogo://live' }
  );
}

async function notifyFinal(prev) {
  await sendPush(
    '🏁 Fim de jogo!',
    `${scoreText(prev)}. Deixe sua análise na torcida!`,
    { url: 'maisatleticogo://live' }
  );
}

// ─── Checagem principal ─────────────────────────────────────────────
/**
 * Consulta o scraper, compara com o estado anterior e dispara os pushes.
 * @returns {Promise<object|null>} o jogo ao vivo atual (ou null se não está ao vivo)
 */
async function check() {
  let match = null;
  try {
    match = await liveScraper.fetchLiveMatch();
  } catch (err) {
    // Scraper fora do ar NÃO encerra o estado (evita push de "fim de jogo" falso)
    console.error('[liveScore] Erro no scraper ao vivo:', err.message);
    return state ? lastLiveMatch : null;
  }

  if (match) {
    lastLiveMatch = match;
    lastCheckAt = Date.now();

    const prev = state && state.matchKey === match.key ? state : null;

    // ─── Primeiro avistamento (baseline) — não notifica gols passados ───
    if (!prev) {
      const startedRecently = match.timestamp > 0
        && (Date.now() - match.timestamp * 1000) < START_WINDOW_MS;
      state = {
        matchKey: match.key,
        homeTeam: match.homeTeam,
        awayTeam: match.awayTeam,
        homeGoals: match.homeGoals,
        awayGoals: match.awayGoals,
        statusLabel: match.statusLabel,
        phase: phaseOf(match.statusLabel),
        sentStart: startedRecently,
      };
      if (startedRecently) {
        console.log('[liveScore] Jogo começou agora — avisando a torcida.');
        notifyStart(match);
      } else {
        console.log('[liveScore] Baseline do jogo ao vivo (sem push):', scoreText(match));
      }
      persist();
      return match;
    }

    // ─── Gols (placar subiu em algum lado) ───
    if (match.homeGoals > prev.homeGoals) {
      console.log(`[liveScore] GOL da casa: ${scoreText(match)}`);
      await notifyGoal(match, true);
    } else if (match.awayGoals > prev.awayGoals) {
      console.log(`[liveScore] GOL do visitante: ${scoreText(match)}`);
      await notifyGoal(match, false);
    }

    // ─── Transições de fase (intervalo / 2º tempo) ───
    const newPhase = phaseOf(match.statusLabel);
    if (prev.phase && newPhase !== prev.phase) {
      if (newPhase === 'INT') {
        console.log('[liveScore] Intervalo:', scoreText(match));
        await notifyInterval(match);
      } else if (prev.phase === 'INT' && newPhase === '2T') {
        console.log('[liveScore] 2º tempo:', scoreText(match));
        await notifySecondHalf(match);
      }
    }

    state = {
      matchKey: match.key,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      homeGoals: match.homeGoals,
      awayGoals: match.awayGoals,
      statusLabel: match.statusLabel,
      phase: newPhase,
      sentStart: true,
    };
    persist();
    return match;
  }

  // ─── Não há mais jogo ao vivo — encerra se estávamos acompanhando um ───
  if (state) {
    console.log('[liveScore] Jogo saiu do ar (fim/adiado). Resultado final:', scoreText(state));
    await notifyFinal(state);
    state = null;
    persist();
  }
  lastLiveMatch = null;
  return null;
}

// ─── Endpoint /placar-ao-vivo ───────────────────────────────────────
/**
 * Snapshot atual para o app: o último jogo ao vivo visto, com os campos no
 * mesmo formato do /proximo-jogo (homeTeam, awayTeam, ..., timestamp, room).
 * Se o snapshot estiver velho (> 90s), força uma checagem na hora.
 */
async function getSnapshot() {
  const staleMs = 90 * 1000;
  if (!lastLiveMatch || (Date.now() - lastCheckAt) > staleMs) {
    try {
      await check();
    } catch (err) {
      console.error('[liveScore] getSnapshot:', err.message);
    }
  }
  return lastLiveMatch;
}

// ─── Polling ────────────────────────────────────────────────────────
async function poll() {
  if (checking) return; // nunca roda em paralelo
  checking = true;
  let interval = IDLE_INTERVAL_MS;
  try {
    const live = await check();
    if (live) {
      interval = POLL_INTERVAL_MS;
    } else {
      // Sem jogo ao vivo: polling rápido apenas perto do próximo jogo
      try {
        const next = await gameScraper.fetchNextGame();
        if (next && next.timestamp) {
          const t = next.timestamp * 1000;
          const now = Date.now();
          if (now >= t - PRE_WINDOW_MS && now <= t + POST_WINDOW_MS) {
            interval = POLL_INTERVAL_MS;
          }
        }
      } catch (err) {
        console.error('[liveScore] Erro ao consultar próximo jogo:', err.message);
      }
    }
  } catch (err) {
    console.error('[liveScore] Erro no poll:', err.message);
  }
  checking = false;
  timer = setTimeout(poll, interval);
}

/** Inicia o monitor (uma vez). Fail-open: nunca derruba o servidor. */
function start() {
  if (process.env.LIVE_SCORE_ENABLED === 'false') {
    console.log('[liveScore] Monitor de placar ao vivo DESLIGADO (LIVE_SCORE_ENABLED=false).');
    return;
  }
  const configured = !!(process.env.ONESIGNAL_APP_ID && process.env.ONESIGNAL_REST_API_KEY);
  console.log('[liveScore] Monitor de placar ao vivo iniciado.'
    + (configured ? ' OneSignal configurado.' : ' OneSignal SEM chave — pushes desativados até configurar.'));
  loadState();
  poll();
}

/** Apenas para testes/debug: executa uma checagem única */
async function checkOnce() {
  const m = await check();
  console.log('[liveScore] checkOnce →', m ? scoreText(m) : 'nenhum jogo ao vivo');
  return m;
}

module.exports = { start, check, checkOnce, getSnapshot };
