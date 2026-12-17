import type { ActionResult, MailRecipient, StepResult } from '../../shared/types';
import { choisirParDependances } from './liste-dependante';
import { remplirListeMultiple } from './liste-multiple';
import { clickTabByTitle, climbUp, deepAll, expandSection, fillCommentAndSave, inputBehindLabel, isRendered, labelledControl, saveButtonNear, setNativeValue, sleep, textOf, visibleEl, waitFor } from './dom';

// ---------------------------------------------------------------- MV non joignable
async function clickPisteNonJoignable(): Promise<StepResult> {
  const find = () => visibleEl(deepAll<HTMLButtonElement>('button').filter((b) => textOf(b) === 'Piste non joignable' && !b.disabled));
  let btn = await waitFor(find, 2000);
  if (!btn) {
    // Le bouton n'existe que sur l'onglet "Lead" du bandeau, pas sur "Commentaires internes".
    await clickTabByTitle('Lead');
    btn = await waitFor(find, 3000);
  }
  if (!btn) return { ok: false, msg: 'bouton "Piste non joignable" introuvable' };
  btn.click();
  return { ok: true, msg: 'Piste non joignable cliqué' };
}

export async function runMv(comment: string): Promise<ActionResult> {
  const steps: StepResult[] = [];
  steps.push(await clickTabByTitle('Commentaires internes'));
  await sleep(400);
  steps.push(await fillCommentAndSave(comment));
  await sleep(400);
  steps.push(await clickTabByTitle('Lead'));
  await sleep(600);
  steps.push(await clickPisteNonJoignable());
  const failed = steps.filter((s) => !s.ok);
  return failed.length
    ? { ok: false, msg: 'Incomplet : ' + failed.map((s) => s.msg).join(' / '), steps }
    : { ok: true, msg: 'Piste marquée non joignable', steps };
}

/** « Piste non joignable » seul, sans commentaire (bouton à gauche du MV, demande de Benjamin du 26/10) : onglet « Lead », puis le bouton. */
export async function runNonJoignable(): Promise<ActionResult> {
  const steps: StepResult[] = [await clickTabByTitle('Lead')];
  await sleep(400);
  const bouton = await clickPisteNonJoignable();
  steps.push(bouton);
  return bouton.ok
    ? { ok: true, msg: 'Piste marquée non joignable (sans commentaire)', steps }
    : { ok: false, msg: "Rien n'a été fait : " + steps.filter((s) => !s.ok).map((s) => s.msg).join(' / '), steps };
}

// ---------------------------------------------------------------- Commentaire
// Cible : la rubrique "Commentaire" en bas de la fiche, champ "Remarques générales
// profil client" (formulaire), et non le fil des commentaires internes.
const REMARQUES_LABEL = /^Remarques générales profil client/i;

export async function writeComment(text: string, save: boolean): Promise<ActionResult> {
  const find = () => inputBehindLabel((t) => REMARQUES_LABEL.test(t));
  let field = find();
  if (!field && expandSection('Commentaire')) {
    await sleep(500);
    field = await waitFor(find, 3000);
  }
  if (!field) return { ok: false, msg: 'champ « Remarques générales profil client » introuvable — la rubrique Commentaire est-elle sur cette page ?' };
  field.scrollIntoView({ block: 'center' });
  setNativeValue(field, text);
  if (!save) return { ok: true, msg: 'Écrit dans « Remarques générales profil client » — clique Enregistrer sur la fiche' };
  const btn = await waitFor(() => saveButtonNear(field!, 14), 3000);
  if (!btn) return { ok: true, msg: 'Écrit dans « Remarques générales profil client », mais bouton Enregistrer introuvable — enregistre à la main' };
  btn.click();
  await sleep(800);
  return { ok: true, msg: 'Écrit dans « Remarques générales profil client » et enregistré' };
}

// ---------------------------------------------------------------- Chat Partenaire (Opportunité)
// Onglet « Chat Partenaire » du bandeau d'actions : on l'ouvre, on repère la zone de
// saisie qui apparaît (celle du bandeau, pas une autre de la page), on écrit, on enregistre.
// C'est un fil Chatter : zone « Partager une mise à jour… » (simple zone de texte,
// qui devient un éditeur riche au focus) puis bouton « Envoyer un message (Chat) ».
export async function writeChatPartenaire(text: string): Promise<ActionResult> {
  let tab = await clickTabByTitle('Chat Partenaire');
  if (!tab.ok) {
    const el = visibleEl(deepAll<HTMLElement>('a, [role="tab"], button').filter((e) => textOf(e) === 'Chat Partenaire'));
    if (!el) return { ok: false, msg: 'onglet « Chat Partenaire » introuvable sur cette fiche' };
    el.click();
    tab = { ok: true, msg: 'Chat Partenaire ouvert' };
  }
  await sleep(500);

  const placeholderOf = (e: Element) => e.getAttribute('placeholder') || e.getAttribute('data-placeholder') || e.getAttribute('aria-placeholder') || e.getAttribute('aria-label') || '';
  const findBox = () => visibleEl(deepAll<HTMLElement>('textarea, [contenteditable="true"]').filter((e) => /partager une mise à jour/i.test(placeholderOf(e))));
  const box = await waitFor(findBox, 4000);
  if (!box) return { ok: false, msg: 'zone « Partager une mise à jour » introuvable' };

  box.focus();
  box.click();
  await sleep(500);

  // Après le focus, Salesforce peut avoir remplacé la zone par un éditeur riche (Quill) dans le même panneau.
  let editor: HTMLElement | null = null;
  let ancestor: Element | null = box;
  for (let depth = 0; depth < 10 && ancestor && !editor; depth++) {
    ancestor = climbUp(ancestor);
    if (ancestor) editor = visibleEl(deepAll<HTMLElement>('.ql-editor, [contenteditable="true"]', ancestor));
  }
  const target = editor && isRendered(editor) ? editor : box;
  if (target.tagName === 'TEXTAREA') {
    setNativeValue(target as HTMLTextAreaElement, text);
  } else {
    target.focus();
    document.execCommand('selectAll', false);
    document.execCommand('insertText', false, text);
    target.dispatchEvent(new Event('input', { bubbles: true }));
  }
  await sleep(300);

  const sendBtn = await waitFor(() => {
    let a: Element | null = target;
    for (let depth = 0; depth < 12 && a; depth++) {
      a = climbUp(a);
      if (!a) break;
      const btns = deepAll<HTMLButtonElement>('button', a).filter((b) => /envoyer un message|partager/i.test(textOf(b)) && isRendered(b) && !b.disabled);
      if (btns.length) return btns[0];
    }
    return null;
  }, 3000);
  if (!sendBtn) return { ok: true, msg: 'Texte collé, mais le bouton « Envoyer un message » reste inactif — clique-le à la main' };
  sendBtn.click();
  await sleep(1000);
  return { ok: true, msg: 'Chat Partenaire : message envoyé' };
}

// ---------------------------------------------------------------- SMS (panneau Messages, public/messages/)
// Le panneau Messages vit dans le monde de la page : on lui parle par des événements du document, avec du texte seul.
/** Nombre de messages non lus dit par le panneau Messages ; null s'il n'est pas dans la page (Salesforce pas rechargé). */
function demanderMessages(): Promise<number | null> {
  return new Promise((fin) => {
    let fait = false;
    const finir = (n: number | null) => { if (fait) return; fait = true; document.removeEventListener('widget-messages:nonlus', recu); fin(n); };
    const recu = (e: Event) => { const n = Number((e as CustomEvent).detail); if (Number.isInteger(n) && n >= 0 && n <= 999) finir(n); };
    document.addEventListener('widget-messages:nonlus', recu);
    document.dispatchEvent(new CustomEvent('widget-messages:demande'));
    setTimeout(() => finir(null), 700);
  });
}

const MESSAGES_ABSENTS = 'Messages pas encore prêts : recharge Salesforce (F5)';

/** Non lus du panneau Messages, pour le bouton SMS. */
export async function smsEtat(): Promise<ActionResult> {
  const n = await demanderMessages();
  return n === null ? { ok: false, msg: MESSAGES_ABSENTS } : { ok: true, msg: String(n) };
}

/** Ouvre le panneau Messages, sur la conversation du patient de la fiche quand il y en a une. */
export async function openSmsPanel(nom = '', id = ''): Promise<ActionResult> {
  if ((await demanderMessages()) === null) return { ok: false, msg: MESSAGES_ABSENTS };
  document.dispatchEvent(new CustomEvent('widget-messages:ouvrir', { detail: JSON.stringify({ nom: nom.slice(0, 120), id: id.slice(0, 18) }) }));
  return { ok: true, msg: nom ? `Messages : ${nom}` : 'Messages ouverts' };
}

// ---------------------------------------------------------------- Anamnèse
async function selectPicklist(labelText: string, valueText: string): Promise<StepResult> {
  const lc = labelledControl(labelText);
  if (!lc) return { ok: false, msg: `champ introuvable : ${labelText}` };
  const btn = lc.control as HTMLElement | null;
  if (!btn) return { ok: false, msg: `liste introuvable : ${labelText}` };
  if (btn.getAttribute('data-value') === valueText) return { ok: true, msg: `${labelText} déjà à ${valueText}` };
  // Une liste dépendante reste grisée tant que ses champs de contrôle ne sont pas réglés : elle passe par sa propre fenêtre.
  if ((btn as HTMLButtonElement).disabled) return choisirParDependances(lc.label, labelText, valueText, () => (labelledControl(labelText)?.control as HTMLElement | null)?.getAttribute('data-value') ?? null);
  btn.click();
  await sleep(250);
  for (let i = 0; i < 15; i++) {
    const opts = deepAll(`[id^="${lc.forId}-"]`).filter((o) => o.getAttribute('role') === 'option');
    const target = opts.find((o) => textOf(o) === valueText);
    if (target) {
      (target as HTMLElement).click();
      await sleep(150);
      return { ok: true, msg: `${labelText} → ${valueText}` };
    }
    await sleep(100);
  }
  return { ok: false, msg: `option "${valueText}" introuvable pour ${labelText}` };
}

async function fillTextInput(labelText: string, value: string): Promise<StepResult> {
  const lc = labelledControl(labelText);
  if (!lc) return { ok: false, msg: `champ introuvable : ${labelText}` };
  const el = lc.control;
  if (!el) return { ok: false, msg: `champ texte introuvable : ${labelText}` };
  const input = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ? el : deepAll('input, textarea', el)[0];
  if (!input) return { ok: false, msg: `zone de saisie introuvable : ${labelText}` };
  setNativeValue(input as HTMLInputElement, value);
  return { ok: true, msg: `${labelText} → texte rempli` };
}

export async function fillAnamnese(picklists: { label: string; value: string }[], texts: { label: string; value: string }[], multis: { label: string; values: string[] }[] = []): Promise<ActionResult> {
  const steps: StepResult[] = [];
  for (const p of picklists) steps.push(await selectPicklist(p.label, p.value));
  for (const m of multis) steps.push(...(await remplirListeMultiple(m.label, m.values)));
  for (const t of texts) steps.push(await fillTextInput(t.label, t.value));
  const failed = steps.filter((s) => !s.ok);
  return failed.length
    ? { ok: false, msg: 'Incomplet : ' + failed.map((s) => s.msg).join(' / '), steps }
    : { ok: true, msg: `${steps.length} champ(s) rempli(s)`, steps };
}

// ---------------------------------------------------------------- Mail
export async function openComposer(): Promise<ActionResult> {
  if (visibleEl(deepAll('.ql-editor'))) return { ok: true, msg: 'composeur déjà ouvert' };
  const icon = deepAll('lightning-icon[data-tab-value][icon-name="utility:email"]').find(isRendered);
  if (!icon) return { ok: false, msg: 'bouton E-mail introuvable sur cette fiche' };
  (icon.closest('button,a,[role="button"]') || icon.parentElement || icon).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  const ed = await waitFor(() => visibleEl(deepAll('.ql-editor')), 6000, 200);
  return ed ? { ok: true, msg: 'composeur ouvert' } : { ok: false, msg: 'le composeur ne s\'est pas ouvert' };
}

/** Texte d'un choix du composeur : libellé associé, aria-label, valeur ou texte du bouton. */
function choiceLabel(el: Element): string {
  if (el instanceof HTMLInputElement) {
    const root = el.getRootNode() as ParentNode;
    const byFor = el.id ? root.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
    const label = el.labels?.[0] ?? byFor ?? el.closest('label');
    return (label ? textOf(label) : '') || el.getAttribute('aria-label') || el.value || '';
  }
  return textOf(el) || el.getAttribute('aria-label') || el.getAttribute('title') || '';
}

function choiceChecked(el: Element): boolean {
  if (el instanceof HTMLInputElement) return el.checked;
  return el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-checked') === 'true' || /slds-is-selected|slds-button_brand/.test(el.className.toString());
}

/** Ancêtres d'un élément, du plus proche au plus lointain, en traversant le shadow DOM. */
function ancestors(el: Element): Element[] {
  const out: Element[] = [];
  for (let n: Element | null = el; n && out.length < 80; n = climbUp(n)) out.push(n);
  return out;
}

/** Plus petit ancêtre commun de deux éléments (shadow DOM compris). */
function commonAncestor(a: Element, b: Element): Element | null {
  const up = new Set(ancestors(a));
  return ancestors(b).find((n) => up.has(n)) ?? null;
}

/**
 * Le composeur = plus petit bloc qui contient l'éditeur ET le bouton Envoyer le plus proche.
 * Sans bouton Envoyer repérable, on ne coche rien : mieux vaut laisser choisir que cocher
 * le « Client / Partenaire » d'un autre formulaire (résumé d'appel).
 */
function composerOf(editor: Element): Element | null {
  const sends = deepAll<HTMLElement>('button').filter((b) => isRendered(b) && /^envoyer$/i.test((textOf(b) || b.getAttribute('title') || b.getAttribute('aria-label') || '').trim()));
  let best: { scope: Element; depth: number } | null = null;
  for (const b of sends) {
    const scope = commonAncestor(editor, b);
    if (!scope) continue;
    const depth = ancestors(editor).indexOf(scope);
    if (depth >= 0 && (!best || depth < best.depth)) best = { scope, depth };
  }
  return best?.scope ?? null;
}

/**
 * Coche « Client » ou « Partenaire » en haut du composeur. Les mêmes libellés existent ailleurs
 * (formulaire de résumé d'appel) : seuls les choix situés dans le composeur comptent.
 */
/** Le bouton « Client » ou « Partenaire » du composeur, s'il est déjà affiché. */
function findRecipient(who: MailRecipient): { target: HTMLElement | null; reason: string } {
  const editor = visibleEl(deepAll<HTMLElement>('.ql-editor'));
  if (!editor) return { target: null, reason: 'éditeur introuvable' };
  const scope = composerOf(editor);
  if (!scope) return { target: null, reason: 'composeur non repéré' };
  const re = new RegExp(`^${who}$`, 'i');
  const target = deepAll<HTMLElement>('input[type="radio"], button, [role="radio"]', scope)
    .filter((el) => re.test(choiceLabel(el).trim()))
    .find((el) => isRendered(el) || (el instanceof HTMLInputElement && !!el.labels?.[0] && isRendered(el.labels[0])));
  return { target: target ?? null, reason: `bouton « ${who} » introuvable` };
}

/**
 * Coche « Client » ou « Partenaire » en haut du composeur. Juste après l'ouverture, Salesforce
 * affiche l'éditeur avant ces boutons : on les attend jusqu'à `waitMs`.
 */
async function setMailRecipient(who: MailRecipient, waitMs: number): Promise<StepResult & { changed?: boolean }> {
  let found = findRecipient(who);
  const deadline = Date.now() + waitMs;
  while (!found.target && Date.now() < deadline) {
    await sleep(200);
    found = findRecipient(who);
  }
  const target = found.target;
  if (!target) return { ok: false, msg: found.reason };
  if (choiceChecked(target)) return { ok: true, msg: `destinataire déjà sur ${who}` };
  target.click();
  let done = await waitFor(() => choiceChecked(target), 1500, 100);
  if (!done && target instanceof HTMLInputElement) {
    const label = target.labels?.[0];
    if (label) { label.click(); done = await waitFor(() => choiceChecked(target), 1500, 100); }
  }
  if (!done) return { ok: false, msg: "le clic n'a pas pris" };
  return { ok: true, msg: `destinataire : ${who}`, changed: true };
}

const plainText = (html: string) => (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').replace(/s+/g, '');

/** Met l'objet et le corps dans le composeur affiché. */
function fillComposer(subject: string, html: string): boolean {
  const ed = visibleEl(deepAll<HTMLElement>('.ql-editor'));
  if (!ed) return false;
  const si = visibleEl(deepAll<HTMLInputElement>(`input[placeholder="L'objet"]`));
  if (si && subject) {
    si.focus();
    setNativeValue(si, subject);
  }
  ed.focus();
  Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!.set!.call(ed, html);
  ed.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/** Le corps affiché contient-il bien le début du texte inséré ? */
function bodyStillThere(html: string): boolean {
  const ed = visibleEl(deepAll<HTMLElement>('.ql-editor'));
  if (!ed) return false;
  const want = plainText(html).slice(0, 40);
  return !want || (ed.textContent ?? '').replace(/s+/g, '').includes(want);
}

export async function insertMail(subject: string, html: string, recipient?: MailRecipient): Promise<ActionResult> {
  const wasOpen = !!visibleEl(deepAll('.ql-editor'));
  const opened = await openComposer();
  if (!opened.ok) return opened;
  const dest = recipient ? await setMailRecipient(recipient, wasOpen ? 1500 : 6000) : null;
  // Un composeur qui vient de s'ouvrir, ou dont on vient de changer le destinataire, se redessine
  // encore un instant et peut vider le corps : on laisse passer ce moment, puis on vérifie.
  const unstable = !wasOpen || !!dest?.changed;
  if (unstable) await sleep(900);
  if (!(await waitFor(() => fillComposer(subject, html), 3000, 150))) return { ok: false, msg: 'éditeur introuvable' };
  if (unstable) {
    for (let i = 0; i < 2; i++) {
      await sleep(900);
      if (bodyStillThere(html)) break;
      fillComposer(subject, html);
    }
    if (!bodyStillThere(html)) return { ok: false, msg: 'Salesforce a vidé le mail après insertion : clique à nouveau sur « Insérer dans Salesforce ».' };
  }
  if (dest && !dest.ok) return { ok: false, msg: `Mail inséré. Coche « ${recipient} » à la main avant d'envoyer (${dest.msg}).` };
return { ok: true, msg: recipient ? `Mail inséré pour le ${recipient.toLowerCase()}` : 'Mail inséré' };
}
