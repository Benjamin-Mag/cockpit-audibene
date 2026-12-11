// Messages (le widget du Message Center, public/messages/) : le formulaire « Un bug ? Une idée ? » du panneau envoie
// son texte ici, et ce service worker le poste dans la feuille Google des retours, que seul son propriétaire lit.
// Rien d'autre ne passe par là : jamais une donnée de patient, seulement le texte écrit, le nom du conseiller et la
// version. Même logique que Widget Messages/extension/background.js, à garder identique.
const ORG = 'https://betterhearing.lightning.force.com/';
const RETOURS_URL = 'https://script.google.com/a/macros/audibene.fr/s/AKfycbz1xRuGmOsoUOUV6IjL1uzTE91GL6cpbNS3oHvCwn6yVNtv4RaACLcrQO_tGojVutoUmQ/exec';

type Retour = { type?: unknown; genre?: unknown; texte?: unknown; nom?: unknown; version?: unknown };
type Reponse = { ok: boolean; code: string };

/** Version du widget, suivie de l'extension qui le porte (« 0.10.0 CA1.1.25 »). */
function versionDite(v: unknown): string {
  const m = chrome.runtime.getManifest();
  const widget = typeof v === 'string' && /^\d{1,3}(\.\d{1,3}){1,2}$/.test(v) ? v : '?';
  return `${widget} ${m.name.split(/\s+/).map((x) => x[0]).join('').toUpperCase()}${m.version}`.slice(0, 20);
}

export function ecouterRetoursMessages(): void {
  let dernier = 0;
  chrome.runtime.onMessage.addListener((m: Retour | undefined, sender, repondre: (r: Reponse) => void) => {
    if (m?.type !== 'retour' || sender.id !== chrome.runtime.id || !String(sender.url ?? '').startsWith(ORG)) return undefined;
    const texte = typeof m.texte === 'string' ? m.texte.trim().slice(0, 2000) : '';
    if (!texte) { repondre({ ok: false, code: 'vide' }); return undefined; }
    if (Date.now() - dernier < 5000) { repondre({ ok: false, code: 'trop-vite' }); return undefined; }
    dernier = Date.now();
    const corps = { genre: m.genre === 'demande' ? 'demande' : 'bug', texte, nom: typeof m.nom === 'string' ? m.nom.slice(0, 120) : '', version: versionDite(m.version) };
    fetch(RETOURS_URL, { method: 'POST', credentials: 'include', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(corps) })
      .then((rep) => rep.text(), () => null)
      .then((t) => {
        if (t === null) { repondre({ ok: false, code: 'reseau' }); return; }
        let j: { ok?: unknown } | null = null;
        try { j = JSON.parse(t) as { ok?: unknown }; } catch { j = null; }
        repondre({ ok: j?.ok === true, code: 'refus' });
      });
    return true;
  });
}
