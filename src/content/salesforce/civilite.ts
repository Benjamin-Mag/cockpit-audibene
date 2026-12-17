import type { Genre } from '../../shared/types';

/**
 * Genre du patient d'une Opportunité : son titre ne porte pas « M. » / « Mme », la civilité est sur le compte du patient.
 * Une seule lecture, dans Salesforce même (l'organisation de la page ouverte, session du conseiller, lecture seule) :
 * /ui-api/records/<id de l'Opportunité>?optionalFields=Opportunity.Account.Salutation. Rien n'est écrit, rien ne sort
 * de Salesforce. Civilité vide, inconnue ou illisible : aucun genre deviné, le choix M. / Mme reste à faire.
 */

/** Civilité Salesforce (M., Mme, Mr., Ms.…) → genre ; null quand elle ne dit rien de sûr (Dr, Me, vide…). */
export function genreDepuisCivilite(v: string): Genre {
  const s = v.trim().replace(/\.$/, '').toLowerCase();
  if (/^(mme|madame|mlle|mademoiselle|ms|mrs|miss)$/.test(s)) return 'F';
  if (/^(m|monsieur|mr)$/.test(s)) return 'M';
  return null;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** Réponse de /ui-api/records/<id>?optionalFields=Opportunity.Account.Salutation → genre. */
export function genreDuCompte(reponse: unknown): Genre {
  const civ = obj(obj(obj(obj(obj(obj(reponse).fields).Account).value).fields).Salutation);
  for (const v of [civ.value, civ.displayValue]) {
    const g = typeof v === 'string' ? genreDepuisCivilite(v) : null;
    if (g) return g;
  }
  return null;
}

const ID_OPP = /^006[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const ORG_LIGHTNING = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.lightning\.force\.com$/;

/**
 * Adresse de la lecture, ou null quand elle ne doit pas partir : identifiant qui n'est pas celui d'une Opportunité,
 * page hors de l'organisation Salesforce (Lightning, https). L'adresse est toujours celle de la page ouverte.
 */
export function adresseCiviliteCompte(origine: string, oppId: string): string | null {
  if (!ORG_LIGHTNING.test(origine) || !ID_OPP.test(oppId)) return null;
  return `${origine}/services/data/v62.0/ui-api/records/${oppId}?optionalFields=Opportunity.Account.Salutation`;
}

type Lire = (url: string, init: RequestInit) => Promise<Response>;

const DELAI_MS = 2500;
/** Une civilité absente est redemandée au bout de ce délai (elle a pu être corrigée dans Salesforce) ; un genre lu est gardé. */
const OUBLI_VIDE_MS = 5 * 60_000;
const lus = new Map<string, { genre: Genre; quand: number }>();
const enCours = new Map<string, Promise<Genre>>();

/** Genre d'après la civilité du compte du patient ; null si elle est vide, inconnue ou illisible. Ne lève jamais. */
export function lireGenreDuCompte(origine: string, oppId: string, lire: Lire = (u, i) => fetch(u, i), maintenant = Date.now()): Promise<Genre> {
  const url = adresseCiviliteCompte(origine, oppId);
  if (!url) return Promise.resolve(null);
  const connu = lus.get(oppId);
  if (connu && (connu.genre || maintenant - connu.quand < OUBLI_VIDE_MS)) return Promise.resolve(connu.genre);
  const deja = enCours.get(oppId);
  if (deja) return deja;
  const ctl = new AbortController();
  const minuteur = setTimeout(() => ctl.abort(), DELAI_MS);
  const lecture = lire(url, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: ctl.signal })
    .then(async (r) => {
      if (!r.ok) return null;
      const genre = genreDuCompte(await r.json());
      lus.set(oppId, { genre, quand: maintenant });
      return genre;
    })
    .catch(() => null)
    .finally(() => { clearTimeout(minuteur); enCours.delete(oppId); });
  enCours.set(oppId, lecture);
  return lecture;
}

/** Banc d'essai : repartir sans rien en mémoire. */
export function oublierCivilites(): void {
  lus.clear();
  enCours.clear();
}
