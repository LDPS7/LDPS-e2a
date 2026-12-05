'use strict';

// =====================================================================
//  background.js — ponte entre o painel e as abas.
//  Não usa API nenhuma: só tabs, scripting e mensagens.
// =====================================================================

let panelWindowId = null;
let isCreatingPanel = false;

// "Painel sobrepor o navegador": quando ligado, o painel volta para a
// frente ao trocar de aba. Fica salvo para sobreviver a recarregar a extensão.
let painelInativo = false;
try {
  chrome.storage.local.get({ alwaysOnTop: true }, (d) => {
    painelInativo = !d.alwaysOnTop;
  });
} catch (e) {}

const PANEL_URL = chrome.runtime.getURL('panel.html');

async function openOrFocusPanel() {
  if (isCreatingPanel) return null;

  if (panelWindowId !== null) {
    try {
      await chrome.windows.get(panelWindowId);
      await chrome.windows.update(panelWindowId, { focused: true });
      await trazerPainelParaFrente();
      return panelWindowId;
    } catch (e) {
      panelWindowId = null;
    }
  }

  const tabs = await chrome.tabs.query({ url: PANEL_URL });
  if (tabs.length > 0) {
    const tab = tabs[0];
    await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.update(tab.id, { active: true });
    panelWindowId = tab.windowId;
    await trazerPainelParaFrente();
    return panelWindowId;
  }

  isCreatingPanel = true;
  try {
    const win = await chrome.windows.create({
      url: PANEL_URL,
      type: 'popup',
      width: 440,
      height: 830,
      focused: true,
    });
    panelWindowId = win.id;
    await trazerPainelParaFrente();
    return panelWindowId;
  } finally {
    isCreatingPanel = false;
  }
}

// ============================================================
//  PAINEL SOBREPOR O NAVEGADOR
//  Uma janela popup comum pode ficar atrás do navegador. Quando a
//  opção está ligada, reafirmamos o painel na frente ao trocar de
//  aba (e ao abrir o painel). Não usamos timer para não roubar o
//  foco enquanto você digita ou resolve captcha.
// ============================================================
async function painelExiste() {
  if (panelWindowId === null) return false;
  try {
    await chrome.windows.get(panelWindowId);
    return true;
  } catch (e) {
    panelWindowId = null;
    return false;
  }
}

async function trazerPainelParaFrente() {
  if (painelInativo) return;
  if (!(await painelExiste())) return;
  try {
    await chrome.windows.update(panelWindowId, { focused: true, drawAttention: false });
  } catch (e) { /* janela fechou no meio */ }
}

async function findTab(urlPattern) {
  const tabs = await chrome.tabs.query({ url: urlPattern });
  return tabs.length > 0 ? tabs[0] : null;
}

function isE2AUrl(url) {
  return /^https:\/\/e2a\.app\//i.test(url || '');
}

function isTikTokUrl(url) {
  return /^https:\/\/([^/]+\.)?tiktok\.com\//i.test(url || '');
}

/**
 * Garante que o content script está rodando na aba.
 * Primeiro tenta conversar; se não houver ninguém, injeta.
 * O próprio content script tem uma trava para não duplicar listeners.
 */
async function ensureContentScript(tabId, kind) {
  if (!tabId) return false;

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch (e) {
    return false;
  }

  const url = tab.url || tab.pendingUrl || '';

  // Se o tipo não foi informado, descobre pela própria URL da aba.
  if (!kind) {
    if (isE2AUrl(url)) kind = 'e2a';
    else if (isTikTokUrl(url)) kind = 'tiktok';
  }

  try {
    const pong = await chrome.tabs.sendMessage(tabId, { action: 'ldps_ping' });
    if (pong && pong.ok) return true;
  } catch (e) {
    // sem content script ainda
  }

  if (kind === 'e2a' && !isE2AUrl(url)) return false;
  if (kind === 'tiktok' && !isTikTokUrl(url)) return false;
  if (!kind) return false;

  const files = kind === 'e2a' ? ['content_e2a.js'] : ['content_tiktok.js'];
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files });
    return true;
  } catch (e) {
    return false;
  }
}

async function openTab(url, active) {
  return chrome.tabs.create({ url, active: !!active });
}

async function focusTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.update(tabId, { active: true });
    return true;
  } catch (e) {
    return false;
  }
}

async function navigateTab(tabId, url) {
  try {
    await chrome.tabs.update(tabId, { url });
    return true;
  } catch (e) {
    return false;
  }
}

async function reloadTab(tabId) {
  try {
    await chrome.tabs.reload(tabId);
    return true;
  } catch (e) {
    return false;
  }
}

async function closeTab(tabId) {
  try {
    await chrome.tabs.remove(tabId);
    return true;
  } catch (e) {
    return false;
  }
}

chrome.windows.onRemoved.addListener((winId) => {
  if (winId === panelWindowId) panelWindowId = null;
});

// trocou de aba -> com "sobrepor" ligado, o painel volta para a frente
chrome.tabs.onActivated.addListener(() => {
  if (painelInativo) return;
  trazerPainelParaFrente();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.action) return;

  if (msg.action === 'openPanel') {
    openOrFocusPanel()
      .then((winId) => sendResponse({ success: !!winId, windowId: winId }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (msg.action === 'getPanelWindowId') {
    sendResponse({ windowId: panelWindowId });
    return true;
  }

  if (msg.action === 'setAlwaysOnTop') {
    painelInativo = !msg.value;
    try { chrome.storage.local.set({ alwaysOnTop: !!msg.value }); } catch (e) {}
    if (msg.value) {
      trazerPainelParaFrente()
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
    } else {
      sendResponse({ ok: true });
    }
    return true;
  }

  if (msg.action === 'findE2ATab') {
    findTab('https://e2a.app/*').then((tab) => sendResponse({ tab }));
    return true;
  }

  if (msg.action === 'findTikTokTab') {
    findTab('https://*.tiktok.com/*').then((tab) => sendResponse({ tab }));
    return true;
  }

  if (msg.action === 'ensureContentScript') {
    ensureContentScript(msg.tabId, msg.kind)
      .then((ok) => sendResponse({ ok }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.action === 'openTab') {
    openTab(msg.url, msg.active)
      .then((tab) => sendResponse({ tab }))
      .catch(() => sendResponse({ tab: null }));
    return true;
  }

  if (msg.action === 'focusTab') {
    focusTab(msg.tabId).then((ok) => sendResponse({ ok }));
    return true;
  }

  if (msg.action === 'navigateTab') {
    navigateTab(msg.tabId, msg.url).then((ok) => sendResponse({ ok }));
    return true;
  }

  if (msg.action === 'reloadTab') {
    reloadTab(msg.tabId).then((ok) => sendResponse({ ok }));
    return true;
  }

  if (msg.action === 'closeTab') {
    closeTab(msg.tabId).then((ok) => sendResponse({ ok }));
    return true;
  }

  // Logs e resultados dos content scripts NÃO são repassados aqui:
  // o painel escuta chrome.runtime.onMessage diretamente. Repassar
  // causava mensagens duplicadas e resultados antigos no ciclo.

  return;
});
