'use strict';

// =====================================================================
//  panel.js — fluxo do bot (LDPS e2a)
//
//  Regra de ouro: nunca confiar em tempo fixo. Cada passo pergunta ao
//  content script "o elemento já está na tela?" e só segue quando está.
//  É isso que fazia o bot parar: ele clicava Confirmar antes do botão
//  existir (o e2a carrega a tarefa por AJAX), o modal já tinha fechado,
//  e o ciclo morria sem log.
// =====================================================================

const E2A_ACTIONS_URL = 'https://e2a.app/dashboard/earn/tiktok';

// ================================================================ elementos
const els = {
  username:    document.getElementById('tiktokUsernameInput'),
  startBtn:    document.getElementById('startBtn'),
  statusText:  document.getElementById('statusText'),
  nextLine:    document.getElementById('nextLine'),
  logBox:      document.getElementById('logBox'),
  totalVal:    document.getElementById('totalVal'),
  captchaVal:  document.getElementById('captchaVal'),
  captchaBar:  document.getElementById('captchaBar'),
  delayMin:    document.getElementById('delayMin'),
  delayMax:    document.getElementById('delayMax'),
  dailyLimit:  document.getElementById('dailyLimit'),
  longPause:   document.getElementById('longPause'),
  pauseEvery:  document.getElementById('pauseEvery'),
  pageLoadSec: document.getElementById('pageLoadSec'),
  diagBtn:     document.getElementById('diagBtn'),
  alwaysOnTop: document.getElementById('alwaysOnTop'),
  ontopStatus: document.getElementById('ontopStatus'),
};

// ================================================================ estado
let running = false;
let paused = false;
let e2aTabId = null;

const stats = { total: 0, follow: 0, like: 0, captcha: 0, falhas: 0 };

// modo: 'follow' | 'like' | 'both'
let mode = 'both';

// ================================================================ utilidades
function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitWhilePaused() {
  while (paused && running) await wait(300);
  return running;
}

// espera interrompível: respeita pausa e parada
async function waitOrAbort(ms) {
  const step = 250;
  let elapsed = 0;
  while (elapsed < ms) {
    if (!running) return false;
    if (!(await waitWhilePaused())) return false;
    const chunk = Math.min(step, ms - elapsed);
    await wait(chunk);
    elapsed += chunk;
  }
  return running;
}

// contagem regressiva visível e interrompível
async function contarEesperar(segundos) {
  let restante = Math.max(0, Math.round(segundos));
  while (restante > 0 && running) {
    if (!(await waitWhilePaused())) { els.nextLine.innerHTML = ''; return false; }
    els.nextLine.innerHTML = `próxima em <b>${restante}s</b>`;
    await wait(1000);
    if (!paused) restante--;
  }
  els.nextLine.innerHTML = '';
  return running;
}

function addLog(msg, type = 'info') {
  const line = document.createElement('div');
  line.className = `log-line ${type}`;
  line.innerHTML = `<span class="time">${new Date().toLocaleTimeString()}</span>${msg}`;
  els.logBox.appendChild(line);
  els.logBox.scrollTop = els.logBox.scrollHeight;
  while (els.logBox.children.length > 300) els.logBox.removeChild(els.logBox.firstChild);
}

function setStatus(txt) { els.statusText.textContent = txt; }

function atualizarContadores() {
  els.totalVal.textContent = stats.total;
  if (els.captchaVal) els.captchaVal.textContent = stats.captcha;
}

function randInt(min, max) {
  min = Math.max(1, Number(min) || 1);
  max = Math.max(min, Number(max) || min);
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// lê "60-180" e devolve segundos aleatórios entre os dois
function parseRange(txt, fallbackMin, fallbackMax) {
  const m = String(txt || '').match(/(\d+)\s*-\s*(\d+)/);
  if (!m) return randInt(fallbackMin, fallbackMax);
  return randInt(Number(m[1]), Number(m[2]));
}

function cfg() {
  return {
    delayMin: Math.max(1, Number(els.delayMin.value) || 10),
    delayMax: Math.max(1, Number(els.delayMax.value) || 20),
    dailyLimit: Math.max(0, Number(els.dailyLimit.value) || 0),
    pauseEvery: Math.max(0, Number(els.pauseEvery.value) || 0),
    pageLoadSec: Math.max(2, Number(els.pageLoadSec.value) || 10),
    longPause: els.longPause.value,
  };
}

function escolherTipo() {
  if (mode === 'follow') return 'follow';
  if (mode === 'like') return 'like';
  return Math.random() < 0.5 ? 'follow' : 'like';
}

function nomeTipo(tipo) {
  return tipo === 'follow' ? 'Seguir' : tipo === 'like' ? 'Curtir' : 'Todas as ações';
}

// ================================================================ mensagens
// Se o content script não estiver na aba (extensão recarregada com a aba já
// aberta, por exemplo), pede ao background para injetar de novo e tenta outra vez.
async function sendMsg(tabId, action, data = {}, retries = 4) {
  if (!tabId) return null;
  for (let i = 0; i < retries; i++) {
    try {
      const resp = await new Promise((resolve, reject) => {
        chrome.tabs.sendMessage(tabId, { action, ...data }, (r) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve(r);
        });
      });
      if (resp !== undefined) return resp;
    } catch (e) {
      // tenta garantir que o content script está presente
      try { await chrome.runtime.sendMessage({ action: 'ensureContentScript', tabId }); } catch (e2) {}
      await wait(700);
    }
  }
  return null;
}

function getTab(urlPattern) {
  return new Promise((r) => chrome.tabs.query({ url: urlPattern }, (tabs) => r(tabs[0])));
}

async function getE2aTab() {
  const tabs = await new Promise((r) => chrome.tabs.query({ url: 'https://e2a.app/*' }, r));
  if (!tabs || tabs.length === 0) return null;
  // prefere uma aba logada (não /login)
  return tabs.find((t) => !/\/login(\/|\?|$)/i.test(t.url || '')) || tabs[0];
}

function allTikTokTabs() {
  return new Promise((r) => chrome.tabs.query({ url: 'https://*.tiktok.com/*' }, r));
}

// espera a aba ficar "complete" (e, opcionalmente, com a URL desejada).
// Faz polling em chrome.tabs.get para não perder o evento quando a página
// carrega rápido demais (cache, SPA).
async function waitTabReady(tabId, { urlIncludes = '', timeoutMs = 30000 } = {}) {
  const inicio = Date.now();
  while (Date.now() - inicio < timeoutMs) {
    if (!running) return false;
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (e) {
      return false;
    }
    const url = tab.url || tab.pendingUrl || '';
    const urlOk = !urlIncludes || url.includes(urlIncludes);
    if (tab.status === 'complete' && urlOk) return true;
    await wait(400);
  }
  return false;
}

function esperarTab(tabId, ms) {
  return new Promise((resolve) => {
    let pronto = false;
    let timer = null;
    const done = (v) => {
      if (pronto) return;
      pronto = true;
      chrome.tabs.onUpdated.removeListener(fn);
      if (timer) clearTimeout(timer);
      resolve(v);
    };
    const fn = (id, info) => { if (id === tabId && info.status === 'complete') done(true); };
    chrome.tabs.onUpdated.addListener(fn);
    timer = setTimeout(() => done(false), ms);
  });
}

// espera o content script do TikTok responder com o resultado da ação
function waitForTikTokResult(timeoutMs = 45000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.runtime.onMessage.removeListener(listener);
      resolve(null);
    }, timeoutMs);

    const listener = (msg) => {
      if (msg && msg.action === 'automationResult') {
        clearTimeout(timer);
        chrome.runtime.onMessage.removeListener(listener);
        resolve(msg);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
  });
}

// pergunta o estado real da aba do e2a
async function statusE2a() {
  return (await sendMsg(e2aTabId, 'e2a_status')) || {};
}

// espera uma condição no e2a ficar verdadeira
async function esperarNoE2a(teste, timeoutMs, rotulo) {
  const inicio = Date.now();
  while (Date.now() - inicio < timeoutMs) {
    if (!running) return null;
    if (!(await waitWhilePaused())) return null;
    const st = await statusE2a();
    if (teste(st)) return st;
    await wait(600);
  }
  if (rotulo) addLog(`Tempo esgotado esperando: ${rotulo}`, 'warn');
  return null;
}

function paginaDeAcoes(st) {
  // Não basta estar na URL certa: precisa ter campo de busca, contas
  // listadas ou o popup aberto. Assim não agimos numa página em branco.
  return !!(st && (st.temCampoBusca || st.modal || st.contaSelecionada));
}

// ================================================================ preparação
async function prepararE2a() {
  let tab = await getE2aTab();

  if (!tab) {
    addLog('Nenhuma aba do e2a aberta. Abrindo uma agora...', 'info');
    tab = await new Promise((r) => chrome.tabs.create({ url: E2A_ACTIONS_URL, active: true }, r));
    if (!tab) return { ok: false, reason: 'sem_aba' };
  }

  e2aTabId = tab.id;
  await new Promise((r) => chrome.tabs.update(e2aTabId, { active: true }, r));

  let st = await statusE2a();
  if (!st || !st.ok) {
    await waitTabReady(e2aTabId, { timeoutMs: 30000 });
    if (!(await waitOrAbort(800))) return { ok: false, reason: 'stop' };
    st = await statusE2a();
  }

  if (st && st.login) return { ok: false, reason: 'login' };

  if (!paginaDeAcoes(st)) {
    addLog('Indo para a página de ações do TikTok no e2a...', 'info');
    await new Promise((r) => chrome.tabs.update(e2aTabId, { url: E2A_ACTIONS_URL }, r));
    await waitTabReady(e2aTabId, { urlIncludes: 'e2a.app', timeoutMs: 35000 });
    if (!(await waitOrAbort(1000))) return { ok: false, reason: 'stop' };
    st = (await esperarNoE2a((s) => paginaDeAcoes(s) || s.login, 12000)) || (await statusE2a());
  }

  if (st && st.login) return { ok: false, reason: 'login' };

  if (!paginaDeAcoes(st)) {
    // última tentativa: usa o menu do e2a (Ganhar $ -> TikTok)
    addLog('Deep link não abriu a página de ações. Tentando pelo menu do e2a...', 'warn');
    await sendMsg(e2aTabId, 'e2a_nav_ganhar');
    await waitTabReady(e2aTabId, { urlIncludes: '/dashboard', timeoutMs: 20000 });
    if (!(await waitOrAbort(1000))) return { ok: false, reason: 'stop' };
    await sendMsg(e2aTabId, 'e2a_nav_tiktok');
    await waitTabReady(e2aTabId, { timeoutMs: 25000 });
    if (!(await waitOrAbort(1000))) return { ok: false, reason: 'stop' };
    st = (await esperarNoE2a((s) => paginaDeAcoes(s) || s.login, 15000)) || (await statusE2a());
  }

  if (st && st.login) return { ok: false, reason: 'login' };
  return { ok: true, st };
}

async function configurarConta(username) {
  let st = await statusE2a();
  if (st.modal && (st.hasLinks || st.confirmar || st.ignorar)) {
    const atual = ((st.task && st.task.username) || '').replace(/^@+/, '');
    if (!atual || atual.toLowerCase() === username.toLowerCase()) {
      addLog('O popup de ações já estava aberto.', 'info');
      return true;
    }
    addLog(`O popup estava aberto para @${atual}. Fechando para trocar para @${username}...`, 'warn');
    await sendMsg(e2aTabId, 'e2a_skip');
    await esperarNoE2a((s) => !s.modal, 10000);
  }

  setStatus('Buscando a conta no e2a...');
  addLog(`Buscando @${username} no e2a...`, 'info');
  const busca = await sendMsg(e2aTabId, 'e2a_buscar_conta', { username });
  if (busca && busca.jaListado) {
    addLog('A conta já estava listada.', 'info');
  } else if (busca && busca.encontrou === false) {
    addLog('O e2a não encontrou essa conta. Confira o username digitado.', 'warn');
  } else if (!busca || busca.ok === false) {
    addLog(`Não consegui usar o campo de busca (${(busca && busca.reason) || 'sem resposta'}).`, 'warn');
  }
  if (!(await waitOrAbort(1200))) return false;

  setStatus('Selecionando a conta...');
  await sendMsg(e2aTabId, 'e2a_selecionar_conta', { username });
  st = await esperarNoE2a((s) => s.modal && (s.hasLinks || s.confirmar || s.ignorar), 30000, 'o popup de ações abrir');

  if (!st) {
    addLog('O popup de ações não abriu. Verifique se a conta está logada no e2a.', 'err');
    return false;
  }

  addLog('Conta selecionada, tarefa carregada.', 'ok');
  return true;
}

// ================================================================ fluxo
async function iniciarFluxo() {
  const username = els.username.value.trim().replace(/^@+/, '');
  if (!username) {
    addLog('Informe o username da conta TikTok.', 'err');
    pararBot();
    return;
  }

  const c = cfg();
  addLog(`Modo: ${mode === 'both' ? 'Seguir + Curtir' : mode === 'follow' ? 'Só Seguir' : 'Só Curtir'}`, 'ok');
  addLog(`Delay entre ações: ${c.delayMin}-${c.delayMax}s | limite ${c.dailyLimit || 'sem'} | pausa longa ${c.longPause} a cada ${c.pauseEvery} | carregar ${c.pageLoadSec}s`, 'info');

  // ---------------- preparação: chega na página de ações do TikTok -------
  setStatus('Abrindo o e2a...');
  const prep = await prepararE2a();
  if (!running) return;

  if (!prep.ok) {
    if (prep.reason === 'login') {
      addLog('O e2a está pedindo login. Entre na sua conta nessa aba e clique INICIAR de novo.', 'err');
    } else if (prep.reason !== 'stop') {
      addLog('Não consegui chegar na página de ações do e2a.', 'err');
    }
    pararBot();
    return;
  }

  // ---------------- conta ------------------------------------------------
  setStatus('Configurando conta...');
  if (!(await configurarConta(username))) {
    if (running) pararBot();
    return;
  }

  // ---------------- loop de tarefas -------------------------------------
  while (running) {
    if (!(await waitWhilePaused())) return;

    try {
      // limite de ações
      if (c.dailyLimit > 0 && stats.total >= c.dailyLimit) {
        addLog(`Limite de ${c.dailyLimit} ações atingido.`, 'warn');
        setStatus('Limite atingido.');
        pararBot();
        return;
      }

      // ---- 1. garante que o modal está aberto com uma tarefa ----
      let st = await statusE2a();
      if (!st.modal) {
        addLog('Sem tarefa na tela. Recarregando...', 'warn');
        await sendMsg(e2aTabId, 'e2a_reload');
        st = await esperarNoE2a((s) => s.modal, 20000, 'nova tarefa aparecer');
        if (!st) {
          addLog('O e2a não devolveu nova tarefa. Tentando reabrir a conta...', 'warn');
          await sendMsg(e2aTabId, 'e2a_selecionar_conta', { username });
          st = await esperarNoE2a((s) => s.modal, 25000, 'o modal reabrir');
          if (!st) { addLog('Sem tarefas. Parando.', 'err'); pararBot(); return; }
        }
      }

      // ---- 2. escolhe o tipo de ação ----
      // No modo "Os dois" o e2a seleciona "Todas as ações"; nos outros, o tipo fixo.
      const tipoPedido = mode === 'both' ? 'all' : mode;
      setStatus(`Selecionando: ${nomeTipo(tipoPedido)}...`);
      const acaoTipo = tipoPedido === 'follow' ? 'e2a_select_follow'
        : tipoPedido === 'like' ? 'e2a_select_like' : 'e2a_select_all';
      const chaveAntes = (st && st.task && st.task.key) || '';
      const sel = await sendMsg(e2aTabId, acaoTipo);
      const trocou = !!(sel && sel.ok !== false && !sel.jaAtivo);
      if (sel && sel.ok === false) {
        addLog(`Não achei o seletor "${nomeTipo(tipoPedido)}" no e2a (${sel.reason || '?'}). Usando a tarefa atual.`, 'warn');
      }
      if (!(await waitOrAbort(800))) return;
      if (trocou) {
        // espera o AJAX do e2a trocar a tarefa do filtro escolhido
        const nova = await esperarNoE2a(
          (s) => s.hasLinks && (!chaveAntes || (s.task && s.task.key !== chaveAntes)),
          8000
        );
        if (!nova) addLog('A tarefa não mudou depois do filtro. Seguindo com a atual.', 'warn');
      }

      // ---- 3. lê a tarefa (o próprio modal diz se é curtir ou seguir) ----
      setStatus('Lendo a tarefa...');
      const resTarefa = await sendMsg(e2aTabId, 'e2a_ler_tarefa');

      if (!resTarefa || !resTarefa.ok || !resTarefa.task || !resTarefa.task.url1) {
        addLog('Sem tarefa disponível. Recarregando...', 'warn');
        stats.falhas++;
        await sendMsg(e2aTabId, 'e2a_reload');
        if (!(await waitOrAbort(6000))) return;
        continue;
      }

      const task = resTarefa.task;
      const alvo = (task.username || '').replace(/^@+/, '');
      // a ação real é a que a tarefa pede; o modo só filtra o tipo
      const tipo = task.tipo === 'follow' ? 'follow' : task.tipo === 'like' ? 'like' : escolherTipo();

      // Em modo fixo (Só Curtir / Só Seguir) nunca executa a ação errada.
      // Se o filtro do e2a não aplicou, ignora a tarefa e pede outra.
      if (mode !== 'both' && task.tipo && task.tipo !== mode) {
        addLog(`Tarefa de ${nomeTipo(task.tipo)} recebida no modo ${nomeTipo(mode)}. Ignorando...`, 'warn');
        await sendMsg(e2aTabId, 'e2a_skip');
        if (!(await waitOrAbort(4000))) return;
        continue;
      }

      addLog(`Tarefa #${task.taskId || '?'} — ${tipo === 'follow' ? 'seguir' : 'curtir'} @${alvo || '?'}`, 'info');
      // conta a ação já aqui: TODA ação assumida entra no total (confirmada ou não)
      stats.total++;
      atualizarContadores();

      // ---- 4. abre a aba do TikTok (Opção 1, ou Opção 2 se der erro) ----
      const idsBefore = (await allTikTokTabs()).map((t) => t.id);
      let newTab = null;

      for (const opcao of [1, 2]) {
        setStatus(`Abrindo TikTok (opção ${opcao})...`);
        await sendMsg(e2aTabId, 'e2a_clicar_ver_acao', { opcao });

        for (let i = 0; i < 24; i++) {
          if (!running) return;
          await wait(500);
          const now = await allTikTokTabs();
          newTab = now.find((t) => !idsBefore.includes(t.id));
          if (newTab) break;
        }
        if (newTab) break;
        addLog(`A opção ${opcao} não abriu a página do TikTok.`, 'warn');
      }

      if (!newTab) {
        addLog('O TikTok não abriu. Ignorando a tarefa.', 'err');
        stats.falhas++;
        await sendMsg(e2aTabId, 'e2a_skip');
        if (!(await waitOrAbort(8000))) return;
        continue;
      }

      // ---- 5. espera a página carregar de verdade ----
      await waitTabReady(newTab.id, { urlIncludes: 'tiktok.com', timeoutMs: 30000 });
      setStatus(`Aguardando o TikTok carregar (${c.pageLoadSec}s)...`);
      if (!(await waitOrAbort(c.pageLoadSec * 1000))) return;

      // ---- 6. executa a ação ----
      setStatus(tipo === 'follow' ? 'Seguindo no TikTok...' : 'Curtindo no TikTok...');
      const resultPromise = waitForTikTokResult(45000);
      const enviado = await sendMsg(newTab.id, tipo === 'follow' ? 'startFollowAutomation' : 'startAutomation');
      let result = await resultPromise;

      // content script não respondeu (aba nova ainda carregando): tenta de novo
      if (!result && enviado === null) {
        addLog('O script do TikTok não respondeu. Tentando mais uma vez...', 'warn');
        await wait(3000);
        const p2 = waitForTikTokResult(30000);
        await sendMsg(newTab.id, tipo === 'follow' ? 'startFollowAutomation' : 'startAutomation');
        result = await p2;
      }

      if (!running) {
        await new Promise((r) => chrome.tabs.remove(newTab.id, r));
        return;
      }

      // ---- 7. RECARREGA a página e confere se a ação persistiu ----
      // (o fluxo pedido: ação -> aguardar -> atualizar -> aguardar -> fechar)
      if (result && result.success && !result.alreadyDone) {
        setStatus('Atualizando a página para conferir...');
        await new Promise((r) => chrome.tabs.reload(newTab.id, {}, r));
        await esperarTab(newTab.id, 30000);
        if (!(await waitOrAbort(c.pageLoadSec * 1000))) return;

        const conferido = await sendMsg(newTab.id, 'checkActionState', { tipo });
        if (conferido && conferido.ok) {
          const okAgora = tipo === 'follow' ? conferido.seguiu : conferido.curtiu;
          if (okAgora) {
            addLog(`${tipo === 'follow' ? 'Seguir' : 'Curtir'} persistiu após recarregar.`, 'ok');
          } else {
            addLog(`${tipo === 'follow' ? 'Seguir' : 'Curtir'} NÃO persistiu após recarregar.`, 'warn');
            result = { success: false, reason: 'not_persisted' };
          }
        }
      }

      // ---- 8. veredito ----
      let feito = false;
      let ehCaptcha = false;
      if (result && result.success) {
        feito = true;
        if (result.alreadyDone) addLog(`Já estava ${tipo === 'follow' ? 'seguindo' : 'curtido'} — contado como feito.`, 'info');
        else addLog(`${tipo === 'follow' ? 'Seguir' : 'Curtir'} confirmado na página.`, 'ok');
      } else if (result && result.captcha) {
        ehCaptcha = true;
        addLog('CAPTCHA no TikTok — bot pausado. Resolva na aba do TikTok e clique RETOMAR.', 'err');
      } else if (result && result.reason === 'not_logged_in') {
        addLog('O TikTok não está logado nesta aba. Faça login e inicie de novo.', 'err');
      } else {
        addLog(`Falhou no TikTok: ${(result && result.reason) || 'sem resposta'}`, 'warn');
      }

      // captcha: deixa a aba aberta, pausa e espera o usuário
      if (ehCaptcha) {
        stats.captcha++;
        els.captchaBar.classList.add('on');
        await new Promise((r) => chrome.tabs.update(newTab.id, { active: true }, r));
        setStatus('CAPTCHA — resolva no TikTok e clique RETOMAR.');
        paused = true;
        atualizarBotao();
        addLog('Aba do TikTok mantida aberta para você resolver o captcha.', 'warn');
        while (paused && running) await wait(500);
        if (!running) return;
        paused = false;
        atualizarBotao();
        els.captchaBar.classList.remove('on');
        await new Promise((r) => chrome.tabs.update(e2aTabId, { active: true }, r));
        await new Promise((r) => chrome.tabs.remove(newTab.id, r));
        await sendMsg(e2aTabId, 'e2a_skip');
        addLog('Tarefa ignorada no e2a (captcha). Voltando ao ciclo.', 'warn');
        if (!(await waitOrAbort(4000))) return;
        continue;
      }

      // ---- 9. fecha o TikTok e volta ao e2a ----
      await new Promise((r) => chrome.tabs.remove(newTab.id, r));
      await new Promise((r) => chrome.tabs.update(e2aTabId, { active: true }, r));

      // o modal tem que estar de volta na tela
      st = await esperarNoE2a((s) => s.confirmar || s.ignorar, 20000, 'os botões Confirmar/Ignorar aparecerem');
      if (!st) {
        addLog('Os botões Confirmar/Ignorar não voltaram. Recarregando a tarefa.', 'warn');
        await sendMsg(e2aTabId, 'e2a_reload');
        if (!(await waitOrAbort(6000))) return;
        continue;
      }

      // ---- 10. confirma (esperando 10s como no seu fluxo) ou ignora ----
      if (feito) {
        setStatus('Confirmando no e2a em 10s...');
        if (!(await contarEesperar(10))) return;
        if (!running) return;

        const r = await sendMsg(e2aTabId, 'e2a_confirm');
        if (!r || !r.ok) {
          addLog(`Não consegui confirmar: ${(r && r.reason) || 'botão ausente'}`, 'err');
          stats.falhas++;
        } else {
          if (tipo === 'follow') stats.follow++; else stats.like++;
          addLog(`✓ ${tipo === 'follow' ? 'Seguir' : 'Curtir'} CONFIRMADO no e2a. Total: ${stats.total}`, 'ok');
        }
      } else {
        const r = await sendMsg(e2aTabId, 'e2a_skip');
        stats.falhas++;
        addLog(`Ação ignorada no e2a (não foi executada)${r && r.ok ? '' : ' — botão Ignorar ausente'}.`, 'err');
      }

      // ---- 11. pausa longa a cada N ações ----
      if (c.pauseEvery > 0 && stats.total > 0 && stats.total % c.pauseEvery === 0) {
        const longa = parseRange(c.longPause, 60, 180);
        addLog(`Pausa longa de ${longa}s após ${stats.total} ações.`, 'warn');
        setStatus(`Pausa longa: ${longa}s`);
        if (!(await contarEesperar(longa))) return;
      }

      // ---- 12. espera entre ações ----
      const espera = randInt(c.delayMin, c.delayMax);
      addLog(`Aguardando ${espera}s até a próxima ação.`, 'info');
      setStatus(`Próxima ação em ${espera}s...`);
      if (!(await contarEesperar(espera))) return;

      // ---- 13. garante uma tarefa nova antes de repetir ----
      st = await statusE2a();
      if (!st.modal) {
        await sendMsg(e2aTabId, 'e2a_reload');
        await esperarNoE2a((s) => s.modal, 15000);
      }

    } catch (err) {
      addLog(`Erro no ciclo: ${err.message}`, 'err');
      if (!(await waitOrAbort(5000))) return;
    }
  }
}

// ================================================================ controles
// Um único botão: INICIAR -> PAUSAR -> RETOMAR -> PAUSAR...
function atualizarBotao() {
  const b = els.startBtn;
  if (!b) return;
  b.classList.toggle('is-running', running && !paused);
  b.classList.toggle('is-paused', running && paused);
  b.textContent = !running ? 'INICIAR' : (paused ? 'RETOMAR' : 'PAUSAR');
  b.title = !running ? 'Iniciar o bot' : (paused ? 'Retomar o bot' : 'Pausar o bot');
}

function iniciarBot() {
  if (running) return;
  running = true;
  paused = false;
  stats.total = 0; stats.follow = 0; stats.like = 0; stats.captcha = 0; stats.falhas = 0;
  atualizarContadores();
  els.logBox.innerHTML = '';
  atualizarBotao();
  setStatus('Iniciando...');
  iniciarFluxo();
}

function pausarBot() {
  if (!running) return;
  paused = !paused;
  atualizarBotao();
  setStatus(paused ? 'Pausado.' : 'Retomando...');
  addLog(paused ? 'Bot pausado.' : 'Bot retomado.', 'warn');
}

function pararBot() {
  running = false;
  paused = false;
  atualizarBotao();
  els.nextLine.innerHTML = '';
  if (els.captchaBar) els.captchaBar.classList.remove('on');
  setStatus('Bot parado.');
  addLog(`Bot parado. Total: ${stats.total} (seguir ${stats.follow} / curtir ${stats.like}) — falhas ${stats.falhas}`, 'warn');
}

// ================================================================ modo de ação
document.querySelectorAll('.mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (running && !paused) {
      addLog('Pause o bot para trocar o modo.', 'warn');
      return;
    }
    document.querySelectorAll('.mode-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    mode = btn.dataset.mode;
    chrome.storage.local.set({ actionMode: mode });
    addLog(`Modo: ${mode === 'both' ? 'Seguir + Curtir' : mode === 'follow' ? 'Só Seguir' : 'Só Curtir'}`, 'info');
  });
});

// restaura o modo salvo
chrome.storage.local.get({ actionMode: 'both' }, (d) => {
  const salvo = d.actionMode === 'follow' || d.actionMode === 'like' ? d.actionMode : 'both';
  mode = salvo;
  document.querySelectorAll('.mode-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === salvo);
  });
});

// ================================================================ diagnóstico
if (els.diagBtn) {
  els.diagBtn.addEventListener('click', async () => {
    const tab = await getE2aTab();
    if (!tab) {
      addLog('Diagnóstico: nenhuma aba do e2a aberta.', 'err');
      return;
    }
    if (e2aTabId !== tab.id) e2aTabId = tab.id;
    addLog('Diagnóstico: lendo a página do e2a...', 'info');
    const d = await sendMsg(tab.id, 'e2a_diagnostico');
    if (!d || !d.ok) {
      addLog('Diagnóstico sem resposta. Recarregue a aba do e2a e tente de novo.', 'err');
      return;
    }
    addLog(`Diagnóstico — path: ${d.path} | login: ${d.login ? 'SIM' : 'não'} | ações: ${d.naPaginaAcoes ? 'SIM' : 'não'} | modal: ${d.modal ? 'SIM' : 'não'}`, 'info');
    if (d.textoModal) addLog(`Popup: ${d.textoModal}`, 'info');
    (d.elementos || []).slice(0, 40).forEach((e) => {
      addLog(`&lt;${e.tag}&gt; id="${e.id}" class="${e.classe}" texto="${e.texto}" href="${e.href}"`, 'info');
    });
    addLog('Diagnóstico concluído. Copie o log se precisar de ajuda.', 'ok');
  });
}

// ================================================================ sobrepor navegador
function setAlwaysOnTop(value) {
  chrome.runtime.sendMessage({ action: 'setAlwaysOnTop', value }, (r) => {
    if (!els.ontopStatus) return;
    const ok = !!(r && r.ok);
    els.ontopStatus.textContent = value
      ? (ok ? 'Ligado: o painel volta para a frente ao trocar de aba.' : 'Não consegui ligar — recarregue a extensão.')
      : 'Desligado: o painel pode ficar atrás do navegador.';
  });
  chrome.storage.local.set({ alwaysOnTop: value });
}

if (els.alwaysOnTop) {
  chrome.storage.local.get({ alwaysOnTop: true }, (d) => {
    els.alwaysOnTop.checked = !!d.alwaysOnTop;
    setAlwaysOnTop(els.alwaysOnTop.checked);
  });
  els.alwaysOnTop.addEventListener('change', () => {
    setAlwaysOnTop(els.alwaysOnTop.checked);
    addLog(els.alwaysOnTop.checked
      ? 'Painel vai sobrepor o navegador.'
      : 'Painel pode ficar atrás do navegador.', 'info');
  });
}

// ================================================================ eventos
// um único botão: inicia, pausa e retoma
els.startBtn.addEventListener('click', () => {
  if (!running) iniciarBot();
  else pausarBot();
});

// ---- salva e restaura as configurações ----
// O evento 'change' só dispara quando o campo PERDE O FOCO. Se a pessoa digita
// e clica direto em INICIAR, o valor nunca era salvo. Agora 'input' salva a cada tecla.
const CAMPOS = ['tiktokUsernameInput', 'delayMin', 'delayMax', 'dailyLimit', 'longPause', 'pauseEvery', 'pageLoadSec'];
const camposEl = {};
const valoresSalvosAgora = {};
CAMPOS.forEach((id) => {
  const el = document.getElementById(id);
  if (!el) return;
  camposEl[id] = el;
  el.addEventListener('input', () => chrome.storage.local.set({ [id]: el.value }));
  el.addEventListener('change', () => chrome.storage.local.set({ [id]: el.value }));
});
chrome.storage.local.get(CAMPOS, (d) => {
  CAMPOS.forEach((id) => {
    if (valoresSalvosAgora[id] === undefined && d[id] !== undefined && camposEl[id]) {
      camposEl[id].value = d[id];
    }
  });
});

atualizarContadores();
atualizarBotao();

// ================================================================ log dos content scripts
// O content_e2a.js manda o log por chrome.runtime.sendMessage({action:'e2aLog'}).
// O painel precisa ESCUTAR isso, senão as mensagens do e2a se perdem.
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || !msg.action) return;
  if (msg.action === 'e2aLog') {
    addLog(`[e2a] ${msg.msg}`, msg.type || 'info');
  } else if (msg.action === 'e2aError') {
    addLog(`[e2a] ${msg.msg || msg.error || 'erro'}`, 'err');
  } else if (msg.action === 'automationLog') {
    addLog(msg.msg || '', 'info');
  }
});

// teste de vida: se o painel abriu, o log mostra isto primeiro
addLog('Painel LDPS e2a pronto. Escutando e2aLog.', 'ok');


// =====================================================================
// ADIÇÕES: Verificação de Atualização e Token (GitHub)
// =====================================================================

document.addEventListener('DOMContentLoaded', async () => {
  // 1. Carrega o token salvo no campo
  const { ghToken } = await chrome.storage.local.get('ghToken');
  const tokenInput = document.getElementById('ghToken');
  if (ghToken && tokenInput) tokenInput.value = ghToken;

  // 2. Verifica se há atualização e mostra a caixa no topo do painel
  chrome.runtime.sendMessage({ type: 'checkUpdate' }, (res) => {
    if (res?.updateAvailable) {
      const box = document.getElementById('update-box');
      if (box) {
        box.style.display = 'block';
        document.getElementById('update-title').textContent = `Nova versão ${res.updateAvailable.version} disponível!`;
        document.getElementById('update-notes').textContent = res.updateAvailable.notes || '';
        document.getElementById('update-link').href = res.updateAvailable.download_url;
      }
    }
  });

  // 3. Lógica do botão de salvar o token
  const saveTokenBtn = document.getElementById('saveTokenBtn');
  if (saveTokenBtn) {
    saveTokenBtn.addEventListener('click', () => {
      const token = tokenInput.value.trim();
      chrome.runtime.sendMessage({ type: 'saveToken', token }, (res) => {
        const el = document.getElementById('tokenStatus');
        if (el) {
          el.textContent = res?.ok ? 'Token salvo com sucesso!' : 'Erro ao salvar token';
          el.style.color = res?.ok ? 'green' : 'red';
        }
      });
    });
  }

  // 4. Lógica do botão de salvar CONFIGURAÇÕES no GitHub
  const saveConfigBtn = document.getElementById('saveConfigBtn');
  if (saveConfigBtn) {
    // Carrega os valores iniciais do GitHub para preencher os campos
    chrome.runtime.sendMessage({ type: 'loadConfig' }, (res) => {
      if (res?.content) {
        window._configSha = res.sha; // Guarda o SHA para poder atualizar
        if(res.content.delayMin) document.getElementById('delayMin').value = res.content.delayMin;
        if(res.content.delayMax) document.getElementById('delayMax').value = res.content.delayMax;
        if(res.content.dailyLimit) document.getElementById('dailyLimit').value = res.content.dailyLimit;
        if(res.content.pauseEvery) document.getElementById('pauseEvery').value = res.content.pauseEvery;
        if(res.content.mode) {
            mode = res.content.mode;
            document.querySelectorAll('.mode-btn').forEach((b) => {
                b.classList.toggle('active', b.dataset.mode === mode);
            });
        }
        addLog('Configurações carregadas do GitHub.', 'ok');
      }
    });

    saveConfigBtn.addEventListener('click', () => {
      const config = {
        delayMin: document.getElementById('delayMin').value,
        delayMax: document.getElementById('delayMax').value,
        dailyLimit: document.getElementById('dailyLimit').value,
        pauseEvery: document.getElementById('pauseEvery').value,
        mode: mode,
        updatedAt: new Date().toISOString()
      };
      
      saveConfigBtn.textContent = 'Salvando...';
      
      chrome.runtime.sendMessage({ type: 'saveConfig', config, sha: window._configSha }, (res) => {
        saveConfigBtn.textContent = 'Salvar Configurações no GitHub';
        if (res?.ok) {
          addLog('Configurações salvas no GitHub com sucesso!', 'ok');
          // Atualiza o SHA para a próxima vez que salvar
          chrome.runtime.sendMessage({ type: 'loadConfig' }, (r) => {
             if(r?.sha) window._configSha = r.sha;
          });
        } else {
          addLog('Erro ao salvar configurações: ' + (res?.error || ''), 'err');
        }
      });
    });
  }
});
