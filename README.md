# Bora Cruzeiro — API Server

API de notícias do Cruzeiro para o app Android.
Agrega GE, Lance!, Gazeta Esportiva e Google News em um único endpoint JSON.

## Endpoint

```
GET https://SEU-APP.onrender.com/noticias
GET https://SEU-APP.onrender.com/noticias?limit=30
GET https://SEU-APP.onrender.com/health
```

## Resposta JSON

```json
[
  {
    "title": "Náutico vence e se aproxima do G4",
    "link": "https://ge.globo.com/pe/futebol/times/nautico/noticia/...",
    "description": "Com gol de Danilo Boza no segundo tempo...",
    "image": "https://s2-ge.glbimg.com/...",
    "date": "2026-07-14T21:00:00.000Z",
    "source": "Globo Esporte",
    "color": "#C8102E"
  }
]
```

---

## Deploy no Render.com (passo a passo)

### Pré-requisitos
- Conta no [GitHub](https://github.com) (gratuita)
- Conta no [Render.com](https://render.com) (gratuita)

---

### Passo 1 — Subir o código no GitHub

1. Acesse [github.com](https://github.com) e faça login
2. Clique em **"New repository"** (botão verde no canto superior direito)
3. Nome: `boracruzeiro-api`
4. Deixe **Public** marcado
5. Clique em **"Create repository"**
6. Na próxima tela, copie a URL do repositório (ex: `https://github.com/marcelaireismarcos/boracruzeiro-api.git`)

Agora, no seu computador, abra o terminal na pasta `server` deste projeto:

```bash
cd d:\Android\Noticias\MaisCruzeiro\server
git init
git config --global user.email "marcelaireismarcos@gmail.com"
git config --global user.name "marcelaireismarcos"
git add .
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/marcelaireismarcos/boracruzeiro-api.git
git push -u origin main
```

---

### Passo 2 — Criar o serviço no Render

1. Acesse [render.com](https://render.com) e faça login
2. Clique em **"New +"** → **"Web Service"**
3. Clique em **"Connect account"** para conectar com seu GitHub
4. Selecione o repositório `boracruzeiro-api`
5. Configure:
   - **Name:** `boracruzeiro-api`
   - **Region:** `Oregon (US West)` (ou o mais próximo do Brasil disponível no plano free)
   - **Branch:** `main`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Plan:** `Free`
6. Clique em **"Create Web Service"**

O Render vai fazer o build automaticamente. Aguarde 2-3 minutos.

---

### Passo 3 — Pegar a URL do servidor

Após o deploy, o Render mostra a URL do seu serviço. ATENÇÃO: o serviço
atualmente em produção ainda usa o nome antigo do projeto no Render
(`boracruzeiro-api`), mas já roda o código do Cruzeiro:
```
https://boracruzeiro-api.onrender.com
```

Teste no browser:
```
https://boracruzeiro-api.onrender.com/health
```

Deve retornar: `{"status":"ok","timestamp":"..."}`

Se você criar/renomear o serviço para `boracruzeiro-api`, use:
```
https://boracruzeiro-api.onrender.com
```

---

### Passo 4 — Atualizar o app Android

No Android Studio, abra o `strings.xml` e confira o valor de `api_noticias_url`.
Atualmente aponta para o serviço em produção (que roda o código do
Cruzeiro, embora o nome do projeto no Render ainda seja o antigo):

```xml
<string name="api_noticias_url">https://boracruzeiro-api.onrender.com</string>
```

Se o serviço for renomeado/deployado como `boracruzeiro-api`, atualize este
valor para `https://boracruzeiro-api.onrender.com`.

---

## Atualizações futuras

Para atualizar o servidor (adicionar fontes, corrigir bugs):
1. Edite os arquivos localmente
2. `git add . && git commit -m "descrição" && git push`
3. O Render faz o redeploy automático em ~1 minuto

## Enquetes da Torcida — persistência no MySQL (multi-app)

As enquetes são armazenadas no **seu próprio banco MySQL** (Umbler), não no
filesystem do Render (que é efêmero no plano free e apagava os votos a cada
restart/redeploy). O histórico de enquetes encerradas também fica salvo no banco.

### Multi-app: um banco para vários apps

O mesmo banco serve **vários aplicativos**, cada um com suas enquetes isoladas:

- Tabela **`apps`**: um registro por app (`slug` único, ex.: `boracruzeiro`).
- Coluna **`app_id`** em `enquetes`: isola as enquetes de cada app.

Para escolher o app em qualquer endpoint de enquete, use:

```
?app=meuapp           (query string)
X-App-Id: meuapp      (header HTTP)
```

Se o app não existir ainda, ele é **registrado automaticamente** no primeiro
uso. Sem parâmetro, assume `boracruzeiro` — ou seja, o app Android atual
continua funcionando **sem nenhuma mudança**.

Variáveis de ambiente (valores padrão apontam para a conexão Umbler já usada
na pasta `php/`):

| Variável | Default | Descrição |
|---|---|---|
| `DB_HOST` | `mysql741.umbler.com` | Host do MySQL |
| `DB_PORT` | `3306` | Porta do MySQL |
| `DB_USER` | `vikkynsnorth` | Usuário |
| `DB_PASS` | `yUZu4Q*6.t` | Senha |
| `DB_NAME` | `vikkynsnorth` | Banco de dados |

Na primeira execução, as tabelas `apps`, `enquetes` e `enquetes_opcoes` são
criadas automaticamente, o app padrão `boracruzeiro` é registrado e os
dados do `polls.json` antigo são migrados (se existirem).

### Opcional — criar as tabelas manualmente

Se preferir deixar o banco pronto antes do deploy (sem depender da criação
automática), rode o script **`php/enquetes_tabelas.sql`** no phpMyAdmin da
Umbler (aba SQL). Ele é idempotente (`IF NOT EXISTS` + migração da coluna
`app_id`), então pode ser executado quantas vezes quiser sem apagar dados.

### Endpoints de enquete

```
GET  /enquetes/ativa        — enquete ativa do app (usado pelo app)
POST /enquetes/votar        — registrar voto { pollId, optionId }
POST /enquetes/restaurar-voto — re-enviar voto após restart
GET  /enquetes/todas        — todas do app (ativas + encerradas) com resultados
GET  /enquetes/:id          — uma enquete específica do app com resultados
POST /enquetes/criar        — criar { question, options[], active? }
POST /enquetes/ativar       — ativar { pollId } (reinicia as 30h)
POST /enquetes/encerrar     — encerrar { pollId }
POST /enquetes/reset        — zerar votos da enquete ativa do app
```

Exemplo multi-app: `GET /enquetes/ativa?app=maiscruzeiro` retorna a
enquete ativa do app "Bora Cruzeiro", totalmente separada dos demais apps.

## Importante — Plano Gratuito do Render

O plano gratuito "hiberna" o servidor após 15 minutos sem uso.
A primeira requisição após hibernação demora ~30 segundos para "acordar".
As requisições seguintes são instantâneas.

Para evitar hibernação, você pode usar um serviço gratuito como
[UptimeRobot](https://uptimerobot.com) para pingar `/health` a cada 14 minutos.

## Placar ao vivo + notificações de gol (OneSignal)

O servidor monitora o jogo do Atlético-GO em andamento e envia push quando
acontece algo relevante:

- 🔴 **Começo do jogo**
- ⚽ **Gol** (do Atlético-GO ou do adversário, com o minuto)
- ⏸️ **Intervalo** e ▶️ **2º tempo**
- 🏁 **Fim de jogo** com o placar final

### Como funciona

- A cada `LIVE_POLL_INTERVAL_S` (padrão **60s**) o servidor consulta o
  [placardefutebol.com.br/jogos-em-andamento](https://www.placardefutebol.com.br/jogos-em-andamento)
  (grátis, sem API key) e compara o placar com a checagem anterior — se algum
  lado aumentou, é gol.
- Sem jogo ao vivo, o polling cai para `LIVE_IDLE_INTERVAL_S` (padrão **10 min**)
  e volta a 60s dentro da janela do próximo jogo (2h antes → 3h depois).
- O estado resiste a restart do Render (arquivo `data/liveScoreState.json`);
  ao voltar no meio de um jogo, o servidor só "ancora" o placar sem mandar
  gols antigos.
- Tudo é *fail-open*: sem chave do OneSignal, com o site fora do ar ou com
  erro de rede, o servidor segue de pé — o push é apenas registrado no log.

### Variáveis de ambiente (obrigatórias para o push)

| Variável | Descrição |
|---|---|
| `ONESIGNAL_APP_ID` | App ID do OneSignal (Dashboard → Settings → Keys & IDs) |
| `ONESIGNAL_REST_API_KEY` | REST API Key do OneSignal (mesmo local) |
| `LIVE_SCORE_ENABLED` | `false` desliga o monitor (padrão: ligado) |
| `LIVE_POLL_INTERVAL_S` | Intervalo com jogo ao vivo (padrão `60`) |
| `LIVE_IDLE_INTERVAL_S` | Intervalo sem jogo (padrão `600`) |

O **App ID** é o mesmo já usado pelo app Android (`id_onesignal` no
`strings.xml`). Para pegar a **REST API Key**: OneSignal Dashboard → **Settings** →
**Keys & IDs** → copie "REST API Key" e cole no Render (Settings → Environment).

### Endpoints

```
GET /placar-ao-vivo         — jogo ao vivo atual (usado pelo app)
GET /placar-ao-vivo/check   — força uma checagem imediata (debug)
```

Resposta com jogo ao vivo (mesmo formato do `/proximo-jogo` + placar):

```json
{
  "success": true,
  "live": true,
  "fixture": {
    "homeTeam": "Atlético-GO", "awayTeam": "Vila Nova",
    "homeGoals": 1, "awayGoals": 0,
    "status": "1H", "statusLabel": "37'", "minute": 37,
    "timestamp": 1786820400, "room": "cor_1786820400",
    "atleticoIsHome": true, "competition": "Campeonato Brasileiro - Série B",
    "round": "22ª Rodada", "venue": "Serra Dourada (Goiânia, GO)",
    "homeLogo": "...", "awayLogo": "..."
  }
}
```

Sem jogo ao vivo: `{ "success": true, "live": false }`.

### Deep link das notificações (abre o app no lugar certo)

As notificações de **gol** levam direto ao chat da partida
(`maisatleticogo://chat/cor_<timestamp>`); começo/intervalo/2º tempo/fim abrem
o feed com o card ao vivo (`maisatleticogo://live`). O app Android já
interpreta esses dois formatos (ver `Principal.handleNotificationDeepLink()`).

## Resolução de links do Google News + descarte de artigos removidos

Os links do Google News RSS (`news.google.com/rss/articles/CBMi...`) mudaram o
formato: o segmento base64 virou protobuf ofuscado e a página intermediária é um
splash 100% JS (`DotsSplashUi`) sem a URL do artigo no HTML. Por isso o módulo
`src/fetchers/googleNewsResolver.js` usa duas estratégias:

1. **Decode do segmento base64** (instantâneo) — funciona para formatos antigos.
2. **Puppeteer/Chromium headless** (opcional) — executa o JS do splash para
   capturar a URL final do artigo. A resolução roda com concorrência limitada
   (3) e um tempo máximo por passe (15s), com cache de 6h para não repetir
   trabalho a cada 5min de cache da API.

Depois de resolver, o servidor **valida a URL final** (GET com `Range`) e
**descarta artigos removidos** (404/410 definitivos). Tudo é *fail-open*:
erro de rede/timeout nunca derruba o feed — o item fica com o link original
(que o app abre no navegador externo).

### Validação de 404/410 estendida a TODOS os links

A mesma validação agora cobre **todos os links http(s) do feed**, não só os
resolvidos do Google News: links diretos de GE, Lance, UOL, Gazeta Esportiva e
os raspados (`newsScraper.js`) também são checados contra 404/410 e removidos
se definitivamente mortos. Tudo com o mesmo cache próprio (TTL 6h) e dentro do
mesmo deadline de 15s por passe — itens não validados a tempo ficam como estão
(fail-open, nunca esvaziam o feed).

### Puppeteer (opcional, recomendado)

O `puppeteer` está em `optionalDependencies`: se o download do Chromium falhar
no deploy, o `npm install` continua e o servidor sobe normalmente, apenas sem a
resolução por JS. Para ativar, basta o Chromium estar instalado no ambiente
(Render instala automaticamente junto do pacote).
