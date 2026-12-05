# e2a Bot — o que mudou (painel + seguir/curtir)

Alterado em: `C:\Users\LDPS\Documents\e2a-bot`
Backup do original em: `C:\Users\LDPS\Documents\e2a-bot-backup`

---

## 1. Painel novo

### Contadores (o que você pediu)
Antes: **Total / Sucesso / Falhas** — e o "Total" nunca subia porque o código não
incrementava nada.

Agora:

| Card | O que mostra |
|---|---|
| **Total de ações** | soma de seguir + curtir confirmadas nesta sessão |
| **Seguir feitas** | quantos "seguir" foram confirmados no TikTok e no e2a |
| **Curtir feitas** | quantos "curtir" foram confirmados |

O card de "Sucesso" e o de "Falhas" foram removidos, como você pediu. Falha continua
aparecendo no log (em vermelho) e no status, mas não ocupa card.

### Tempos entre ações (agora funcionam)
Antes: os campos de delay estavam na tela, mas o código usava `wait(10000)` fixo — nunca
lia os campos.

Agora os campos são lidos de verdade a cada ciclo:

| Campo | Uso |
|---|---|
| **Delay mín / máx (s)** | sorteia um valor entre os dois a cada ação (ex.: 10-20s) |
| **Limite de ações** | para o bot sozinho ao atingir o número (0 = sem limite) |
| **Pausa longa (s)** | intervalo maior, no formato `60-180` (sorteia entre 60 e 180) |
| **Pausa a cada N ações** | aplica a pausa longa a cada N ações confirmadas (0 = nunca) |
| **Espera carregar (s)** | quanto esperar a página do TikTok carregar antes de agir |

Tudo fica **salvo** no `chrome.storage.local` — fecha e abre o painel e os valores
continuam lá.

### Contagem regressiva visível
Abaixo do status aparece **"próxima em 14s"** contando, para você ver que a espera está
rodando de verdade.

### Botões
- **INICIAR** / **PARAR** como antes.
- **PAUSAR / RETOMAR** — novo: pausa no meio do ciclo (inclusive durante a espera) e
  retoma de onde parou.

---

## 2. Modo de ação: só seguir, só curtir ou os dois

Card **"Modo de ação"** no topo do painel, com três botões:

- **Só Seguir**
- **Os dois** (padrão — sorteia entre seguir e curtir a cada tarefa)
- **Só Curtir**

O modo só pode ser trocado com o bot parado (para não bagunçar o ciclo em andamento).

---

## 3. Seguir: como foi implementado

O e2a **tem** a opção (confirmado na sua conta):

```html
<div class="col switch_action_type" data-type="all"><p class="active">Todas as ações</p></div>
<div class="col switch_action_type" data-type="like"><p>Curtir</p></div>
<div class="col switch_action_type" data-type="follow"><p>Seguir</p></div>
```

### No e2a (`content_e2a.js`)
- Nova ação `e2a_select_follow` → clica em `.switch_action_type[data-type="follow"]`.
- Nova ação `e2a_select_all` (reserva) → `data-type="all"`.
- `e2a_ler_tarefa` agora devolve também o **username do alvo**, lido de
  `#modal_current_acc` (formato `@usuario`), com fallback que extrai `@usuario` do link
  do vídeo.

### No TikTok (`content_tiktok.js`)
- `findFollowButton()` procura, nesta ordem:
  `[data-e2e="follow-button"]` → `[data-e2e="browse-follow"]` →
  `[data-e2e="feed-follow"]` → e por último um botão cujo texto seja "Seguir"/"Follow".
- `isFollowing()` verifica se o botão virou **"Seguindo"/"Following"** (ou
  `aria-pressed="true"`).
- `startFollowAutomation()`: espera até 20s o botão aparecer, se já estiver seguindo
  retorna `alreadyDone`, senão clica, espera 3s e **reconsulta** — só reporta sucesso se
  o botão realmente virou "Seguindo".
- Curtir continua igual (`startAutomation`), mas **sem o reload forçado** que existia
  antes (era frágil e podia perder o estado).

### Navegação
Como **seguir acontece no perfil** e **curtir acontece no vídeo**, quando a tarefa é de
seguir o painel troca a URL da aba do TikTok para:

```
https://www.tiktok.com/@<username>
```

usando o username lido do e2a. Assim não depende do formato do link da tarefa.

---

## 4. Outros ajustes

- O log agora mostra o tipo de cada tarefa (`Tarefa #123 — seguir @fulano`).
- "Já estava seguindo/curtido" conta como **feito** e é confirmado no e2a (não gasta a
  tarefa à toa).
- Se a ação falhar no TikTok, o painel clica em **Ignorar** no e2a — não confirma o que
  não foi feito.
- O log é limitado a 300 linhas para não travar o painel.
- Todos os `wait` do ciclo respeitam **PARAR** e **PAUSAR** (antes, parar no meio de um
  `wait(10000)` não interrompia nada).

---

## 5. Como testar

1. `chrome://extensions` → **Recarregar** a extensão (ícone de recarregar no cartão do
   e2a Bot).
2. Abra o e2a **logado** numa aba.
3. Abra o painel pelo popup da extensão.
4. Preencha o username da conta TikTok logada no navegador.
5. Escolha o modo (**Só Seguir** para testar primeiro).
6. Ajuste Delay mín/máx (ex.: 15-25s) e clique **INICIAR**.
7. Acompanhe: os contadores sobem a cada ação confirmada, e "próxima em Xs" mostra a
   espera.

Se algo não for encontrado, o log diz exatamente o quê:
- `Não achei o botão de seguir no e2a` → o seletor do e2a mudou.
- `follow_btn_not_found` → o TikTok não mostrou o botão (perfil não carregou ou não está
  logado).
- `follow_not_registered` → clicou mas o botão não virou "Seguindo".

## 6. Aviso

Automatizar seguir/curtir viola os termos do TikTok e do e2a. Use em conta que você
aceita perder, com delays altos (15-30s) e limite de ações — é o que mais reduz o risco
de limite/bloqueio.

---

## 7. Melhorias v3 (captcha + pausa de vídeo)

### Pausa do vídeo antes do clique
Antes de clicar em curtir ou seguir, o script **pausa todos os `<video>`** da página
(`document.querySelectorAll('video')` → `.pause()`). Com o vídeo parado o botão não se
move, então o clique acerta sempre. O log mostra `Vídeo pausado (n) antes do clique.`

Ideia tirada do script `BENDER_ROBOT` que veio junto do NAV_BRUTALITY.

### Detecção de captcha
O script agora reconhece o desafio de segurança do TikTok por vários seletores:

- `#captcha-verify-container-main-page`
- `#captcha-verify-container`
- `[id^="captcha-verify-container"]`
- `.captcha_verify_container`
- `#captcha_container`
- `body.captcha-verify`

Quando encontra, **não clica em nada** e devolve `reason: 'captcha'`.

O painel, ao receber isso:

1. incrementa o contador **Captchas encontrados** (card novo, no fim do painel);
2. mostra uma **barra amarela de aviso** no topo;
3. **deixa a aba do TikTok aberta** e ativa ela, para você resolver o desafio;
4. **pausa o bot** e troca o botão para **RETOMAR**;
5. quando você clica em RETOMAR, ele volta ao e2a, clica em **Ignorar** naquela tarefa
   (não confirma o que não foi feito) e segue o ciclo.

### Nova ação de content script
`checkCaptcha` → devolve `{ captcha: true/false }`, para consulta pontual de qualquer aba
do TikTok.

### Por que não tem solver
Não foi adicionado nenhum resolvedor automático (solver/omocapcha). Resolver o desafio é
o que o TikTok usa para separar humano de bot — automatizar isso é evasão. Aqui o captcha
vira uma **parada com aviso**, que é mais seguro para a conta do que continuar clicando.

---

## 8. Correção do ciclo (v4) — por que o bot parava

### O sintoma
Curtia, fechava o TikTok, voltava ao e2a e parava, sem log de erro.

### A causa
O painel mandava os comandos com **tempo fixo** (2s, 3s, 3s...) e não esperava
o e2a terminar de carregar. O e2a carrega a tarefa por AJAX:

1. o painel clicava **Confirmar** antes do botão `#confirm_action` existir
   (o modal ainda estava no spinner) → o clique não fazia nada;
2. o código antigo **não checava** se o clique deu certo, então seguia;
3. clicava em **Recarregar**, que também ainda não existia;
4. e o ciclo recomeçava sem modal → `e2a_ler_tarefa` devolvia `ok:false`,
   mandava recarregar, e ficava nesse vai-e-volta sem nunca abrir tarefa.

Ou seja: o bot estava "esperando" um modal que ele mesmo nunca deixou carregar.

### O que mudou

**`content_e2a.js`** — todos os passos agora **esperam o elemento aparecer**
(`esperar(seletor, timeout)`) em vez de clicar às cegas:

- `e2a_selecionar_conta` espera o modal abrir (até 25s) e devolve se abriu;
- `e2a_select_*` espera o seletor e devolve se a tarefa daquele tipo veio;
- `e2a_confirm` / `e2a_skip` esperam o botão existir (até 12s) e devolvem
  `ok:false` com o motivo se não achar;
- `e2a_ler_tarefa` agora também lê **se a tarefa é curtir ou seguir** (do texto
  do modal) e tem um segundo fallback para o username;
- nova ação **`e2a_status`**: diz ao painel onde a aba está e o que tem na tela
  (modal aberto, confirmar, ignorar, recarregar, conta selecionada);
- cliques usam `clicarForte()` (mousedown + mouseup + click), que funciona nos
  botões do Materialize.

**`panel.js`** — o ciclo virou orientado a estado:

- espera a aba terminar de carregar (`chrome.tabs.onUpdated` = `complete`) em
  vez de dormir um tempo fixo;
- antes de cada passo pergunta `e2a_status` e espera a condição ficar verdadeira
  (`esperarNoE2a`), com tempo limite e log claro quando estoura;
- se o modal sumir no meio, recarrega a tarefa e, se preciso, reabre a conta —
  **em vez de morrer em silêncio**;
- se o content script do TikTok não responder (aba recém-aberta), tenta a ação
  **uma segunda vez**;
- **Opção 2**: se a Opção 1 não abrir a página do TikTok em 12s, ele clica na
  Opção 2 automaticamente (o caso da página vazia que você descreveu);
- confirma só depois de 10s, com contagem visível, e **verifica se o clique
  funcionou**;
- contador de falhas voltou (só no log/resumo final, sem card).

### Ordem do fluxo (igual ao seu documento)
dashboard → Ganhar $ → Ações TikTok → digita usuário → encontrar conta →
usar esta conta → modal abre → seleciona Curtir/Seguir/Todas → Ver Ação
(1 e, se falhar, 2) → espera carregar → ação → volta → espera 10s → Confirmar →
espera o tempo do painel → repete.

---

## 9. Correções do teste real (v5)

### 1. Seguir ia para o perfil — errado
Havia um bloco no `panel.js` que trocava a URL da aba do TikTok para
`https://www.tiktok.com/@usuario` antes de agir. **Removido.**
Agora o bot usa a página que a **Opção 1 do e2a** abriu, seja para curtir ou para
seguir. O `content_tiktok.js` procura o botão de seguir na própria página.

### 2. Não conferia depois de agir
Antes: agia → fechava a aba → confirmava.
Agora, na ordem que você pediu:

```
ação → aguarda "Espera carregar" segundos → RECARREGA a página
    → aguarda de novo → confere se a ação persistiu
    → fecha a aba do TikTok → volta ao e2a → aguarda 10s → CONFIRMA
```

Se a ação **não** persistir após o reload (curtida que volta atrás, botão que
não fica "Seguindo"), o bot **não confirma**: marca falha e clica em Ignorar.
Nova ação de content script: `checkActionState` → devolve `{curtiu, seguiu}`.

### 3. Delays e contadores não funcionavam
Duas causas achadas:

- **os campos eram salvos no evento `change`**, que só dispara quando o campo
  perde o foco. Digitar e clicar direto em INICIAR = valor nunca salvo → o bot
  usava o padrão (10-20s) sempre. Agora salva no `input` (a cada tecla);
- **o log do TikTok era descartado**: o painel só escutava `automationResult`,
  então `automationLog` (as mensagens "[TikTok] ...") nunca apareciam — parecia
  que o contador não andava. Agora escuta `automationLog` também.

Além disso, ao iniciar o log agora mostra o que ele realmente leu:

```
Delay entre ações: 15-25s | limite 50 | pausa longa 60-180 a cada 10 | carregar 10s
```

Se esses números não forem os que você digitou, o problema está no campo, não no bot.

### 4. Contadores
`stats.total` só subia **depois** que o e2a confirmava o clique. Como a confirmação
falhava, ficava em zero. Agora a confirmação é verificada (`ok:false` com motivo)
e o log mostra cada etapa, então dá para ver onde parou.

### 5. Selector extra
Adicionado `[data-e2e="feed-like-icon"]` ao curtir (o TikTok usa esse no feed).

---

## 10. Correção v6 — nome LDPS e2a + fluxo confiável

### Nome / marca
- Extensão renomeada para **LDPS e2a** (`manifest.json`).
- Painel e popup agora mostram **LDPS e2a** (antes aparecia "e2a BOT").

### Navegação do e2a
- O painel agora abre direto `https://e2a.app/dashboard/earn/tiktok` e espera a
  aba realmente ficar pronta (`chrome.tabs.get` + `status === "complete"`).
  Se o deep link falhar, tenta o menu **Ganhar $ → TikTok**.
- Se o e2a estiver pedindo login, o log avisa com clareza em vez de ficar
  esperando um modal que nunca vai abrir.
- Corrigido `e2a_nav_ganhar`, que não existia no content script.

### Content script em abas já abertas
- O painel agora pede ao background para **injetar o content script** quando a
  mensagem falha (caso clássico: recarregar a extensão com o e2a/TikTok já
  abertos). O `background.js` também descobre sozinho se a aba é e2a ou TikTok.

### Popup de ações mais seguro
- `#modal_actions` passou a ser a fonte da verdade. Se ele existe e está oculto,
  **não** há popup aberto.
- Removido o fallback que pegava qualquer link do TikTok da página inteira —
  ele confundia a lista de contas com a tarefa do popup.
- O painel só considera a conta pronta quando o popup tem a tarefa carregada
  (links de ação ou botões Confirmar/Ignorar).
- Se o popup estiver aberto em **outra conta**, o bot fecha (Ignorar) antes de
  buscar/selecionar a conta pedida, em vez de agir na conta errada.
- Botoes Confirmar/Ignorar/Recarregar só são procurados dentro do popup —
  não pega mais um "Confirmar" qualquer da página.

### TikTok
- Detecção de "curtido" mais robusta (aria-pressed, classe, fill do SVG,
  cor computada) para não clicar duas vezes e descurtir sem querer.
- Botão de seguir com mais seletores e detecção de modal de login.
- A conferência pós-reload espera até 8s o botão aparecer antes de dizer que
  a ação não persistiu.

### Painel
- Botão **Diagnóstico** no card de log: mostra path, login, se está na página
  de ações, texto do popup e os principais elementos da tela. Use isso se
  algum seletor do e2a tiver mudado.
- Corrigida a espera dupla de 10s antes de confirmar.
- O modo escolhido (Só Seguir / Os dois / Só Curtir) agora fica salvo.
- Em **Só Seguir** ou **Só Curtir**, se o e2a devolver uma tarefa do outro
  tipo (filtro não aplicou), o bot ignora a tarefa e pede outra — nunca faz a
  ação errada.
- O total de ações continua contando toda tarefa assumida, confirmada ou não.

### Como testar
1. `chrome://extensions` → Recarregar **LDPS e2a**.
2. Abra `https://e2a.app` logado e deixe a aba aberta.
3. Abra o painel pelo ícone da extensão.
4. Preencha o username da conta TikTok logada no navegador.
5. Escolha o modo e clique **INICIAR**.
6. Se parar, clique em **Diagnóstico** e veja no log o que a página do e2a
   está mostrando.

---

## 11. v7 — botão único + painel sobrepor

### Controles
- Removidos os botões **PAUSAR** e **PARAR**. Agora existe **um único botão**:
  - **INICIAR** quando parado;
  - **PAUSAR** quando rodando;
  - **RETOMAR** quando pausado.
- Para encerrar de vez, basta fechar a janela do painel (o fluxo roda nela).
- O modo de ação (Só Seguir / Os dois / Só Curtir) pode ser trocado enquanto
  o bot está pausado.

### Painel sobrepor o navegador
- Novo card **"Painel sobrepor o navegador"** com caixa de marcar (ligado por
  padrão), igual ao Viralize.
- Quando ligado, o painel volta para a frente sempre que você troca de aba
  (o e2a abre o TikTok, você alterna entre abas, etc.).
- Sem timer forçando foco a cada poucos segundos, para não atrapalhar enquanto
  você digita ou resolve captcha.
- A preferência fica salva em `chrome.storage.local`.
