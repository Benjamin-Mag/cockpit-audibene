/**
 * Où est le formulaire patient : dans le cadre de l'agenda (front-desk, même origine) ou dans la page (réservation en ligne).
 * Le front-desk se reconnaît à son cadre, quelle que soit l'adresse : `/admin/front-desk/` (soignant) comme
 * `/secretary/front-desk/` (secrétariat). Un agenda sans formulaire ouvert : null.
 */
export function formulaireDoctolib(page: Document, adresse: string): { doc: Document; win: Window; agenda: boolean } | null {
  const iframe = page.getElementById('agenda-iframe') as HTMLIFrameElement | null;
  let doc: Document | null = null;
  let win: Window | null = null;
  try { doc = iframe?.contentDocument ?? null; win = iframe?.contentWindow ?? null; } catch { doc = null; }
  if (doc && win && doc.getElementById('patient.first_name')) return { doc, win, agenda: true };
  if (iframe || /\/front-desk\//i.test(adresse)) return null;
  return { doc: page, win: page.defaultView ?? window, agenda: false };
}
