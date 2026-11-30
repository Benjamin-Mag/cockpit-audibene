import { expect, test } from '@playwright/test';
import { formulaireDoctolib } from '../../src/content/doctolib-formulaire';

// Benjamin (2026-11-30) : « Coller sur Doctolib » marche des fois, et pas sur l'agenda d'un centre ouvert depuis un
// compte secrétariat. Ce front-desk est à /secretary/front-desk/ ; seul /admin/front-desk/ était reconnu, et le
// collage cherchait les cases dans la page au lieu du cadre de l'agenda.

/** Fausse page : un cadre d'agenda (avec ou sans formulaire patient), ou aucun cadre. */
function page(cadre: 'formulaire' | 'vide' | 'aucun') {
  const winCadre = {} as Window;
  const docCadre = { getElementById: (id: string) => (cadre === 'formulaire' && id === 'patient.first_name' ? {} : null) } as unknown as Document;
  const iframe = cadre === 'aucun' ? null : { contentDocument: docCadre, contentWindow: winCadre };
  const winPage = {} as Window;
  const doc = { getElementById: (id: string) => (id === 'agenda-iframe' ? iframe : null), defaultView: winPage } as unknown as Document;
  return { doc, docCadre, winPage };
}

test.describe('Doctolib : formulaire du front-desk', () => {
  test('agenda ouvert depuis un compte secrétariat : cases cherchées dans le cadre de l’agenda', () => {
    const p = page('formulaire');
    const r = formulaireDoctolib(p.doc, 'https://pro.doctolib.fr/secretary/front-desk/0100000000?secretaryship_account_id=1');
    expect(r?.agenda).toBe(true);
    expect(r?.doc).toBe(p.docCadre);
  });

  test('agenda d’un soignant (/admin/front-desk/) : toujours le cadre', () => {
    const p = page('formulaire');
    expect(formulaireDoctolib(p.doc, 'https://pro.doctolib.fr/admin/front-desk/1')?.doc).toBe(p.docCadre);
  });

  test('agenda sans formulaire ouvert : rien à remplir (message « ouvre le panneau de création de RDV »)', () => {
    expect(formulaireDoctolib(page('vide').doc, 'https://pro.doctolib.fr/secretary/front-desk/1')).toBeNull();
    expect(formulaireDoctolib(page('aucun').doc, 'https://pro.doctolib.fr/admin/front-desk/1')).toBeNull();
  });

  test('réservation en ligne (sans cadre d’agenda) : la page elle-même', () => {
    const p = page('aucun');
    const r = formulaireDoctolib(p.doc, 'https://www.doctolib.fr/audioprothesiste/ville-test/centre-test/booking/new');
    expect(r?.agenda).toBe(false);
    expect(r?.doc).toBe(p.doc);
  });
});
