// Polyfill Promise.allSettled para Node.js < 12
if (!Promise.allSettled) {
  Promise.allSettled = function(promises) {
    return Promise.all(promises.map(function(p) {
      return p
        .then(function(value) { return { status: 'fulfilled', value: value }; })
        .catch(function(reason) { return { status: 'rejected', reason: reason }; });
    }));
  };
}

const Parser = require('rss-parser');
const https  = require('https');
const http   = require('http');
const googleNewsResolver = require('./googleNewsResolver');

// Parser com todos os campos de imagem possíveis no RSS
const parser = new Parser({
  timeout: 20000,
  headers: {
    'User-Agent': 'Mozilla/5.0 (Linux; Android 11; Mobile) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
    'Accept': 'application/rss+xml, application/xml, text/xml, */*',
  },
  customFields: {
    item: [
      ['media:content',        'mediaContent',        { keepArray: false }],
      ['media:thumbnail',      'mediaThumbnail',      { keepArray: false }],
      ['media:group',          'mediaGroup',          { keepArray: false }],
      ['enclosure',            'enclosure',           { keepArray: false }],
      ['content:encoded',      'contentEncoded'],
      ['description',          'descriptionRaw'],
    ],
  },
});

// ─── Fontes RSS ────────────────────────────────────────────────
const SOURCES = [
  // ── FEEDS RSS DIRETOS (com imagem) ──────────────────────────
  {
    name:   'GE Fluminense',
    url:    'https://ge.globo.com/rj/futebol/times/fluminense/feed/',
    color:  '#9E1B32',
    filter: false,
  },
  {
    name:   'Lance!',
    url:    'https://www.lance.com.br/feed/',
    color:  '#FF6F00',
    filter: false,
  },
  // ── GOOGLE NEWS ────────────────────────────────────────────
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=Fluminense+futebol&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#9E1B32',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=%22Fluminense+FC%22+futebol&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#9E1B32',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=%22Tricolor+Carioca%22+futebol&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#006442',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=Fluminense+not%C3%ADcias+2026&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#9E1B32',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=site:uol.com.br+fluminense&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#9E1B32',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=site:ge.globo.com+fluminense&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#006442',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=site:espn.com.br+fluminense&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#E63946',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=site:cnnbrasil.com.br+fluminense&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#2E7D32',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=site:terra.com.br+fluminense&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#1565C0',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=site:lance.com.br+fluminense&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#FF6F00',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=site:oglobo.globo.com+fluminense&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#9E1B32',
    filter:       false,
    isGoogleNews: true,
  },
  {
    name:         'Google News',
    url:          'https://news.google.com/rss/search?q=site:gazetaesportiva.com+fluminense&hl=pt-BR&gl=BR&ceid=BR%3Apt-419',
    color:        '#880E4F',
    filter:       false,
    isGoogleNews: true,
  },
];

const KEYWORDS = ['fluminense', 'flu', 'tricolor carioca',
  'fluminense fc', 'nense', 'laranjeiras', 'tricolor das laranjeiras',
  'fluminense futebol', 'fluminense fc', 'fluzão', 'flusao'];

// ─── Filtros de qualidade (mesmos do app) ─────────────────────
// Nome explícito de OUTROS clubes chamados "Fluminense" (Bahia, Piauí, etc.)
// que NÃO são o Fluminense Football Club do Rio de Janeiro.
const OTHER_CLUB_MARKERS = [
  'fluminense de feira', 'fluminense da feira', 'fluminense feira',
  'flu de feira', 'fluminense-ba', 'fluminense/ba',
  'fluminense do piauí', 'fluminense do piaui', 'fluminense de piauí',
  'fluminense de piaui', 'fluminense-pi', 'fluminense de salvador',
  'fluminense salvador', 'fluminense esporte clube', 'fluminense ec',
  'ec fluminense'
];

// Competições/estados onde só existe OUTRO "Fluminense" (o do RJ nunca joga).
// Só excluem quando o texto NÃO tem termo específico do clube do Rio — evita
// derrubar notícia do Flu-RJ que só MENCIONA a competição de passagem.
const OTHER_CLUB_COMPETITION_MARKERS = [
  'campeonato baiano', 'baianão', 'baianao',
  'campeonato piauiense', 'copa do nordeste'
];

// Termos que identificam o Fluminense do Rio de Janeiro.
const RIO_SPECIFIC_TERMS = [
  'carioca', 'brasileirão', 'brasileirao', 'libertadores',
  'sul-americana', 'maracanã', 'maracana', 'laranjeiras',
  'tricolor carioca', 'série a', 'serie a', 'copa do brasil'
];

// Domínios duvidosos / irrelevantes + redes sociais (não abrem no WebView)
const DUBIOUS_DOMAINS = [
  'deolhonacidade.net', 'jornalgrandebahia.com.br', 'radiomaringa.com.br',
  'muitainformacao.com.br', 'bahia.ba', 'isc.ufba.br', 'esporte.ce.gov.br',
  'instagram.com', 'facebook.com', 'twitter.com', 'x.com', 'tiktok.com'
];

/** Extrai o host (domínio) de uma URL. */
function extractHost(url) {
  const m = String(url || '').match(/^https?:\/\/([^/]+)/i);
  if (!m) return '';
  let host = m[1];
  const colon = host.indexOf(':');
  if (colon >= 0) host = host.substring(0, colon);
  return host.toLowerCase();
}

/** true se a notícia é de OUTRO clube chamado Fluminense (não o do RJ) */
function isOtherFluminense(text) {
  const lower = String(text || '').toLowerCase();
  // 1. Nome explícito de outro clube "Fluminense" → sempre exclui
  if (OTHER_CLUB_MARKERS.some(function (m) { return lower.includes(m); })) return true;
  // 2. Competição/estado de outro clube → exclui só se não há termo do Flu-RJ
  const hasRioTerm = RIO_SPECIFIC_TERMS.some(function (t) { return lower.includes(t); });
  if (!hasRioTerm && OTHER_CLUB_COMPETITION_MARKERS.some(function (m) { return lower.includes(m); })) {
    return true;
  }
  return false;
}

/** true se o link é de site duvidoso / não abre como artigo */
// IMPORTANTE: NÃO descarta links do Google News não resolvidos — o Google News
// é a principal fonte do feed (GE, UOL, ESPN, CNN...); descartá-los esvaziava
// o feed. Só remove domínios duvidosos conhecidos.
function isDubiousLink(link) {
  const lower = String(link || '').toLowerCase();
  if (!lower) return true;
  const host = extractHost(link);
  if (!host) return false;
  return DUBIOUS_DOMAINS.some(function (d) {
    return host === d || host.endsWith('.' + d);
  });
}

// ─── fetchAll ──────────────────────────────────────────────────
async function fetchAll() {
  const results = await Promise.allSettled(SOURCES.map(s => fetchOne(s)));
  const items = [];

  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      console.log(`  [${SOURCES[i].name}] ${r.value.length} itens, com imagem: ${r.value.filter(x => x.image).length}`);
      items.push(...r.value);
    } else {
      console.warn('  [' + SOURCES[i].name + '] falhou: ' + (r.reason && r.reason.message));
    }
  });

  // ─── Valida TODOS os links (diretos GE/Lance + Google News) ───
  // Descarta artigos 404/410 de qualquer link http(s) do feed, com cache
  // próprio (6h) e dentro do deadline (15s). Antes do og:image: links
  // resolvidos passam a ser diretos e entram no passe de imagem; itens
  // com URL final 404/410 são removidos do feed.
  const withLinks = items.filter(i => i.link && /^https?:\/\//i.test(i.link));
  if (withLinks.length > 0) {
    const result = await googleNewsResolver.processItems(items, {
      deadlineMs: 15000,
      maxConcurrent: 3,
    });
    items.length = 0;
    items.push.apply(items, result.items);
    const st = result.stats;
    console.log(`  [rss] Links: GN ${st.googleNews} (${st.resolved} resolvidos) + diretos ${st.direct} | removidos: ${st.removed} | não resolvidos: ${st.unresolved}`);
  }

  // Para itens sem imagem, tenta buscar og:image da página do artigo.
  // PULA itens do Google News (links de redirect, og:image raramente funciona
  // e o fetch é muito lento — centenas de requests).
  const withoutImage = items.filter(i =>
    !i.image && i.link && !i.link.startsWith('https://news.google.com')
  );

  if (withoutImage.length > 100) {
    console.log(`  og:image: ${withoutImage.length} itens elegiveis (limitado a 50 para performance)`);
    await processInBatches(withoutImage.slice(0, 50), 6, fetchOgImage);
  } else if (withoutImage.length > 0) {
    console.log(`  Buscando og:image para ${withoutImage.length} itens...`);
    await processInBatches(withoutImage, 6, fetchOgImage);
  }

  console.log(`  Com imagem: ${items.filter(x => x.image).length}/${items.length}`);

  // Itens sem imagem: o app já tem OgImageLoader que busca og:image
  // em background quando o card é exibido. Não usamos fallback aqui
  // porque imagens repetitivas (escudo) poluem o visual.

  return items;
}

// ─── Parse de um feed RSS ──────────────────────────────────────
async function fetchOne(source) {
  const feed  = await parser.parseURL(source.url);
  const items = [];

  for (const entry of (feed.items || [])) {
    const rawTitle = (entry.title || '').trim();
    if (!rawTitle) continue;

    const combined = rawTitle + ' ' + (entry.contentSnippet || '');
    if (source.filter && !isRelevant(combined)) continue;

    // ─── Filtros de qualidade: outros "Fluminense" + links duvidosos ───
    if (isOtherFluminense(combined)) continue;

    // Google News: "Título - Nome da Fonte"
    let title      = rawTitle;
    let sourceName = source.name;
    if (source.isGoogleNews && rawTitle.includes(' - ')) {
      const idx  = rawTitle.lastIndexOf(' - ');
      title      = rawTitle.substring(0, idx).trim();
      sourceName = rawTitle.substring(idx + 3).trim();
    }

    // Link — redirects do Google News são resolvidos/validados no fetchAll()
    // (googleNewsResolver: decode + Puppeteer + descarte de 404/410)
    const link = entry.link || entry.guid || '';
    if (isDubiousLink(link)) continue;
    const image = extractImageFromEntry(entry);

    items.push({
      title,
      link,
      description: cleanHtml(entry.contentSnippet || ''),
      image,
      date:   entry.isoDate || null,
      source: sourceName,
      color:  source.color,
    });
  }

  return items;
}

// ─── Extrai imagem de um item RSS ─────────────────────────────
function extractImageFromEntry(entry) {
  // 1. media:content
  const mc = entry.mediaContent;
  if (mc) {
    const url = (mc && mc['$'] && mc['$'].url) || (mc && mc.url);
    if (url && isValidImage(url)) return url;
  }

  // 2. media:thumbnail
  const mt = entry.mediaThumbnail;
  if (mt) {
    const url = (mt && mt['$'] && mt['$'].url) || (mt && mt.url);
    if (url && isValidImage(url)) return url;
  }

  // 3. enclosure (WordPress usa isso para imagem em destaque)
  const enc = entry.enclosure;
  if (enc) {
    const url = (enc && enc.url) || (enc && enc['$'] && enc['$'].url);
    const type = (enc && enc.type) || (enc && enc['$'] && enc['$'].type) || '';
    if (url && (type.startsWith('image') || isImageUrl(url)) && isValidImage(url)) {
      return url;
    }
  }

  // 4. Primeira <img> no content:encoded (WordPress coloca imagem aqui)
  const html = entry.contentEncoded || entry['content:encoded'] || entry.content || '';
  if (html) {
    const m = html.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (m && isValidImage(m[1])) return m[1];
  }

  // 5. Primeira <img> na description (alguns sites colocam aqui)
  const desc = entry.descriptionRaw || entry.description || '';
  if (desc) {
    const m = desc.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (m && isValidImage(m[1])) return m[1];
  }

  return null;
}

// ─── Busca og:image da URL do artigo ──────────────────────────
async function fetchOgImage(item) {
  if (!item.link) return;
  // Google News links redirecionam para o artigo real — fetchHtmlHead segue o redirect
  try {
    const html = await fetchHtmlHead(item.link, 10000, 7000);
    if (!html) return;

    // og:image
    let m = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
         || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    if (m && isValidImage(m[1])) { item.image = m[1]; return; }

    // twitter:image
    m = html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i)
      || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image["']/i);
    if (m && isValidImage(m[1])) { item.image = m[1]; return; }
  } catch (_) {}
}

// ─── Imagens de fallback por fonte ────────────────────────────
// Imagens reais e em tamanho adequado — não favicons
const SOURCE_IMAGES = {
  'GE':               'https://s2-ge.glbimg.com/-6v-8m8PJRH6I6Gm3H6cYHzP7hU=/1200x630/filters:quality(70)/https://s.sde.globo.com/media/organizations/2019/01/01/fluminense-escudo.svg',
  'Globo Esporte':    'https://s2-ge.glbimg.com/-6v-8m8PJRH6I6Gm3H6cYHzP7hU=/1200x630/filters:quality(70)/https://s.sde.globo.com/media/organizations/2019/01/01/fluminense-escudo.svg',
  'GE Fluminense':    'https://s2-ge.glbimg.com/-6v-8m8PJRH6I6Gm3H6cYHzP7hU=/1200x630/filters:quality(70)/https://s.sde.globo.com/media/organizations/2019/01/01/fluminense-escudo.svg',
  'Lance!':           'https://www.lance.com.br/wp-content/uploads/2023/01/lance-og.jpg',
  'LANCE!':           'https://www.lance.com.br/wp-content/uploads/2023/01/lance-og.jpg',
  'ESPN Brasil':      'https://a1.espncdn.com/combiner/i?img=%2Fi%2Fespn%2Fespn_logos%2Fespn_red.png&w=1200&h=630&scale=crop&cquality=40&location=origin',
  'CNN Brasil':       'https://conteudo.imguol.com.br/c/esporte/layout/1.0/img/uol-esporte-share.png',
};

// Imagem padrão: escudo do Fluminense
const DEFAULT_IMAGE = 'https://upload.wikimedia.org/wikipedia/commons/thumb/6/68/Fluminense_FC_crest.svg/200px-Fluminense_FC_crest.svg.png';

function getSourceImage(sourceName) {
  if (!sourceName) return DEFAULT_IMAGE;
  if (SOURCE_IMAGES[sourceName]) return SOURCE_IMAGES[sourceName];
  // Match parcial
  for (const [key, url] of Object.entries(SOURCE_IMAGES)) {
    if (sourceName.toLowerCase().includes(key.toLowerCase())) return url;
  }
  return DEFAULT_IMAGE;
}

// ─── Helpers ──────────────────────────────────────────────────
function fetchHtmlHead(url, maxBytes, timeout, depth = 0) {
  if (depth > 4) return Promise.resolve(null);
  return new Promise(resolve => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
        'Accept': 'text/html',
        'Accept-Language': 'pt-BR,pt;q=0.9',
      },
      timeout,
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        req.destroy();
        const next = res.headers.location.startsWith('http')
          ? res.headers.location
          : new URL(res.headers.location, url).href;
        return resolve(fetchHtmlHead(next, maxBytes, timeout, depth + 1));
      }
      let data = '';
      res.on('data', chunk => {
        data += chunk.toString();
        if (data.length >= maxBytes) { req.destroy(); resolve(data); }
      });
      res.on('end', () => resolve(data));
      res.on('error', () => resolve(null));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

function isRelevant(text) {
  const lower = text.toLowerCase();
  // "flu" precisa de boundaries para evitar matches parciais (fluxo, fluido, influência)
  const withBoundaries = lower
    .replace(/flu/g, ' flu ')
    .replace(/\s+/g, ' ')
    .trim();
  return KEYWORDS.some(kw => {
    if (kw === 'flu') {
      return withBoundaries.includes(' flu ') || withBoundaries.startsWith('flu ');
    }
    return lower.includes(kw);
  });
}

function isValidImage(url) {
  if (!url || url.startsWith('data:')) return false;
  if (url.includes('1x1') || url.includes('pixel') || url.includes('spacer')) return false;
  return url.startsWith('http');
}

function isImageUrl(url) {
  if (!url) return false;
  return /\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(url);
}

function cleanHtml(text) {
  return (text || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

async function processInBatches(items, size, fn) {
  for (let i = 0; i < items.length; i += size) {
    await Promise.allSettled(items.slice(i, i + size).map(fn));
  }
}

module.exports = { fetchAll };
