'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('openPanelBtn');
  if (!btn) return;
  btn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'openPanel' }, (resp) => {
      if (resp && resp.success) window.close();
    });
  });
});