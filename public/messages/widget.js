// Widget Messages: a small round mark on Salesforce (unread count) and its floating panel, opened and closed by a
// click on the mark, on the extension icon, or by Alt+Shift+M, with the
// advisor's customers and their last SMS, then a conversation on click. Runs in the page (main world): it reads the
// customer list the Message Center already holds in the page and asks the socket the Message Center already opened
// for message history, as the page itself does. Writing: one SMS to the open customer, only on an explicit click on
// "Envoyer" (or Ctrl+Enter), through that same socket, signed as the Message Center signs its own. Opening an unread
// conversation marks it as read, as the Message Center does. Nothing is stored (only the panel position; drafts live in memory). No network call of its own.
(() => {
  if (window.top !== window) return;
  // A newer copy takes the place of the one already in the page (extension reloaded without reloading Salesforce).
  // Shown in the panel, to tell which copy runs in the page; kept equal to the manifest (checked by the trial).
  const VERSION = '0.12.2';
  const INSTANCE = Symbol.for('widgetMessages.instance');
  const EN_PAGE = Symbol.for('widgetMessages.version');
  const BASCULE = 'widget-messages:bascule';
  // Several extensions may carry this widget (Widget Messages alone, or inside a Cockpit): one copy runs, the most
  // recent one. An equal version still replaces (extension reloaded without reloading Salesforce).
  const chiffres = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10) || 0);
  const plusRecente = (a, b) => { const x = chiffres(a), y = chiffres(b); for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  try { if (typeof window[EN_PAGE] === 'string' && document.getElementById('widget-messages') && plusRecente(window[EN_PAGE], VERSION)) return; } catch { /* unreadable mark: this copy starts */ }
  try { if (typeof window[INSTANCE] === 'function') window[INSTANCE](); } catch { /* the old copy is gone anyway */ }
  for (const vieux of document.querySelectorAll('#widget-messages')) vieux.remove();
  try { window[EN_PAGE] = VERSION; } catch { /* mark not kept */ }

  /* ───────────── Reading the Message Center ───────────── */
  const BASE = 'wss://messaging-orchestration-service.audibene.net/ws/v0/';
  const CLE = Symbol.for('widgetMessages.sockets');
  const GID = /^[A-Za-z0-9][A-Za-z0-9.-]{7,79}$/;
  const OPP = /^006[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const t = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const objet = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

  // Same socket memory as capture.js (set up here too when this script arrived after the page's first messages).
  if (!window[CLE]) {
    const s = { messages: null, notifs: null, auChangement: null };
    Object.defineProperty(window, CLE, { value: s });
    const envoyer = WebSocket.prototype.send;
    WebSocket.prototype.send = function (...args) {
      try {
        const u = typeof this.url === 'string' ? this.url : '';
        const quoi = u.startsWith(`${BASE}message-subscription`) ? 'messages' : u.startsWith(`${BASE}notifications`) ? 'notifs' : '';
        // The page opens new sockets when the connection drops: the latest one of each kind is the one kept.
        if (quoi && s[quoi] !== this) { s[quoi] = this; if (typeof s.auChangement === 'function') s.auChangement(); }
      } catch { /* never in the page's way */ }
      return envoyer.apply(this, args);
    };
  }
  const canal = () => { const s = window[CLE] && window[CLE].messages; return s && s.readyState === 1 && typeof s.url === 'string' && s.url.startsWith(`${BASE}message-subscription`) ? s : null; };

  const tous = (sel, depart = document) => {
    const out = [];
    const file = [depart];
    for (let i = 0; i < file.length && i < 6000; i++) {
      out.push(...file[i].querySelectorAll(sel));
      for (const e of file[i].querySelectorAll('*')) if (e.shadowRoot) file.push(e.shadowRoot);
    }
    return out;
  };
  // The customer list of the Message Center, found once then reused (the page keeps it while a record is in front).
  let vueListe = null;
  const clients = () => {
    if (!vueListe || !vueListe.isConnected) vueListe = tous('c-mc-customer-list-view')[0] || null;
    return vueListe ? tous('c-mc-customer-list-view-item', vueListe.shadowRoot || vueListe) : [];
  };

  const message = (v) => {
    const m = objet(v);
    const parties = Array.isArray(m.contentParts) ? m.contentParts : [];
    const texte = t(m.text, 4000) || parties.map((p) => t(objet(p).body, 4000)).filter(Boolean).join('\n').slice(0, 4000);
    const quand = Date.parse(t(m.timestamp, 40));
    if (Number.isNaN(quand)) return null;
    return { id: t(m.id, 80), texte, t: quand, entrant: m.direction === 'INBOUND', canal: t(m.channel, 12), statut: t(m.status, 20) };
  };

  /** Runs `fn(historique)` with a listener on the socket, removed afterwards. */
  async function avecCanal(socket, fn) {
    const attentes = new Map();
    const recevoir = (e) => {
      if (typeof e.data !== 'string' || e.data.length > 2000000 || !attentes.size) return;
      const erreur = e.data.startsWith('{"event":"error"');
      if (!erreur && !e.data.includes('historical_messages')) return;
      try {
        const d = objet(JSON.parse(e.data));
        if (erreur && d.event === 'error') {
          // A customer without any message is answered by an error that quotes its id.
          const dit = JSON.stringify(d.payload ?? '');
          for (const [gid, fin] of [...attentes]) if (dit.includes(gid)) fin({ messages: [] });
          return;
        }
        if (d.event !== 'historical_messages') return;
        const p = objet(d.payload);
        const fin = attentes.get(t(p.customerGid, 80));
        if (fin) fin(p);
      } catch { /* not for us */ }
    };
    const historique = (gid, count, page, delaiMs) => new Promise((res) => {
      const minuterie = setTimeout(() => { attentes.delete(gid); res(null); }, delaiMs);
      attentes.set(gid, (p) => { clearTimeout(minuterie); attentes.delete(gid); res(p); });
      try { socket.send(JSON.stringify({ event: 'get_history', payload: { customerGid: gid, count, page } })); } catch { clearTimeout(minuterie); attentes.delete(gid); res(null); }
    });
    socket.addEventListener('message', recevoir);
    try { return await fn(historique); } finally { socket.removeEventListener('message', recevoir); }
  }

  async function attendreCanal() {
    let s = canal();
    for (let i = 0; i < 140 && !s; i++) { await pause(250); s = canal(); }
    return s;
  }

  async function lireListe() {
    const elements = clients();
    if (!elements.length) return { ok: false, pasPret: true };
    const socket = await attendreCanal();
    if (!socket) return { ok: false, msg: 'Le Message Center de Salesforce ne répond pas : recharge Salesforce (F5).' };
    const opps = new Map();
    for (const c of tous('c-rs-customer-kanban-card')) {
      const d = objet(c.cardData);
      const gid = t(d.accountGID, 80);
      const id = t(d.Id, 18);
      if (gid && OPP.test(id) && !opps.has(gid)) opps.set(gid, id);
    }
    const conversations = [];
    const vus = new Set();
    for (const el of elements.slice(0, 400)) {
      const c = objet(el.customer);
      const gid = t(c.gid, 80);
      if (!GID.test(gid) || vus.has(gid)) continue;
      vus.add(gid);
      conversations.push({ gid, nom: t(c.name, 120).replace(/\s+/g, ' ').trim() || 'Sans nom', civilite: t(c.salutation, 20), nonLu: false, oppId: opps.get(gid) || '', dernier: null, repondu: false });
    }
    await avecCanal(socket, async (historique) => {
      let suivant = 0;
      const ouvrier = async () => {
        while (suivant < conversations.length) {
          const conv = conversations[suivant++];
          const p = await historique(conv.gid, 1, 0, 3000);
          if (!p) continue;
          conv.repondu = true;
          conv.dernier = (Array.isArray(p.messages) ? p.messages : []).slice(0, 1).map(message)[0] || null;
        }
      };
      await Promise.all(Array.from({ length: 8 }, ouvrier));
    });
    conversations.sort((a, b) => (!a.dernier || !b.dernier ? (a.dernier ? -1 : b.dernier ? 1 : a.nom.localeCompare(b.nom, 'fr')) : b.dernier.t - a.dernier.t));
    return { ok: true, conversations };
  }

  async function lireFil(gid, page) {
    const socket = await attendreCanal();
    if (!socket || !GID.test(gid)) return { ok: false, msg: 'Le Message Center de Salesforce ne répond pas : recharge Salesforce (F5).' };
    const p = await avecCanal(socket, (historique) => historique(gid, 20, page, 10000));
    if (!p) return { ok: false, msg: 'Le service de messages n’a pas répondu : réessaie.' };
    const messages = (Array.isArray(p.messages) ? p.messages : []).slice(0, 40).map(message).filter(Boolean).sort((a, b) => a.t - b.t);
    return { ok: true, messages, suite: p.hasMore === true };
  }

  /* ───────────── Customers outside the Kanban ───────────── */
  // The list of the Message Center only holds the customers of the Kanban (open opportunities). Any other customer
  // is found by name through Salesforce itself (the page's own data service, with the advisor's own rights): its
  // account carries the id the messaging service knows it by.
  const COMPTE = /^001[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
  const REQUETE = 'query chercher($q: String) { uiapi { query { Account(where: { and: [{ Name: { like: $q } }, { IsPersonAccount: { eq: true } }] }, first: 15, orderBy: { LastModifiedDate: { order: DESC } }) { edges { node { Id Name { value } Salutation { value } GID__c { value } } } } } } }';
  const aura = (nom, params) => new Promise((res) => {
    let fini = false;
    const fin = (v) => { if (!fini) { fini = true; res(v); } };
    try {
      window.$A.getCallback(() => {
        const a = window.$A.get(nom);
        if (!a) { fin(null); return; }
        a.setParams(params);
        a.setCallback(null, (rep) => fin(rep.getState() === 'SUCCESS' ? rep.getReturnValue() : null));
        window.$A.enqueueAction(a);
      })();
    } catch { fin(null); }
    setTimeout(() => fin(null), 20000);
  });
  const REQUETE_OPP = 'query opp($id: ID) { uiapi { query { Opportunity(where: { Id: { eq: $id } }, first: 1) { edges { node { Id Account { Id Name { value } Salutation { value } GID__c { value } } } } } } } }';
  /** The customer of one opportunity, straight from Salesforce (a customer outside the Kanban). Null when not found. */
  async function compteDeLOpp(id) {
    if (!OPP.test(id)) return null;
    const rep = objet(await aura('c.aura://RecordUiController.executeGraphQL', { queryInput: { operationName: 'opp', query: REQUETE_OPP, variables: { id } } }));
    const lignes = objet(objet(objet(objet(rep.data).uiapi).query).Opportunity).edges;
    const n = objet(objet(objet(Array.isArray(lignes) ? lignes[0] : null).node).Account);
    const gid = t(objet(n.GID__c).value, 80);
    if (!GID.test(gid)) return null;
    return { gid, nom: t(objet(n.Name).value, 120).replace(/\s+/g, ' ').trim() || 'Sans nom', civilite: t(objet(n.Salutation).value, 20), nonLu: false, oppId: id, dernier: null, repondu: false, hors: true };
  }
  async function chercherComptes(texte) {
    const q = texte.replace(/[%_\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (q.length < 3) return { ok: true, comptes: [] };
    const rep = objet(await aura('c.aura://RecordUiController.executeGraphQL', { queryInput: { operationName: 'chercher', query: REQUETE, variables: { q: `%${q}%` } } }));
    const lignes = objet(objet(objet(objet(rep.data).uiapi).query).Account).edges;
    if (!Array.isArray(lignes)) return { ok: false, msg: 'Salesforce n’a pas répondu à la recherche : réessaie.' };
    const comptes = [];
    for (const l of lignes.slice(0, 15)) {
      const n = objet(objet(l).node);
      const gid = t(objet(n.GID__c).value, 80);
      const id = t(n.Id, 18);
      if (!GID.test(gid) || !COMPTE.test(id)) continue;
      comptes.push({ gid, nom: t(objet(n.Name).value, 120).replace(/\s+/g, ' ').trim() || 'Sans nom', civilite: t(objet(n.Salutation).value, 20), nonLu: false, oppId: id, dernier: null, repondu: false, hors: true });
    }
    return { ok: true, comptes };
  }

  /* ───────────── Writing: one SMS, on an explicit click ───────────── */
  const UTILISATEUR = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
  const UN_GID = /\d+\.[0-9a-f]{8}-[0-9a-f]{4}-/i;
  const MAX_SMS = 1000;
  // Who writes, as the Message Center signs its messages: id and e-mail from Lightning, name from a customer this
  // user owns. Not found: nothing is sent.
  function conseiller() {
    let id = '', email = '';
    try { id = t(window.$A.get('$SObjectType.CurrentUser.Id'), 18); email = t(window.$A.get('$SObjectType.CurrentUser.Email'), 200); } catch { /* not Lightning */ }
    if (!UTILISATEUR.test(id) || !email) return null;
    for (const e of clients()) {
      const o = objet(objet(e.customer).owner);
      const nom = t(o.Name, 120);
      if (nom && t(o.Id, 18).slice(0, 15) === id.slice(0, 15)) return { id, email, nom };
    }
    return null;
  }

  /** Sends one SMS and waits for the service to say it took it. Never retried by itself. */
  function envoyerSms(gid, texte) {
    const socket = canal();
    if (!socket || !GID.test(gid)) return Promise.resolve({ ok: false, msg: 'Le Message Center de Salesforce ne répond pas : recharge Salesforce (F5).' });
    const qui = conseiller();
    if (!qui) return Promise.resolve({ ok: false, msg: 'Impossible de te reconnaître dans Salesforce : envoie ce message depuis le Message Center.' });
    const demande = `sfatt-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    return new Promise((res) => {
      const fin = (r) => { clearTimeout(minuterie); socket.removeEventListener('message', recevoir); res(r); };
      const recevoir = (e) => {
        if (typeof e.data !== 'string' || e.data.length > 200000) return;
        const erreur = e.data.startsWith('{"event":"error"');
        if (!erreur && !e.data.includes('message_sent')) return;
        try {
          const d = objet(JSON.parse(e.data));
          if (d.event === 'message_sent' && t(objet(d.payload).customerGid, 80) === gid) fin({ ok: true });
          // An error about this customer or this request, or one that names no customer at all (the errors of the
          // list reading quote another customer's id and are not ours).
          else if (d.event === 'error' && (e.data.includes(gid) || e.data.includes(demande) || !UN_GID.test(e.data))) fin({ ok: false, msg: 'Le service a refusé ce message (consentement, numéro…) : il n’est pas parti.' });
        } catch { /* not for us */ }
      };
      const minuterie = setTimeout(() => fin({ ok: false, msg: 'Pas de confirmation du service : regarde le fil avant de renvoyer.' }), 12000);
      socket.addEventListener('message', recevoir);
      try {
        socket.send(JSON.stringify({ event: 'write_message', payload: { customerGid: gid, channel: 'SMS', metadata: {}, clientRequestId: demande, content: { body: texte, type: 'text/plain' },
          consultantName: qui.nom, consultantEmail: qui.email, consultantSalesforceId: qui.id } }));
      } catch { fin({ ok: false, msg: 'Envoi impossible : recharge Salesforce (F5).' }); }
    });
  }

  /* ───────────── Readable times ───────────── */
  const JOURS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
  const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  const deux = (n) => String(n).padStart(2, '0');
  const minuit = (x) => { const d = new Date(x); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const heure = (x) => { const d = new Date(x); return `${deux(d.getHours())}:${deux(d.getMinutes())}`; };
  const ecartJours = (x) => Math.round((minuit(Date.now()) - minuit(x)) / 86400000);
  const date = (x) => { const d = new Date(x); return `${d.getDate()} ${MOIS[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : ''}`; };
  const quandCourt = (x) => { const e = ecartJours(x); return e <= 0 ? heure(x) : e === 1 ? 'Hier' : e < 7 ? JOURS[new Date(x).getDay()] : date(x); };
  const jourDuFil = (x) => { const e = ecartJours(x); return e === 0 ? 'Aujourd’hui' : e === 1 ? 'Hier' : `${JOURS[new Date(x).getDay()]} ${date(x)}`; };
  const STATUTS = { DELIVERED: 'Remis', SENT: 'Envoyé', READ: 'Lu', FAILED: 'Non remis', UNDELIVERED: 'Non remis', QUEUED: 'En cours d’envoi' };
  const plat = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  // A name as it is compared: no accent, no case, and hyphens, apostrophes or double spaces as one space
  // ("Marie-Anne Essai" and "Marie Anne  ESSAI" are the same customer).
  const nomPlat = (s) => plat(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const initiales = (nom) => nom.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p.charAt(0).toUpperCase()).join('') || '?';

  /* ───────────── The floating button and its panel ───────────── */
  const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.racine { --accent: #1b4f9b; --accent-fort: #154080; --doux: #d0e8f7; --fond: #f3f8fc; --bord: #cfe0ef; --texte: #10233f; --gris: #44546c; --ease: cubic-bezier(0.4, 0, 0.2, 1);
  position: fixed; z-index: 2147483647; font-family: Poppins, 'Segoe UI', system-ui, sans-serif; color: var(--texte); }
button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 3px solid #5b8cc8; outline-offset: 2px; }
.panneau { position: fixed; display: flex; flex-direction: column; width: 392px; height: min(620px, calc(100vh - 110px)); border-radius: 18px; background: #fff; overflow: hidden;
  box-shadow: 0 2px 6px rgba(26, 43, 74, 0.1), 0 18px 48px rgba(26, 43, 74, 0.24); animation: ouvre 420ms var(--ease) both; }
.panneau:focus { outline: none; }
.pastille { position: fixed; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: var(--accent); color: #fff; cursor: pointer; touch-action: none;
  box-shadow: 0 2px 6px rgba(26, 43, 74, 0.18), 0 8px 20px rgba(26, 43, 74, 0.22); transition: background 320ms var(--ease), box-shadow 320ms var(--ease); }
.loge .pastille, .sans-pastille .pastille { display: none; }
.ancre .panneau { border-radius: 14px; box-shadow: none; border: 1px solid var(--bord); transition: none; animation: none; }
.ancre .panneau[hidden] { display: none; }
.ancre .tete { cursor: default; }
.ancre .tete .fermer, .ancre .tete.du-patient .retour-liste { display: none; }
.pastille:hover, .pastille.ouvert { background: var(--accent-fort); }
.pastille svg { width: 24px; height: 24px; pointer-events: none; }
.compte { position: absolute; top: -5px; right: -5px; display: grid; place-items: center; min-width: 21px; height: 21px; padding: 0 5px; border: 2px solid #fff; border-radius: 999px; background: #c2574b; color: #fff; font-size: 12px; font-weight: 700; pointer-events: none; }
.compte[hidden] { display: none; }
.pastille.arrive { animation: arrive 1100ms var(--ease); }
@keyframes arrive { 0%, 100% { transform: none; } 35% { transform: scale(1.16); } 70% { transform: scale(0.98); } }
@keyframes ouvre { from { opacity: 0; transform: translateY(10px) scale(0.97); } to { opacity: 1; transform: none; } }
@keyframes entre { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
.tete { display: flex; align-items: center; gap: 8px; padding: 14px 14px 10px 18px; cursor: grab; touch-action: none; user-select: none; }
.tete.glisse { cursor: grabbing; }
.tete h2 { flex: 1; margin: 0; font-size: 18px; font-weight: 600; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nomlien { display: block; max-width: 100%; padding: 0; border: 0; border-radius: 6px; background: none; color: inherit; font: inherit; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; transition: color 320ms var(--ease); }
.nomlien:hover { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
.tete small { display: block; min-height: 18px; font-size: 12.5px; font-weight: 400; color: var(--gris); }
.rond { display: grid; place-items: center; flex: none; width: 34px; height: 34px; border: 0; border-radius: 50%; background: none; color: var(--gris); font: inherit; font-size: 18px; cursor: pointer; transition: background 320ms var(--ease); }
.rond:hover { background: var(--fond); color: var(--accent-fort); }
.rond:disabled { opacity: 0.45; cursor: default; }
.outils { display: flex; flex-direction: column; gap: 8px; padding: 0 14px 10px; border-bottom: 1px solid var(--bord); }
.recherche { width: 100%; padding: 8px 12px; border: 1px solid #688dae; border-radius: 10px; font: inherit; font-size: 14px; color: var(--texte); }
.filtres { display: flex; gap: 6px; flex-wrap: wrap; }
.filtre { padding: 3px 11px; border: 1px solid #cdd6e1; border-radius: 999px; background: #f1f4f8; color: var(--gris); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; transition: background 320ms var(--ease), color 320ms var(--ease), border-color 320ms var(--ease); }
.filtre i { margin-left: 5px; font-style: normal; opacity: 0.75; }
.filtre:hover { border-color: var(--accent); color: var(--accent-fort); }
.filtre.actif { background: var(--accent); border-color: var(--accent); color: #fff; }
.corps { flex: 1; overflow-y: auto; padding: 6px; }
.corps.fil { padding: 12px 14px; background: var(--fond); display: flex; flex-direction: column; gap: 6px; }
.ligne { display: grid; grid-template-columns: 38px 1fr auto; grid-template-areas: 'p nom quand' 'p apercu marque'; align-items: center; gap: 0 10px; width: 100%; padding: 8px 10px; border: 0; border-radius: 12px;
  background: none; color: var(--texte); font: inherit; text-align: left; cursor: pointer; transition: background 320ms var(--ease); }
.ligne:hover { background: var(--fond); }
.avatar { grid-area: p; display: grid; place-items: center; width: 38px; height: 38px; border-radius: 50%; background: #dfeaf5; color: var(--accent-fort); font-size: 13.5px; font-weight: 600; }
.nom { grid-area: nom; font-size: 14.5px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.quand { grid-area: quand; font-size: 12.5px; color: var(--gris); }
.apercu { grid-area: apercu; min-height: 20px; font-size: 13.5px; color: var(--gris); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ligne.nonlu .nom { font-weight: 700; }
.ligne.nonlu .apercu { color: var(--texte); font-weight: 500; }
.point { grid-area: marque; justify-self: end; width: 10px; height: 10px; border-radius: 50%; background: var(--accent); }
.nb { grid-area: marque; justify-self: end; display: grid; place-items: center; min-width: 20px; height: 20px; padding: 0 6px; border-radius: 999px; background: var(--accent); color: #fff; font-size: 12px; font-weight: 700; }
.ailleurs { display: block; width: calc(100% - 12px); margin: 10px 6px 6px; padding: 9px 14px; border: 1px dashed #9db7d3; border-radius: 12px; background: var(--fond); color: var(--accent-fort); font: inherit; font-size: 13.5px; font-weight: 600; cursor: pointer; transition: background 320ms var(--ease); }
.ailleurs:hover { background: var(--doux); }
.info { margin: auto; padding: 28px 22px; text-align: center; font-size: 14.5px; line-height: 1.5; color: var(--gris); }
.info button, .plus { margin-top: 12px; padding: 7px 16px; border: 0; border-radius: 10px; background: var(--doux); color: var(--accent-fort); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
.plus { align-self: center; margin: 0 0 4px; }
.barre { height: 12px; margin: 14px 12px; border-radius: 6px; background: linear-gradient(90deg, #e8f0f8, #f5f9fc, #e8f0f8); background-size: 200% 100%; animation: glisse 2.4s linear infinite; }
.barre.courte { width: 55%; }
@keyframes glisse { to { background-position: -200% 0; } }
.jour { margin: 10px 0 4px; text-align: center; font-size: 11.5px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--gris); }
.bulle { max-width: 82%; padding: 8px 12px 5px; border-radius: 15px; font-size: 14px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; animation: entre 420ms var(--ease) both; }
.bulle.recu { align-self: flex-start; background: #fff; border: 1px solid var(--bord); border-bottom-left-radius: 5px; }
.bulle.envoye { align-self: flex-end; background: var(--accent); color: #fff; border-bottom-right-radius: 5px; }
.bulle span { display: block; margin-top: 2px; font-size: 11.5px; opacity: 0.8; text-align: right; }
.pied { padding: 8px 14px; border-top: 1px solid var(--bord); font-size: 12px; color: var(--gris); }
.pied button { padding: 6px 14px; border: 0; border-radius: 10px; background: var(--doux); color: var(--accent-fort); font: inherit; font-size: 13.5px; font-weight: 600; cursor: pointer; }
.corps.formulaire { display: flex; flex-direction: column; gap: 12px; padding: 14px; }
.saisie.retour { flex: 1; max-height: none; min-height: 160px; }
.pied.sous { padding: 10px 14px; }
.pied .signaler { margin-top: 6px; padding: 4px 12px; font-size: 12.5px; }
.version { float: right; margin-left: 10px; opacity: 0.7; }
.pied.ecrire { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px 8px; }
.saisir { display: flex; align-items: flex-end; gap: 8px; }
.saisie { flex: 1; min-height: 46px; max-height: 120px; padding: 8px 10px; border: 1px solid #688dae; border-radius: 10px; resize: none; font: inherit; font-size: 14px; line-height: 1.4; color: var(--texte); }
.saisie:disabled { background: var(--fond); }
.pied .envoyer { padding: 9px 16px; background: var(--accent); color: #fff; transition: background 320ms var(--ease), opacity 320ms var(--ease); }
.pied .envoyer:hover { background: var(--accent-fort); }
.pied .envoyer:disabled { opacity: 0.45; cursor: default; }
.sous { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 30px; }
.alerte { color: #a23b30; font-weight: 600; }
@media (prefers-reduced-motion: reduce) { .panneau, .bulle, .barre, .pastille.arrive { animation: none; } }
`;
  const el = (nom, classe, texte, attrs) => {
    const e = document.createElement(nom);
    if (classe) e.className = classe;
    if (texte != null) e.textContent = texte;
    if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  const hote = el('div');
  hote.id = 'widget-messages';
  const ombre = hote.attachShadow({ mode: 'open' });
  try { const f = new CSSStyleSheet(); f.replaceSync(CSS); ombre.adoptedStyleSheets = [f]; } catch { ombre.append(el('style', '', CSS)); }
  const racine = el('div', 'racine');
  ombre.append(racine);

  // Position of the panel (its top-left corner), kept between visits: the only thing stored. None yet: bottom right,
  // above the utility bar.
  const CLE_POS = 'widgetMessagesPosition';
  let pos = null;
  try { const p = JSON.parse(localStorage.getItem(CLE_POS) || 'null'); if (p && Number.isFinite(p.gauche) && Number.isFinite(p.haut)) pos = { gauche: p.gauche, haut: p.haut }; } catch { /* default position */ }
  let panneau = null;
  let loge = false;
  // Anchored: a host gave the panel a place of its own on the page (the right column of a customer record in Cockpit
  // Plein Écran) and the customer whose conversation is shown there. { nom, id, gid, rect: { x, y, l, h } | null }.
  let ancre = null;
  let posLoge = null;
  const placer = () => {
    if (!panneau) return;
    if (ancre) {
      const r = ancre.rect;
      panneau.hidden = !r;
      if (r) Object.assign(panneau.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.l}px`, height: `${r.h}px` });
      return;
    }
    panneau.hidden = false;
    panneau.style.width = ''; panneau.style.height = '';
    const l = panneau.offsetWidth, h = panneau.offsetHeight;
    // Inside Cockpit Plein Écran, whose top bar holds the button: below that bar, on the right (see loger()).
    const p = loge ? posLoge : pos;
    const gauche = p ? p.gauche : window.innerWidth - l - (loge ? 20 : 24);
    const haut = p ? p.haut : loge ? 62 : window.innerHeight - h - 118;
    // Always inside the window.
    panneau.style.left = `${Math.max(8, Math.min(gauche, window.innerWidth - l - 8))}px`;
    panneau.style.top = `${Math.max(8, Math.min(haut, window.innerHeight - h - 8))}px`;
  };
  window.addEventListener('resize', placer);

  // The small round mark that stays on the page: unread count, one click opens or closes the panel, and it can be
  // dragged anywhere (its place is kept too).
  const SVG = 'http://www.w3.org/2000/svg';
  const bouton = el('button', 'pastille', null, { type: 'button', title: 'Messages (Alt+Maj+M)', 'aria-label': 'Messages' });
  const dessin = document.createElementNS(SVG, 'svg');
  dessin.setAttribute('viewBox', '0 0 24 24');
  dessin.setAttribute('aria-hidden', 'true');
  const bulle = document.createElementNS(SVG, 'path');
  bulle.setAttribute('d', 'M6 6.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-6.2L8.5 18.6v-3.1H6a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z');
  bulle.setAttribute('fill', 'currentColor');
  dessin.append(bulle);
  const compteur = el('span', 'compte');
  compteur.hidden = true;
  bouton.append(dessin, compteur);
  racine.append(bouton);
  const CLE_PASTILLE = 'widgetMessagesPastille';
  let posP = null;
  try { const p = JSON.parse(localStorage.getItem(CLE_PASTILLE) || 'null'); if (p && Number.isFinite(p.gauche) && Number.isFinite(p.haut)) posP = { gauche: p.gauche, haut: p.haut }; } catch { /* default position */ }
  const placerPastille = () => {
    const gauche = posP ? posP.gauche : window.innerWidth - 44 - 24;
    const haut = posP ? posP.haut : window.innerHeight - 44 - 60;
    bouton.style.left = `${Math.max(4, Math.min(gauche, window.innerWidth - 48))}px`;
    bouton.style.top = `${Math.max(4, Math.min(haut, window.innerHeight - 48))}px`;
  };
  placerPastille();
  window.addEventListener('resize', placerPastille);
  let tire = null;
  let vientDeTirer = false;
  bouton.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    tire = { x: e.clientX, y: e.clientY, gauche: bouton.offsetLeft, haut: bouton.offsetTop, bouge: false };
    vientDeTirer = false;
    try { bouton.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
  });
  bouton.addEventListener('pointermove', (e) => {
    if (!tire) return;
    const dx = e.clientX - tire.x, dy = e.clientY - tire.y;
    if (!tire.bouge && Math.hypot(dx, dy) < 5) return;
    tire.bouge = true;
    posP = { gauche: tire.gauche + dx, haut: tire.haut + dy };
    placerPastille();
  });
  const poserPastille = () => {
    const g = tire; tire = null;
    if (!g || !g.bouge) return;
    vientDeTirer = true;
    posP = { gauche: bouton.offsetLeft, haut: bouton.offsetTop };
    try { localStorage.setItem(CLE_PASTILLE, JSON.stringify(posP)); } catch { /* not kept */ }
  };
  bouton.addEventListener('pointerup', poserPastille);
  bouton.addEventListener('pointercancel', poserPastille);
  // A drag is not a click.
  bouton.addEventListener('click', () => { if (vientDeTirer) { vientDeTirer = false; return; } basculer(); });

  const etat = { ouvert: false, lecture: false, liste: null, erreur: '', pasPret: false, luA: 0, filtre: 'tous', recherche: '', conv: null, fils: new Map(), filErreur: '', filLecture: false, brouillons: new Map(), envoi: null, envoiErreur: '',
    retour: { ouvert: false, genre: 'bug', texte: '', envoi: false, fait: false, erreur: '' },
    ailleurs: { q: '', lecture: false, resultats: null, erreur: '' }, autres: new Map() };
  const trouver = (gid) => (etat.liste ? etat.liste.find((c) => c.gid === gid) : null) || etat.autres.get(gid) || null;

  async function chercherAilleurs() {
    const q = etat.recherche.trim();
    if (q.length < 3 || etat.ailleurs.lecture) return;
    etat.ailleurs = { q, lecture: true, resultats: null, erreur: '' };
    dessiner();
    const rep = await chercherComptes(q).catch(() => ({ ok: false, msg: 'Recherche impossible : recharge Salesforce (F5).' }));
    const connus = new Set((etat.liste || []).map((c) => c.gid));
    etat.ailleurs = { q, lecture: false, resultats: rep.ok ? rep.comptes.filter((c) => !connus.has(c.gid)) : null, erreur: rep.ok ? '' : rep.msg };
    for (const c of etat.ailleurs.resultats || []) if (!etat.autres.has(c.gid)) etat.autres.set(c.gid, c);
    dessiner();
  }

  // "New" is what the round mark counts: messages that arrived and were not opened here, or a customer the page
  // marked as unread when the list was read and that was not opened here since.
  const estNeuf = (c) => nouveaux(c.gid) > 0;
  const passe = (c) => {
    if (etat.filtre === 'nonlus' && !estNeuf(c)) return false;
    const q = plat(etat.recherche.trim());
    return !q || plat(`${c.nom} ${c.dernier ? c.dernier.texte : ''}`).includes(q);
  };
  // The filter says how many new messages, as the round mark does; "Tous" says how many customers.
  const compte = (f) => (f === 'nonlus' ? (etat.liste || []).reduce((n, c) => n + nouveaux(c.gid), 0) : (etat.liste || []).length);

  // Messages waiting, as on a phone. The service tells the page at once when a customer has something unread (and
  // sends the message itself for the conversations the Message Center has open): each notice makes the widget count,
  // in that customer's history, the messages received since the advisor last answered or read. Opening the
  // conversation here, or reading it in the Message Center, takes its messages off the count.
  const neufs = new Map();
  const vusIci = new Set();
  const marques = new Set();
  const luJusqua = new Map();
  const aCompter = new Set();
  const anciens = new Set();
  // Customers the service itself says have something unread, until it says otherwise.
  const signales = new Set();
  const CHARGE = Date.now();
  // What was read is remembered across reloads of the page, as a time per customer (under a one-way print of the
  // customer id, nothing readable): a customer the service still gives as unread, with nothing received since that
  // time, is not counted again, and the service is told once more.
  const CLE_LUS = 'widgetMessages.lus';
  const GARDE_MS = 45 * 24 * 3600 * 1000;
  const empreinte = (gid) => { let a = 2166136261, b = 5381; for (let i = 0; i < gid.length; i += 1) { const c = gid.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = (Math.imul(b, 33) + c) | 0; } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
  const gardes = new Map();
  try {
    const o = JSON.parse(localStorage.getItem(CLE_LUS) || '{}');
    for (const [k, v] of Object.entries(objet(o)).slice(0, 600)) if (/^[0-9a-z]{2,16}$/.test(k) && Number.isFinite(v) && v > CHARGE - GARDE_MS && v <= CHARGE + 60000) gardes.set(k, v);
  } catch { /* nothing kept, or storage closed */ }
  const luAvant = (gid) => gardes.get(empreinte(gid)) || 0;
  const incertains = new Set();
  const noterLu = (gid) => {
    const quand = Date.now();
    luJusqua.set(gid, quand);
    incertains.delete(gid);
    gardes.delete(empreinte(gid)); gardes.set(empreinte(gid), quand);
    try { localStorage.setItem(CLE_LUS, JSON.stringify(Object.fromEntries([...gardes].slice(-400)))); } catch { /* storage full or closed */ }
  };
  const lu = (gid) => { neufs.delete(gid); vusIci.delete(gid); anciens.delete(gid); signales.delete(gid); noterLu(gid); };

  // New messages of one customer: the one number behind the round mark, the filter and the lines.
  // A customer read before this page was loaded waits for its count (see compter) instead of showing up again.
  const nouveaux = (gid) => neufs.get(gid) || (marques.has(gid) && !vusIci.has(gid) && (!luAvant(gid) || luJusqua.has(gid) || incertains.has(gid)) ? 1 : 0);
  // What Salesforce itself shows as unread: the message icon on the Kanban card of the customer (it follows the
  // messaging service). Looked at again every few seconds at most.
  let vuCartes = { quand: 0, gids: new Set() };
  function cartesNonLues() {
    if (Date.now() - vuCartes.quand < 4000) return vuCartes.gids;
    const gids = new Set();
    for (const c of tous('c-rs-customer-kanban-card')) {
      const gid = t(objet(c.cardData).accountGID, 80);
      if (gid && tous('lightning-icon', c.shadowRoot || c).some((i) => (i.iconName || i.getAttribute('icon-name')) === 'utility:live_message')) gids.add(gid);
    }
    vuCartes = { quand: Date.now(), gids };
    return gids;
  }
  function aLire() {
    let n = 0;
    const connus = new Set();
    const allumees = cartesNonLues();
    for (const e of clients()) {
      const gid = t(objet(e.customer).gid, 80);
      if (!gid || connus.has(gid)) continue;
      connus.add(gid);
      const marque = allumees.has(gid) || signales.has(gid);
      if (marque && !marques.has(gid)) { marques.add(gid); if (!neufs.has(gid) && !vusIci.has(gid)) recompter(gid); }
      // Marked then unmarked (card and service): read in the Message Center.
      else if (!marque && marques.delete(gid)) lu(gid);
      n += nouveaux(gid);
    }
    return n;
  }
  // Read here is read everywhere: the service is told as the Message Center tells it, and it then tells every page
  // (the message icon of the Kanban card goes out, checked on the real page).
  // The service is told until it answers that it knows: a socket not open yet, or closing, no longer loses the read.
  const aDire = new Map();
  function direLus() {
    const s = canal();
    if (!s) return;
    for (const [gid, d] of aDire) {
      if (Date.now() - d.quand < 5000) continue;
      if (d.fois >= 8) { aDire.delete(gid); continue; }
      d.fois += 1; d.quand = Date.now();
      try { s.send(JSON.stringify({ event: 'mark_read', payload: { customerGid: gid } })); } catch { /* socket closing: said again later */ }
    }
  }
  function marquerLu(gid) {
    if (!GID.test(gid)) return;
    aDire.set(gid, { fois: 0, quand: 0 });
    direLus();
  }
  const vuIci = (gid) => { neufs.delete(gid); anciens.delete(gid); noterLu(gid); vusIci.add(gid); pastille(); };

  function recompter(gid) {
    if (!GID.test(gid) || aCompter.has(gid) || aCompter.size > 80) return;
    aCompter.add(gid);
    setTimeout(() => void compter(gid), 400);
  }
  async function compter(gid) {
    const socket = canal();
    // Not while a reading of the widget is under way (their answers would be mixed up), nor before the socket is known.
    if (!socket || etat.lecture || etat.filLecture) { setTimeout(() => void compter(gid), 1500); return; }
    aCompter.delete(gid);
    const p = await avecCanal(socket, (historique) => historique(gid, 20, 0, 6000)).catch(() => null);
    if (!p) { if (luAvant(gid) && !luJusqua.has(gid)) { incertains.add(gid); pastille(); } return; }
    const recents = (Array.isArray(p.messages) ? p.messages : []).slice(0, 40).map(message).filter(Boolean).sort((a, b) => b.t - a.t);
    // Only what arrived since this page was opened (or since the customer was last read) can be counted for sure:
    // the service does not say which older messages were read. A customer already unread before that counts for
    // one, plus what arrived since.
    const avantPage = !luJusqua.has(gid) ? luAvant(gid) : 0;
    const depuis = luJusqua.get(gid) || avantPage || CHARGE;
    let k = 0;
    for (const m of recents) { if (!m.entrant || m.t <= depuis) break; k++; }
    // Read before this page was loaded and nothing received since: the service was not told then, it is told now.
    const dejaLu = !!avantPage && !k;
    if (dejaLu) { vusIci.add(gid); marquerLu(gid); }
    else if (anciens.has(gid)) k += 1; else if (!k && (marques.has(gid) || signales.has(gid))) { anciens.add(gid); k = 1; }
    if (avantPage && k) luJusqua.set(gid, avantPage);
    const enVue = etat.ouvert && etat.conv === gid;
    const avant = neufs.get(gid) || 0;
    if (enVue) { neufs.delete(gid); anciens.delete(gid); noterLu(gid); marquerLu(gid); } else if (k) { neufs.set(gid, k); vusIci.delete(gid); } else neufs.delete(gid);
    const conv = etat.liste ? etat.liste.find((c) => c.gid === gid) : null;
    if (conv && recents[0]) {
      conv.dernier = recents[0]; conv.repondu = true;
      if (!enVue && k) conv.nonLu = true;
      if (k > avant || enVue) etat.liste = [conv, ...etat.liste.filter((c) => c !== conv)];
    }
    const fil = etat.fils.get(gid);
    if (fil) {
      // What was just read replaces what the widget showed on its own after a sending; older pages stay.
      const ids = new Set(recents.map((m) => m.id).filter(Boolean));
      const plusVieux = recents.length ? recents[recents.length - 1].t : Infinity;
      fil.messages = [...fil.messages.filter((m) => m.id && !ids.has(m.id) && m.t < plusVieux), ...recents].sort((a, b) => a.t - b.t);
    }
    // The mark only moves when the total really went up (not for the first count of what was already unread).
    const total = dit;
    pastille();
    if (total >= 0 && dit > total && !enVue) { bouton.classList.remove('arrive'); void bouton.offsetWidth; bouton.classList.add('arrive'); }
    if (etat.ouvert) dessiner(enVue);
  }

  function surArrivee(e) {
    if (typeof e.data !== 'string' || e.data.length > 500000) return;
    const message = e.data.startsWith('{"event":"new_message"');
    const su = e.data.startsWith('{"event":"mark_read_success"');
    if (!message && !su && !e.data.startsWith('{"event":"unread_update"')) return;
    let p;
    try { p = objet(objet(JSON.parse(e.data)).payload); } catch { return; }
    if (su) { aDire.delete(t(p.customerGid, 80)); return; }
    if (message) {
      const m = objet(p.message);
      if (m.direction === 'INBOUND') { signales.add(t(m.customerGid, 80)); recompter(t(m.customerGid, 80)); }
      return;
    }
    for (const v of (Array.isArray(p.results) ? p.results : []).slice(0, 500)) {
      const gid = t(objet(v).accountGid, 80);
      if (!GID.test(gid)) continue;
      if (v.hasUnread === true) { signales.add(gid); vuCartes.quand = 0; if (!(etat.ouvert && etat.conv === gid && p.snapshot === true)) recompter(gid); }
      else if (v.hasUnread === false && (neufs.has(gid) || marques.has(gid) || signales.has(gid))) { marques.delete(gid); vuCartes.gids.delete(gid); lu(gid); const c = etat.liste ? etat.liste.find((x) => x.gid === gid) : null; if (c) c.nonLu = false; pastille(); if (etat.ouvert && !etat.conv) dessiner(); }
    }
  }
  // Both sockets of the Message Center are listened to as soon as they are known, and again when the page opens new ones.
  const branches = new WeakSet();
  const brancher = () => {
    const s = window[CLE];
    for (const socket of s ? [s.messages, s.notifs] : []) if (socket && !branches.has(socket)) { branches.add(socket); socket.addEventListener('message', surArrivee); }
  };

  let dit = -1;
  function pastille() {
    let n = 0;
    try { n = aLire(); } catch { /* page changing */ }
    if (n === dit) return;
    dit = n;
    compteur.textContent = n > 99 ? '99+' : String(n);
    compteur.hidden = n === 0;
    bouton.setAttribute('aria-label', n ? `Messages : ${n} non lu${n > 1 ? 's' : ''}` : 'Messages');
    document.dispatchEvent(new CustomEvent('widget-messages:nonlus', { detail: n }));
  }

  // A conversation opened straight away (ouvrirPatient) leaves the list unread: it is read when the list is shown.
  function listeVoulue() { if (etat.ouvert && !etat.liste && !etat.lecture && !etat.erreur && !etat.pasPret) void relire(); }

  async function relire() {
    if (etat.lecture) return;
    etat.lecture = true; etat.erreur = ''; etat.pasPret = false;
    dessiner();
    const r = await lireListe().catch(() => ({ ok: false, msg: 'Lecture impossible : recharge Salesforce (F5).' }));
    etat.lecture = false;
    if (r.ok) { etat.liste = r.conversations; etat.luA = Date.now(); etat.fils = new Map(); } else if (r.pasPret) etat.pasPret = true; else etat.erreur = r.msg;
    pastille();
    dessiner();
  }

  async function ouvrirFil(gid, page) {
    if (etat.conv !== gid) etat.envoiErreur = '';
    etat.conv = gid; etat.filErreur = '';
    const ouvert = trouver(gid);
    // Opened here is read everywhere, as when the Message Center opens a conversation.
    if (page === 0) { marquerLu(gid); if (ouvert) ouvert.nonLu = false; }
    vuIci(gid);
    const connu = etat.fils.get(gid);
    if (connu && page === 0) { dessiner(); return; }
    etat.filLecture = true;
    dessiner();
    const r = await lireFil(gid, page).catch(() => ({ ok: false, msg: 'Lecture impossible.' }));
    etat.filLecture = false;
    if (r.ok) {
      const avant = page > 0 && connu ? connu.messages : [];
      const cle = (m) => m.id || `${m.t}|${m.texte}`;
      const vus = new Set(avant.map(cle));
      etat.fils.set(gid, { messages: [...r.messages.filter((m) => !vus.has(cle(m))), ...avant].sort((a, b) => a.t - b.t), suite: r.suite, page });
      const hors = etat.autres.get(gid);
      if (hors && page === 0) { hors.dernier = r.messages[r.messages.length - 1] || null; hors.repondu = true; }
    } else if (etat.conv === gid) etat.filErreur = r.msg;
    if (etat.conv === gid) dessiner(page === 0);
  }

  async function envoyer(conv) {
    const texte = (etat.brouillons.get(conv.gid) || '').trim().slice(0, MAX_SMS);
    if (!texte || etat.envoi) return;
    etat.envoi = conv.gid; etat.envoiErreur = '';
    dessiner(false);
    const r = await envoyerSms(conv.gid, texte);
    etat.envoi = null;
    if (r.ok) {
      // Taken by the service: shown at once; the next reading brings its real state.
      const m = { id: '', texte, t: Date.now(), entrant: false, canal: 'SMS', statut: 'SENT' };
      etat.brouillons.delete(conv.gid);
      conv.dernier = m; conv.repondu = true;
      const fil = etat.fils.get(conv.gid);
      if (fil) fil.messages.push(m);
      if (etat.liste && etat.liste.includes(conv)) etat.liste = [conv, ...etat.liste.filter((c) => c !== conv)];
    } else etat.envoiErreur = r.msg;
    dessiner(r.ok);
  }

  // The customer's opportunity: the one of its Kanban card, else its latest one, asked from Salesforce by the id the
  // messaging service knows the customer by; an outside customer without any opens on its account.
  const REQUETE_FICHE = 'query fiche($gid: String) { uiapi { query { Opportunity(where: { Account: { GID__c: { eq: $gid } } }, first: 1, orderBy: { CreatedDate: { order: DESC } }) { edges { node { Id } } } } } }';
  async function ouvrirFiche(conv) {
    let id = !conv.hors && OPP.test(conv.oppId) ? conv.oppId : conv.fiche || '';
    if (!id) {
      const rep = objet(await aura('c.aura://RecordUiController.executeGraphQL', { queryInput: { operationName: 'fiche', query: REQUETE_FICHE, variables: { gid: conv.gid } } }));
      const lignes = objet(objet(objet(objet(rep.data).uiapi).query).Opportunity).edges;
      const trouve = Array.isArray(lignes) && lignes[0] ? t(objet(objet(lignes[0]).node).Id, 18) : '';
      if (OPP.test(trouve)) { id = trouve; conv.fiche = trouve; }
    }
    if (!id && conv.hors) id = conv.oppId;
    if (id) lightning('e.force:navigateToSObject', { recordId: id });
  }

  // A report about the widget itself (a bug, a request): handed to the extension, which sends it to the sheet only
  // its owner reads. Nothing about a customer belongs there.
  const REFUS = { refus: 'Google a refusé l’envoi : connecte-toi à ton compte Google audibene dans ce navigateur, puis réessaie.', reseau: 'Pas de réponse de Google : vérifie ta connexion et réessaie.', 'non-relie': 'Le formulaire n’est pas encore relié à la feuille : préviens Benjamin.', 'trop-vite': 'Attends quelques secondes avant d’en envoyer un autre.', extension: 'L’extension vient d’être rechargée : recharge Salesforce (F5), ton texte est gardé jusque-là.' };
  function envoyerRetour() {
    const x = etat.retour;
    const texte = x.texte.trim().slice(0, 2000);
    if (!texte || x.envoi) return;
    x.envoi = true; x.erreur = '';
    dessiner();
    let fini = false;
    const fin = (rep) => {
      if (fini) return;
      fini = true;
      document.removeEventListener('widget-messages:retour-fait', recu);
      x.envoi = false;
      if (rep.ok) { x.fait = true; x.texte = ''; } else x.erreur = REFUS[rep.code] || 'L’envoi n’a pas abouti : réessaie dans un instant.';
      dessiner();
    };
    const recu = (e) => { try { fin(objet(JSON.parse(String(e.detail)))); } catch { fin({ ok: false }); } };
    document.addEventListener('widget-messages:retour-fait', recu);
    setTimeout(() => fin({ ok: false, code: 'extension' }), 20000);
    const qui = conseiller();
    document.dispatchEvent(new CustomEvent('widget-messages:retour', { detail: JSON.stringify({ genre: x.genre, texte, nom: qui ? qui.nom : '', version: VERSION }) }));
  }

  function vueRetourDom() {
    const x = etat.retour;
    const tete = el('div', 'tete');
    const retour = el('button', 'rond', '←', { type: 'button', title: 'Retour à la liste', 'aria-label': 'Retour à la liste' });
    retour.addEventListener('click', () => { x.ouvert = false; x.fait = false; x.erreur = ''; dessiner(); });
    const titre = el('h2', '', 'Un bug ? Une idée ?');
    titre.append(el('small', '', 'À propos du widget, pas d’un dossier'));
    const fermerB = el('button', 'rond', '✕', { type: 'button', title: 'Fermer (Échap)', 'aria-label': 'Fermer' });
    fermerB.addEventListener('click', () => basculer(false));
    tete.append(retour, titre, fermerB);
    const corps = el('div', 'corps formulaire');
    if (x.fait) {
      const merci = el('p', 'info', 'Merci, c’est envoyé.');
      const autre = el('button', '', 'En écrire un autre', { type: 'button' });
      autre.addEventListener('click', () => { x.fait = false; dessiner(); });
      merci.append(el('br'), autre);
      corps.append(merci);
      return [tete, corps];
    }
    const genres = el('div', 'filtres', null, { role: 'group', 'aria-label': 'Type de retour' });
    for (const [cle, libelle] of [['bug', 'Un bug'], ['demande', 'Une demande']]) {
      const b = el('button', `filtre${x.genre === cle ? ' actif' : ''}`, libelle, { type: 'button', 'aria-pressed': String(x.genre === cle) });
      b.addEventListener('click', () => { x.genre = cle; dessiner(); });
      genres.append(b);
    }
    const champ = el('textarea', 'saisie retour', null, { rows: '7', maxlength: '2000', placeholder: x.genre === 'bug' ? 'Ce que tu faisais, ce qui s’est passé, ce que tu attendais…' : 'Ce qui te ferait gagner du temps…', 'aria-label': 'Ton message' });
    champ.value = x.texte;
    champ.disabled = x.envoi;
    const envoyerB = el('button', 'envoyer', x.envoi ? 'Envoi…' : 'Envoyer', { type: 'button' });
    const pret = () => { envoyerB.disabled = x.envoi || !champ.value.trim(); };
    pret();
    champ.addEventListener('input', () => { x.texte = champ.value; pret(); });
    envoyerB.addEventListener('click', () => envoyerRetour());
    const bas = el('div', 'pied sous');
    bas.append(x.erreur ? el('span', 'alerte', x.erreur, { role: 'alert' }) : el('span', '', `Pas de nom de patient ici. Ton nom et la version (v${VERSION}) sont joints.`), envoyerB);
    corps.append(genres, champ);
    return [tete, corps, bas];
  }

  const lightning = (nom, params) => { try { const e = window.$A && window.$A.get(nom); if (!e) return false; e.setParams(params); e.fire(); return true; } catch { return false; } };

  function vueListeDom() {
    const tete = el('div', 'tete');
    const titre = el('h2', '', 'Messages');
    titre.append(el('small', '', etat.lecture ? 'Lecture du Message Center…' : etat.liste ? `${etat.liste.length} patients · lu à ${heure(etat.luA)}` : ''));
    const relireB = el('button', 'rond', '↻', { type: 'button', title: 'Relire les messages', 'aria-label': 'Relire les messages' });
    relireB.disabled = etat.lecture;
    relireB.addEventListener('click', () => void relire());
    const fermerB = el('button', 'rond', '✕', { type: 'button', title: 'Fermer (Échap)', 'aria-label': 'Fermer' });
    fermerB.addEventListener('click', () => basculer(false));
    tete.append(titre, relireB, fermerB);

    const corps = el('div', 'corps');
    const remplir = () => {
      corps.replaceChildren();
      if (etat.pasPret) {
        const i = el('p', 'info', 'Le Message Center n’est pas encore chargé dans cet onglet Salesforce : il vit sur la page Customer Kanban. Ouvre-la une fois, puis reviens.');
        const b = el('button', '', 'Ouvrir le Customer Kanban', { type: 'button' });
        b.addEventListener('click', () => { if (lightning('e.force:navigateToURL', { url: '/lightning/n/Customer_Kanban_RS' })) setTimeout(() => void relire(), 6000); });
        i.append(el('br'), b);
        corps.append(i);
        return;
      }
      if (etat.erreur) { corps.append(el('p', 'info', etat.erreur)); return; }
      if (!etat.liste) {
        corps.append(el('div', 'barre'), el('div', 'barre'), el('div', 'barre courte'), el('p', 'info', 'La première lecture peut prendre jusqu’à 30 secondes.'));
        return;
      }
      const visibles = etat.liste.filter(passe);
      for (const c of visibles) {
        const l = el('button', `ligne${estNeuf(c) ? ' nonlu' : ''}`, null, { type: 'button' });
        l.append(el('span', 'avatar', initiales(c.nom)), el('span', 'nom', c.nom, { title: c.nom }), el('span', 'quand', c.dernier ? quandCourt(c.dernier.t) : ''));
        const apercu = c.dernier ? `${c.dernier.entrant ? '' : 'Toi : '}${c.dernier.texte.replace(/\s+/g, ' ') || 'Message sans texte'}` : c.repondu ? 'Aucun message' : '';
        l.append(el('span', 'apercu', apercu, { title: c.dernier ? c.dernier.texte : '' }));
        const k = neufs.get(c.gid) || 0;
        if (k) l.append(el('span', 'nb', String(k), { role: 'img', 'aria-label': `${k} nouveau${k > 1 ? 'x' : ''} message${k > 1 ? 's' : ''}` }));
        else if (estNeuf(c)) l.append(el('span', 'point', null, { role: 'img', 'aria-label': 'Non lu' }));
        l.addEventListener('click', () => void ouvrirFil(c.gid, 0));
        corps.append(l);
      }
      const q = etat.recherche.trim();
      if (!visibles.length && q.length < 3) corps.append(el('p', 'info', 'Aucune conversation avec ce filtre.'));
      if (q.length < 3) return;
      // Beyond the Kanban: asked for, never searched while typing.
      const a = etat.ailleurs;
      if (a.q !== q) {
        const b = el('button', 'ailleurs', `Chercher « ${q} » parmi tous les patients`, { type: 'button', title: 'Patients hors de ton Kanban : opportunités fermées, anciens dossiers… (Entrée)' });
        b.addEventListener('click', () => void chercherAilleurs());
        corps.append(b);
      } else if (a.lecture) corps.append(el('div', 'barre'), el('div', 'barre courte'));
      else if (a.erreur) corps.append(el('p', 'info', a.erreur));
      else {
        corps.append(el('div', 'jour', 'Hors de ton Kanban'));
        for (const trouve of a.resultats) {
          const c = etat.autres.get(trouve.gid) || trouve;
          const l = el('button', 'ligne hors', null, { type: 'button' });
          l.append(el('span', 'avatar', initiales(c.nom)), el('span', 'nom', c.nom, { title: c.nom }), el('span', 'quand', c.dernier ? quandCourt(c.dernier.t) : ''),
            el('span', 'apercu', c.dernier ? `${c.dernier.entrant ? '' : 'Toi : '}${c.dernier.texte.replace(/\s+/g, ' ')}` : 'Voir ses messages'));
          l.addEventListener('click', () => void ouvrirFil(c.gid, 0));
          corps.append(l);
        }
        if (!a.resultats.length) corps.append(el('p', 'info', 'Aucun autre patient à ce nom.'));
      }
    };

    const outils = el('div', 'outils');
    const champ = el('input', 'recherche', null, { type: 'search', placeholder: 'Chercher un patient, un mot…', 'aria-label': 'Chercher dans les messages' });
    champ.value = etat.recherche;
    champ.addEventListener('input', () => { etat.recherche = champ.value; remplir(); });
    champ.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void chercherAilleurs(); } });
    const filtres = el('div', 'filtres', null, { role: 'group', 'aria-label': 'Filtrer' });
    for (const [cle, libelle] of [['tous', 'Tous'], ['nonlus', 'Nouveaux messages']]) {
      const b = el('button', `filtre${etat.filtre === cle ? ' actif' : ''}`, libelle, { type: 'button', 'aria-pressed': String(etat.filtre === cle) });
      b.append(el('i', '', String(compte(cle))));
      b.addEventListener('click', () => { etat.filtre = cle; dessiner(); });
      filtres.append(b);
    }
    outils.append(champ, filtres);
    remplir();
    const pied = el('div', 'pied', 'Clique sur un patient pour lire ses messages et lui répondre.');
    pied.append(el('span', 'version', `v${VERSION}`, { title: 'Version du widget chargée dans cette page' }));
    const signaler = el('button', 'signaler', 'Un bug ? Une idée ?', { type: 'button', title: 'Signaler un bug du widget ou demander une amélioration' });
    signaler.addEventListener('click', () => { etat.retour.ouvert = true; etat.retour.fait = false; dessiner(); });
    pied.append(el('br'), signaler);
    return [tete, outils, corps, pied];
  }

  function vueFilDom(conv, enBas) {
    const tete = el('div', 'tete');
    const retour = el('button', 'rond retour-liste', '←', { type: 'button', title: 'Retour à la liste', 'aria-label': 'Retour à la liste' });
    retour.addEventListener('click', () => { etat.conv = null; etat.envoiErreur = ''; dessiner(); listeVoulue(); });
    const titre = el('h2');
    const lien = el('button', 'nomlien', `${conv.civilite ? `${conv.civilite} ` : ''}${conv.nom}`, { type: 'button', title: `${conv.nom} : ouvrir son opportunité dans Salesforce` });
    lien.addEventListener('click', () => void ouvrirFiche(conv));
    titre.append(lien);
    titre.append(el('small', '', conv.hors ? 'Hors de ton Kanban' : conv.dernier && conv.dernier.entrant ? 'Attend ta réponse' : conv.dernier ? 'En attente du patient' : 'Aucun message'));
    const fermerB = el('button', 'rond fermer', '✕', { type: 'button', title: 'Fermer (Échap)', 'aria-label': 'Fermer' });
    fermerB.addEventListener('click', () => basculer(false));
    if (ancre && ancre.gid === conv.gid) tete.classList.add('du-patient');
    tete.append(retour, titre, fermerB);

    const corps = el('div', 'corps fil');
    const fil = etat.fils.get(conv.gid);
    if (etat.filErreur) corps.append(el('p', 'info', etat.filErreur));
    else if (!fil) corps.append(el('div', 'barre'), el('div', 'barre courte'));
    else {
      if (fil.suite) {
        const plus = el('button', 'plus', etat.filLecture ? 'Lecture…' : 'Messages plus anciens', { type: 'button' });
        plus.disabled = etat.filLecture;
        plus.addEventListener('click', () => void ouvrirFil(conv.gid, fil.page + 1));
        corps.append(plus);
      }
      if (!fil.messages.length) corps.append(el('p', 'info', 'Aucun message échangé avec ce patient.'));
      let jour = null;
      for (const m of fil.messages) {
        const j = minuit(m.t);
        if (j !== jour) { jour = j; corps.append(el('div', 'jour', jourDuFil(m.t))); }
        const b = el('div', `bulle ${m.entrant ? 'recu' : 'envoye'}`, m.texte || 'Message sans texte');
        const statut = !m.entrant && Object.hasOwn(STATUTS, m.statut) ? STATUTS[m.statut] : '';
        b.append(el('span', '', `${heure(m.t)}${m.canal && m.canal !== 'SMS' ? ` · ${m.canal}` : ''}${statut ? ` · ${statut}` : ''}`));
        corps.append(b);
      }
      if (enBas) requestAnimationFrame(() => { corps.scrollTop = corps.scrollHeight; });
    }
    // Writing: the text leaves only on the button (or Ctrl+Enter), to the customer named in the field.
    const pied = el('div', 'pied ecrire');
    const enCours = etat.envoi === conv.gid;
    const champ = el('textarea', 'saisie', null, { rows: '2', maxlength: String(MAX_SMS), placeholder: `SMS à ${conv.nom}…`, 'aria-label': `Écrire un SMS à ${conv.nom}` });
    champ.value = etat.brouillons.get(conv.gid) || '';
    champ.disabled = enCours;
    const envoyerB = el('button', 'envoyer', enCours ? 'Envoi…' : 'Envoyer', { type: 'button', title: `Envoyer ce SMS à ${conv.nom} (Ctrl+Entrée)` });
    const pret = () => { envoyerB.disabled = !!etat.envoi || !champ.value.trim(); };
    pret();
    champ.addEventListener('input', () => { etat.brouillons.set(conv.gid, champ.value); pret(); });
    champ.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void envoyer(conv); } });
    envoyerB.addEventListener('click', () => void envoyer(conv));
    const saisir = el('div', 'saisir');
    saisir.append(champ, envoyerB);
    const sous = el('div', 'sous');
    sous.append(etat.envoiErreur ? el('span', 'alerte', etat.envoiErreur, { role: 'alert' }) : el('span', '', 'Part en SMS au patient'));
    const fiche = el('button', '', 'Ouvrir la fiche', { type: 'button', title: 'Ouvrir son opportunité dans Salesforce' });
    fiche.addEventListener('click', () => void ouvrirFiche(conv));
    sous.append(fiche);
    pied.append(saisir, sous);
    return [tete, corps, pied];
  }

  function dessiner(enBas = true) {
    if (!etat.ouvert) { if (panneau) { panneau.remove(); panneau = null; } return; }
    if (!panneau) { panneau = el('section', 'panneau', null, { role: 'dialog', 'aria-label': 'Messages', tabindex: '-1' }); racine.append(panneau); }
    // Focus stays in the widget when what held it is redrawn (Escape must keep working).
    const dedans = !!ombre.activeElement;
    const conv = etat.conv ? trouver(etat.conv) : null;
    const ancien = panneau.querySelector('.corps:not(.fil)');
    const defilement = !conv && ancien ? ancien.scrollTop : 0;
    const garderFocus = !conv && ombre.activeElement && ombre.activeElement.classList.contains('recherche');
    const garderSaisie = !!conv && ombre.activeElement && ombre.activeElement.classList.contains('saisie');
    const garderRetour = ombre.activeElement && ombre.activeElement.classList.contains('retour');
    panneau.replaceChildren(...(etat.retour.ouvert && !conv ? vueRetourDom() : conv ? vueFilDom(conv, enBas) : vueListeDom()));
    if (garderRetour && panneau.querySelector('.retour') && !etat.retour.envoi) panneau.querySelector('.retour').focus();
    if (!conv && !etat.retour.ouvert) { panneau.querySelector('.corps').scrollTop = defilement; if (garderFocus) panneau.querySelector('.recherche').focus(); }
    if (garderSaisie && !etat.envoi) panneau.querySelector('.saisie').focus();
    if (dedans && !ombre.activeElement) panneau.focus();
    placer();
  }

  function basculer(ouvrir = !etat.ouvert, lire = true) {
    // Anchored: the panel never closes, it comes back to the customer of the record.
    if (ancre && !ouvrir) { if (ancre.gid && etat.conv !== ancre.gid) void ouvrirFil(ancre.gid, 0); return; }
    etat.ouvert = ouvrir;
    bouton.classList.toggle('ouvert', ouvrir);
    bouton.setAttribute('aria-expanded', String(ouvrir));
    dessiner();
    // Read on opening when nothing is known yet or the list is older than a minute.
    if (lire && ouvrir && !etat.lecture && (!etat.liste || Date.now() - etat.luA > 60000)) void relire();
    if (ouvrir && panneau) panneau.focus();
  }

  // The header is the handle: dragging it moves the panel (its buttons still click).
  let glisse = null;
  racine.addEventListener('pointerdown', (e) => {
    const tete = e.target instanceof Element ? e.target.closest('.tete') : null;
    if (!tete || e.button !== 0 || e.target.closest('button') || !panneau || ancre) return;
    glisse = { x: e.clientX, y: e.clientY, gauche: panneau.offsetLeft, haut: panneau.offsetTop, bouge: false, tete };
    try { tete.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
  });
  racine.addEventListener('pointermove', (e) => {
    if (!glisse) return;
    const dx = e.clientX - glisse.x, dy = e.clientY - glisse.y;
    if (!glisse.bouge && Math.hypot(dx, dy) < 4) return;
    glisse.bouge = true;
    glisse.tete.classList.add('glisse');
    if (loge) posLoge = { gauche: glisse.gauche + dx, haut: glisse.haut + dy }; else pos = { gauche: glisse.gauche + dx, haut: glisse.haut + dy };
    placer();
  });
  const lacher = () => {
    const g = glisse; glisse = null;
    if (!g || !g.bouge || !panneau) return;
    g.tete.classList.remove('glisse');
    // The place chosen inside the full screen lasts as long as the page; only the usual one is kept.
    if (loge) { posLoge = { gauche: panneau.offsetLeft, haut: panneau.offsetTop }; return; }
    pos = { gauche: panneau.offsetLeft, haut: panneau.offsetTop };
    try { localStorage.setItem(CLE_POS, JSON.stringify(pos)); } catch { /* not kept */ }
  };
  racine.addEventListener('pointerup', lacher);
  racine.addEventListener('pointercancel', lacher);
  // Released outside the panel or the window: the drag ends all the same.
  window.addEventListener('pointerup', lacher, true);
  window.addEventListener('blur', lacher);
  // What is typed in the panel stays in the panel: Salesforce has keyboard shortcuts of its own.
  for (const n of ['keypress', 'keyup']) ombre.addEventListener(n, (e) => e.stopPropagation());
  ombre.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key !== 'Escape' || !etat.ouvert) return;
    if (ancre) { if (etat.retour.ouvert) { etat.retour.ouvert = false; dessiner(); } else if (ancre.gid && etat.conv !== ancre.gid) void ouvrirFil(ancre.gid, 0); return; }
    if (etat.conv) { etat.conv = null; etat.envoiErreur = ''; dessiner(); listeVoulue(); } else if (etat.retour.ouvert) { etat.retour.ouvert = false; dessiner(); } else basculer(false);
  });

  let retire = false;
  // Cockpit Plein Écran covers the page with a frame on the top layer: while it is there, the widget sits right after
  // it in the page (so in front of it), its round mark gives way to the button of the full-screen top bar, and the
  // panel opens below that bar. The frame gone, everything is as usual.
  const CADRE = 'cockpit-plein-ecran';
  const loger = (oui) => {
    if (loge === oui) return;
    loge = oui;
    racine.classList.toggle('loge', oui);
    placer();
  };
  const poser = () => {
    if (retire) return;
    const cadre = document.getElementById(CADRE);
    if (cadre && cadre.parentNode === document.documentElement) {
      if (!hote.isConnected || !(cadre.compareDocumentPosition(hote) & Node.DOCUMENT_POSITION_FOLLOWING)) document.documentElement.append(hote);
    } else if (!hote.isConnected && document.body) document.body.append(hote);
    loger(!!cadre);
    // A host with its own button for the panel (Cockpit and its SMS button) says so on the page: no round mark then.
    racine.classList.toggle('sans-pastille', document.documentElement.hasAttribute('data-widget-messages-hote') && !document.documentElement.hasAttribute('data-widget-messages-autonome'));
  };
  poser();
  // Asked by a host (the full-screen top bar): the unread count is said again, and whether the panel is open.
  const DEMANDE = 'widget-messages:demande';
  const surDemande = () => { dit = -1; pastille(); };
  document.addEventListener(DEMANDE, surDemande);
  // Asked by a host from a customer record: the panel opens on the conversation of that customer, found in the list
  // by the id of the record or by the name, else searched among the customers outside the Kanban.
  const surOuvrir = (e) => {
    let d;
    try { d = objet(JSON.parse(String(e.detail).slice(0, 600))); } catch { return; }
    void ouvrirPatient(t(d.nom, 120).replace(/\s+/g, ' ').trim(), t(d.id, 18));
  };
  // Opens the panel on one customer; answers the customer found (null when the list or the search is shown instead).
  const ouvrirPatient = async (nom, id) => {
    poser();
    etat.retour.ouvert = false;
    if (!nom) { etat.conv = null; basculer(true); return null; }
    const dansListe = () => {
      const l = etat.liste || [];
      const n = nomPlat(nom);
      return (id.length >= 15 && l.find((c) => c.oppId && c.oppId.slice(0, 15) === id.slice(0, 15))) || l.find((c) => nomPlat(c.nom) === n) || l.find((c) => n.split(' ').every((m) => nomPlat(c.nom).split(' ').includes(m))) || null;
    };
    let c = dansListe();
    // Not in a list already read: looked for directly (Kanban card of the opportunity, line of the Message Center of
    // the same name, else the opportunity's account asked from Salesforce), without reading every conversation first.
    if (!c) {
      etat.recherche = '';
      const n = nomPlat(nom);
      let gid = '';
      let oppId = '';
      if (id.length >= 15) for (const k of tous('c-rs-customer-kanban-card')) {
        const d = objet(k.cardData);
        if (t(d.Id, 18).slice(0, 15) === id.slice(0, 15)) { gid = t(d.accountGID, 80); oppId = t(d.Id, 18); break; }
      }
      let memeNom = 0;
      let trouve = null;
      for (const e of clients()) {
        const k = objet(e.customer);
        const g = t(k.gid, 80);
        if (!GID.test(g)) continue;
        const sonNom = t(k.name, 120).replace(/\s+/g, ' ').trim();
        if (gid ? g === gid : nomPlat(sonNom) === n) { memeNom += 1; trouve = { gid: g, nom: sonNom || 'Sans nom', civilite: t(k.salutation, 20), nonLu: false, oppId: OPP.test(oppId) ? oppId : '', dernier: null, repondu: false }; }
      }
      if (memeNom !== 1) trouve = GID.test(gid) ? { gid, nom, civilite: '', nonLu: false, oppId: OPP.test(oppId) ? oppId : '', dernier: null, repondu: false } : null;
      if (!trouve && !gid) {
        // Shown at once, empty, while Salesforce answers.
        etat.conv = null; etat.filLecture = true;
        if (!etat.ouvert) basculer(true, false); else dessiner();
        trouve = await compteDeLOpp(id).catch(() => null);
        etat.filLecture = false;
        if (etat.conv || etat.recherche) return null;
        // Asked from Salesforce by the opportunity, yet a customer of the Message Center's own list (its name is
        // written another way there): a customer of the Kanban, not one "outside" it.
        if (trouve) for (const e of clients()) {
          const k = objet(e.customer);
          if (t(k.gid, 80) !== trouve.gid) continue;
          trouve = { ...trouve, nom: t(k.name, 120).replace(/\s+/g, ' ').trim() || trouve.nom, civilite: t(k.salutation, 20) || trouve.civilite, hors: false };
          break;
        }
      }
      if (trouve) {
        c = trouver(trouve.gid) || trouve;
        if (!trouve.hors) c.hors = false;
        if (!(etat.liste && etat.liste.includes(c))) etat.autres.set(c.gid, c);
        if (!etat.ouvert) basculer(true, false);
        void ouvrirFil(c.gid, 0);
        return c;
      }
    }
    if (!c) {
      etat.conv = null; etat.filtre = 'tous'; etat.recherche = nom;
      basculer(true);
      for (let i = 0; i < 40 && etat.lecture; i += 1) await new Promise((r) => setTimeout(r, 250));
      c = dansListe();
      if (!c && etat.recherche === nom && !etat.conv) {
        await chercherAilleurs();
        const r = etat.ailleurs.resultats || [];
        if (r.length === 1 && etat.recherche === nom && !etat.conv) c = r[0];
      }
      if (!c || etat.recherche !== nom || etat.conv) return null;
    }
    etat.recherche = '';
    if (!etat.ouvert) basculer(true);
    void ouvrirFil(c.gid, 0);
    return c;
  };
  // Anchored by a host: the panel takes the place given (a rectangle of the window) and shows the conversation of the
  // customer named; the same request again only moves it. No rectangle: the panel waits, hidden, where it was.
  const nombre = (v, max) => (Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : null);
  const surAncrer = (e) => {
    let d;
    try { d = objet(JSON.parse(String(e.detail).slice(0, 800))); } catch { return; }
    const nom = t(d.nom, 120).replace(/\s+/g, ' ').trim();
    const id = t(d.id, 18);
    if (!nom) return;
    const x = nombre(d.x, 10000), y = nombre(d.y, 10000), l = nombre(d.l, 4000), h = nombre(d.h, 4000);
    const rect = x === null || y === null || l === null || h === null || l < 240 || h < 220 ? null : { x, y, l, h };
    document.dispatchEvent(new CustomEvent('widget-messages:ancre', { detail: VERSION }));
    const meme = ancre && ancre.nom === nom && ancre.id === id;
    if (meme) { ancre.rect = rect; placer(); return; }
    ancre = { nom, id, gid: '', rect };
    racine.classList.add('ancre');
    const pour = ancre;
    void ouvrirPatient(nom, id).then((c) => { if (ancre === pour && c) { pour.gid = c.gid; dessiner(); } });
    placer();
  };
  function desancrer() {
    if (!ancre) return;
    ancre = null;
    racine.classList.remove('ancre');
    etat.conv = null; etat.recherche = '';
    basculer(false);
  }
  document.addEventListener('widget-messages:ancrer', surAncrer);
  document.addEventListener('widget-messages:desancrer', desancrer);
  document.addEventListener('widget-messages:ouvrir', surOuvrir);
  // The extension icon (or its shortcut) opens and closes the panel.
  const surBascule = () => {
    poser();
    if (!ancre) { basculer(); return; }
    etat.retour.ouvert = false;
    if (ancre.gid && etat.conv !== ancre.gid) void ouvrirFil(ancre.gid, 0); else { etat.conv = null; etat.recherche = ''; dessiner(); listeVoulue(); }
  };
  document.addEventListener(BASCULE, surBascule);
  // Unread count for the icon, from the list the page keeps; the open list is refreshed every two minutes.
  // Salesforce rebuilds its page while it starts: the mark is put back at once if it gets removed.
  const veille = new MutationObserver(() => poser());
  const veiller = () => { try { veille.observe(document.documentElement, { childList: true, attributes: true, attributeFilter: ['data-widget-messages-hote', 'data-widget-messages-autonome'] }); if (document.body) veille.observe(document.body, { childList: true }); } catch { /* page going away */ } };
  veiller();
  brancher();
  if (window[CLE]) window[CLE].auChangement = brancher;
  const ecoute = setInterval(() => { brancher(); direLus(); }, 3000);
  const tic = setInterval(() => { poser(); pastille(); if (etat.ouvert && !etat.conv && !etat.retour.ouvert && !etat.lecture && etat.liste && Date.now() - etat.luA > 120000) void relire(); }, 20000);
  setTimeout(() => { if (!retire) pastille(); }, 4000);
  window[INSTANCE] = () => {
    retire = true;
    clearInterval(tic);
    clearInterval(ecoute);
    veille.disconnect();
    try { const s = window[CLE]; if (s.auChangement === brancher) s.auChangement = null; for (const x of [s.messages, s.notifs]) if (x) x.removeEventListener('message', surArrivee); } catch { /* sockets gone */ }
    document.removeEventListener(BASCULE, surBascule);
    document.removeEventListener(DEMANDE, surDemande);
    document.removeEventListener('widget-messages:ouvrir', surOuvrir);
    document.removeEventListener('widget-messages:ancrer', surAncrer);
    document.removeEventListener('widget-messages:desancrer', desancrer);
    window.removeEventListener('resize', placer);
    window.removeEventListener('resize', placerPastille);
    hote.remove();
  };
})();
