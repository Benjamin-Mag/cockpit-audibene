// Widget Messages: runs in the Salesforce page (main world) before its scripts. It only remembers WHICH sockets the
// Message Center uses to talk to audibene's messaging service (messages, and "unread" notices), so that the widget can
// later listen to them and ask for message history (widget.js). No frame is read, kept or changed here; the socket
// address is only compared to two fixed prefixes.
(() => {
  const BASE = 'wss://messaging-orchestration-service.audibene.net/ws/v0/';
  const CLE = Symbol.for('widgetMessages.sockets');
  if (!window[CLE]) {
    const s = { messages: null, notifs: null, auChangement: null };
    Object.defineProperty(window, CLE, { value: s });
    const envoyer = WebSocket.prototype.send;
    WebSocket.prototype.send = function (...args) {
      try {
        // The widget's own socket (buddy mode) is not one of the page's.
        if (this[Symbol.for('widgetMessages.aNous')]) return envoyer.apply(this, args);
        const u = typeof this.url === 'string' ? this.url : '';
        const quoi = u.startsWith(`${BASE}message-subscription`) ? 'messages' : u.startsWith(`${BASE}notifications`) ? 'notifs' : '';
        // The page opens new sockets when the connection drops: the latest one of each kind is the one kept.
        if (quoi && s[quoi] !== this) { s[quoi] = this; if (typeof s.auChangement === 'function') s.auChangement(); }
      } catch { /* never in the page's way */ }
      return envoyer.apply(this, args);
    };
  }
})();
