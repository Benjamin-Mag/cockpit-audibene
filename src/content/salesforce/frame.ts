import { CONTENT_VERSION, type ContentRequest, type ContentResponse } from '../../shared/messages';

/** Cadres secondaires d'une page Salesforce : ils répondent au ping, rien d'autre. */
export function initSalesforceFrame(): () => void {
  const onMessage = (msg: ContentRequest, _sender: chrome.runtime.MessageSender, sendResponse: (r: ContentResponse) => void) => {
    if (msg.type === 'ping') sendResponse({ type: 'pong', version: CONTENT_VERSION, site: 'salesforce' });
  };
  chrome.runtime.onMessage.addListener(onMessage);
  return () => chrome.runtime.onMessage.removeListener(onMessage);
}
