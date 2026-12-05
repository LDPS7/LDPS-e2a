'use strict';

// Evita registrar os mesmos listeners duas vezes quando o painel injeta
// o script numa aba que já tinha o content script (comum após recarregar
// a extensão com abas abertas).
(() => {
if (window.__LDPS_TIKTOK_CONTENT__) return;
window.__LDPS_TIKTOK_CONTENT__ = true;

// ================================================================ helpers
function sendResult(payload) {
  try { chrome.runtime.sendMessage({ action: 'automationResult', ...payload }); } catch (e) {}
}

function sendLog(msg) {
  try { chrome.runtime.sendMessage({ action: 'automationLog', msg: `[TikTok] ${msg}` }); } catch (e) {}
}

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitVisible(selector, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const el = document.querySelector(selector);
    if (el && el.getBoundingClientRect().width > 0) return el;
    await wait(400);
  }
  return null;
}

function clickableFrom(el) {
  if (!el) return null;
  if (el.tagName === 'BUTTON') return el;
  return el.closest('button') || el.closest('[role="button"]') || el;
}

// ================================================================ CAPTCHA
// Seletores do desafio de segurança do TikTok
const CAPTCHA_SELECTORS = [
  '#captcha-verify-container-main-page',
  '#captcha-verify-container',
  '[id^="captcha-verify-container"]',
  '.captcha_verify_container',
  '.captcha-verify-container',
  '#captcha_container',
  '[class*="captcha_verify"]',
];

// Modal de login = não está logado nesta aba. Não adianta clicar.
const LOGIN_SELECTORS = [
  '#login-modal',
  '[data-e2e="login-modal"]',
  '.login-modal',
  '[class*="LoginModal"]',
  '#loginContainer',
];

function loginModalPresente() {
  for (const sel of LOGIN_SELECTORS) {
    const el = document.querySelector(sel);
    if (el && el.getBoundingClientRect().width > 0) return true;
  }
  return false;
}

function captchaPresente() {
  for (const sel of CAPTCHA_SELECTORS) {
    const el = document.querySelector(sel);
    if (el && el.getBoundingClientRect().width > 0) return true;
  }
  if (document.body && document.body.classList.contains('captcha-verify')) return true;
  return false;
}

// Pausa todos os <video>: com o vídeo parado o botão não se mexe
function pausarVideos() {
  let n = 0;
  try {
    document.querySelectorAll('video').forEach((v) => {
      try { if (!v.paused) { v.pause(); n++; } } catch (e) {}
    });
  } catch (e) {}
  return n;
}

// ================================================================ CURTIR
function findLikeButton() {
  const selectors = [
    '[data-e2e="like-icon"]',
    '[data-e2e="browse-like-icon"]',
    '[data-e2e="feed-like-icon"]',
    '[data-e2e="like-button"]',
    'button[data-e2e*="like"]',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && el.getBoundingClientRect().width > 0) return clickableFrom(el);
  }
  return null;
}

function isLiked() {
  const btn = findLikeButton();
  if (!btn) return false;

  // aria-pressed / classe "liked" em qualquer ancestral próximo
  let p = btn;
  for (let i = 0; i < 5 && p; i++) {
    if (p.getAttribute && p.getAttribute('aria-pressed') === 'true') return true;
    const cls = String(p.className || '');
    if (/(^|[\s_-])liked([\s_-]|$)/i.test(cls)) return true;
    p = p.parentElement;
  }

  const svg = btn.querySelector('svg') || (btn.tagName && btn.tagName.toLowerCase() === 'svg' ? btn : null);
  if (svg) {
    const nos = [svg, ...svg.querySelectorAll('path, use, g, circle')];
    for (const n of nos) {
      const fill = String((n.getAttribute && n.getAttribute('fill')) || '').trim();
      const style = String((n.getAttribute && n.getAttribute('style')) || '');
      if (/^#fe2c55$/i.test(fill) || /rgb\(\s*254,\s*44,\s*85\s*\)/i.test(fill)) return true;
      if (/#fe2c55/i.test(style) || /rgb\(\s*254,\s*44,\s*85\s*\)/i.test(style)) return true;
    }
    try {
      const cs = window.getComputedStyle(svg);
      if (/rgb\(\s*254,\s*44,\s*85\s*\)/i.test(cs.fill) || /rgb\(\s*254,\s*44,\s*85\s*\)/i.test(cs.color)) return true;
    } catch (e) {}
  }
  return false;
}

async function startLikeAutomation() {
  if (captchaPresente()) {
    sendLog('CAPTCHA detectado — ação cancelada.');
    sendResult({ success: false, reason: 'captcha', captcha: true });
    return;
  }

  if (loginModalPresente()) {
    sendLog('TikTok pediu login. Entre na conta na aba do TikTok.');
    sendResult({ success: false, reason: 'not_logged_in' });
    return;
  }

  sendLog('Procurando o botão de curtir...');
  await waitVisible('[data-e2e="like-icon"], [data-e2e="browse-like-icon"]', 15000);

  const pausados = pausarVideos();
  if (pausados > 0) sendLog(`Vídeo pausado (${pausados}) antes do clique.`);
  await wait(250);

  const btn = findLikeButton();
  if (!btn) {
    sendLog('Botão de curtir não encontrado.');
    sendResult({ success: false, reason: 'btn_not_found' });
    return;
  }

  if (isLiked()) {
    sendLog('Vídeo já estava curtido.');
    sendResult({ success: true, alreadyDone: true });
    return;
  }

  sendLog('Clicando em curtir...');
  btn.click();
  await wait(2500);

  if (captchaPresente()) {
    sendLog('CAPTCHA apareceu após o clique — não confirmado.');
    sendResult({ success: false, reason: 'captcha', captcha: true });
    return;
  }

  if (isLiked()) {
    sendLog('Coração vermelho confirmado.');
    // recarrega e confere de novo: curtida que volta atrás não vale
    sendResult({ success: true, clicked: true, precisaRecarregar: true });
  } else {
    sendLog('O coração não ficou vermelho.');
    sendResult({ success: false, reason: 'like_not_registered' });
  }
}

// ================================================================ SEGUIR
// O botão de seguir fica no PERFIL. Seletores conhecidos, do mais estável ao mais frágil.
const FOLLOW_SELECTORS = [
  '[data-e2e="follow-button"]',
  '[data-e2e="browse-follow"]',
  '[data-e2e="feed-follow"]',
  '[data-e2e="browse-follow-button"]',
  'button[data-e2e*="follow"]',
];

function followButtonByText() {
  // fallback: procura botão cujo texto seja exatamente Seguir/Follow
  const alvos = ['seguir', 'follow'];
  const candidatos = Array.from(document.querySelectorAll('button, [role="button"]'));
  for (const el of candidatos) {
    if (el.getBoundingClientRect().width === 0) continue;
    const t = (el.textContent || '').trim().toLowerCase();
    if (alvos.includes(t)) return el;
  }
  return null;
}

function findFollowButton() {
  for (const sel of FOLLOW_SELECTORS) {
    const el = document.querySelector(sel);
    if (el && el.getBoundingClientRect().width > 0) return clickableFrom(el);
  }
  return followButtonByText();
}

function textoBotao(btn) {
  if (!btn) return '';
  return (btn.textContent || '').trim().toLowerCase();
}

function isFollowing(btn) {
  if (!btn) return false;
  if (btn.getAttribute('aria-pressed') === 'true') return true;
  const t = textoBotao(btn);
  // "seguindo" / "following" = já segue; "seguir" / "follow" = ainda não
  if (t.includes('seguindo') || t.includes('following')) return true;
  return false;
}

async function startFollowAutomation() {
  if (captchaPresente()) {
    sendLog('CAPTCHA detectado — ação cancelada.');
    sendResult({ success: false, reason: 'captcha', captcha: true });
    return;
  }

  if (loginModalPresente()) {
    sendLog('TikTok pediu login. Entre na conta na aba do TikTok.');
    sendResult({ success: false, reason: 'not_logged_in' });
    return;
  }

  sendLog('Procurando o botão de seguir no perfil...');

  const pausados = pausarVideos();
  if (pausados > 0) sendLog(`Vídeo pausado (${pausados}) antes do clique.`);

  // espera o perfil carregar (pode ser SPA: tenta por até 20s)
  let btn = null;
  const inicio = Date.now();
  while (Date.now() - inicio < 20000) {
    btn = findFollowButton();
    if (btn) break;
    await wait(500);
  }

  if (!btn) {
    sendLog('Botão de seguir não encontrado.');
    sendResult({ success: false, reason: 'follow_btn_not_found' });
    return;
  }

  if (isFollowing(btn)) {
    sendLog('Já estava seguindo esta conta.');
    sendResult({ success: true, alreadyDone: true });
    return;
  }

  sendLog(`Clicando em seguir (texto atual: "${textoBotao(btn)}")...`);
  btn.click();
  await wait(3000);

  if (captchaPresente()) {
    sendLog('CAPTCHA apareceu após o clique — não confirmado.');
    sendResult({ success: false, reason: 'captcha', captcha: true });
    return;
  }

  // reconsulta: o TikTok pode trocar o elemento depois do clique
  const depois = findFollowButton();
  const confirmado = depois ? isFollowing(depois) : false;

  if (confirmado) {
    sendLog('Botão virou "Seguindo" — segue confirmado.');
    sendResult({ success: true, clicked: true });
  } else {
    sendLog('O botão não virou "Seguindo".');
    sendResult({ success: false, reason: 'follow_not_registered' });
  }
}

// ================================================================ mensagens
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.action) return;

  // usado pelo background para saber se o script já está na aba
  if (msg.action === 'ldps_ping') {
    sendResponse({ ok: true, script: 'tiktok' });
    return true;
  }

  if (msg.action === 'startAutomation') {
    startLikeAutomation();
    sendResponse({ accepted: true });
    return true;
  }

  if (msg.action === 'startFollowAutomation') {
    startFollowAutomation();
    sendResponse({ accepted: true });
    return true;
  }

  if (msg.action === 'checkCaptcha') {
    sendResponse({ captcha: captchaPresente() });
    return true;
  }

  if (msg.action === 'checkReloadStatus') {
    const wasVerifying = sessionStorage.getItem('bot_verificando_like');
    if (wasVerifying === 'true') {
      sessionStorage.removeItem('bot_verificando_like');
      if (isLiked()) sendResponse({ success: true, verified: true });
      else sendResponse({ success: false, verified: false });
    } else {
      sendResponse({ success: false });
    }
    return true;
  }
});

// ================================================================ verificação pós-reload
// O painel manda "checkActionState" depois de recarregar a página,
// para provar que a ação persistiu (curtida que volta atrás não vale).
if (typeof window !== 'undefined') {
  // guarda o resultado antes do reload, para comparar depois
  try {
    chrome.storage.local.get(['ultimaAcao'], () => {});
  } catch (e) {}
}

function estadoAcao() {
  const curtiu = isLiked();
  const btn = findFollowButton();
  const seguiu = btn ? isFollowing(btn) : false;
  return { curtiu, seguiu, captcha: captchaPresente() };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.action !== 'checkActionState') return;

  (async () => {
    // Depois do reload a página pode demorar um pouco para montar o
    // botão. Espera até 8s pelo estado esperado antes de responder.
    const inicio = Date.now();
    let st = estadoAcao();
    while (Date.now() - inicio < 8000) {
      const alvoOk = msg.tipo === 'follow' ? st.seguiu : msg.tipo === 'like' ? st.curtiu : true;
      if (alvoOk || st.captcha) break;
      const botao = msg.tipo === 'follow' ? findFollowButton() : findLikeButton();
      // se o botão já existe e continua no estado errado, não adianta esperar
      if (botao && Date.now() - inicio > 3000) break;
      await wait(500);
      st = estadoAcao();
    }

    sendResponse({
      ok: true,
      ...st,
      // se pediram para conferir um tipo, diga se aquele tipo está confirmado
      confirmado: msg.tipo === 'follow' ? st.seguiu : msg.tipo === 'like' ? st.curtiu : null,
    });
  })();

  return true;
});

})();
