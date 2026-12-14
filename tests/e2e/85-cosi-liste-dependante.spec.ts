import { type Page, expect, test } from '@playwright/test';

// « Type d'appareil préféré » : liste dépendante de la Piste. En modification, Salesforce la grise tant que ses champs
// de contrôle ne sont pas réglés, et ceux-ci ne sont pas sur la page : le lien « Afficher toutes les dépendances » sous
// le champ ouvre la fenêtre « Modifier les dépendances » (listes de contrôle d'abord, le champ en dernier, « Appliquer »).
// La fausse page ci-dessous en reprend la structure : composants à shadow root, <label for> + bouton role="combobox",
// options créées à l'ouverture avec un id préfixé par celui du bouton, fenêtre dans le document lui-même, liste grisée
// tant que celle du dessus est vide. Données fictives.

const CHAMP = "Type d'appareil préféré";

interface Options { prix?: string[]; reco?: string[]; dejaPose?: boolean; sansLien?: boolean; aPlat?: boolean }

async function fausseFiche(page: Page, o: Options = {}) {
  await page.goto('/content/salesforce/liste-dependante.ts');
  await page.evaluate(({ CHAMP, o }) => {
    document.documentElement.innerHTML = '<head></head><body></body>';
    const w = window as unknown as { __journal: string[]; __fiche: Record<string, string> };
    w.__journal = [];
    const VIDE = '- Aucun -';
    const champs = [
      { libelle: 'Fourchette de prix discutée', options: o.prix ?? ['Aucun'] },
      { libelle: 'Recommandations en matière d’appareils', options: o.reco ?? ['Aucun'] },
      { libelle: CHAMP, options: ['BTE', 'Intra-auriculaire', 'RIC'] },
    ];
    w.__fiche = Object.fromEntries(champs.map((c, i) => [c.libelle, o.dejaPose && i < 2 ? c.options[0] : VIDE]));
    let n = 0;

    /** Une liste Lightning : libellé et bouton dans un shadow root, options créées à l'ouverture. */
    function liste(parent: Node, libelle: string, options: string[], valeur: () => string, grise: () => boolean, choisir: (v: string) => void) {
      const hote = document.createElement('lightning-combobox');
      hote.style.display = 'block';
      parent.appendChild(hote);
      const sr: ShadowRoot | HTMLElement = o.aPlat ? hote : hote.attachShadow({ mode: 'open' });
      const id = 'combobox-button-' + (++n);
      const dessiner = () => {
        sr.innerHTML = '<label for="' + id + '">' + libelle + '</label><button id="' + id + '" role="combobox" type="button" data-value="' + valeur() + '"' + (grise() ? ' disabled' : '') + '>' + valeur() + '</button><div class="options"></div>';
        const bouton = sr.querySelector('button')!;
        const zone = sr.querySelector('.options')!;
        bouton.addEventListener('click', () => {
          if (zone.children.length) { zone.replaceChildren(); return; }
          [VIDE, ...options].forEach((v, i) => {
            const opt = document.createElement('div');
            opt.id = id + '-' + i;
            opt.setAttribute('role', 'option');
            opt.textContent = v;
            opt.addEventListener('click', () => { w.__journal.push(libelle + ' = ' + v); choisir(v); });
            zone.append(opt);
          });
        });
      };
      dessiner();
      return dessiner;
    }

    // La page : seulement le champ dépendant, grisé, avec son lien.
    const item = document.createElement('records-form-picklist');
    item.style.display = 'block';
    document.body.append(item);
    const srItem: ShadowRoot | HTMLElement = o.aPlat ? item : item.attachShadow({ mode: 'open' });
    const redessinerFiche = liste(srItem, CHAMP, champs[2].options, () => w.__fiche[CHAMP], () => true, () => undefined);
    // Un second champ dépendant sur la page, avec son propre lien : il faut prendre le bon.
    const autre = document.createElement('records-form-picklist');
    autre.style.display = 'block';
    document.body.append(autre);
    const srAutre: ShadowRoot | HTMLElement = o.aPlat ? autre : autre.attachShadow({ mode: 'open' });
    liste(srAutre, 'Situation très importante 1', ['Télévision'], () => VIDE, () => false, () => undefined);
    const lienAutre = document.createElement('a');
    lienAutre.textContent = 'Afficher toutes les dépendances';
    lienAutre.addEventListener('click', () => w.__journal.push('mauvais lien'));
    srAutre.append(lienAutre);

    function ouvrirFenetre() {
      w.__journal.push('fenêtre ouverte');
      const brouillon: Record<string, string> = { ...w.__fiche };
      const dlg = document.createElement('div');
      dlg.setAttribute('role', 'dialog');
      dlg.innerHTML = '<h1 class="title">Modifier les dépendances</h1><div class="corps"></div><button type="button">Annuler</button><button type="button">Appliquer</button>';
      document.body.append(dlg);
      const corps = dlg.querySelector('.corps')!;
      const dessins: (() => void)[] = [];
      champs.forEach((c, i) => {
        dessins.push(liste(corps, c.libelle, c.options, () => brouillon[c.libelle], () => i > 0 && brouillon[champs[i - 1].libelle] === VIDE, (v) => {
          brouillon[c.libelle] = v;
          for (let k = i + 1; k < champs.length; k++) if (v === VIDE) brouillon[champs[k].libelle] = VIDE;
          dessins.forEach((d) => d());
        }));
      });
      const [annuler, appliquer] = [...dlg.querySelectorAll('button')].filter((b) => !b.id);
      annuler.addEventListener('click', () => { w.__journal.push('annulé'); dlg.remove(); });
      appliquer.addEventListener('click', () => { w.__journal.push('appliqué'); Object.assign(w.__fiche, brouillon); dlg.remove(); redessinerFiche(); });
    }
    if (!o.sansLien) {
      const lien = document.createElement('a');
      lien.textContent = 'Afficher toutes les dépendances';
      lien.addEventListener('click', ouvrirFenetre);
      srItem.append(lien);
    }
  }, { CHAMP, o });
}

const remplir = (page: Page, valeur: string) => page.evaluate(async ({ CHAMP, valeur }) => {
  const m = await import('/content/salesforce/actions.ts' as string) as { fillAnamnese: (p: { label: string; value: string }[], t: unknown[]) => Promise<{ ok: boolean; msg: string }> };
  const r = await m.fillAnamnese([{ label: CHAMP, value: valeur }], []);
  const w = window as unknown as { __journal: string[]; __fiche: Record<string, string> };
  return { ...r, journal: w.__journal, fiche: w.__fiche, fenetre: !!document.querySelector('[role="dialog"]') };
}, { CHAMP, valeur });

test.describe('COSI : liste dépendante « Type d\'appareil préféré »', () => {
  test('grisée, champs de contrôle à une seule valeur : réglée par la fenêtre, puis appliquée', async ({ page }) => {
    await fausseFiche(page);
    const r = await remplir(page, 'RIC');
    expect(r.ok, r.msg).toBe(true);
    expect(r.fiche[CHAMP]).toBe('RIC');
    expect(r.journal).toEqual(['fenêtre ouverte', 'Fourchette de prix discutée = Aucun', 'Recommandations en matière d’appareils = Aucun', CHAMP + ' = RIC', 'appliqué']);
    // Le conseiller sait quels autres champs ont été posés au passage.
    expect(r.msg + JSON.stringify(r)).toContain('aussi posé : Fourchette de prix discutée → Aucun');
    expect(r.fenetre).toBe(false);
  });

  test('champs de contrôle déjà réglés : seul le champ lui-même est choisi', async ({ page }) => {
    await fausseFiche(page, { dejaPose: true });
    const r = await remplir(page, 'BTE');
    expect(r.ok, r.msg).toBe(true);
    expect(r.journal).toEqual(['fenêtre ouverte', CHAMP + ' = BTE', 'appliqué']);
  });

  test('champ de contrôle à plusieurs valeurs : rien n’est deviné, la fenêtre est annulée, le champ est nommé', async ({ page }) => {
    await fausseFiche(page, { prix: ['Aucun', 'Moins de 1000 €'] });
    const r = await remplir(page, 'RIC');
    expect(r.ok).toBe(false);
    expect(r.msg).toContain('dépend de « Fourchette de prix discutée » (2 valeurs possibles)');
    expect(r.journal).toEqual(['fenêtre ouverte', 'annulé']);
    expect(r.fiche[CHAMP]).toBe('- Aucun -');
    expect(r.fenetre).toBe(false);
  });

  test('valeur absente : signalée, la fenêtre est annulée, rien n’est appliqué', async ({ page }) => {
    await fausseFiche(page);
    const r = await remplir(page, 'Lunettes auditives');
    expect(r.ok).toBe(false);
    expect(r.msg).toContain('option "Lunettes auditives" introuvable');
    expect(r.journal).not.toContain('appliqué');
    expect(r.fiche['Fourchette de prix discutée']).toBe('- Aucun -');
    expect(r.fenetre).toBe(false);
  });

  test('grisée et sans lien : message clair, le lien d’un autre champ n’est jamais cliqué', async ({ page }) => {
    await fausseFiche(page, { sansLien: true });
    const r = await remplir(page, 'RIC');
    expect(r.ok).toBe(false);
    expect(r.msg).toContain('est grisé');
    expect(r.journal).toEqual([]);
  });

  test('page à plat, comme une extension voit la vraie Lightning (shadow roots synthétiques) : même résultat, le bon lien', async ({ page }) => {
    await fausseFiche(page, { aPlat: true });
    const r = await remplir(page, 'RIC');
    expect(r.ok, r.msg).toBe(true);
    expect(r.fiche[CHAMP]).toBe('RIC');
    expect(r.journal).toEqual(['fenêtre ouverte', 'Fourchette de prix discutée = Aucun', 'Recommandations en matière d’appareils = Aucun', CHAMP + ' = RIC', 'appliqué']);
  });

  test('page à plat, grisée et sans lien : le lien d’un autre champ n’est jamais cliqué', async ({ page }) => {
    await fausseFiche(page, { aPlat: true, sansLien: true });
    const r = await remplir(page, 'RIC');
    expect(r.ok).toBe(false);
    expect(r.journal).toEqual([]);
  });
});
