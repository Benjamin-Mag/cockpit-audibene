// Bridge between the extension and the widget, which lives in the page's own world: the icon click goes in, the
// unread count comes out (a number), and so does a report about the widget written in its form (text only).
(() => {
  // No "already here" mark: after the extension is reloaded, the copy left in the page is deaf and this one replaces it.
  if (window.top !== window) return;
  chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'basculer') document.dispatchEvent(new CustomEvent('widget-messages:bascule')); });
  document.addEventListener('widget-messages:nonlus', (e) => {
    const n = Number(e.detail);
    if (!Number.isInteger(n) || n < 0 || n > 999) return;
    try { chrome.runtime.sendMessage({ type: 'nonlus', n }).catch(() => {}); } catch { /* extension reloaded */ }
  });
  document.addEventListener('widget-messages:retour', (e) => {
    // Several extensions may carry this bridge: the first one still alive takes the report, the others never see it.
    try { if (!chrome.runtime.id) return; } catch { return; }
    e.stopImmediatePropagation();
    const dire = (rep) => document.dispatchEvent(new CustomEvent('widget-messages:retour-fait', { detail: JSON.stringify({ ok: !!rep && rep.ok === true, code: rep && typeof rep.code === 'string' ? rep.code : '' }) }));
    let d;
    try { d = JSON.parse(String(e.detail)); } catch { return; }
    if (!d || typeof d.texte !== 'string') return;
    try { chrome.runtime.sendMessage({ type: 'retour', genre: d.genre, texte: d.texte.slice(0, 2000), nom: String(d.nom || '').slice(0, 120), version: String(d.version || '').slice(0, 12) }).then(dire, () => dire({ ok: false, code: 'extension' })); } catch { dire({ ok: false, code: 'extension' }); }
  });
})();
