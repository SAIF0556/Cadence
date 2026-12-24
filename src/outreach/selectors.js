// Centralized LinkedIn DOM selectors used by Cadence.
// Update selectors here when LinkedIn modifies its markup.

const CADENCE_SELECTORS = {
  // Message composer. The input is looked up first, then the send button only inside the input's
  // composer form, so the broad fallbacks below can never reach a control elsewhere on the page.
  messageInputs: [
    '.msg-form__contenteditable',
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"]'
  ],
  composerForms: ['.msg-form'],
  sendButtons: [
    '.msg-form__send-button',
    'button.msg-form__send-btn',
    '.msg-form__footer button[type="submit"]',
    'button[type="submit"]'
  ],

  // Active overlay chat bubble
  activeOverlayBubble: '.msg-overlay-conversation-bubble--is-open',
  conversationContainers: [
    '.msg-overlay-conversation-bubble',
    '.msg-convo-wrapper'
  ],

  // Links inside a chat bubble that identify who it is with
  overlayThreadLinks: 'a[href*="/messaging/thread/"]',
  overlayProfileLinks: '.msg-overlay-bubble-header a[href*="/in/"]',

  // Recipient name extraction in open thread / overlay
  recipientNameElements: [
    '.msg-entity-lockup__entity-title',
    '.msg-conversation-thread__topcard-name',
    'h2.msg-thread__link-to-profile',
    '.msg-overlay-bubble-header__title .truncate'
  ],

  // People search connection scraping
  profileLinks: 'a[href*="/in/"]',
  searchCardNameElements: [
    '.entity-result__title-text',
    'span[aria-hidden="true"]'
  ]
};
