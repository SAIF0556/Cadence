// Centralized LinkedIn DOM selectors used by Cadence.
// Update selectors here when LinkedIn modifies its markup.

const CADENCE_SELECTORS = {
  // Message composer input & send button
  messageInputs: [
    '.msg-form__contenteditable p',
    '.msg-form__contenteditable',
    '[contenteditable="true"]'
  ],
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

  // Recipient name extraction in open thread / overlay
  recipientNameElements: [
    '.msg-entity-lockup__entity-title',
    '.msg-conversation-thread__topcard-name',
    'h2.msg-thread__link-to-profile',
    '.msg-overlay-bubble-header__title .truncate'
  ],

  // Thread URL / link selectors
  threadLinks: [
    '.msg-conversation-listitem--active a',
    'a[href*="/messaging/thread/"]'
  ],

  // People search connection scraping
  profileLinks: 'a[href*="/in/"]',
  searchCardNameElements: [
    '.entity-result__title-text',
    'span[aria-hidden="true"]'
  ]
};
