'use strict';

// =====================================================================
//  background.js — Ponte e Sincronização Inteligente
// =====================================================================

let panelWindowId = null;
let isCreatingPanel = false;
let painelInativo = false;
try {
  chrome.storage.local.get({ alwaysOnTop: true }, (d) => { painelInativo = !d.alwaysOnTop; });
} catch (e) {}

const PANEL_URL = chrome.runtime.getURL('panel.html');
const GITHUB_USER = 'LDPS7';
const GITHUB_REPO = 'LDPS-e2a';
const CONFIG_API = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/config.json`;
const COMMITS_API = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/commits/main`;

// --- Lógica de Janela do Painel ---
async function openOrFocusPanel() {
  if (isCreatingPanel) return null;
  if (panelWindowId !== null) {
    try {
      await chrome.windows.get(panelWindowId);
      await chrome.windows.update(panelWindowId, { focused: true });
      await trazerPainelParaFrente();
      return panelWindowId;
    } catch (e) { panelWindowId = null; }
  }
  const tabs = await chrome.tabs.query({ url: PANEL_URL });
  if (tabs.length > 0) {
    const tab = tabs[0];
    await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.update(tab.id, { active: true });
    panelWindowId = tab.windowId;
    return panelWindowId;
  }
  isCreatingPanel = true;
  try {
    const win = await chrome.windows.create({ url: PANEL_URL, type: 'popup', width: 440, height: 830, focused: true });
    panelWindowId = win.id;
    return panelWindowId;
  } finally { isCreatingPanel = false; }
}

async function painelExiste() {
  if (panelWindowId === null) return false;
  try { await chrome.windows.get(panelWindowId); return true; } catch (e) { panelWindowId = null; return false; }
}

async function trazerPainelParaFrente() {
  if (painelInativo) return;
  if (!(await painelExiste())) return;
  try { await chrome.windows.update(panelWindowId, { focused: true, drawAttention: false }); } catch (e) {}
}

async function findTab(urlPattern) { const tabs = await chrome.tabs.query({ url: urlPattern }); return tabs.length > 0 ? tabs[0] : null; }
function isE2AUrl(url) { return /^https:\/\/e2a\.app\//i.test(url || ''); }
function isTikTokUrl(url) { return /^https:\/\/([^/]+\.)?tiktok\.com\//i.test(url || ''); }

async function ensureContentScript(tabId, kind) {
  if (!tabId) return false;
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch (e) { return false; }
  const url = tab.url || tab.pendingUrl || '';
  if (!kind) {
    if (isE2AUrl(url)) kind = 'e2a';
    else if (isTikTokUrl(url)) kind = 'tiktok';
  }
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { action: 'ldps_ping' });
    if (pong && pong.ok) return true;
  } catch (e) {}
  if (kind === 'e2a' && !isE2AUrl(url)) return false;
  if (kind === 'tiktok' && !isTikTokUrl(url)) return false;
  if (!kind) return false;
  const files = kind === 'e2a' ? ['content_e2a.js'] : ['content_tiktok.js'];
  try { await chrome.scripting.executeScript({ target: { tabId }, files }); return true; } catch (e) { return false; }
}

async function openTab(url, active) { return chrome.tabs.create({ url, active: !!active }); }
async function focusTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.update(tabId, { active: true });
    return true;
  } catch (e) { return false; }
}
async function navigateTab(tabId, url) { try { await chrome.tabs.update(tabId, { url }); return true; } catch (e) { return false; } }
async function reloadTab(tabId) { try { await chrome.tabs.reload(tabId); return true; } catch (e) { return false; } }
async function closeTab(tabId) { try { await chrome.tabs.remove(tabId); return true; } catch (e) { return false; } }

chrome.windows.onRemoved.addListener((winId) => { if (winId === panelWindowId) panelWindowId = null; });
chrome.tabs.onActivated.addListener(() => { if (!painelInativo) trazerPainelParaFrente(); });

// --- Sincronização e Versão ---
async function getToken() { const { ghToken } = await chrome.storage.local.get('ghToken'); return ghToken || null; }

async function loadConfig() {
  const token = await getToken();
  if (!token) return null;
  try {
    const res = await fetch(CONFIG_API, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
    if (!res.ok) return null;
    const data = await res.json();
    const content = JSON.parse(atob(data.content));
    await chrome.storage.local.set({ localConfig: content, configSha: data.sha });
    return { content, sha: data.sha };
  } catch (e) { return null; }
}

async function saveConfig(newConfig) {
  const token = await getToken();
  if (!token) throw new Error('Token não configurado');
  let sha = null;
  const local = await chrome.storage.local.get('configSha');
  sha = local.configSha;
  if (!sha) {
    const r = await fetch(CONFIG_API, { headers: { Authorization: `Bearer ${token}` } });
    if (r.ok) { const d = await r.json(); sha = d.sha; }
  }
  const body = { message: 'Atualiza config', content: btoa(JSON.stringify(newConfig, null, 2)) };
  if (sha) body.sha = sha;
  const res = await fetch(CONFIG_API, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error('Falha ao salvar config');
  const data = await res.json();
  await chrome.storage.local.set({ localConfig: newConfig, configSha: data.content.sha });
  return data;
}

async function checkForUpdate() {
  try {
    const res = await fetch(COMMITS_API, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    // Pega a data do último commit no GitHub
    const remoteDate = new Date(data.commit.committer.date).getTime();
    
    // Pega a data de quando esta extensão foi instalada no PC
    let localInstallDate = await chrome.storage.local.get('installDate');
    
    if (!localInstallDate.installDate) {
      // Se for a primeira vez abrindo, salva a data de hoje e não avisa
      await chrome.storage.local.set({ installDate: Date.now() });
      return;
    }

    // Se o commit do GitHub for mais novo que a instalação local, mostra o aviso
    if (remoteDate > localInstallDate.installDate + 10000) { // 10 seg de margem
      await chrome.storage.local.set({ updateAvailable: { 
        version: "Atualização disponível", 
        notes: "O código foi atualizado no GitHub. Baixe a nova versão.",
        download_url: "https://github.com/LDPS7/LDPS-e2a/archive/refs/heads/main.zip"
      }});
    } else {
      await chrome.storage.local.remove('updateAvailable');
    }
  } catch (e) {
    console.warn('Falha ao verificar atualização', e);
  }
}

// Carrega config e checa update ao iniciar
loadConfig();
checkForUpdate();
setInterval(checkForUpdate, 6 * 60 * 60 * 1000); // Verifica a cada 6h

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  
  // Lógica do Painel (Nova)
  if (msg.type) {
    (async () => {
      if (msg.type === 'checkUpdate') { await checkForUpdate(); const { updateAvailable } = await chrome.storage.local.get('updateAvailable'); sendResponse({ updateAvailable: updateAvailable || null }); }
      if (msg.type === 'loadConfig') { const result = await loadConfig(); sendResponse(result); }
      if (msg.type === 'saveConfig') { try { const result = await saveConfig(msg.config); sendResponse({ ok: true, result }); } catch (e) { sendResponse({ ok: false, error: e.message }); } }
      if (msg.type === 'saveToken') { await chrome.storage.local.set({ ghToken: msg.token }); sendResponse({ ok: true }); loadConfig(); }
      if (msg.type === 'getToken') { const token = await getToken(); sendResponse({ token }); }
    })();
    return true;
  }

  // Lógica Antiga (Mantida)
  if (msg.action) {
    if (msg.action === 'openPanel') { openOrFocusPanel().then((winId) => sendResponse({ success: !!winId, windowId: winId })).catch(() => sendResponse({ success: false })); return true; }
    if (msg.action === 'getPanelWindowId') { sendResponse({ windowId: panelWindowId }); return true; }
    if (msg.action === 'setAlwaysOnTop') {
      painelInativo = !msg.value; try { chrome.storage.local.set({ alwaysOnTop: !!msg.value }); } catch (e) {}
      if (msg.value) { trazerPainelParaFrente().then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false })); } else { sendResponse({ ok: true }); } return true;
    }
    if (msg.action === 'findE2ATab') { findTab('https://e2a.app/*').then((tab) => sendResponse({ tab })); return true; }
    if (msg.action === 'findTikTokTab') { findTab('https://*.tiktok.com/*').then((tab) => sendResponse({ tab })); return true; }
    if (msg.action === 'ensureContentScript') { ensureContentScript(msg.tabId, msg.kind).then((ok) => sendResponse({ ok })).catch(() => sendResponse({ ok: false })); return true; }
    if (msg.action === 'openTab') { openTab(msg.url, msg.active).then((tab) => sendResponse({ tab })).catch(() => sendResponse({ tab: null })); return true; }
    if (msg.action === 'focusTab') { focusTab(msg.tabId).then((ok) => sendResponse({ ok })); return true; }
    if (msg.action === 'navigateTab') { navigateTab(msg.tabId, msg.url).then((ok) => sendResponse({ ok })); return true; }
    if (msg.action === 'reloadTab') { reloadTab(msg.tabId).then((ok) => sendResponse({ ok })); return true; }
    if (msg.action === 'closeTab') { closeTab(msg.tabId).then((ok) => sendResponse({ ok })); return true; }
    return;
  }
});
