'use strict';
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts, plain } = require('./helpers/load-background.js');

const common = loadScripts(['src/outreach/common.js']);
const resolve = (info) => plain(common.resolveConversationTarget(info));

describe('resolveConversationTarget', () => {
  test('a chat bubble without its own links does not borrow the page thread', () => {
    assert.equal(
      resolve({ inOverlay: true, overlayThreadHref: null, overlayProfileHref: null, pageUrl: 'https://www.linkedin.com/messaging/thread/2-PAGEthread==/' }),
      null
    );
  });

  test('a chat bubble uses its own thread link', () => {
    assert.deepEqual(
      resolve({ inOverlay: true, overlayThreadHref: '/messaging/thread/2-BUBBLE==/?x=1', overlayProfileHref: null, pageUrl: 'https://www.linkedin.com/messaging/thread/2-PAGE==/' }),
      { threadId: '2-BUBBLE==' }
    );
  });

  test('a chat bubble with only a profile link is delivered through the profile', () => {
    assert.deepEqual(
      resolve({ inOverlay: true, overlayThreadHref: null, overlayProfileHref: 'https://www.linkedin.com/in/jane-doe-12ab34/?miniProfileUrn=abc', pageUrl: 'https://www.linkedin.com/feed/' }),
      { profileUrl: 'https://www.linkedin.com/in/jane-doe-12ab34/' }
    );
  });

  test('a full conversation page uses the thread id from the address', () => {
    assert.deepEqual(
      resolve({ inOverlay: false, overlayThreadHref: null, overlayProfileHref: null, pageUrl: 'https://www.linkedin.com/messaging/thread/2-XYZ==/?trk=abc#top' }),
      { threadId: '2-XYZ==' }
    );
  });

  test('a page that is not a conversation gives no target', () => {
    assert.equal(resolve({ inOverlay: false, overlayThreadHref: null, overlayProfileHref: null, pageUrl: 'https://www.linkedin.com/feed/' }), null);
  });
});
