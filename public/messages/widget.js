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
  const VERSION = '2.2.1';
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
        if (this[Symbol.for('widgetMessages.aNous')]) return envoyer.apply(this, args);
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

  /** The latest message of each conversation, eight questions in flight at most. */
  async function derniers(socket, conversations) {
    await avecCanal(socket, async (historique) => {
      let suivant = 0;
      const ouvrier = async () => {
        while (suivant < conversations.length) {
          const conv = conversations[suivant++];
          const p = await historique(conv.gid, 1, 0, 3000);
          if (!p) continue;
          conv.repondu = true;
          // The most recent of what came back, whatever order the service gave it in.
          conv.dernier = (Array.isArray(p.messages) ? p.messages : []).slice(0, 40).map(message).filter(Boolean).sort((a, b) => b.t - a.t)[0] || null;
        }
      };
      await Promise.all(Array.from({ length: 8 }, ouvrier));
    });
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
    // The Message Center's list does not hold every customer of the Kanban (about 99 lines for 420 cards): the
    // adviser's own open opportunities are added, as buddy mode reads a colleague's, and kept when they have a message.
    // Salesforce silent: the Message Center's lines only, as before.
    const ajoutes = [];
    let moi = '';
    try { moi = t(window.$A.get('$SObjectType.CurrentUser.Id'), 18); } catch { /* not Lightning */ }
    if (UTILISATEUR.test(moi)) {
      const r = objet(await demander('pipe', REQUETE_PIPE, { qui: moi }).catch(() => null));
      const lignes = objet(r.Opportunity).edges;
      for (const x of Array.isArray(lignes) ? lignes.slice(0, 600) : []) {
        const n = objet(objet(x).node);
        const a = objet(n.Account);
        const gid = t(objet(a.GID__c).value, 80);
        const id = t(n.Id, 18);
        if (!GID.test(gid) || !OPP.test(id) || vus.has(gid)) continue;
        vus.add(gid);
        ajoutes.push({ gid, nom: t(objet(a.Name).value, 120).replace(/\s+/g, ' ').trim() || 'Sans nom', civilite: t(objet(a.Salutation).value, 20), nonLu: false, oppId: opps.get(gid) || id, dernier: null, repondu: false });
      }
    }
    await derniers(socket, [...conversations, ...ajoutes]);
    conversations.push(...ajoutes.filter((c) => c.dernier));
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
  function envoyerSms(gid, texte, canalVoulu = 'SMS') {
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
        socket.send(JSON.stringify({ event: 'write_message', payload: { customerGid: gid, channel: canalVoulu === 'WHATSAPP' && ENVOI_WHATSAPP ? 'WHATSAPP' : 'SMS', metadata: {}, clientRequestId: demande, content: { body: texte, type: 'text/plain' },
          consultantName: qui.nom, consultantEmail: qui.email, consultantSalesforceId: qui.id } }));
      } catch { fin({ ok: false, msg: 'Envoi impossible : recharge Salesforce (F5).' }); }
    });
  }

  /* ───────────── Buddy mode: a colleague's conversations, read only ───────────── */
  // Standing in for a colleague: the advisers of the same team are listed by Salesforce itself (same role, active),
  // then the customers of the colleague's open opportunities, then the latest message of each, by the same socket.
  // Nothing is written: no message can be sent from here and nothing is marked as read unless asked.
  const ROLE = /^00E[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
  const REQUETE_ROLE = 'query role($id: ID) { uiapi { query { User(where: { Id: { eq: $id } }, first: 1) { edges { node { Id UserRoleId { value } UserRole { Name { value } } } } } } } }';
  // Every team of the same family: roles named like the adviser's own, up to the number (« … Team 001 », « … Team 002 »).
  const REQUETE_EQUIPES = 'query equipes($n: String) { uiapi { query { User(where: { and: [{ UserRole: { Name: { like: $n } } }, { IsActive: { eq: true } }] }, first: 200, orderBy: { Name: { order: ASC } }) { edges { node { Id Name { value } UserRole { Name { value } } } } } } } }';
  const REQUETE_COLLEGUES = 'query collegues($role: ID) { uiapi { query { User(where: { and: [{ UserRoleId: { eq: $role } }, { IsActive: { eq: true } }] }, first: 80, orderBy: { Name: { order: ASC } }) { edges { node { Id Name { value } } } } } } }';
  const REQUETE_PIPE = 'query pipe($qui: ID) { uiapi { query { Opportunity(where: { and: [{ OwnerId: { eq: $qui } }, { IsClosed: { eq: false } }] }, first: 600, orderBy: { LastModifiedDate: { order: DESC } }) { edges { node { Id Account { Name { value } Salutation { value } GID__c { value } } } } } } } }';
  const demander = async (nom, query, variables) => objet(objet(objet(objet(await aura('c.aura://RecordUiController.executeGraphQL', { queryInput: { operationName: nom, query, variables } })).data).uiapi).query);
  async function lireCollegues() {
    let moi = '';
    try { moi = t(window.$A.get('$SObjectType.CurrentUser.Id'), 18); } catch { /* not Lightning */ }
    const refus = { ok: false, msg: 'Salesforce n’a pas donné la liste de ton équipe : réessaie.' };
    if (!UTILISATEUR.test(moi)) return refus;
    const r = objet(await demander('role', REQUETE_ROLE, { id: moi }).catch(() => null));
    const l = objet(r.User).edges;
    const fiche = objet(objet(Array.isArray(l) ? l[0] : null).node);
    const role = t(objet(fiche.UserRoleId).value, 18);
    if (!ROLE.test(role)) return refus;
    const monEquipe = t(objet(objet(fiche.UserRole).Name).value, 80).trim();
    // « FRA Team 001 » → every « FRA Team <number> »; a role named otherwise: the colleagues of that role only.
    const famille = /^(.*\D)\d+$/.exec(monEquipe);
    const large = famille && !/[%_\\]/.test(famille[1]);
    const c = objet(await (large ? demander('equipes', REQUETE_EQUIPES, { n: `${famille[1]}%` }) : demander('collegues', REQUETE_COLLEGUES, { role })).catch(() => null));
    const lignes = objet(c.User).edges;
    if (!Array.isArray(lignes)) return refus;
    const collegues = [];
    for (const x of lignes.slice(0, 200)) {
      const n = objet(objet(x).node);
      const id = t(n.Id, 18);
      const nom = t(objet(n.Name).value, 120).replace(/\s+/g, ' ').trim();
      const equipe = large ? t(objet(objet(n.UserRole).Name).value, 80).trim() : monEquipe;
      if (large && !(equipe.startsWith(famille[1]) && /^\d+$/.test(equipe.slice(famille[1].length)))) continue;
      if (UTILISATEUR.test(id) && nom && id.slice(0, 15) !== moi.slice(0, 15)) collegues.push({ id, nom, equipe });
    }
    // The adviser's own team first, then the others by name.
    const rang = (x) => (x.equipe === monEquipe ? 0 : 1);
    collegues.sort((a, b) => rang(a) - rang(b) || a.equipe.localeCompare(b.equipe) || a.nom.localeCompare(b.nom, 'fr'));
    return { ok: true, collegues };
  }
  async function lirePipe(qui) {
    if (!UTILISATEUR.test(qui)) return { ok: false, msg: 'Collègue inconnu.' };
    if (!clients().length && !canal()) return { ok: false, msg: 'Le Message Center n’est pas encore chargé dans cet onglet : ouvre une fois le Customer Kanban, puis reviens.' };
    const socket = await attendreCanal();
    if (!socket) return { ok: false, msg: 'Le Message Center de Salesforce ne répond pas : recharge Salesforce (F5).' };
    const r = objet(await demander('pipe', REQUETE_PIPE, { qui }).catch(() => null));
    const lignes = objet(r.Opportunity).edges;
    if (!Array.isArray(lignes)) return { ok: false, msg: 'Salesforce n’a pas donné les patients de ce collègue : réessaie.' };
    const conversations = [];
    const vus = new Set();
    for (const x of lignes.slice(0, 600)) {
      const n = objet(objet(x).node);
      const a = objet(n.Account);
      const gid = t(objet(a.GID__c).value, 80);
      const id = t(n.Id, 18);
      if (!GID.test(gid) || !OPP.test(id) || vus.has(gid)) continue;
      vus.add(gid);
      conversations.push({ gid, nom: t(objet(a.Name).value, 120).replace(/\s+/g, ' ').trim() || 'Sans nom', civilite: t(objet(a.Salutation).value, 20), nonLu: false, oppId: id, dernier: null, repondu: false, buddy: true });
    }
    await derniers(socket, conversations);
    // Only the customers who exchanged at least one message make a conversation.
    const avec = conversations.filter((c) => c.dernier).sort((a, b) => b.dernier.t - a.dernier.t);
    return { ok: true, conversations: avec, patients: conversations.length };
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
.poignee { position: absolute; right: 0; bottom: 0; width: 22px; height: 22px; padding: 0; border: 0; background: none; cursor: nwse-resize; touch-action: none; z-index: 2; opacity: 0.45; transition: opacity 320ms var(--ease); }
.poignee:hover, .poignee:focus-visible { opacity: 1; }
.poignee::before { content: ''; position: absolute; right: 5px; bottom: 5px; width: 9px; height: 9px; border-right: 2px solid #688dae; border-bottom: 2px solid #688dae; border-bottom-right-radius: 4px; }
.pastille { position: fixed; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: var(--accent); color: #fff; cursor: pointer; touch-action: none;
  box-shadow: 0 2px 6px rgba(26, 43, 74, 0.18), 0 8px 20px rgba(26, 43, 74, 0.22); transition: background 320ms var(--ease), box-shadow 320ms var(--ease); }
.loge .pastille, .sans-pastille .pastille { display: none; }
.ancre .panneau { border-radius: 14px; box-shadow: none; border: 1px solid var(--bord); transition: none; animation: none; }
.ancre .panneau[hidden] { display: none; }
.ancre .tete { cursor: default; }
.ancre .tete .fermer, .ancre .tete.du-patient .retour-liste { display: none; }
.pastille:hover, .pastille.ouvert { background: var(--accent-fort); }
.pastille svg { width: 24px; height: 24px; pointer-events: none; }
.compte, .compte-b { position: absolute; top: -5px; right: -5px; display: grid; place-items: center; min-width: 21px; height: 21px; padding: 0 5px; border: 2px solid #fff; border-radius: 999px; background: #c2574b; color: #fff; font-size: 12px; font-weight: 700; pointer-events: none; }
.compte[hidden], .compte-b[hidden] { display: none; }
.compte-b { right: auto; left: -5px; background: var(--buddy); }
.racine { --buddy: #6f5bb5; --buddy-doux: #ece8f8; --buddy-fort: #4d3d8f; }
.qui { display: flex; gap: 6px; }
.onglet { flex: 1; padding: 5px 10px; border: 1px solid #cdd6e1; border-radius: 999px; background: #f1f4f8; color: var(--gris); font: inherit; font-size: 13px; font-weight: 500; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; transition: background 320ms var(--ease), color 320ms var(--ease), border-color 320ms var(--ease); }
.onglet i { margin-left: 5px; font-style: normal; opacity: 0.8; }
.onglet:hover { border-color: var(--accent); color: var(--accent-fort); }
.onglet.actif { background: var(--accent); border-color: var(--accent); color: #fff; }
.onglet.de-buddy:hover { border-color: var(--buddy); color: var(--buddy-fort); }
.onglet.de-buddy.actif { background: var(--buddy); border-color: var(--buddy); color: #fff; }
.bandeau-buddy { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 10px; background: var(--buddy-doux); color: var(--buddy-fort); font-size: 13px; line-height: 1.35; }
.bandeau-buddy span { flex: 1; min-width: 0; }
.bandeau-buddy button, .pied.de-buddy button { flex: none; padding: 3px 10px; border: 1px solid #b9aee0; border-radius: 999px; background: #fff; color: var(--buddy-fort); font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; transition: background 320ms var(--ease); }
.bandeau-buddy button:hover, .pied.de-buddy button:hover:not(:disabled) { background: var(--buddy-doux); }
.pied.de-buddy button:disabled { opacity: 0.6; cursor: default; }
.vue-buddy .filtre.actif { background: var(--buddy); border-color: var(--buddy); }
.vue-buddy .avatar { background: var(--buddy-doux); color: var(--buddy-fort); }
.vue-buddy .point { background: var(--buddy); }
.tete.de-buddy { box-shadow: inset 0 3px 0 var(--buddy); }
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
.bulle.recu { align-self: flex-start; background: #e7f0fa; border: 1px solid #c3d8ee; border-left: 3px solid #7fa6d6; border-bottom-left-radius: 5px; }
.bulle.envoye { align-self: flex-end; background: var(--accent); color: #fff; border-bottom-right-radius: 5px; }
.bulle span { display: block; margin-top: 2px; font-size: 11.5px; opacity: 0.8; text-align: right; }
.bulle.recu.wa { background: #effaf1; border-color: #bfe3c6; border-left-color: #4fbf6a; }
.bulle.envoye.wa { background: #d9fdd3; color: var(--texte); border: 1px solid #b4e3ab; }
.bulle.wa span b { font-weight: 600; color: #1a7f43; }
.ligne.wa .avatar { box-shadow: 0 0 0 2px #fff, 0 0 0 4px #4fbf6a; }
.pied.wa .envoyer, .sous .canal button.wa[aria-pressed="true"] { background: #1a7f43; }
.pied.wa .envoyer:hover { background: #156a38; }
.pied.wa .saisie { border-color: #4fbf6a; }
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
.modeles { display: flex; flex-direction: column; gap: 6px; max-height: 210px; overflow-y: auto; padding: 8px; border: 1px solid var(--bord); border-radius: 12px; background: var(--fond); animation: ouvre 420ms var(--ease) both; }
.modeles .vide { margin: 0; font-size: 12.5px; line-height: 1.45; }
.mod-ligne { display: flex; align-items: stretch; gap: 6px; }
.mod-choisir { flex: 1; min-width: 0; padding: 7px 10px; border: 1px solid var(--bord); border-radius: 9px; background: #fff; color: var(--texte); font: inherit; font-size: 13px; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; transition: border-color 320ms var(--ease), background 320ms var(--ease); }
.mod-choisir:hover { border-color: #688dae; background: #f3f7fb; }
.mod-suppr { padding: 0 9px; border: 1px solid transparent; border-radius: 9px; background: none; color: var(--gris); font: inherit; font-size: 12.5px; cursor: pointer; transition: color 320ms var(--ease), border-color 320ms var(--ease); }
.mod-suppr:hover, .mod-suppr.sur { color: #a4443a; border-color: #d9b3ad; }
.mod-nouveau { align-self: flex-start; padding: 5px 10px; border: 1px dashed #688dae; border-radius: 9px; background: none; color: var(--accent-fort); font: inherit; font-size: 12.5px; cursor: pointer; }
.mod-nom, .mod-texte { padding: 7px 10px; border: 1px solid #688dae; border-radius: 9px; font: inherit; font-size: 13px; line-height: 1.4; color: var(--texte); background: #fff; }
.mod-texte { min-height: 70px; resize: none; }
.mod-vars { display: flex; flex-wrap: wrap; gap: 5px; }
.mod-vars .titre { flex-basis: 100%; font-size: 11.5px; color: var(--gris); }
.mod-var { padding: 3px 8px; border: 1px solid var(--bord); border-radius: 999px; background: #fff; color: var(--accent-fort); font: inherit; font-size: 11.5px; cursor: pointer; transition: border-color 320ms var(--ease), background 320ms var(--ease); }
.mod-var:hover { border-color: #688dae; background: #f3f7fb; }
.mod-choisir:disabled { opacity: 0.6; cursor: progress; }
.mod-actions { display: flex; align-items: center; gap: 8px; }
.mod-actions .aide { flex: 1; font-size: 11.5px; line-height: 1.35; }
.sous .gauche { display: flex; align-items: center; gap: 8px; min-width: 0; }
.sous .canal { display: inline-flex; border: 1px solid var(--bord); border-radius: 9px; overflow: hidden; }
.sous .canal button { margin: 0; padding: 3px 9px; border: 0; border-radius: 0; background: #fff; }
.sous .canal button[aria-pressed="true"] { background: var(--accent); color: #fff; }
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
  // Size of the panel, chosen by dragging its bottom-right corner and kept like its position. None yet: the default.
  const CLE_TAILLE = 'widgetMessagesTaille';
  const TAILLE_MIN = { l: 340, h: 380 };
  let taille = null;
  try { const p = JSON.parse(localStorage.getItem(CLE_TAILLE) || 'null'); if (p && Number.isFinite(p.l) && Number.isFinite(p.h)) taille = { l: p.l, h: p.h }; } catch { /* default size */ }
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
    // The chosen size, never smaller than usable nor larger than the window.
    panneau.style.width = taille ? `${Math.max(TAILLE_MIN.l, Math.min(taille.l, window.innerWidth - 16))}px` : '';
    panneau.style.height = taille ? `${Math.max(TAILLE_MIN.h, Math.min(taille.h, window.innerHeight - 16))}px` : '';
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
  const compteurBuddy = el('span', 'compte-b');
  compteurBuddy.hidden = true;
  bouton.append(dessin, compteur, compteurBuddy);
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
  // Buddy mode: the colleague stood in for (kept on this computer, so the second mark comes back after a reload), the
  // colleague's conversations, and what was marked as read from here.
  // The adviser's own templates: a name and a text, written here and kept in this browser only. Nothing is read from
  // the templates of the Message Center. "{{prénom}}" and "{{nom}}" in a text are filled from the customer's account when the template is used.
  const CLE_MODELES = 'widgetMessages.modeles';
  const MAX_MODELES = 30;
  const lireModeles = () => {
    try {
      const l = JSON.parse(localStorage.getItem(CLE_MODELES) || '[]');
      return (Array.isArray(l) ? l : []).map((m) => ({ id: t(objet(m).id, 40), nom: t(objet(m).nom, 40).trim(), texte: t(objet(m).texte, MAX_SMS).trim() })).filter((m) => m.id && m.nom && m.texte).slice(0, MAX_MODELES);
    } catch { return []; }
  };
  let modeles = lireModeles();
  const garderModeles = () => { try { localStorage.setItem(CLE_MODELES, JSON.stringify(modeles)); return true; } catch { return false; } };
  // The tray of templates under a conversation: open or not, the template being written, the one about to be deleted.
  const mod = { ouvert: false, creation: null, aSupprimer: null, erreur: '', lecture: null };
  // Sending by WhatsApp is written but switched off: the frame of a WhatsApp message has never been observed on the
  // real service (no WhatsApp template exists for the French team). Until it has been, every reply leaves as an SMS.
  const ENVOI_WHATSAPP = false;
  const canaux = new Map();
  const estWa = (canal) => /^whatsapp$/i.test(canal || '');
  const dernierCanal = (gid) => { const f = etat.fils.get(gid); const m = f && f.messages[f.messages.length - 1]; return m && /^whatsapp$/i.test(m.canal) ? 'WHATSAPP' : 'SMS'; };
  const aWhatsApp = (gid) => { const f = etat.fils.get(gid); return !!f && f.messages.some((m) => /^whatsapp$/i.test(m.canal)); };
  const canalEnvoi = (gid) => (ENVOI_WHATSAPP && aWhatsApp(gid) ? canaux.get(gid) || dernierCanal(gid) : 'SMS');
  const CLE_BUDDY = 'widgetMessages.buddy';
  const buddy = { qui: null, vue: false, choix: false, collegues: null, colLecture: false, colErreur: '', liste: null, patients: 0, lecture: false, erreur: '', luA: 0, essaiA: 0, filtre: 'tous', recherche: '', lus: new Set(), nonLus: null, socket: null, ecouteA: 0 };
  try { const b = objet(JSON.parse(localStorage.getItem(CLE_BUDDY) || 'null')); if (UTILISATEUR.test(t(b.id, 18)) && t(b.nom, 120)) buddy.qui = { id: t(b.id, 18), nom: t(b.nom, 120) }; } catch { /* nobody kept */ }
  const prenom = (nom) => nom.split(' ')[0] || nom;
  const duBuddy = (gid) => (buddy.liste ? buddy.liste.find((c) => c.gid === gid) : null) || null;
  const trouver = (gid) => (etat.liste ? etat.liste.find((c) => c.gid === gid) : null) || etat.autres.get(gid) || duBuddy(gid);
  const enAttente = () => (buddy.liste || []).filter((c) => c.dernier && c.dernier.entrant).length;
  // What the second mark counts: the colleague's customers the service says have something unread.
  const nonLuBuddy = (gid) => !!buddy.nonLus && buddy.nonLus.has(gid);
  const nbBuddy = () => (buddy.nonLus ? (buddy.liste || []).filter((c) => buddy.nonLus.has(c.gid)).length : 0);
  // "Unread" for the colleague's customers: the service says it on its notices channel to whoever subscribes with
  // their ids. The widget asks on a socket of its own, opened at the address of the page's one, so that what the
  // page itself subscribed to is left alone. Only listened to: nothing but the subscription is sent on it.
  const A_NOUS = Symbol.for('widgetMessages.aNous');
  // The service takes 500 ids at most in one subscription (seen on the real one): one socket per 500 customers.
  const LOT = 500;
  function fermerEcoute() {
    const tous = buddy.socket || [];
    buddy.socket = null;
    for (const ws of tous) try { ws.close(); } catch { /* already closed */ }
  }
  const ecouteCoupee = () => !buddy.socket || !buddy.socket.length || buddy.socket.some((ws) => ws.readyState > 1);
  async function rafraichirBuddy(gid) {
    const socket = canal();
    const conv = duBuddy(gid);
    if (!socket || !conv) return;
    // Told of a new message: an answer that brings nothing newer may be the one of an earlier question, asked again once.
    const lire = async () => { const p = await avecCanal(socket, (historique) => historique(gid, 3, 0, 4000)).catch(() => null); return p ? (Array.isArray(p.messages) ? p.messages : []).slice(0, 40).map(message).filter(Boolean).sort((a, b) => b.t - a.t)[0] || null : null; };
    let m = await lire();
    if (!m || (conv.dernier && m.t <= conv.dernier.t)) { await pause(1500); m = await lire(); }
    if (!m || !buddy.liste || !buddy.liste.includes(conv)) return;
    if (!conv.dernier || m.t >= conv.dernier.t) conv.dernier = m;
    etat.fils.delete(gid);
    buddy.liste = [conv, ...buddy.liste.filter((c) => c !== conv)];
    if (etat.ouvert && buddy.vue && !etat.conv) dessiner();
  }
  function ecouterBuddy() {
    fermerEcoute();
    const page = window[CLE] && window[CLE].notifs;
    const gids = (buddy.liste || []).map((c) => c.gid);
    buddy.ecouteA = page ? Date.now() : Date.now() - 45000;
    if (!page || typeof page.url !== 'string' || !page.url.startsWith(`${BASE}notifications`) || !gids.length) return;
    const ouverts = [];
    buddy.socket = ouverts;
    for (let i = 0; i < gids.length; i += LOT) ecouterLot(page.url, gids.slice(i, i + LOT), ouverts);
  }
  function ecouterLot(adresse, gids, ouverts) {
    let ws;
    try { ws = new WebSocket(adresse); ws[A_NOUS] = true; } catch { return; }
    ouverts.push(ws);
    const abonner = () => { try { ws.send(JSON.stringify({ event: 'subscribe', payload: { accountGids: gids } })); } catch { /* closed meanwhile */ } };
    ws.addEventListener('message', (e) => {
      if (buddy.socket !== ouverts || typeof e.data !== 'string' || e.data.length > 500000 || !e.data.startsWith('{"event":"unread_update"')) return;
      let p;
      try { p = objet(objet(JSON.parse(e.data)).payload); } catch { return; }
      if (!buddy.nonLus) buddy.nonLus = new Set();
      // A snapshot says everything about the customers of this socket, and nothing about the others.
      if (p.snapshot === true) for (const g of gids) buddy.nonLus.delete(g);
      for (const v of (Array.isArray(p.results) ? p.results : []).slice(0, 700)) {
        const gid = t(objet(v).accountGid, 80);
        if (!duBuddy(gid)) continue;
        if (v.hasUnread === true) { buddy.nonLus.add(gid); if (p.snapshot !== true) void rafraichirBuddy(gid); } else if (v.hasUnread === false) buddy.nonLus.delete(gid);
      }
      pastilleBuddy();
      if (etat.ouvert && (buddy.vue || (etat.conv && duBuddy(etat.conv)))) dessiner(false);
    });
    if (ws.readyState === 1) abonner(); else ws.addEventListener('open', abonner, { once: true });
  }
  function pastilleBuddy() {
    const n = buddy.qui && buddy.liste ? nbBuddy() : 0;
    compteurBuddy.textContent = n > 99 ? '99+' : String(n);
    compteurBuddy.hidden = !buddy.qui || n === 0;
    bouton.title = buddy.qui ? `Messages (Alt+Maj+M) · Buddy ${prenom(buddy.qui.nom)} : ${n} patient${n > 1 ? 's' : ''} non lu${n > 1 ? 's' : ''}` : 'Messages (Alt+Maj+M)';
  }
  async function lireBuddy() {
    const qui = buddy.qui;
    if (!qui || buddy.lecture) return;
    buddy.lecture = true; buddy.erreur = ''; buddy.essaiA = Date.now();
    if (etat.ouvert) dessiner();
    const r = await lirePipe(qui.id).catch(() => ({ ok: false, msg: 'Lecture impossible : recharge Salesforce (F5).' }));
    buddy.lecture = false;
    // The colleague changed, or the mode was left, while reading.
    if (buddy.qui !== qui) return;
    if (r.ok) {
      for (const c of buddy.liste || []) etat.fils.delete(c.gid);
      buddy.liste = r.conversations; buddy.patients = r.patients; buddy.luA = Date.now();
      ecouterBuddy();
    } else buddy.erreur = r.msg;
    pastilleBuddy();
    if (etat.ouvert) dessiner(false);
  }
  async function chargerCollegues() {
    if (buddy.colLecture || buddy.collegues) return;
    buddy.colLecture = true; buddy.colErreur = '';
    dessiner();
    const r = await lireCollegues().catch(() => ({ ok: false, msg: 'Lecture impossible : recharge Salesforce (F5).' }));
    buddy.colLecture = false;
    if (r.ok) buddy.collegues = r.collegues; else buddy.colErreur = r.msg;
    dessiner();
  }
  function choisirBuddy(qui) {
    for (const c of buddy.liste || []) etat.fils.delete(c.gid);
    fermerEcoute();
    buddy.nonLus = null;
    buddy.qui = qui; buddy.liste = null; buddy.patients = 0; buddy.erreur = ''; buddy.luA = 0; buddy.choix = false; buddy.lus = new Set(); buddy.recherche = ''; buddy.filtre = 'tous';
    buddy.vue = !!qui;
    try { if (qui) localStorage.setItem(CLE_BUDDY, JSON.stringify(qui)); else localStorage.removeItem(CLE_BUDDY); } catch { /* not kept */ }
    pastilleBuddy();
    dessiner();
    if (qui) void lireBuddy();
  }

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
  const parDate = (a, b) => (a.dernier && b.dernier ? b.dernier.t - a.dernier.t : a.dernier ? -1 : b.dernier ? 1 : a.nom.localeCompare(b.nom, 'fr'));
  const passe = (c) => {
    if (etat.filtre === 'nonlus' && !estNeuf(c)) return false;
    const q = plat(etat.recherche.trim());
    return !q || plat(`${c.nom} ${c.dernier ? c.dernier.texte : ''}`).includes(q);
  };
  // The filter says how many new messages, as the round mark does; "Tous" says how many customers.
  const compte = (f) => (f === 'nonlus' ? [...(etat.liste || []), ...horsDeLaListe()].reduce((n, c) => n + nouveaux(c.gid), 0) : (etat.liste || []).length + horsDeLaListe().length);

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
    const gids = [...clients().map((e) => t(objet(e.customer).gid, 80)), ...(etat.liste || []).map((c) => c.gid)];
    for (const gid of gids) {
      if (!gid || connus.has(gid)) continue;
      connus.add(gid);
      const marque = allumees.has(gid) || signales.has(gid);
      if (marque && !marques.has(gid)) { marques.add(gid); if (!neufs.has(gid) && !vusIci.has(gid)) recompter(gid); }
      // Marked then unmarked (card and service): read in the Message Center.
      else if (!marque && marques.delete(gid)) lu(gid);
      n += nouveaux(gid);
    }
    for (const g of horsEcrits.keys()) if (!connus.has(g)) n += neufs.get(g) || 0;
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
    if (!socket || etat.lecture || etat.filLecture || buddy.lecture) { setTimeout(() => void compter(gid), 1500); return; }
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
    const enVue = etat.ouvert && etat.conv === gid && !(trouver(gid) || {}).buddy;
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

  // A customer the page does not follow yet (an opportunity converted after the Kanban was loaded is in neither its
  // list nor its subscription): no notice ever comes for it, so its conversation is read again while it is shown.
  const suiviParLaPage = (gid) => clients().some((e) => t(objet(e.customer).gid, 80) === gid);
  const auKanban = (gid) => suiviParLaPage(gid) || tous('c-rs-customer-kanban-card').some((k) => t(objet(k.cardData).accountGID, 80) === gid);
  let filRelu = 0;
  async function rafraichirFil(gid) {
    const socket = canal();
    const fil = etat.fils.get(gid);
    if (!socket || !fil || etat.lecture || etat.filLecture || buddy.lecture || Date.now() - filRelu < 3000) return;
    filRelu = Date.now();
    const p = await avecCanal(socket, (historique) => historique(gid, 20, 0, 6000)).catch(() => null);
    if (!p || etat.fils.get(gid) !== fil) return;
    const recents = (Array.isArray(p.messages) ? p.messages : []).slice(0, 40).map(message).filter(Boolean);
    const connus = new Set(fil.messages.map((m) => m.id).filter(Boolean));
    const nouveaux = recents.filter((m) => m.id && !connus.has(m.id));
    if (!nouveaux.length) return;
    const ids = new Set(recents.map((m) => m.id).filter(Boolean));
    const plusVieux = Math.min(...recents.map((m) => m.t));
    fil.messages = [...fil.messages.filter((m) => m.id && !ids.has(m.id) && m.t < plusVieux), ...recents].sort((a, b) => a.t - b.t);
    const c = trouver(gid);
    if (c) { c.dernier = fil.messages[fil.messages.length - 1] || c.dernier; c.repondu = true; }
    const enVue = etat.ouvert && etat.conv === gid;
    if (enVue && c && !c.buddy && nouveaux.some((m) => m.entrant)) { noterLu(gid); marquerLu(gid); }
    if (enVue) dessiner(true);
  }
  // The conversation on show: "outside your Kanban" is taken back as soon as the page knows the customer, and a
  // customer the page does not follow is read again.
  function suivreFil() {
    if (!etat.ouvert || !etat.conv) return;
    const c = trouver(etat.conv);
    if (!c || c.buddy) return;
    if (c.hors && auKanban(c.gid)) { c.hors = false; dessiner(false); }
    if (!suiviParLaPage(c.gid)) void rafraichirFil(c.gid);
  }

  // A customer who writes without a line in the Message Center's list (that list does not hold every customer of the
  // Kanban, nor any customer outside it) had no line in the widget's list either: once read, it vanished. Kept in
  // memory only (30 at most), until the page is reloaded: nothing is written to storage (what 2.1.2 kept is erased).
  // Their name is read from Salesforce.
  const HORS_MAX = 30;
  const horsEcrits = new Map();
  try { localStorage.removeItem('widgetMessages.horsKanban'); } catch { /* nothing to erase */ }
  const REQUETE_HORS = 'query hors($gid: String) { uiapi { query { Account(where: { GID__c: { eq: $gid } }, first: 1) { edges { node { Id Name { value } Salutation { value } GID__c { value } } } } } } }';
  const horsEnCours = new Set();
  async function chargerHors(gid) {
    if (horsEnCours.has(gid)) return;
    horsEnCours.add(gid);
    try {
      let c = etat.autres.get(gid);
      if (!c) {
        const rep = objet(await aura('c.aura://RecordUiController.executeGraphQL', { queryInput: { operationName: 'hors', query: REQUETE_HORS, variables: { gid } } }));
        const lignes = objet(objet(objet(objet(rep.data).uiapi).query).Account).edges;
        const n = objet(objet(Array.isArray(lignes) ? lignes[0] : null).node);
        const id = t(n.Id, 18);
        if (t(objet(n.GID__c).value, 80) !== gid) return;
        c = { gid, nom: t(objet(n.Name).value, 120).replace(/\s+/g, ' ').trim() || 'Sans nom', civilite: t(objet(n.Salutation).value, 20), nonLu: false, oppId: COMPTE.test(id) ? id : '', dernier: null, repondu: false, hors: !auKanban(gid) };
        if (!etat.autres.has(gid)) etat.autres.set(gid, c); else c = etat.autres.get(gid);
      }
      c.hors = !auKanban(gid);
      // Not while another reading is under way on the socket (their answers would be mixed up).
      for (let i = 0; i < 40 && (etat.lecture || etat.filLecture || buddy.lecture); i += 1) await new Promise((r) => setTimeout(r, 500));
      const socket = canal();
      if (socket && !etat.lecture) await derniers(socket, [c]).catch(() => null);
      if (etat.ouvert && !etat.conv) dessiner();
    } finally { horsEnCours.delete(gid); }
  }
  function ecritHors(gid) {
    if (!GID.test(gid) || suiviParLaPage(gid)) return;
    horsEcrits.set(gid, Date.now());
    for (const [g] of [...horsEcrits].sort((a, b) => b[1] - a[1]).slice(HORS_MAX)) horsEcrits.delete(g);
    void chargerHors(gid);
  }
  // The ones of the list: still outside the Kanban, name known.
  const horsDeLaListe = () => [...horsEcrits.keys()].filter((g) => !suiviParLaPage(g) && !(etat.liste || []).some((c) => c.gid === g)).map((g) => etat.autres.get(g)).filter(Boolean);
  const horsAcharger = () => { for (const g of horsEcrits.keys()) if (!suiviParLaPage(g)) void chargerHors(g); };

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
      if (m.direction === 'INBOUND') { signales.add(t(m.customerGid, 80)); recompter(t(m.customerGid, 80)); ecritHors(t(m.customerGid, 80)); }
      return;
    }
    for (const v of (Array.isArray(p.results) ? p.results : []).slice(0, 500)) {
      const gid = t(objet(v).accountGid, 80);
      if (!GID.test(gid)) continue;
      if (v.hasUnread === true) { signales.add(gid); ecritHors(gid); vuCartes.quand = 0; if (!(etat.ouvert && etat.conv === gid && p.snapshot === true)) recompter(gid); }
      else if (v.hasUnread === false && (neufs.has(gid) || marques.has(gid) || signales.has(gid))) { marques.delete(gid); vuCartes.gids.delete(gid); lu(gid); const c = etat.liste ? etat.liste.find((x) => x.gid === gid) : null; if (c) c.nonLu = false; pastille(); if (etat.ouvert && !etat.conv) dessiner(); }
    }
  }
  // Both sockets of the Message Center are listened to as soon as they are known, and again when the page opens new ones.
  const branches = new WeakSet();
  const brancher = () => {
    const s = window[CLE];
    for (const socket of s ? [s.messages, s.notifs] : []) if (socket && !socket[Symbol.for('widgetMessages.aNous')] && !branches.has(socket)) { branches.add(socket); socket.addEventListener('message', surArrivee); }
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
  function listeVoulue() { if (etat.ouvert && !buddy.vue && !etat.liste && !etat.lecture && !etat.erreur && !etat.pasPret) void relire(); }

  async function relire() {
    if (etat.lecture) return;
    etat.lecture = true; etat.erreur = ''; etat.pasPret = false;
    dessiner();
    const r = await lireListe().catch(() => ({ ok: false, msg: 'Lecture impossible : recharge Salesforce (F5).' }));
    etat.lecture = false;
    if (r.ok) { etat.liste = r.conversations; etat.luA = Date.now(); etat.fils = new Map(); horsAcharger(); } else if (r.pasPret) etat.pasPret = true; else etat.erreur = r.msg;
    pastille();
    dessiner();
  }

  async function ouvrirFil(gid, page) {
    if (etat.conv !== gid) { etat.envoiErreur = ''; mod.ouvert = false; mod.creation = null; mod.aSupprimer = null; }
    etat.conv = gid; etat.filErreur = '';
    const ouvert = trouver(gid);
    // Opened here is read everywhere, as when the Message Center opens a conversation.
    // A colleague's conversation (buddy mode) is only looked at: the colleague keeps the notification.
    const deBuddy = !!(ouvert && ouvert.buddy);
    if (page === 0 && !deBuddy) { marquerLu(gid); if (ouvert) ouvert.nonLu = false; }
    if (!deBuddy) vuIci(gid);
    const connu = etat.fils.get(gid);
    if (ouvert && ouvert.hors && auKanban(gid)) ouvert.hors = false;
    // Shown at once from what is known, then read again: a message may have come without any notice.
    if (connu && page === 0) { dessiner(); if (!deBuddy) setTimeout(() => void rafraichirFil(gid), 300); return; }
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
    // A variable left unfilled never reaches a customer.
    if (VAR_RESTANTE.test(texte)) { etat.envoiErreur = `À compléter avant l’envoi : ${texte.match(VAR_RESTANTE)[0]}`; dessiner(false); return; }
    etat.envoi = conv.gid; etat.envoiErreur = '';
    dessiner(false);
    const parOu = canalEnvoi(conv.gid);
    const r = await envoyerSms(conv.gid, texte, parOu);
    etat.envoi = null;
    if (r.ok) {
      // Taken by the service: shown at once; the next reading brings its real state.
      const m = { id: '', texte, t: Date.now(), entrant: false, canal: parOu, statut: 'SENT' };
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
      // Always by the time of the last message, newest first, whatever changed since the list was read; the ones
      // without a message last, by name.
      const horsVus = horsDeLaListe().filter((c) => !etat.liste.some((x) => x.gid === c.gid));
      const visibles = [...etat.liste, ...horsVus].sort(parDate).filter(passe);
      for (const c of visibles) {
        const l = el('button', `ligne${c.hors ? ' hors' : ''}${estNeuf(c) ? ' nonlu' : ''}${c.dernier && estWa(c.dernier.canal) ? ' wa' : ''}`, null, { type: 'button' });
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
    outils.append(ongletsQui(), champ, filtres);
    remplir();
    const pied = el('div', 'pied', 'Clique sur un patient pour lire ses messages et lui répondre.');
    pied.append(el('span', 'version', `v${VERSION}`, { title: 'Version du widget chargée dans cette page' }));
    const signaler = el('button', 'signaler', 'Un bug ? Une idée ?', { type: 'button', title: 'Signaler un bug du widget ou demander une amélioration' });
    signaler.addEventListener('click', () => { etat.retour.ouvert = true; etat.retour.fait = false; dessiner(); });
    pied.append(el('br'), signaler);
    return [tete, outils, corps, pied];
  }

  // Mine, or a colleague's: one row at the top of the list.
  function ongletsQui() {
    const rang = el('div', 'qui', null, { role: 'group', 'aria-label': 'Messages de qui' });
    const moi = el('button', `onglet${buddy.vue ? '' : ' actif'}`, 'Mes messages', { type: 'button', 'aria-pressed': String(!buddy.vue) });
    moi.addEventListener('click', () => { buddy.vue = false; buddy.choix = false; dessiner(); listeVoulue(); });
    const n = buddy.qui && buddy.liste ? nbBuddy() : 0;
    const lui = el('button', `onglet de-buddy${buddy.vue ? ' actif' : ''}`, buddy.qui ? `Buddy : ${prenom(buddy.qui.nom)}` : 'Buddy mode', { type: 'button', 'aria-pressed': String(buddy.vue), title: buddy.qui ? `Les messages de ${buddy.qui.nom}` : 'Voir les messages d’un collègue que tu remplaces' });
    if (n) lui.append(el('i', '', String(n)));
    lui.addEventListener('click', () => {
      buddy.vue = true;
      if (!buddy.qui) { buddy.choix = true; void chargerCollegues(); }
      else if (!buddy.lecture && (!buddy.liste || Date.now() - buddy.luA > 60000)) void lireBuddy();
      dessiner();
    });
    rang.append(moi, lui);
    return rang;
  }

  function vueBuddyDom() {
    const b = buddy;
    const choisit = b.choix || !b.qui;
    const tete = el('div', 'tete de-buddy');
    const titre = el('h2', '', choisit ? 'Buddy mode' : `Messages de ${prenom(b.qui.nom)}`);
    titre.append(el('small', '', choisit ? 'Choisis le collègue que tu remplaces' : b.lecture ? 'Lecture de ses conversations…' : b.liste ? `${b.liste.length} conversation${b.liste.length > 1 ? 's' : ''} · ${b.patients} patients · lu à ${heure(b.luA)}` : ''));
    const relireB = el('button', 'rond', '↻', { type: 'button', title: 'Relire ses messages', 'aria-label': 'Relire ses messages' });
    relireB.disabled = b.lecture || choisit;
    relireB.addEventListener('click', () => void lireBuddy());
    const fermerB = el('button', 'rond', '✕', { type: 'button', title: 'Fermer (Échap)', 'aria-label': 'Fermer' });
    fermerB.addEventListener('click', () => basculer(false));
    tete.append(titre, relireB, fermerB);

    const outils = el('div', 'outils');
    outils.append(ongletsQui());
    const corps = el('div', 'corps');
    const pied = el('div', 'pied', 'Buddy mode : lecture seule. Rien n’est marqué lu sans ton clic.');
    pied.append(el('span', 'version', `v${VERSION}`, { title: 'Version du widget chargée dans cette page' }));
    if (choisit) {
      if (b.colLecture) corps.append(el('div', 'barre'), el('div', 'barre'), el('div', 'barre courte'));
      else if (b.colErreur) {
        const i = el('p', 'info', b.colErreur);
        const encore = el('button', '', 'Réessayer', { type: 'button' });
        encore.addEventListener('click', () => void chargerCollegues());
        i.append(el('br'), encore);
        corps.append(i);
      } else {
        const plusieurs = new Set((b.collegues || []).map((c) => c.equipe)).size > 1;
        let equipe = null;
        for (const c of b.collegues || []) {
          if (plusieurs && c.equipe !== equipe) { equipe = c.equipe; corps.append(el('div', 'jour', equipe)); }
          const l = el('button', `ligne collegue${b.qui && b.qui.id === c.id ? ' nonlu' : ''}`, null, { type: 'button' });
          l.append(el('span', 'avatar', initiales(c.nom)), el('span', 'nom', c.nom, { title: c.nom }), el('span', 'apercu', b.qui && b.qui.id === c.id ? 'Ton buddy en ce moment' : 'Voir ses messages'));
          l.addEventListener('click', () => choisirBuddy({ id: c.id, nom: c.nom }));
          corps.append(l);
        }
        if (b.collegues && !b.collegues.length) corps.append(el('p', 'info', 'Aucun collègue trouvé dans ton équipe.'));
      }
      if (b.qui) {
        const bandeau = el('div', 'bandeau-buddy');
        const garder = el('button', '', 'Annuler', { type: 'button' });
        garder.addEventListener('click', () => { b.choix = false; dessiner(); });
        bandeau.append(el('span', '', `Buddy actuel : ${b.qui.nom}`), garder);
        outils.append(bandeau);
      }
      return [tete, outils, corps, pied];
    }
    const bandeau = el('div', 'bandeau-buddy');
    const changer = el('button', '', 'Changer', { type: 'button', title: 'Choisir un autre collègue' });
    changer.addEventListener('click', () => { b.choix = true; void chargerCollegues(); dessiner(); });
    const arreter = el('button', '', 'Arrêter', { type: 'button', title: 'Quitter le buddy mode' });
    arreter.addEventListener('click', () => choisirBuddy(null));
    bandeau.append(el('span', '', `Tu regardes les messages de ${b.qui.nom}.`), changer, arreter);
    const passeB = (c) => {
      if (b.filtre === 'attente' && !(c.dernier && c.dernier.entrant)) return false;
      if (b.filtre === 'nonlus' && !nonLuBuddy(c.gid)) return false;
      const q = plat(b.recherche.trim());
      return !q || plat(`${c.nom} ${c.dernier ? c.dernier.texte : ''}`).includes(q);
    };
    const remplir = () => {
      corps.replaceChildren();
      if (b.erreur && !b.liste) {
        const i = el('p', 'info', b.erreur);
        const encore = el('button', '', 'Réessayer', { type: 'button' });
        encore.addEventListener('click', () => void lireBuddy());
        i.append(el('br'), encore);
        corps.append(i);
        return;
      }
      if (!b.liste) { corps.append(el('div', 'barre'), el('div', 'barre'), el('div', 'barre courte'), el('p', 'info', 'La lecture de ses conversations peut prendre jusqu’à une minute.')); return; }
      const visibles = [...b.liste].sort(parDate).filter(passeB);
      for (const c of visibles) {
        const attend = c.dernier.entrant;
        const neuf = nonLuBuddy(c.gid);
        const l = el('button', `ligne${neuf ? ' nonlu' : ''}`, null, { type: 'button' });
        l.append(el('span', 'avatar', initiales(c.nom)), el('span', 'nom', c.nom, { title: c.nom }), el('span', 'quand', quandCourt(c.dernier.t)),
          el('span', 'apercu', `${attend ? '' : `${prenom(b.qui.nom)} : `}${c.dernier.texte.replace(/\s+/g, ' ') || 'Message sans texte'}`, { title: c.dernier.texte }));
        if (neuf) l.append(el('span', 'point', null, { role: 'img', 'aria-label': 'Non lu' }));
        l.addEventListener('click', () => void ouvrirFil(c.gid, 0));
        corps.append(l);
      }
      if (!visibles.length) corps.append(el('p', 'info', b.liste.length ? 'Aucune conversation avec ce filtre.' : 'Aucun message échangé avec ses patients.'));
    };
    const champ = el('input', 'recherche', null, { type: 'search', placeholder: 'Chercher un patient, un mot…', 'aria-label': 'Chercher dans ses messages' });
    champ.value = b.recherche;
    champ.addEventListener('input', () => { b.recherche = champ.value; remplir(); });
    const filtres = el('div', 'filtres', null, { role: 'group', 'aria-label': 'Filtrer' });
    for (const [cle, libelle, n] of [['tous', 'Tous', (b.liste || []).length], ['nonlus', 'Non lus', nbBuddy()], ['attente', 'Sans réponse', enAttente()]]) {
      const f = el('button', `filtre${b.filtre === cle ? ' actif' : ''}`, libelle, { type: 'button', 'aria-pressed': String(b.filtre === cle) });
      f.append(el('i', '', String(n)));
      f.addEventListener('click', () => { b.filtre = cle; dessiner(); });
      filtres.append(f);
    }
    outils.append(bandeau, champ, filtres);
    remplir();
    return [tete, outils, corps, pied];
  }

  /* ───────────── Templates: variables filled from Salesforce, as Cockpit does for its e-mails ───────────── */
  // What a template may hold, offered as one-click chips when writing it. Two for now: the customer's first name and
  // last name. They are read when the template is used, for the customer of the open conversation only, and land in
  // the reply field: nothing is sent by a template.
  const VARIABLES = [
    ['{{prénom}}', 'Prénom du patient', 'Lu sur son compte Salesforce — ex. « Alice »'],
    ['{{nom}}', 'Nom du patient', 'Nom de famille lu sur son compte Salesforce — ex. « Essai »'],
  ];
  const VAR_FICHE = /\{\{\s*(pr[e\u00e9]nom|nom|voornaam|achternaam)\s*\}\}/i;
  const VAR_RESTANTE = /\{\{[^{}]{1,40}\}\}/;
  const REQUETE_MODELE = 'query modele($gid: String) { uiapi { query { Account(where: { GID__c: { eq: $gid } }, first: 1) { edges { node { Id FirstName { value } LastName { value } } } } } } }';
  /** The first and last name of one customer, from its Salesforce account; null when Salesforce did not answer. */
  async function donneesModele(conv) {
    const rep = objet(await aura('c.aura://RecordUiController.executeGraphQL', { queryInput: { operationName: 'modele', query: REQUETE_MODELE, variables: { gid: conv.gid } } }));
    const lignes = objet(objet(objet(objet(rep.data).uiapi).query).Account).edges;
    if (!Array.isArray(lignes) || !lignes[0]) return null;
    const n = objet(objet(lignes[0]).node);
    const v = (o) => t(objet(o).value, 80).replace(/\s+/g, ' ').trim();
    return { prenom: v(n.FirstName), nom: v(n.LastName) };
  }
  /** A template's text for one customer. A variable without a value stays as written, to be completed by hand. */
  function remplirModele(texte, conv, d) {
    const valeurs = [
      [/\{\{\s*(pr[e\u00e9]nom|voornaam)\s*\}\}/gi, d && d.prenom],
      [/\{\{\s*(nom|achternaam)\s*\}\}/gi, d && d.nom],
      // Templates written before the variables: {nom} is the title and full name the Message Center shows.
      [/(?<!\{)\{(nom|naam|name)\}(?!\})/gi, `${conv.civilite ? `${conv.civilite} ` : ''}${conv.nom}`],
    ];
    let sortie = texte;
    for (const [motif, valeur] of valeurs) if (valeur) sortie = sortie.replace(motif, () => valeur);
    return sortie;
  }

  /** The tray of the adviser's templates: one click puts a text in the reply, which is still sent by hand. */
  function tiroirModeles(conv) {
    const tiroir = el('div', 'modeles');
    const c = mod.creation;
    if (c) {
      const nom = el('input', 'mod-nom', null, { type: 'text', maxlength: '40', placeholder: 'Nom du modèle', 'aria-label': 'Nom du modèle' });
      nom.value = c.nom;
      const texte = el('textarea', 'mod-texte', null, { rows: '3', maxlength: String(MAX_SMS), placeholder: 'Texte du modèle', 'aria-label': 'Texte du modèle' });
      texte.value = c.texte;
      const garder = el('button', 'mod-garder', 'Enregistrer', { type: 'button' });
      const pret = () => { garder.disabled = !nom.value.trim() || !texte.value.trim(); };
      pret();
      nom.addEventListener('input', () => { c.nom = nom.value; pret(); });
      texte.addEventListener('input', () => { c.texte = texte.value; pret(); });
      garder.addEventListener('click', () => {
        const neuf = { id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, nom: c.nom.trim().slice(0, 40), texte: c.texte.trim().slice(0, MAX_SMS) };
        if (!neuf.nom || !neuf.texte) return;
        const avant = modeles;
        modeles = [...modeles, neuf].slice(0, MAX_MODELES);
        if (!garderModeles()) { modeles = avant; mod.erreur = 'Le navigateur a refusé d’enregistrer ce modèle.'; } else { mod.creation = null; mod.erreur = ''; }
        dessiner(false);
      });
      const annuler = el('button', 'mod-annuler', 'Annuler', { type: 'button' });
      annuler.addEventListener('click', () => { mod.creation = null; mod.erreur = ''; dessiner(false); });
      // One click writes a variable where the cursor is.
      const vars = el('div', 'mod-vars');
      vars.append(el('span', 'titre', 'Variables remplies depuis Salesforce :'));
      const poser = (bout) => { const a = texte.selectionStart ?? texte.value.length, b = texte.selectionEnd ?? a; texte.value = (texte.value.slice(0, a) + bout + texte.value.slice(b)).slice(0, MAX_SMS); c.texte = texte.value; pret(); texte.focus(); texte.setSelectionRange(a + bout.length, a + bout.length); };
      for (const [bout, nomVar, aide] of VARIABLES) { const b = el('button', 'mod-var', nomVar, { type: 'button', title: `${bout} : ${aide}` }); b.addEventListener('click', () => poser(bout)); vars.append(b); }
      const actions = el('div', 'mod-actions');
      actions.append(el('span', mod.erreur ? 'aide alerte' : 'aide', mod.erreur || 'Jamais de vrai nom dans un modèle : les variables s’en chargent.'), annuler, garder);
      tiroir.append(nom, texte, vars, actions);
      return tiroir;
    }
    if (!modeles.length) tiroir.append(el('p', 'vide', 'Aucun modèle pour l’instant. Écris un message que tu envoies souvent, puis enregistre-le ici : il sera prêt en un clic.'));
    for (const m of modeles) {
      const ligne = el('div', 'mod-ligne');
      const choisir = el('button', 'mod-choisir', m.nom, { type: 'button', title: m.texte });
      choisir.disabled = !!mod.lecture;
      if (mod.lecture === m.id) choisir.textContent = `${m.nom} — lecture de la fiche…`;
      choisir.addEventListener('click', async () => {
        // The names are asked from Salesforce only when the template holds a variable.
        let d = null;
        if (VAR_FICHE.test(m.texte)) {
          mod.lecture = m.id; dessiner(false);
          d = await donneesModele(conv);
          mod.lecture = null;
          if (etat.conv !== conv.gid) { dessiner(false); return; }
        }
        const texte = remplirModele(m.texte, conv, d);
        const deja = etat.brouillons.get(conv.gid) || '';
        etat.brouillons.set(conv.gid, (deja.trim() ? `${deja.replace(/\s+$/, '')} ${texte}` : texte).slice(0, MAX_SMS));
        mod.ouvert = false;
        dessiner(false);
        const champ = panneau && panneau.querySelector('.saisie');
        if (champ) champ.focus();
      });
      const sur = mod.aSupprimer === m.id;
      const suppr = el('button', sur ? 'mod-suppr sur' : 'mod-suppr', sur ? 'Supprimer ?' : '×', { type: 'button', title: `Supprimer le modèle « ${m.nom} »`, 'aria-label': `Supprimer le modèle ${m.nom}` });
      suppr.addEventListener('click', () => {
        if (!sur) { mod.aSupprimer = m.id; dessiner(false); return; }
        modeles = modeles.filter((x) => x.id !== m.id);
        garderModeles();
        mod.aSupprimer = null;
        dessiner(false);
      });
      ligne.append(choisir, suppr);
      tiroir.append(ligne);
    }
    if (modeles.length < MAX_MODELES) {
      const nouveau = el('button', 'mod-nouveau', '+ Nouveau modèle', { type: 'button', title: 'Le texte en cours de saisie est repris' });
      nouveau.addEventListener('click', () => { mod.creation = { nom: '', texte: (etat.brouillons.get(conv.gid) || '').trim() }; mod.aSupprimer = null; dessiner(false); const n = panneau && panneau.querySelector('.mod-nom'); if (n) n.focus(); });
      tiroir.append(nouveau);
    }
    return tiroir;
  }

  function vueFilDom(conv, enBas) {
    const tete = el('div', 'tete');
    const retour = el('button', 'rond retour-liste', '←', { type: 'button', title: 'Retour à la liste', 'aria-label': 'Retour à la liste' });
    retour.addEventListener('click', () => { etat.conv = null; etat.envoiErreur = ''; dessiner(); listeVoulue(); });
    const titre = el('h2');
    const lien = el('button', 'nomlien', `${conv.civilite ? `${conv.civilite} ` : ''}${conv.nom}`, { type: 'button', title: `${conv.nom} : ouvrir son opportunité dans Salesforce` });
    lien.addEventListener('click', () => void ouvrirFiche(conv));
    titre.append(lien);
    titre.append(el('small', '', conv.buddy && buddy.qui ? `Buddy · patient de ${buddy.qui.nom}` : conv.hors ? 'Hors de ton Kanban' : conv.dernier && conv.dernier.entrant ? 'Attend ta réponse' : conv.dernier ? 'En attente du patient' : 'Aucun message'));
    const fermerB = el('button', 'rond fermer', '✕', { type: 'button', title: 'Fermer (Échap)', 'aria-label': 'Fermer' });
    fermerB.addEventListener('click', () => basculer(false));
    if (ancre && ancre.gid === conv.gid) tete.classList.add('du-patient');
    if (conv.buddy) tete.classList.add('de-buddy');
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
        const b = el('div', `bulle ${m.entrant ? 'recu' : 'envoye'}${estWa(m.canal) ? ' wa' : ''}`, m.texte || 'Message sans texte');
        const statut = !m.entrant && Object.hasOwn(STATUTS, m.statut) ? STATUTS[m.statut] : '';
        const pied = el('span', '', heure(m.t));
        // The channel is named on what is not an SMS; WhatsApp also has its own colours.
        if (estWa(m.canal)) pied.append(' · ', el('b', '', 'WhatsApp')); else if (m.canal && m.canal !== 'SMS') pied.append(` · ${m.canal}`);
        if (statut) pied.append(` · ${statut}`);
        b.append(pied);
        corps.append(b);
      }
      if (enBas) requestAnimationFrame(() => { corps.scrollTop = corps.scrollHeight; });
    }
    if (conv.buddy) {
      // Read only: no message leaves from here, and the colleague keeps the notification unless asked otherwise.
      const pied = el('div', 'pied ecrire de-buddy');
      const sous = el('div', 'sous');
      const fait = buddy.lus.has(conv.gid);
      const rien = !fait && !nonLuBuddy(conv.gid);
      const luB = el('button', '', fait ? 'Marqué lu ✓' : rien ? 'Déjà lu' : 'Marquer comme lu', { type: 'button', title: buddy.qui ? `Éteint la notification de ce patient, aussi chez ${buddy.qui.nom}` : '' });
      luB.disabled = fait || rien;
      luB.addEventListener('click', () => { buddy.lus.add(conv.gid); marquerLu(conv.gid); if (buddy.nonLus) buddy.nonLus.delete(conv.gid); pastilleBuddy(); dessiner(false); });
      const fiche = el('button', '', 'Ouvrir la fiche', { type: 'button', title: 'Ouvrir son opportunité dans Salesforce' });
      fiche.addEventListener('click', () => void ouvrirFiche(conv));
      sous.append(el('span', '', 'Buddy mode : lecture seule'), luB, fiche);
      pied.append(sous);
      return [tete, corps, pied];
    }
    // Writing: the text leaves only on the button (or Ctrl+Enter), to the customer named in the field.
    const pied = el('div', `pied ecrire${canalEnvoi(conv.gid) === 'WHATSAPP' ? ' wa' : ''}`);
    const enCours = etat.envoi === conv.gid;
    const champ = el('textarea', 'saisie', null, { rows: '2', maxlength: String(MAX_SMS), placeholder: `SMS à ${conv.nom}…`, 'aria-label': `Écrire un SMS à ${conv.nom}` });
    champ.value = etat.brouillons.get(conv.gid) || '';
    champ.disabled = enCours;
    const envoyerB = el('button', 'envoyer', enCours ? 'Envoi…' : 'Envoyer', { type: 'button', title: `Envoyer ce SMS à ${conv.nom} (Ctrl+Entrée)` });
    const pret = () => { envoyerB.disabled = !!etat.envoi || !champ.value.trim() || VAR_RESTANTE.test(champ.value); };
    pret();
    champ.addEventListener('input', () => { etat.brouillons.set(conv.gid, champ.value); pret(); });
    champ.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void envoyer(conv); } });
    envoyerB.addEventListener('click', () => void envoyer(conv));
    const saisir = el('div', 'saisir');
    saisir.append(champ, envoyerB);
    const sous = el('div', 'sous');
    const gauche = el('div', 'gauche');
    const parOu = canalEnvoi(conv.gid);
    // Honest about the channel: a customer who wrote by WhatsApp still gets an SMS from here for now.
    const note = parOu === 'WHATSAPP' ? 'Part par WhatsApp au patient' : dernierCanal(conv.gid) === 'WHATSAPP' ? 'Dernier message par WhatsApp : d’ici, la réponse part en SMS' : 'Part en SMS au patient';
    gauche.append(etat.envoiErreur ? el('span', 'alerte', etat.envoiErreur, { role: 'alert' }) : el('span', '', note));
    if (ENVOI_WHATSAPP && aWhatsApp(conv.gid)) {
      const choix = el('span', 'canal', null, { role: 'group', 'aria-label': 'Canal de la réponse' });
      for (const [v, nom] of [['SMS', 'SMS'], ['WHATSAPP', 'WhatsApp']]) {
        const b = el('button', v === 'WHATSAPP' ? 'wa' : '', nom, { type: 'button', 'aria-pressed': String(parOu === v) });
        b.addEventListener('click', () => { canaux.set(conv.gid, v); dessiner(false); });
        choix.append(b);
      }
      gauche.append(choix);
    }
    sous.append(gauche);
    const modB = el('button', 'mod-ouvrir', 'Modèles', { type: 'button', title: 'Tes modèles de message', 'aria-expanded': String(mod.ouvert) });
    modB.addEventListener('click', () => { mod.ouvert = !mod.ouvert; mod.creation = null; mod.aSupprimer = null; mod.erreur = ''; dessiner(false); });
    sous.append(modB);
    if (mod.ouvert) pied.append(tiroirModeles(conv));
    const fiche = el('button', '', 'Ouvrir la fiche', { type: 'button', title: 'Ouvrir son opportunité dans Salesforce' });
    fiche.addEventListener('click', () => void ouvrirFiche(conv));
    sous.append(fiche);
    pied.append(saisir, sous);
    return [tete, corps, pied];
  }

  let filAffiche = null;
  function dessiner(enBas = true) {
    if (!etat.ouvert) { if (panneau) { panneau.remove(); panneau = null; } return; }
    if (!panneau) { panneau = el('section', 'panneau', null, { role: 'dialog', 'aria-label': 'Messages', tabindex: '-1' }); racine.append(panneau); }
    // Focus stays in the widget when what held it is redrawn (Escape must keep working).
    const dedans = !!ombre.activeElement;
    const conv = etat.conv ? trouver(etat.conv) : null;
    const ancien = panneau.querySelector('.corps:not(.fil)');
    const defilement = !conv && ancien ? ancien.scrollTop : 0;
    // A conversation redrawn in place (a template chosen, the tray opened, a channel picked) stays where it was read,
    // measured from its last message: the foot of the panel may change height.
    const filAvant = conv && filAffiche === conv.gid ? panneau.querySelector('.corps.fil') : null;
    const duBas = filAvant ? filAvant.scrollHeight - filAvant.scrollTop - filAvant.clientHeight : null;
    filAffiche = conv ? conv.gid : null;
    const garderFocus = !conv && ombre.activeElement && ombre.activeElement.classList.contains('recherche');
    const garderSaisie = !!conv && ombre.activeElement && ombre.activeElement.classList.contains('saisie');
    const garderRetour = ombre.activeElement && ombre.activeElement.classList.contains('retour');
    const garderMod = ombre.activeElement ? ['mod-nom', 'mod-texte'].find((c) => ombre.activeElement.classList.contains(c)) : null;
    const enBuddy = buddy.vue && !conv && !etat.retour.ouvert;
    panneau.classList.toggle('vue-buddy', enBuddy);
    panneau.replaceChildren(...(etat.retour.ouvert && !conv ? vueRetourDom() : conv ? vueFilDom(conv, enBas) : enBuddy ? vueBuddyDom() : vueListeDom()));
    if (conv && !enBas && duBas !== null) {
      const fil = panneau.querySelector('.corps.fil');
      const remettre = () => { if (fil && fil.isConnected) fil.scrollTop = fil.scrollHeight - fil.clientHeight - duBas; };
      remettre(); requestAnimationFrame(remettre);
    }
    if (garderRetour && panneau.querySelector('.retour') && !etat.retour.envoi) panneau.querySelector('.retour').focus();
    if (!conv && !etat.retour.ouvert) { panneau.querySelector('.corps').scrollTop = defilement; if (garderFocus) panneau.querySelector('.recherche').focus(); }
    if (garderSaisie && !etat.envoi) panneau.querySelector('.saisie').focus();
    if (garderMod && panneau.querySelector(`.${garderMod}`)) panneau.querySelector(`.${garderMod}`).focus();
    if (dedans && !ombre.activeElement) panneau.focus();
    // The corner that resizes the panel; not where a host gave the panel its own place and size.
    if (!ancre) panneau.append(el('button', 'poignee', null, { type: 'button', title: 'Agrandir ou réduire la fenêtre (double-clic : taille d’origine)', 'aria-label': 'Redimensionner la fenêtre', tabindex: '-1' }));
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
    if (lire && ouvrir && !etat.lecture && !buddy.vue && (!etat.liste || Date.now() - etat.luA > 60000)) void relire();
    if (lire && ouvrir && buddy.vue && buddy.qui && !buddy.lecture && (!buddy.liste || Date.now() - buddy.luA > 60000)) void lireBuddy();
    if (ouvrir && panneau) panneau.focus();
  }

  // The bottom-right corner resizes the panel; a double click gives the default size back.
  let etire = null;
  racine.addEventListener('pointerdown', (e) => {
    const poignee = e.target instanceof Element ? e.target.closest('.poignee') : null;
    if (!poignee || e.button !== 0 || !panneau || ancre) return;
    e.preventDefault();
    etire = { x: e.clientX, y: e.clientY, l: panneau.offsetWidth, h: panneau.offsetHeight };
    try { poignee.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
  });
  racine.addEventListener('pointermove', (e) => {
    if (!etire) return;
    taille = { l: etire.l + e.clientX - etire.x, h: etire.h + e.clientY - etire.y };
    placer();
  });
  const finEtirer = () => {
    if (!etire) return;
    etire = null;
    if (!panneau) return;
    taille = { l: panneau.offsetWidth, h: panneau.offsetHeight };
    try { localStorage.setItem(CLE_TAILLE, JSON.stringify(taille)); } catch { /* not kept */ }
  };
  racine.addEventListener('pointerup', finEtirer);
  racine.addEventListener('pointercancel', finEtirer);
  window.addEventListener('pointerup', finEtirer, true);
  window.addEventListener('blur', finEtirer);
  racine.addEventListener('dblclick', (e) => {
    if (!(e.target instanceof Element) || !e.target.closest('.poignee')) return;
    taille = null;
    try { localStorage.removeItem(CLE_TAILLE); } catch { /* not kept */ }
    placer();
  });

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
  // The colleague's conversations are read again every five minutes while the buddy mode is on (a failed reading
  // is tried again after one minute).
  const buddyDu = () => !!buddy.qui && !buddy.lecture && !etat.lecture && Date.now() - buddy.luA > 300000 && Date.now() - buddy.essaiA > 60000;
  const tic = setInterval(() => { poser(); pastille(); suivreFil(); if (buddyDu()) void lireBuddy(); else if (buddy.qui && buddy.liste && !buddy.lecture && ecouteCoupee() && Date.now() - buddy.ecouteA > 60000) ecouterBuddy(); if (etat.ouvert && !etat.conv && !etat.retour.ouvert && !etat.lecture && etat.liste && Date.now() - etat.luA > 120000) void relire(); }, 20000);
  setTimeout(() => { if (!retire) pastille(); }, 4000);
  setTimeout(() => { if (!retire && buddy.qui) void lireBuddy(); }, 9000);
  window[INSTANCE] = () => {
    retire = true;
    clearInterval(tic);
    clearInterval(ecoute);
    fermerEcoute();
    veille.disconnect();
    try { const s = window[CLE]; if (s.auChangement === brancher) s.auChangement = null; for (const x of [s.messages, s.notifs]) if (x) x.removeEventListener('message', surArrivee); } catch { /* sockets gone */ }
    document.removeEventListener(BASCULE, surBascule);
    document.removeEventListener(DEMANDE, surDemande);
    document.removeEventListener('widget-messages:ouvrir', surOuvrir);
    document.removeEventListener('widget-messages:ancrer', surAncrer);
    document.removeEventListener('widget-messages:desancrer', desancrer);
    window.removeEventListener('resize', placer);
    window.removeEventListener('resize', placerPastille);
    window.removeEventListener('pointerup', finEtirer, true);
    window.removeEventListener('blur', finEtirer);
    hote.remove();
  };
})();
