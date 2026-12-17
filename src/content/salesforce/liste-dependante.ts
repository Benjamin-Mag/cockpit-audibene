/**
 * Liste dépendante d'une fiche en modification (« Type d'appareil préféré ») : Salesforce la grise tant que ses champs
 * de contrôle ne sont pas réglés, et ceux-ci ne sont pas sur la page. Le seul chemin est le lien « Afficher toutes les
 * dépendances » sous le champ, qui ouvre la fenêtre « Modifier les dépendances » : les listes de contrôle d'abord,
 * le champ voulu en dernier, puis « Appliquer ».
 * Un champ de contrôle vide n'est réglé que s'il n'offre qu'une valeur : avec plusieurs, le choix revient au
 * conseiller, la fenêtre est annulée et l'étape dit quel champ régler. N'enregistre pas la fiche.
 */
import type { StepResult } from '../../shared/types';
import { climbUp, deepAll, isRendered, shadowRootOf, sleep, textOf, visibleEl, waitFor } from './dom';

const LIEN = /afficher toutes les d[ée]pendances/i;
const TITRE = /modifier les d[ée]pendances/i;
/** Forme comparable d'un libellé : apostrophes unifiées, astérisque de tête retiré, espaces réduits, minuscules. */
const norm = (s: string) => s.normalize('NFC').replace(/[’‘`]/g, "'").replace(/^\*\s*/, '').replace(/\s+/g, ' ').trim().toLowerCase();
/** « - Aucun - », « --Aucun-- » ou rien : la liste n'a pas de valeur. */
const vide = (s: string | null | undefined) => !s || /^-+\s*aucun\s*-+$/i.test(s.trim());

interface Liste { libelle: string; bouton: HTMLButtonElement }

/** Requête sous un élément, son propre shadow root compris (deepAll ne regarde que ses descendants). */
function sous<T extends Element = Element>(hote: Element, sel: string): T[] {
  const sr = shadowRootOf(hote);
  return [...deepAll<T>(sel, hote), ...(sr ? deepAll<T>(sel, sr) : [])];
}

/**
 * Le lien « Afficher toutes les dépendances » d'un champ : cherché autour du libellé, un ancêtre à la fois, jamais
 * au-delà du champ lui-même (un ancêtre plus large contient les liens des autres champs dépendants). Vue d'une
 * extension, la page Lightning est à plat (ses shadow roots sont synthétiques) : la remontée passe par les parents,
 * et par les hôtes là où un vrai shadow root existe.
 */
function lienDependances(label: Element): HTMLElement | null {
  let a: Element | null = climbUp(label);
  for (let niveau = 0; niveau < 14 && a; niveau++) {
    // Un ancêtre qui contient une autre liste est plus large que ce champ : son lien peut être celui de l'autre.
    if (sous(a, '[role="combobox"]').filter(isRendered).length > 1) return null;
    const liens = sous<HTMLElement>(a, 'a, button').filter((e) => LIEN.test(textOf(e)) && isRendered(e));
    if (liens.length) return liens.length === 1 ? liens[0] : null;
    a = climbUp(a);
  }
  return null;
}

const fenetre = () => visibleEl(deepAll<HTMLElement>('[role="dialog"]').filter((d) => deepAll('h1, h2', d).some((h) => TITRE.test(textOf(h)))));

/** Les listes de la fenêtre, dans l'ordre où Salesforce les affiche : champs de contrôle d'abord. */
function listes(dlg: Element): Liste[] {
  const out: Liste[] = [];
  for (const label of deepAll<HTMLLabelElement>('label', dlg).filter(isRendered)) {
    const id = label.getAttribute('for');
    const bouton = id ? (label.getRootNode() as ParentNode).querySelector<HTMLButtonElement>('#' + CSS.escape(id)) ?? deepAll<HTMLButtonElement>('#' + CSS.escape(id), dlg)[0] ?? null : null;
    if (bouton && bouton.getAttribute('role') === 'combobox') out.push({ libelle: textOf(label).replace(/^\*/, '').trim(), bouton });
  }
  return out;
}

/** Ouvre une liste et rend ses options ; elles n'existent qu'une fois la liste ouverte, avec un id préfixé par celui du champ. */
async function ouvrir(l: Liste): Promise<HTMLElement[]> {
  l.bouton.click();
  const sel = `[id^="${CSS.escape(l.bouton.id)}-"]`;
  return (await waitFor(() => {
    const o = deepAll<HTMLElement>(sel).filter((x) => x.getAttribute('role') === 'option');
    return o.length ? o : null;
  }, 1500, 100)) ?? [];
}

async function annuler(dlg: Element) {
  const b = visibleEl(deepAll<HTMLButtonElement>('button', dlg).filter((x) => textOf(x) === 'Annuler'));
  b?.click();
  await sleep(200);
}

/**
 * Règle une liste dépendante grisée par la fenêtre « Modifier les dépendances ».
 * `relire` donne la valeur affichée sur la page après « Appliquer ».
 */
export async function choisirParDependances(label: Element, labelText: string, valueText: string, relire: () => string | null): Promise<StepResult> {
  const lien = lienDependances(label);
  if (!lien) return { ok: false, msg: `${labelText} est grisé, et le lien « Afficher toutes les dépendances » est introuvable` };
  lien.click();
  const dlg = await waitFor(fenetre, 4000);
  if (!dlg) return { ok: false, msg: `${labelText} : la fenêtre « Modifier les dépendances » ne s’est pas ouverte` };

  const cible = norm(labelText);
  // La fenêtre apparaît avant ses listes : on les attend.
  await waitFor(() => listes(dlg).some((l) => norm(l.libelle) === cible), 4000);
  const faits: string[] = [];
  // Lightning redessine la fenêtre après chaque choix : les listes sont relues à chaque pas.
  for (let pas = 0; pas < 6; pas++) {
    const toutes = listes(dlg);
    const rang = toutes.findIndex((l) => norm(l.libelle) === cible);
    if (rang === -1) { await annuler(dlg); return { ok: false, msg: `${labelText} : champ absent de la fenêtre « Modifier les dépendances »` }; }
    const avant = toutes.slice(0, rang).find((l) => vide(l.bouton.getAttribute('data-value')));
    const l = avant ?? toutes[rang];
    if (l.bouton.disabled) { await sleep(300); continue; }
    const options = (await ouvrir(l)).filter((o) => !vide(textOf(o)));
    if (avant) {
      if (options.length !== 1) {
        l.bouton.click();
        await annuler(dlg);
        return { ok: false, msg: `${labelText} dépend de « ${l.libelle} » (${options.length} valeurs possibles) : choisis-le dans Salesforce, puis relance` };
      }
      options[0].click();
      faits.push(`${l.libelle} → ${textOf(options[0])}`);
      await sleep(300);
      continue;
    }
    const option = options.find((o) => textOf(o) === valueText);
    if (!option) { l.bouton.click(); await annuler(dlg); return { ok: false, msg: `option "${valueText}" introuvable pour ${labelText}` }; }
    option.click();
    await sleep(200);
    const appliquer = visibleEl(deepAll<HTMLButtonElement>('button', dlg).filter((x) => textOf(x) === 'Appliquer' && !x.disabled));
    if (!appliquer) { await annuler(dlg); return { ok: false, msg: `${labelText} : bouton « Appliquer » introuvable, rien n’a été changé` }; }
    appliquer.click();
    const pose = await waitFor(() => !fenetre() && relire() === valueText, 3000);
    if (!pose) return { ok: false, msg: `${labelText} : « Appliquer » cliqué, mais la fiche n’affiche pas ${valueText}. Vérifie le champ` };
    return { ok: true, msg: `${labelText} → ${valueText}${faits.length ? ` (aussi posé : ${faits.join(', ')})` : ''}` };
  }
  await annuler(dlg);
  return { ok: false, msg: `${labelText} : les listes de « Modifier les dépendances » restent grisées, rien n’a été changé` };
}
