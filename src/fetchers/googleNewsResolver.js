/**
 * googleNewsResolver.js — Resolve os redirects do Google News para a URL final
 * do artigo e DESCARTA artigos removidos (404/410) ANTES de servirem o feed.
 *
 * Contexto (verificado em 08/2026):
 *  - Links do Google News RSS (`news.google.com/rss/articles/CBMi...`) não têm
 *    mais a URL embutida no path (o segmento base64 virou protobuf ofuscado) e
 *    o HTML intermediário é um splash 100% JS (`DotsSplashUi`) SEM `data-n-a-sg`
 *    nem URL do publisher. Ou seja: "parse do HTML" não funciona mais — só
 *    executando JS (Puppeteer) é possível descobrir a URL real.
 *
 * Estratégias (em ordem):
 *  1. Decode do segmento base64 do path (instantâneo; funciona p/ formatos antigos)
 *  2. Execução de JS via Puppeteer/Chromium (OPCIONAL — ver abaixo)
 *
 * VALIDAÇÃO DE 404/410 ESTENDIDA: além dos links resolvidos do Google News,
 * TODOS os links http(s) do feed (diretos de GE, Lance, UOL, scrapers...) são
 * validados e artigos removidos (404/410) são descartados. Os links diretos
 * usam a mesma infraestrutura de cache (6h) e respeitam o mesmo deadline do
 * passe — itens não validados a tempo ficam como estão (fail-open).
 *
 * Puppeteer é uma dependência OPCIONAL: se o Chromium não estiver disponível
 * (falha de download no deploy, ambiente sem deps de navegador), o servidor
 * continua funcionando normalmente — os links do Google News ficam como estão
 * e o app usa o "Abrir no navegador" como fallback.
 *
 * Sempre fail-open: erro de rede/timeout NUNCA é tratado como artigo removido
 * (só 404/410 definitivos descartam). Resolução falha → mantém o link original.
 */
const fetch = require('node-fetch');

// Puppeteer OPCIONAL — require com try/catch para nunca derrubar o servidor
let puppeteer = null;
try {
  puppeteer = require('puppeteer');
} catch (e) {
  puppeteer = null;
}

const BROWSER_UA = 'Mozilla/5.0 (Linux; Android 11; Mobile) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';

/** TTL do cache de resolução (6h) — evita re-resolver os mesmos links a cada 5min */
const RESOLUTION_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 2000;

// chave: URL do Google News → { resolved: string|null, dead: boolean, ts: number }
const cache = new Map();

/** Evita repetir o warn de Puppeteer indisponível a cada passe (5min) */
let puppeteerWarned = false;

// ─── Utilitários ──────────────────────────────────────────────────────────

function isGoogleNewsLink(link) {
  return typeof link === 'string' && link.indexOf('news.google.com') !== -1;
}

/** true se o link é http(s) — candidato à validação de 404/410 */
function isHttpLink(link) {
  return typeof link === 'string' && /^https?:\/\//i.test(link);
}

// ─── Estratégia 1: decode do segmento base64 (instantâneo) ────────────────

/**
 * Tenta extrair a URL real do path `/articles/<base64>` do link do Google News.
 * Retorna o link original se não conseguir (fail-open).
 */
function fastResolve(link) {
  if (!isGoogleNewsLink(link)) return link;
  const m = String(link).match(/\/articles\/([A-Za-z0-9_-]+)/);
  if (!m) return link;
  try {
    let enc = m[1].replace(/-/g, '+').replace(/_/g, '/');
    while (enc.length % 4) enc += '=';
    const decoded = Buffer.from(enc, 'base64').toString('utf-8');
    const urlMatches = decoded.match(/https?:\/\/[^\s"'<>]+/g) || [];
    for (let i = 0; i < urlMatches.length; i++) {
      const candidate = urlMatches[i].replace(/[.,;)\]]+$/, '');
      // Mesma regra do GoogleNewsUrlResolver (app): pula news.google.com e
      // páginas de busca do Google — só aceita URL de artigo de publisher
      if (candidate.startsWith('http')
          && candidate.indexOf('news.google.com') === -1
          && candidate.indexOf('google.com/search') === -1) {
        return candidate;
      }
    }
  } catch (e) {}
  return link;
}

// ─── Estratégia 2: execução de JS via Puppeteer ────────────────────────────

/**
 * Navega até o link do Google News com o Chromium headless. O splash JS
 * redireciona para o artigo; captura a URL final (ou extrai do DOM como
 * fallback). Retorna null se não conseguir (fail-open).
 */
async function resolveWithBrowser(browser, link, timeoutMs) {
  if (!browser) return null;
  let page = null;
  try {
    page = await browser.newPage();
    await page.setUserAgent(BROWSER_UA);
    await page.setJavaScriptEnabled(true);
    await page.goto(link, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {});
    // O splash redireciona via JS — espera o domínio sair do news.google.com
    // (cobre redirects lentos sem custo fixo para redirects rápidos)
    await page.waitForFunction(
      function () { return window.location.hostname.indexOf('news.google.com') === -1; },
      { timeout: Math.min(timeoutMs, 6000) }
    ).catch(function () {});
    const finalUrl = page.url();
    if (finalUrl && !isGoogleNewsLink(finalUrl)) {
      return finalUrl;
    }
    // Ainda no Google News (ex.: página /articles/ intermediária) — extrai do DOM
    const extracted = await page.evaluate(() => {
      const canon = document.querySelector('link[rel="canonical"]');
      if (canon && canon.href && canon.href.indexOf('news.google.com') === -1
          && canon.href.indexOf('google.com/search') === -1) {
        return canon.href;
      }
      const anchors = document.querySelectorAll('a[href]');
      for (let i = 0; i < anchors.length; i++) {
        const href = anchors[i].href || '';
        if (href.indexOf('http') === 0
            && href.indexOf('google') === -1
            && href.indexOf('gstatic') === -1
            && href.indexOf('googleusercontent') === -1) {
          return href;
        }
      }
      return null;
    }).catch(() => null);
    return extracted || null;
  } catch (e) {
    return null;
  } finally {
    if (page) {
      try { await page.close(); } catch (e) {}
    }
  }
}

// ─── Validação da URL final (descarta artigos removidos) ─────────────────

/**
 * Verifica se a URL final do artigo ainda existe.
 * Retorna 'removed' APENAS em 404/410 definitivos. Todo o resto (rede, timeout,
 * 403 anti-bot, 429, 5xx) é fail-open → 'alive'.
 */
async function validateArticle(url, timeoutMs) {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept': 'text/html,application/xhtml+xml',
        'Range': 'bytes=0-4096', // minimiza o download
      },
      timeout: timeoutMs,
    });
    const status = res.status;
    // Consome o corpo (alguns servidores ignoram o Range) — sem isso o socket
    // fica preso no pool até o GC e pode esgotar conexões no plano free
    if (res.body && res.body.resume) res.body.resume();
    if (status === 404 || status === 410) return 'removed';
    return 'alive';
  } catch (e) {
    return 'alive';
  }
}

// ─── Cache de resolução (Map com TTL) ─────────────────────────────────────

function cacheGet(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > RESOLUTION_TTL_MS) {
    cache.delete(key);
    return null;
  }
  // Refresh da ordem (evicção simples estilo LRU)
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

function cacheSet(key, value) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    // Limpeza simples: remove a entrada mais antiga
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { resolved: value.resolved, dead: value.dead, ts: Date.now() });
}

/** Aplica um resultado de cache num item (marca remoção se cache diz dead). */
function applyCached(item, cached, stats) {
  if (cached.resolved && cached.resolved !== item.link) {
    item.link = cached.resolved;
    if (stats) stats.resolved++;
  }
  if (cached.dead) {
    item._gnRemoved = true;
    if (stats) stats.removed++;
  }
}

// ─── Processamento em lote (concorrência limitada + deadline) ────────────

/**
 * Resolve links do Google News de uma lista de itens e remove artigos mortos.
 * Muta os itens (item.link) e retorna { items (sem os marcadores internos), stats }.
 *
 * opts:
 *  - deadlineMs:     tempo máximo total (default 15000ms)
 *  - maxConcurrent:  navegadores/requisições em paralelo (default 3)
 *
 * Nunca rejeita e nunca esvazia a lista: itens não resolvidos ficam com o link
 * original do Google News.
 */
async function processItems(items, opts) {
  opts = opts || {};
  const deadline = Date.now() + (opts.deadlineMs || 15000);
  const maxConcurrent = opts.maxConcurrent || 3;
  const stats = { googleNews: 0, direct: 0, resolved: 0, removed: 0, unresolved: 0 };

  // ─── Fase 1: cache + fast path (decode base64, instantâneo) ───
  // Cobre TODOS os links http(s): Google News (resolve + valida) e links
  // diretos (GE, Lance, UOL, scrapers...) que validam a própria URL.
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || !isHttpLink(item.link)) continue;

    const original = item.link;
    if (isGoogleNewsLink(original)) {
      stats.googleNews++;
      const cached = cacheGet(original);
      if (cached) {
        applyCached(item, cached, stats);
        continue;
      }
      const resolved = fastResolve(original);
      if (resolved !== original) {
        item.link = resolved;
        item._gnOriginal = original; // p/ cachear o resultado da validação
        stats.resolved++;
        item._needsValidate = true; // valida no pool (respeita deadline)
      } else {
        item._needsJs = true; // requer JS (Puppeteer)
      }
    } else {
      // Link direto — valida a própria URL contra 404/410 (fail-open)
      stats.direct++;
      const cached = cacheGet(original);
      if (cached) {
        applyCached(item, cached, stats);
        continue;
      }
      item._needsValidate = true;
    }
  }

  // ─── Fase 2: pool de trabalho (resolução JS + validação) ───
  const todo = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item && (item._needsValidate || item._needsJs)) todo.push(item);
  }

  // Só lança o Chromium se houver item que precisa de JS (validação não usa browser)
  let browser = null;
  const needsBrowser = todo.some(function (i) { return i._needsJs; });
  if (needsBrowser && puppeteer) {
    try {
      browser = await puppeteer.launch({
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
        ],
      });
    } catch (e) {
      browser = null;
      if (!puppeteerWarned) {
        puppeteerWarned = true;
        console.warn('  [googleNewsResolver] Puppeteer indisponível, resolução por JS desativada: ' + e.message);
      }
    }
  }

  let cursor = 0;
  const worker = async () => {
    while (cursor < todo.length) {
      if (Date.now() > deadline) return;
      const item = todo[cursor++];
      if (!item) continue;
      try {
        if (item._needsValidate) {
          // Não inicia validação nova depois do deadline — item fica no feed
          // (fail-open) e é contado como "não validado" no stats
          if (Date.now() > deadline) {
            item._needsValidate = false;
            stats.unresolved++;
            continue;
          }
          const verdict = await validateArticle(item.link, 8000);
          const dead = verdict === 'removed';
          if (dead) {
            item._gnRemoved = true;
            stats.removed++;
          }
          // Cacheia para não re-validar na próxima passada
          cacheSet(item._gnOriginal || item.link, { resolved: item.link, dead });
          item._needsValidate = false;
          continue;
        }
        // _needsJs — re-checa cache (pode ter sido preenchido por outra chamada)
        const cached = cacheGet(item.link);
        if (cached) {
          applyCached(item, cached, stats);
          item._needsJs = false;
          continue;
        }
        const original = item.link; // link GN (ainda não sobrescrito)
        const resolved = await resolveWithBrowser(browser, original, 8000);
        if (resolved) {
          item.link = resolved;
          stats.resolved++;
          // Não ultrapassa o deadline só para validar
          if (Date.now() > deadline) {
            item._needsJs = false;
            continue;
          }
          const verdict = await validateArticle(resolved, 8000);
          const dead = verdict === 'removed';
          if (dead) {
            item._gnRemoved = true;
            stats.removed++;
          }
          cacheSet(original, { resolved, dead });
        } else {
          stats.unresolved++;
          cacheSet(original, { resolved: null, dead: false });
        }
        item._needsJs = false;
      } catch (e) {
        // nunca deixa um erro derrubar o processo
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(maxConcurrent, Math.max(todo.length, 1)) }, worker));

  if (browser) {
    try { await browser.close(); } catch (e) {}
  }

  // ─── Fase 3: filtra removidos + limpa marcadores internos ───
  const kept = [];
  let remaining = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    if (item._gnRemoved) {
      delete item._gnRemoved;
      delete item._needsValidate;
      delete item._needsJs;
      delete item._gnOriginal;
      continue;
    }
    if (item._needsValidate || item._needsJs) remaining++;
    delete item._gnRemoved;
    delete item._needsValidate;
    delete item._needsJs;
    delete item._gnOriginal;
    kept.push(item);
  }
  stats.unresolved += remaining;

  return { items: kept, stats };
}

module.exports = {
  processItems,
  isGoogleNewsLink,
  fastResolve,
  // expostos para teste/debug
  _validateArticle: validateArticle,
};
