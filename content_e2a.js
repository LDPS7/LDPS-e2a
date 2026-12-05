'use strict';

// =====================================================================
//  content_e2a.js — roda dentro do site e2a.app
//
//  Este script NÃO usa API. Ele conversa com a página como um usuário:
//  navega, procura a conta, abre o popup de ações e clica em
//  Confirmar/Ignorar. Quem executa curtir/seguir no TikTok é o
//  content_tiktok.js.
// =====================================================================

(() => {
  // Trava para não registrar os mesmos listeners duas vezes quando o
  // painel injeta o script numa aba que já estava aberta.
  if (window.__LDPS_E2A_CONTENT__) return;
  window.__LDPS_E2A_CONTENT__ = true;

  const VERSION = '2.2.0';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function norm(txt) {
    return String(txt || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function log(msg, type = 'info') {
    try { chrome.runtime.sendMessage({ action: 'e2aLog', msg, type }); } catch (e) {}
  }

  function visible(el) {
    if (!el || !el.isConnected) return false;
    try {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
      return true;
    } catch (e) {
      return false;
    }
  }

  function all(selector, root = document) {
    try { return Array.from(root.querySelectorAll(selector)); } catch (e) { return []; }
  }

  function firstVisible(selector, root = document) {
    for (const el of all(selector, root)) {
      if (visible(el)) return el;
    }
    return null;
  }

  async function waitForElement(selector, timeout = 15000, root = document) {
    const lista = Array.isArray(selector) ? selector : [selector];
    const inicio = Date.now();
    while (Date.now() - inicio < timeout) {
      for (const sel of lista) {
        const el = firstVisible(sel, root);
        if (el) return el;
      }
      await sleep(250);
    }
    return null;
  }

  function textOf(el) {
    if (!el) return '';
    return String(el.innerText || el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
  }

  function clickElement(el) {
    if (!el) return false;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    const opts = { bubbles: true, cancelable: true, view: window };
    try { el.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch (e) {}
    try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch (e) {}
    try { el.dispatchEvent(new MouseEvent('mouseup', opts)); } catch (e) {}
    try {
      if (typeof el.click === 'function') {
        el.click();
        return true;
      }
    } catch (e) {}
    try {
      el.dispatchEvent(new MouseEvent('click', opts));
      return true;
    } catch (e) {
      return false;
    }
  }

  function setNativeValue(input, value) {
    if (!input) return;
    try {
      const proto = input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(input, value);
      else input.value = value;
    } catch (e) {
      input.value = value;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    try {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    } catch (e) {}
  }

  // Procura um elemento visível pelo texto. Evita containers gigantes.
  function findByText(textos, opts = {}) {
    const alvos = (Array.isArray(textos) ? textos : [textos]).map(norm);
    const root = opts.root || document;
    const seletor = opts.selector ||
      'a, button, [role="button"], input[type="button"], input[type="submit"], .btn, .switch_action_type, .start_actions, li';
    for (const el of all(seletor, root)) {
      if (!visible(el)) continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      const t = norm(textOf(el));
      if (!t || t.length > 150) continue;
      for (const alvo of alvos) {
        if (t === alvo || t.includes(alvo)) return el;
      }
    }
    return null;
  }

  function isLoginPage() {
    if (/\/login(\/|$)/i.test(location.pathname)) return true;
    const email = document.getElementById('login-email') ||
      document.querySelector('input[type="email"], input[name="email"]');
    const pass = document.getElementById('login-password') ||
      document.querySelector('input[name="senha"], input[type="password"]');
    return !!(visible(email) && visible(pass));
  }

  function isActionsPage() {
    return /\/dashboard\/earn\/tiktok(\/|$)/i.test(location.pathname) ||
      /\/earn\/tiktok(\/|$)/i.test(location.pathname);
  }

  function modalRoot() {
    // O e2a usa #modal_actions para o popup de ações. Se esse elemento
    // existe no DOM, ele é a fonte da verdade — mesmo quando está oculto
    // (aí não há popup aberto). Isso evita confundir links do TikTok da
    // listagem de contas com a tarefa do popup.
    const acoes = document.getElementById('modal_actions');
    if (acoes) return visible(acoes) ? acoes : null;

    const candidatos = ['.modal.show', '.modal.in', '[role="dialog"]', '.modal'];
    for (const sel of candidatos) {
      const el = firstVisible(sel);
      if (el) return el;
    }
    return null;
  }

  function hrefOf(el) {
    if (!el) return '';
    if (el.href) return el.href;
    for (const attr of ['data-href', 'data-url', 'data-link', 'href']) {
      const v = el.getAttribute && el.getAttribute(attr);
      if (v) return v;
    }
    const onclick = (el.getAttribute && el.getAttribute('onclick')) || '';
    const m = onclick.match(/https?:\/\/[^'"\s)]+tiktok[^'"\s)]*/i);
    if (m) return m[0];
    const parent = el.closest && el.closest('a[href]');
    return parent ? parent.href : '';
  }

  // Links "Ver Ação" (opção 1 e opção 2) do popup.
  function taskLinks() {
    const root = modalRoot();
    // Sem popup aberto não existe tarefa. Nunca pega links soltos da
    // página (a listagem de contas também tem links do TikTok).
    if (!root) return [];

    const out = [];
    const vistos = new Set();
    const candidatos = all('a, button, [role="button"], [data-href], [data-url]', root);

    for (const el of candidatos) {
      if (!visible(el)) continue;
      const href = hrefOf(el);
      const txt = norm(textOf(el));
      const onclick = (el.getAttribute && el.getAttribute('onclick')) || '';
      const dataHref = (el.getAttribute && (el.getAttribute('data-href') || el.getAttribute('data-url'))) || '';
      const ehTikTok = /tiktok\.com/i.test(href) || /tiktok\.com/i.test(dataHref) || /tiktok\.com/i.test(onclick);
      const ehVerAcao = /ver\s*a[çc][ãa]o|abrir\s*(a\s*)?a[çc][ãa]o|realizar\s*a[çc][ãa]o/.test(txt);
      if (!ehTikTok && !ehVerAcao) continue;
      const chave = (href || txt) + '|' + (el.id || '');
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      out.push(el);
    }

    return out;
  }

  function taskId() {
    const input = document.getElementById('task_id') ||
      firstVisible('input[name="task_id"]') ||
      firstVisible('input[id*="task_id"]');
    if (input && input.value) return String(input.value).trim();

    for (const el of all('[data-task-id], [data-taskid], [data-id]', modalRoot() || document)) {
      const v = el.getAttribute('data-task-id') || el.getAttribute('data-taskid') || el.getAttribute('data-id');
      if (v && visible(el)) return String(v).trim();
    }
    return '';
  }

  function taskDescriptionText(root) {
    const seletores = [
      '#modal_actions .task_cover',
      '#modal_actions .task_title',
      '#modal_actions .task_name',
      '#modal_actions .task_description',
      '#modal_actions .task_info h4',
      '#modal_actions .task_info h5',
      '#modal_actions .task_info p',
      '.task_cover',
      '.task_title',
      '.task_name',
      '.task_description',
      '.task_info h4',
      '.task_info h5',
      '.task_info p',
      '#task_title',
      '#task_description',
      '#task_name',
    ];
    for (const sel of seletores) {
      const el = firstVisible(sel, root);
      const t = textOf(el);
      if (t && t.length > 1) return t;
    }

    // Fallback: copia o modal e remove as abas "Curtir / Seguir / Todas",
    // senão a palavra "Curtir" apareceria em toda tarefa.
    try {
      const copia = root.cloneNode(true);
      copia.querySelectorAll('.switch_action_type, .switch_actions, .modal-footer, script, style, nav').forEach((n) => n.remove());
      return textOf(copia).slice(0, 600);
    } catch (e) {
      return '';
    }
  }

  function detectTaskType(root, href, links) {
    // 1) Atributos explícitos da tarefa (fora os botões de filtro)
    for (const el of all('[data-action-type], [data-task-type], [data-type]', root)) {
      if (!visible(el)) continue;
      if (el.classList.contains('switch_action_type')) continue;
      if (el.closest && el.closest('.switch_action_type')) continue;
      const v = norm(el.getAttribute('data-action-type') || el.getAttribute('data-task-type') || el.getAttribute('data-type'));
      if (/^(follow|seguir)$/.test(v)) return 'follow';
      if (/^(like|curtir)$/.test(v)) return 'like';
    }

    // 2) Texto da descrição da tarefa
    const desc = norm(taskDescriptionText(root));
    if (desc) {
      if (/deixar de seguir|unfollow/.test(desc)) return 'follow';
      if (/\bseguir\b|\bfollow\b/.test(desc)) return 'follow';
      if (/\bcurtir\b|\bcurtida\b|\blike\b/.test(desc)) return 'like';
    }

    // 3) Texto/atributos do próprio link "Ver Ação"
    for (const el of links || []) {
      const t = norm(textOf(el) + ' ' + (el.getAttribute?.('aria-label') || '') + ' ' + (el.getAttribute?.('title') || ''));
      if (/\bseguir\b|\bfollow\b/.test(t)) return 'follow';
      if (/\bcurtir\b|\blike\b/.test(t)) return 'like';
    }

    // 4) Formato do link: vídeo = curtir; perfil = seguir
    const h = String(href || '');
    if (/\/video\//i.test(h)) return 'like';
    if (/tiktok\.com\/@[^/?#]+/i.test(h)) return 'follow';
    return '';
  }

  function usernameFrom(root, href, links) {
    const seletores = [
      '#modal_current_acc',
      '#current_acc',
      '.modal_current_acc',
      '.current_acc',
      '[id*="current_acc"]',
      '[class*="current_acc"]',
    ];
    for (const sel of seletores) {
      const el = firstVisible(sel, root);
      const m = textOf(el).match(/@([A-Za-z0-9_.]{2,})/);
      if (m) return m[1];
    }

    const h = String(href || '');
    let m = h.match(/tiktok\.com\/@([^/?#]+)/i);
    if (m) return m[1];

    for (const el of links || []) {
      const hh = hrefOf(el);
      m = String(hh).match(/tiktok\.com\/@([^/?#]+)/i);
      if (m) return m[1];
    }

    m = textOf(root).match(/@([A-Za-z0-9_.]{2,})/);
    if (m) return m[1];
    return '';
  }

  function taskInfo() {
    const links = taskLinks();
    if (links.length === 0) return null;

    const root = modalRoot() || document;
    const href = hrefOf(links[0]);
    const tipo = detectTaskType(root, href, links);
    const username = usernameFrom(root, href, links);
    const id = taskId();
    const url1 = href || hrefOf(links[1]);
    const url2 = hrefOf(links[1]) || href;

    return {
      taskId: id,
      url1,
      url2,
      tipo,
      username,
      key: [id, href, username, tipo].filter(Boolean).join('|'),
    };
  }

  function modalAberto() {
    if (taskLinks().length > 0) return true;
    const root = modalRoot();
    if (!root) return false;
    if (root.id === 'modal_actions') return visible(root) && textOf(root).length > 0;
    const t = norm(textOf(root));
    return /a[çc][ãa]o|confirmar|ignorar|tiktok/.test(t);
  }

  function startButtons() {
    const out = [];
    const vistos = new Set();
    const candidatos = all('.start_actions, #start_actions, a, button, [role="button"]');
    for (const el of candidatos) {
      if (!visible(el)) continue;
      const t = norm(textOf(el));
      const ehStart = el.classList.contains('start_actions') || el.id === 'start_actions' ||
        /usar\s*(esta\s*)?conta|iniciar\s*a[çc][õo]es|come[çc]ar|usar\s*conta/.test(t);
      if (!ehStart) continue;
      const chave = (el.id || '') + '|' + t + '|' + out.length;
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      out.push(el);
    }
    return out;
  }

  function rowText(el) {
    let p = el;
    for (let i = 0; i < 5 && p; i++) {
      const t = textOf(p);
      if (t.length > 0 && t.length < 600) return t;
      p = p.parentElement;
    }
    return textOf(el);
  }

  function findSearchInput() {
    const seletores = [
      '#username_to_search',
      'input[name="username"]',
      'input[name="user"]',
      'input[name="tiktok"]',
      'input[id*="username"]',
      'input[id*="user"]',
      'input[placeholder*="usuário" i]',
      'input[placeholder*="usuario" i]',
      'input[placeholder*="tiktok" i]',
      'input[placeholder*="perfil" i]',
    ];
    for (const sel of seletores) {
      for (const el of all(sel)) {
        if (!visible(el) || el.type === 'password' || el.type === 'hidden') continue;
        return el;
      }
    }
    return null;
  }

  function findSearchButton(input) {
    const porId = firstVisible('.locate_account, #search_account, #search_account_btn, button[data-action="search"]');
    if (porId) return porId;

    // Botão dentro do mesmo formulário/grupo do input
    const grupo = input?.closest('form, .input-group, .form-group, .card, .row, .col') || document;
    for (const el of all('button, [role="button"], input[type="submit"], .btn', grupo)) {
      if (!visible(el) || el.disabled) continue;
      const t = norm(textOf(el) + ' ' + (el.getAttribute('value') || '') + ' ' + (el.getAttribute('title') || ''));
      if (/buscar|localizar|encontrar|procurar|verificar|pesquisar|search/.test(t)) return el;
    }
    return null;
  }

  function findSwitch(tipo) {
    const t = norm(tipo);
    const porData = firstVisible(`.switch_action_type[data-type="${tipo}"], [data-action-type="${tipo}"], [data-task-type="${tipo}"]`);
    if (porData) return porData;

    const textos = t === 'all'
      ? ['todas as ações', 'todas as acoes', 'todas', 'all']
      : t === 'follow'
        ? ['seguir', 'follow']
        : ['curtir', 'like'];

    const root = modalRoot() || document;
    return findByText(textos, {
      root,
      selector: '.switch_action_type, [role="tab"], button, .btn, li',
    });
  }

  function switchAtivo(el) {
    if (!el) return false;
    if (el.classList.contains('active')) return true;
    if (el.getAttribute('aria-pressed') === 'true') return true;
    const p = el.querySelector('p');
    return !!(p && p.classList.contains('active'));
  }

  function botoesAcao() {
    // Fora do popup não existe Confirmar/Ignorar. Restringir ao popup evita
    // pegar um botão "Confirmar" qualquer da página.
    const root = modalRoot();
    const confirmar = firstVisible('#confirm_action') ||
      (root ? findByText(['confirmar ação', 'confirmar acao', 'confirmar'], {
        root,
        selector: 'button, a, .btn, [role="button"]',
      }) : null);
    const ignorar = firstVisible('#ignore_action') ||
      (root ? findByText(['ignorar', 'pular', 'ignorar ação', 'ignorar acao'], {
        root,
        selector: 'button, a, .btn, [role="button"]',
      }) : null);
    return { confirmar: confirmar || null, ignorar: ignorar || null };
  }

  function status() {
    const info = taskInfo();
    const btns = botoesAcao();
    const inicio = startButtons();
    const input = findSearchInput();
    return {
      ok: true,
      path: location.pathname,
      href: location.href,
      title: document.title,
      login: isLoginPage(),
      naPaginaAcoes: isActionsPage(),
      modal: !!info || modalAberto(),
      task: info || null,
      hasLinks: !!info,
      confirmar: visible(btns.confirmar),
      ignorar: visible(btns.ignorar),
      recarregar: !!findReloadButton(),
      contaSelecionada: inicio.length > 0 || !!info || modalAberto(),
      accountCount: inicio.length,
      temCampoBusca: !!input,
    };
  }

  function findReloadButton() {
    const porId = firstVisible('#reload_actions, #reload_action, #new_action');
    if (porId) return porId;
    // Só procura por texto dentro do popup: fora dele, "atualizar" poderia
    // ser qualquer botão da página.
    const root = modalRoot();
    if (!root) return null;
    return findByText(['recarregar', 'nova ação', 'nova acao', 'próxima ação', 'proxima acao', 'atualizar'], {
      root,
      selector: 'button, a, .btn, [role="button"], .switch_action_type',
    });
  }

  async function buscarConta(username) {
    const user = String(username || '').trim().replace(/^@+/, '');
    if (!user) return { ok: false, reason: 'username_vazio' };

    const input = findSearchInput();
    if (!input) {
      if (startButtons().length > 0) return { ok: true, jaListado: true };
      return { ok: false, reason: 'campo_busca_nao_encontrado' };
    }

    input.focus();
    setNativeValue(input, user);
    await sleep(350);

    const btn = findSearchButton(input);
    if (btn) clickElement(btn);
    else {
      // Alguns formulários só buscam com Enter; o setNativeValue já dispara.
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    }

    const inicio = Date.now();
    let encontrou = false;
    while (Date.now() - inicio < 20000) {
      if (startButtons().length > 0 || modalAberto()) {
        encontrou = true;
        break;
      }
      const t = norm(textOf(document.body));
      if (/não encontrad|nao encontrad|conta não|conta nao|usuário não|usuario nao|perfil não|perfil nao/.test(t)) break;
      await sleep(400);
    }

    const total = startButtons().length;
    return { ok: true, encontrou, total, semBotao: !btn };
  }

  async function selecionarConta(username) {
    const user = String(username || '').trim().replace(/^@+/, '').toLowerCase();

    if (modalAberto()) {
      const info = taskInfo();
      const atual = String((info && info.username) || '').replace(/^@+/, '').toLowerCase();
      // popup já está na conta pedida (ou não deu para identificar): usa
      if (!user || !atual || atual === user) return { ok: true, jaAberto: true };

      // popup aberto em outra conta: fecha antes de trocar
      const b = botoesAcao();
      if (b.ignorar) {
        clickElement(b.ignorar);
        const inicioFechar = Date.now();
        while (Date.now() - inicioFechar < 8000) {
          if (!modalAberto()) break;
          await sleep(350);
        }
      }
      if (modalAberto()) return { ok: false, reason: 'outra_conta_aberta', contaAtual: atual };
    }

    const botoes = startButtons();
    if (botoes.length === 0) {
      return { ok: false, reason: 'botao_usar_conta_nao_encontrado' };
    }

    let escolhido = null;
    if (user) {
      escolhido = botoes.find((b) => norm(rowText(b)).includes(user));
    }
    if (!escolhido) escolhido = botoes[0];

    clickElement(escolhido);

    // Espera o popup de ações carregar (o e2a busca a tarefa por AJAX).
    let ok = false;
    const inicio = Date.now();
    while (Date.now() - inicio < 20000) {
      if (modalAberto() || taskLinks().length > 0) { ok = true; break; }
      await sleep(350);
    }

    // Alguns fluxos mostram uma confirmação intermediária.
    if (!ok) {
      const continuar = findByText(['continuar', 'confirmar', 'iniciar', 'ok', 'entendi'], {
        root: modalRoot() || document,
        selector: 'button, a, .btn, [role="button"]',
      });
      if (continuar) {
        clickElement(continuar);
        const inicio2 = Date.now();
        while (Date.now() - inicio2 < 15000) {
          if (modalAberto() || taskLinks().length > 0) { ok = true; break; }
          await sleep(350);
        }
      }
    }

    return { ok, modal: ok, reason: ok ? '' : 'modal_nao_abriu' };
  }

  async function selecionarTipo(tipo) {
    const el = findSwitch(tipo);
    if (!el) return { ok: false, reason: 'switch_nao_encontrado' };
    if (switchAtivo(el)) return { ok: true, jaAtivo: true };
    clickElement(el);
    await sleep(900);
    return { ok: true, clicado: true };
  }

  async function confirmarAcao() {
    const inicio = Date.now();
    let btn = null;
    while (Date.now() - inicio < 15000) {
      const b = botoesAcao();
      if (b.confirmar && !b.confirmar.disabled && b.confirmar.getAttribute('aria-disabled') !== 'true') {
        btn = b.confirmar;
        break;
      }
      await sleep(300);
    }
    if (!btn) return { ok: false, reason: 'botao_confirmar_ausente' };
    clickElement(btn);
    await sleep(1000);
    return { ok: true, ...status() };
  }

  async function ignorarAcao() {
    const inicio = Date.now();
    let btn = null;
    while (Date.now() - inicio < 12000) {
      const b = botoesAcao();
      if (b.ignorar && !b.ignorar.disabled && b.ignorar.getAttribute('aria-disabled') !== 'true') {
        btn = b.ignorar;
        break;
      }
      await sleep(300);
    }
    if (!btn) return { ok: false, reason: 'botao_ignorar_ausente' };
    clickElement(btn);
    await sleep(1000);
    return { ok: true, ...status() };
  }

  async function recarregarAcao() {
    const btn = findReloadButton();
    if (btn) {
      clickElement(btn);
      await sleep(700);
      return { ok: true, porBotao: true, ...status() };
    }

    // Sem o botão "Recarregar": clica na aba ativa para pedir outra tarefa.
    const ativo = firstVisible('.switch_action_type .active') || firstVisible('.switch_action_type.active');
    const alvo = ativo?.closest?.('.switch_action_type') || ativo;
    if (alvo) {
      clickElement(alvo);
      await sleep(700);
      return { ok: true, porSwitch: true, ...status() };
    }
    return { ok: false, reason: 'botao_recarregar_ausente' };
  }

  function diagnostico() {
    const seletores = [
      'a', 'button', '[role="button"]', 'input', '.switch_action_type',
      '.start_actions', '.task_info', '.task_cover', '.task_title',
      '#modal_actions', '#confirm_action', '#ignore_action', '#reload_actions',
      '#username_to_search', '.locate_account',
    ];
    const vistos = new Set();
    const elementos = [];
    for (const sel of seletores) {
      for (const el of all(sel)) {
        if (!visible(el) || vistos.has(el)) continue;
        vistos.add(el);
        const txt = (textOf(el) || el.value || '').slice(0, 70);
        if (!txt && !el.id && !el.className) continue;
        elementos.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          classe: String(el.className || '').slice(0, 100),
          texto: txt,
          href: (hrefOf(el) || '').slice(0, 160),
          tipo: el.type || '',
        });
        if (elementos.length >= 70) break;
      }
      if (elementos.length >= 70) break;
    }
    const root = modalRoot();
    return {
      ok: true,
      path: location.pathname,
      title: document.title,
      login: isLoginPage(),
      naPaginaAcoes: isActionsPage(),
      modal: modalAberto(),
      textoModal: root ? textOf(root).slice(0, 500) : '',
      elementos,
    };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.action) return;

    if (msg.action === 'ldps_ping') {
      sendResponse({ ok: true, script: 'e2a', version: VERSION });
      return true;
    }

    if (msg.action === 'e2a_status') {
      try { sendResponse(status()); } catch (e) { sendResponse({ ok: false, reason: 'erro_status' }); }
      return true;
    }

    if (msg.action === 'e2a_diagnostico') {
      try { sendResponse(diagnostico()); } catch (e) { sendResponse({ ok: false, reason: 'erro_diagnostico' }); }
      return true;
    }

    if (msg.action === 'e2a_ler_tarefa') {
      const info = taskInfo();
      sendResponse(info ? { ok: true, task: info } : { ok: false });
      return true;
    }

    if (msg.action === 'e2a_buscar_conta') {
      buscarConta(msg.username)
        .then((r) => sendResponse(r))
        .catch(() => sendResponse({ ok: false, reason: 'erro_busca' }));
      return true;
    }

    if (msg.action === 'e2a_selecionar_conta') {
      selecionarConta(msg.username)
        .then((r) => sendResponse(r))
        .catch(() => sendResponse({ ok: false, reason: 'erro_selecao' }));
      return true;
    }

    if (msg.action === 'e2a_select_tipo' || msg.action === 'e2a_select_like' ||
        msg.action === 'e2a_select_follow' || msg.action === 'e2a_select_all') {
      const tipo = msg.action === 'e2a_select_like' ? 'like'
        : msg.action === 'e2a_select_follow' ? 'follow'
          : msg.action === 'e2a_select_all' ? 'all'
            : (msg.tipo || 'all');
      selecionarTipo(tipo)
        .then((r) => sendResponse(r))
        .catch(() => sendResponse({ ok: false, reason: 'erro_switch' }));
      return true;
    }

    if (msg.action === 'e2a_clicar_ver_acao') {
      const links = taskLinks();
      if (links.length === 0) {
        sendResponse({ ok: false, reason: 'link_ver_acao_ausente' });
        return true;
      }
      const idx = msg.opcao === 2 && links[1] ? 1 : 0;
      const el = links[idx];
      const href = hrefOf(el);
      const ok = clickElement(el);
      sendResponse({ ok, opcao: idx + 1, href });
      return true;
    }

    if (msg.action === 'e2a_confirm') {
      confirmarAcao().then((r) => sendResponse(r)).catch(() => sendResponse({ ok: false, reason: 'erro_confirmar' }));
      return true;
    }

    if (msg.action === 'e2a_skip') {
      ignorarAcao().then((r) => sendResponse(r)).catch(() => sendResponse({ ok: false, reason: 'erro_ignorar' }));
      return true;
    }

    if (msg.action === 'e2a_reload') {
      recarregarAcao().then((r) => sendResponse(r)).catch(() => sendResponse({ ok: false, reason: 'erro_recarregar' }));
      return true;
    }

    if (msg.action === 'e2a_nav_ganhar') {
      if (/\/dashboard\/earn(\/|$)/i.test(location.pathname)) {
        sendResponse({ ok: true, jaEstava: true });
        return true;
      }
      const el = firstVisible('a[href="/dashboard/earn"], a[href*="/dashboard/earn"]') ||
        findByText(['ganhar $', 'ganhar', 'earn'], {
          selector: 'a, button, [role="button"], .btn, .nav-link, li',
        });
      sendResponse({ ok: true, clicado: !!el });
      if (el) setTimeout(() => clickElement(el), 50);
      else setTimeout(() => { window.location.href = 'https://e2a.app/dashboard/earn'; }, 50);
      return true;
    }

    if (msg.action === 'e2a_nav_tiktok') {
      if (isActionsPage()) {
        sendResponse({ ok: true, jaEstava: true });
        return true;
      }
      const el = firstVisible('a[href*="/dashboard/earn/tiktok"], a[href*="/earn/tiktok"]') ||
        findByText(['realizar ações tiktok', 'realizar acoes tiktok', 'ações tiktok', 'acoes tiktok', 'tiktok'], {
          selector: 'a, button, [role="button"], .btn, .card, li',
        });
      sendResponse({ ok: true, clicado: !!el });
      if (el) setTimeout(() => clickElement(el), 50);
      else setTimeout(() => { window.location.href = 'https://e2a.app/dashboard/earn/tiktok'; }, 50);
      return true;
    }

    if (msg.action === 'e2a_go_dashboard') {
      if (/\/dashboard(\/|$)/i.test(location.pathname) && !/\/earn(\/|$)/i.test(location.pathname)) {
        sendResponse({ ok: true, jaEstava: true });
        return true;
      }
      sendResponse({ ok: true });
      setTimeout(() => { window.location.href = 'https://e2a.app/dashboard'; }, 50);
      return true;
    }

    if (msg.action === 'e2a_ir_acoes') {
      // Deep link direto: mais confiável do que depender do menu do site.
      if (isActionsPage()) {
        sendResponse({ ok: true, jaEstava: true, ...status() });
        return true;
      }
      sendResponse({ ok: true });
      setTimeout(() => { window.location.href = 'https://e2a.app/dashboard/earn/tiktok'; }, 50);
      return true;
    }

    return;
  });

  log(`Conteúdo do e2a carregado (v${VERSION}).`, 'info');
})();
