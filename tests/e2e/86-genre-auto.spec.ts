import { adresseCiviliteCompte, genreDepuisCivilite, genreDuCompte, lireGenreDuCompte, oublierCivilites } from '../../src/content/salesforce/civilite';
import { ONGLET, aller, expect, ouvrir, test, toast } from './outils';

// Benjamin (2026-12-17) : sur une Opportunité, le choix M. / Mme des mails doit se faire tout seul. Le titre de
// l'Opportunité ne porte pas la civilité : elle est lue sur le compte du patient, dans Salesforce même.
const ORG = 'https://exemple.lightning.force.com';
const OPP = '006000000000001AAA';
const reponse = (civilite: unknown) => ({ apiName: 'Opportunity', id: OPP, fields: { Account: { displayValue: 'Alice Essai', value: { apiName: 'Account', fields: { Salutation: { displayValue: civilite, value: civilite } } } } } });
const serveur = (corps: unknown, ok = true) => {
  const appels: { url: string; init: RequestInit }[] = [];
  const lire = async (url: string, init: RequestInit) => { appels.push({ url, init }); return { ok, json: async () => corps } as Response; };
  return { appels, lire };
};

test.describe('Genre du patient lu sur le compte (Opportunité)', () => {
  test.beforeEach(() => oublierCivilites());

  test('civilité → genre ; tout ce qui n’est pas sûr ne devine rien', () => {
    for (const v of ['Mme', 'Mme.', 'Madame', 'Mlle', 'Ms.', 'Mrs', ' mme ']) expect(genreDepuisCivilite(v), v).toBe('F');
    for (const v of ['M.', 'M', 'Monsieur', 'Mr.', 'mr']) expect(genreDepuisCivilite(v), v).toBe('M');
    for (const v of ['', ' ', 'Dr', 'Dr.', 'Me', 'Prof.', 'Mx', 'Famille']) expect(genreDepuisCivilite(v), v).toBeNull();
  });

  test('réponse de Salesforce : civilité du compte, vide, absente ou réponse inattendue', () => {
    expect(genreDuCompte(reponse('Mme'))).toBe('F');
    expect(genreDuCompte(reponse('M.'))).toBe('M');
    expect(genreDuCompte(reponse(null))).toBeNull();
    expect(genreDuCompte(reponse(''))).toBeNull();
    expect(genreDuCompte({ fields: { Account: { value: null } } })).toBeNull();
    expect(genreDuCompte({ fields: {} })).toBeNull();
    expect(genreDuCompte(null)).toBeNull();
    expect(genreDuCompte('Mme')).toBeNull();
  });

  test('la lecture ne part que vers l’organisation de la page, pour une Opportunité', () => {
    expect(adresseCiviliteCompte(ORG, OPP)).toBe(`${ORG}/services/data/v62.0/ui-api/records/${OPP}?optionalFields=Opportunity.Account.Salutation`);
    expect(adresseCiviliteCompte(ORG, OPP.slice(0, 15))).not.toBeNull();
    for (const origine of ['http://exemple.lightning.force.com', 'https://exemple.com', 'https://lightning.force.com.exemple.com', 'https://exemple.lightning.force.com/x', '']) expect(adresseCiviliteCompte(origine, OPP), origine).toBeNull();
    for (const id of ['', 'dom', '00Q000000000001AAA', '006000000000001AA', '006000000000001AAA/../x', '006000000000001?x=1']) expect(adresseCiviliteCompte(ORG, id), id).toBeNull();
  });

  test('une seule lecture par Opportunité, en lecture seule, avec la session de la page', async () => {
    const s = serveur(reponse('Mme'));
    expect(await Promise.all([lireGenreDuCompte(ORG, OPP, s.lire), lireGenreDuCompte(ORG, OPP, s.lire)])).toEqual(['F', 'F']);
    expect(await lireGenreDuCompte(ORG, OPP, s.lire)).toBe('F');
    expect(s.appels).toHaveLength(1);
    expect(s.appels[0].url).toBe(adresseCiviliteCompte(ORG, OPP));
    expect(s.appels[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin' });
    expect(s.appels[0].init.body).toBeUndefined();
  });

  test('civilité vide : rien de deviné, redemandée seulement plus tard', async () => {
    const s = serveur(reponse(null));
    const t0 = 1_000_000;
    expect(await lireGenreDuCompte(ORG, OPP, s.lire, t0)).toBeNull();
    expect(await lireGenreDuCompte(ORG, OPP, s.lire, t0 + 60_000)).toBeNull();
    expect(s.appels).toHaveLength(1);
    const corrige = serveur(reponse('M.'));
    expect(await lireGenreDuCompte(ORG, OPP, corrige.lire, t0 + 6 * 60_000)).toBe('M');
    expect(corrige.appels).toHaveLength(1);
  });

  test('Salesforce refuse, ne répond pas ou répond autre chose : pas de genre, pas d’erreur, nouvel essai à la lecture suivante', async () => {
    const refus = serveur({}, false);
    expect(await lireGenreDuCompte(ORG, OPP, refus.lire)).toBeNull();
    expect(await lireGenreDuCompte(ORG, OPP, async () => { throw new Error('réseau'); })).toBeNull();
    expect(await lireGenreDuCompte(ORG, OPP, async () => ({ ok: true, json: async () => { throw new Error('pas du JSON'); } }) as unknown as Response)).toBeNull();
    const s = serveur(reponse('Mme'));
    expect(await lireGenreDuCompte(ORG, OPP, s.lire)).toBe('F');
    const jamais = serveur(reponse('Mme'));
    expect(await lireGenreDuCompte('https://exemple.com', OPP, jamais.lire)).toBeNull();
    expect(await lireGenreDuCompte(ORG, '00Q000000000001AAA', jamais.lire)).toBeNull();
    expect(jamais.appels).toHaveLength(0);
  });

  const oppDe = async (page: any, genre: 'M' | 'F' | null) => {
    const p = await ouvrir(page, { onglet: ONGLET.opportunite });
    await expect(page.getByText('Bernard Test').first()).toBeVisible();
    await page.evaluate((g) => { Object.assign((window as any).__mock.FICHES[12], { genre: g, prenom: 'Alice', nom: 'Essai' }); }, genre);
    await page.getByRole('button', { name: 'Relire la fiche' }).first().click();
    await expect(page.getByText('Alice Essai').first()).toBeVisible();
    await aller(page, 'Mails');
    await page.getByRole('button', { name: /Relance CC1/ }).click();
    return p;
  };
  const choix = (page: any) => page.locator('.seg').filter({ hasText: 'Mme' }).first();

  test('Mails sur une Opportunité : Mme choisi tout seul, « depuis la fiche » ; un clic sur M. passe devant', async ({ page }) => {
    const p = await oppDe(page, 'F');
    const seg = choix(page);
    await expect(seg.getByRole('button', { name: 'Mme', exact: true })).toHaveClass(/\bon\b/);
    await expect(seg.locator('..').getByText('depuis la fiche')).toBeVisible();
    await expect(page.getByText('genre requis')).toHaveCount(0);
    await expect(page.locator('.preview').filter({ hasText: 'Bonjour Madame Alice Essai' }).first()).toBeVisible();
    await seg.getByRole('button', { name: 'M.', exact: true }).click();
    await expect(seg.getByRole('button', { name: 'M.', exact: true })).toHaveClass(/\bon\b/);
    await expect(seg.locator('..').getByText('depuis la fiche')).toHaveCount(0);
    await expect(page.locator('.preview').filter({ hasText: 'Bonjour Monsieur Alice Essai' }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Copier (objet + texte)' }).click();
    await toast(page, 'Message copié');
    expect(await p.presse()).toContain('Monsieur Alice Essai');
    expect(p.erreurs).toEqual([]);
  });

  test('Mails sur une Opportunité sans civilité : rien de choisi, « genre requis » et verrou comme avant', async ({ page }) => {
    await oppDe(page, null);
    const seg = choix(page);
    await expect(seg.locator('button.on')).toHaveCount(0);
    await expect(seg.locator('..').getByText('genre requis')).toBeVisible();
    await page.getByRole('button', { name: 'Copier (objet + texte)' }).click();
    await expect(page.locator('.toast.err')).toContainText('Choisis M. ou Mme');
  });
});
