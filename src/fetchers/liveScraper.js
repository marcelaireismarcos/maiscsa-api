/**
 * liveScraper.js — Scraper do jogo AO VIVO do CSA.
 *
 * Fontes (placardefutebol.com.br, mesmo site do gameScraper):
 *   1. GET /jogos-em-andamento  → lista todos os jogos em andamento com
 *      minuto ("37 MIN"), nomes e placar — tudo no HTML server-rendered.
 *   2. GET <href do jogo> (página individual, ~11KB) → horário de início
 *      ("15/08/2026 às 16:00"), competição, rodada, estádio e escudos.
 *      Usada apenas para completar os detalhes do jogo ao vivo.
 *
 * Retorna o jogo do CSA se estiver AO VIVO, ou null caso contrário.
 */
const axios = require('axios');
const cheerio = require('cheerio');
const NodeCache = require('node-cache');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const BASE = 'https://www.placardefutebol.com.br';
const LIVE_URL = BASE + '/jogos-em-andamento';

/** Detalhes da página individual do jogo — cache de 30 min (não muda durante a partida) */
const detailCache = new NodeCache({ stdTTL: 1800 });

/** Mesma regex do gameScraper: aceita "CSA", "Centro Sportivo Alagoano", "Azulão", etc. */
const CSA_RE = /(?:^|[^a-z0-9])csa(?:[^a-z0-9]|$)|centro sportivo alagoano|azulao|mutange/i;

/**
 * Busca o jogo ao vivo do CSA.
 * @returns {Promise<object|null>} jogo normalizado ou null (não está ao vivo).
 */
async function fetchLiveMatch() {
  const { data: html } = await axios.get(LIVE_URL, {
    headers: { 'User-Agent': USER_AGENT },
    timeout: 10000,
  });
  const $ = cheerio.load(html);

  // ─── Encontra o jogo do CSA na lista de jogos em andamento ───
  // Estrutura (verificado em 2026):
  //   <a href="/liga/DD-MM-AAAA-time-x-time.html">
  //     <div class="row align-items-center content">
  //       <div class="w-25 p-1 status text-center"><span class="badge ...">37 MIN</span></div>
  //       <div class="w-25 p-2 team-name"><h5 class="text-right team_link">Casa</h5></div>
  //       <div class="w-25 p-1 match-score ..."><span class="badge badge-default">1</span></div>
  //       <div class="w-25 p-1 match-vs ...">x</div>
  //       <div class="w-25 p-1 match-score ..."><span class="badge badge-default">0</span></div>
  //       <div class="w-25 p-2 team-name"><h5 class="text-left team_link">Fora</h5></div>
  //     </div>
  //   </a>
  // Cabeçalhos de liga:
  //   <a href="/liga"><div class="row row-fix"><div class="... league-name"><h3 class="match-list_league-name">Nome</h3></div>
  let match = null;
  let currentLeague = '';

  $('a').each((_, el) => {
    const href = $(el).attr('href') || '';
    // Cabeçalho de liga (sem data no href → não é jogo)
    const leagueName = $(el).find('.match-list_league-name').first().text().trim();
    if (leagueName) {
      currentLeague = leagueName;
      return;
    }

    const row = $(el).find('> div.row.align-items-center.content');
    if (!row.length) return;

    const teamNames = row.find('.team-name').map((_, t) => $(t).text().trim()).get();
    const scores = row.find('.match-score .badge').map((_, t) => $(t).text().trim()).get();
    const statusLabel = row.find('.status .badge').first().text().trim();

    if (teamNames.length < 2) return;

    const homeName = teamNames[0];
    const awayName = teamNames[1];
    // Normaliza antes de testar: o HTML pode trazer "é" composto ou decomposto,
    // quebrando a comparação direta com o acento do fonte (mesma correção do gameScraper).
    const homeIsCsa = CSA_RE.test(normalizeName(homeName));
    const awayIsCsa = CSA_RE.test(normalizeName(awayName));
    if (!homeIsCsa && !awayIsCsa) return;

    match = {
      key: href, // URL do jogo = id estável da partida
      url: href,
      homeTeam: homeName,
      awayTeam: awayName,
      homeGoals: parseInt(scores[0], 10) || 0,
      awayGoals: parseInt(scores[1], 10) || 0,
      statusLabel: statusLabel || 'AO VIVO',
      minute: extractMinute(statusLabel),
      status: normalizeStatus(statusLabel),
      csaIsHome: homeIsCsa,
      competition: currentLeague,
      round: '',
      venue: '',
      homeLogo: '',
      awayLogo: '',
      timestamp: 0,
    };
  });

  if (!match) return null;

  // ─── Detalhes da página individual (horário de início, competição, escudos) ───
  try {
    const details = await fetchMatchDetails(match.url);
    match.timestamp = details.timestamp;
    match.competition = details.competition || match.competition;
    match.round = details.round;
    match.venue = details.venue;
    match.homeLogo = details.homeLogo;
    match.awayLogo = details.awayLogo;
  } catch (err) {
    console.warn('[liveScraper] Falha ao buscar detalhes do jogo:', err.message);
  }

  // A sala do chat é "cor_<timestamp>" — mesmo formato usado pelo app no card
  // do próximo jogo (gameScraper calcula o timestamp com o mesmo fuso BRT),
  // garantindo que o chat pré-jogo e o chat ao vivo sejam a MESMA sala.
  match.room = match.timestamp > 0 ? 'cor_' + match.timestamp : '';

  console.log(`[liveScraper] AO VIVO: ${match.homeTeam} ${match.homeGoals}×${match.awayGoals} ${match.awayTeam} (${match.statusLabel})`);
  return match;
}

/**
 * Detalhes da página individual do jogo (cacheada por URL da partida):
 * horário de início (BRT → timestamp), competição, rodada, estádio e escudos.
 */
async function fetchMatchDetails(matchUrl) {
  const cached = detailCache.get(matchUrl);
  if (cached) return cached;

  const url = matchUrl.startsWith('http') ? matchUrl : BASE + matchUrl;
  const { data: html } = await axios.get(url, {
    headers: { 'User-Agent': USER_AGENT },
    timeout: 10000,
  });
  const $ = cheerio.load(html);

  const details = {
    timestamp: 0,
    competition: '',
    round: '',
    venue: '',
    homeLogo: '',
    awayLogo: '',
  };

  // Competição: "Campeonato Brasileiro - Série B - 2026" → remove o ano do fim
  let league = $('.match__league-name').first().text().trim();
  league = league.replace(/\s*-\s*\d{4}\s*$/, '');
  details.competition = league;

  details.round = $('.match-group').first().text().trim();

  // Escudos: primeiro e segundo <img class="logo"> do card do jogo
  const logos = $('.match-card-first-row img.logo').map((_, el) =>
    $(el).attr('src') || '').get();
  if (logos.length > 0) details.homeLogo = normalizeImageUrl(logos[0]);
  if (logos.length > 1) details.awayLogo = normalizeImageUrl(logos[1]);

  // Linhas de detalhe: "15/08/2026 às 16:00", "Estádio Rei Pelé (Maceió, AL)", ...
  $('.match-details p').each((_, el) => {
    const text = $(el).text().trim();
    const dt = text.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s*[àa]s?\s*(\d{1,2}):(\d{2})/i);
    if (dt) {
      const [, day, month, year, hour, min] = dt;
      // O placardefutebol exibe horários no fuso BRT (UTC-3)
      details.timestamp = Math.floor(
        new Date(`${year}-${month}-${day}T${hour}:${min}:00-03:00`).getTime() / 1000
      );
    } else if (text.includes('(') && text.includes(')') && !text.toLowerCase().includes('transmiss')) {
      details.venue = text;
    }
  });

  detailCache.set(matchUrl, details);
  return details;
}

/** Extrai o minuto do rótulo de status ("37 MIN", "45+2 MIN") ou -1 */
function extractMinute(label) {
  if (!label) return -1;
  const m = String(label).match(/(\d{1,3})(?:\+(\d{1,2}))?/);
  if (!m) return -1;
  return parseInt(m[1], 10) + (m[2] ? parseInt(m[2], 10) : 0);
}

/** Normaliza o status para o mesmo vocabulário do app (1H/2H/HT/LIVE/FT) */
function normalizeStatus(label) {
  if (!label) return 'LIVE';
  const s = String(label).toLowerCase();
  if (s.includes('intervalo') || s.includes('int')) return 'HT';
  if (s.includes('encerrado') || s.includes('fim')) return 'FT';
  const min = extractMinute(label);
  if (min >= 0) return min >= 46 ? '2H' : '1H';
  return 'LIVE';
}

/** "CSA" / "Azulão" → "csa" / "azulao" (minúsculas, sem acentos). */
function normalizeName(name) {
  return String(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizeImageUrl(src) {
  if (!src) return '';
  if (src.startsWith('//')) return 'https:' + src;
  if (src.startsWith('/')) return BASE + src;
  return src;
}

/** Limpa o cache de detalhes (útil para testes/debug) */
function clearDetailCache() {
  detailCache.flushAll();
}

module.exports = { fetchLiveMatch, fetchMatchDetails, clearDetailCache };
