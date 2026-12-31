// Run with Playwright and Chromium installed: node tests/writing.browser.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function testWriting() {
  const root = path.resolve(__dirname, '..');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + root, '--load-extension=' + root]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const panel = await context.newPage();
    panel.setDefaultTimeout(4000);
    const errors = [];
    panel.on('pageerror', e => errors.push(e.message));
    const requests = [];
    await panel.route('https://example.org/chat', route => {
      const request = route.request().postDataJSON();
      requests.push(request);
      const content = requests.length === 1 ? 'We need help.' : 'We need support.';
      const data = JSON.stringify({ choices: [{ delta: { content } }] });
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + data + '\n\ndata: [DONE]\n\n' });
    });
    const site = await context.newPage();
    await site.route('https://example.org/editor', route => route.fulfill({
      contentType: 'text/html', body: '<title>Editor</title><textarea>We needs help.</textarea>'
    }));
    await site.goto('https://example.org/editor');
    await worker.evaluate(async () => {
      await initializeStorage();
      const profile = { id: 'one', name: 'Primary', model: 'main', apiUrl: 'https://example.org/chat', apiKey: 'mock' };
      await chrome.storage.local.set({
        profiles: [profile, { ...profile, id: 'two', name: 'Editing', model: 'edit' }], activeProfileId: 'one'
      });
    });
    await panel.setViewportSize({ width: 368, height: 660 });
    await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/sidepanel.html');
    await panel.bringToFront();
    await panel.click('[data-tab=settings]');
    await panel.getByText('Writing', { exact: true }).click();
    assert.match(await panel.textContent('#shortcutGuide'), /Choose a scroll/);
    await panel.check('#previewRewrites');
    await panel.click('[data-tab=shoin]');
    await panel.click('.scroll-card[data-id=improve] .scroll-info');
    await panel.selectOption('#editScrollProfile', 'two');
    await panel.click('#saveScrollEdit');
    await panel.waitForSelector('.scroll-card');
    const editor = site.locator('textarea');
    async function runMenu() {
      await editor.selectText();
      await editor.dispatchEvent('contextmenu');
      await worker.evaluate(async () => {
        const tab = (await chrome.tabs.query({ url: 'https://example.org/editor' }))[0];
        const info = { selectionText: 'We needs help.', editable: true, menuItemId: 'panel-sel-rewrite-improve' };
        await handleContextMenuClick(info, tab, { actionId: 'improve', mode: 'rewrite', context: 'sel' }, false, Promise.resolve());
      });
      await panel.waitForSelector('#runDiff ins');
    }
    await runMenu();
    assert.equal(await editor.inputValue(), 'We needs help.');
    assert.equal(requests[0].model, 'edit');
    assert.equal(await panel.textContent('#runDiff del'), 'needs');
    await panel.click('#discardRun');
    assert.equal(await editor.inputValue(), 'We needs help.');
    await runMenu();
    await panel.click('#retryRun');
    await panel.waitForSelector('#runDiff ins');
    await panel.click('#submitRun');
    await panel.waitForSelector('#scrollRunner', { state: 'hidden' });
    assert.equal(await editor.inputValue(), 'We need support.');
    assert.equal(requests.length, 3);

    // A stale selection must leave the new text alone and copy the result instead.
    await editor.fill('We needs help.');
    await runMenu();
    await worker.evaluate(async () => {
      const tab = (await chrome.tabs.query({ url: 'https://example.org/editor' }))[0];
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => {
        navigator.clipboard.writeText = async text => { document.body.dataset.copied = text; };
      } });
    });
    await editor.fill('Changed while reviewing.');
    await panel.click('#submitRun');
    await panel.waitForSelector('#scrollRunner', { state: 'hidden' });
    assert.equal(await editor.inputValue(), 'Changed while reviewing.');
    assert.equal(await site.getAttribute('body', 'data-copied'), 'We need support.');
    await editor.fill('We need support.');

    await panel.click('[data-tab=shoin]');
    await panel.click('#newScrollBtn');
    await panel.fill('#scrollName', 'Translate');
    await panel.selectOption('#scrollMode', 'create');
    await panel.fill('#scrollPrompt', 'Translate to {{ask:Target language}}. Use {{ask:Tone}}. {{text}}');
    await panel.selectOption('#scrollProfile', 'two');
    await panel.click('#craftScrollBtn');
    await panel.waitForSelector('.scroll-card');
    await editor.selectText();
    await worker.evaluate(async () => {
      const tab = (await chrome.tabs.query({ url: 'https://example.org/editor' }))[0];
      // The extension page stands in for the browser-owned side panel in headless Chromium.
      const open = chrome.sidePanel.open;
      chrome.sidePanel.open = async () => {};
      try {
        await runShortcut('run-scroll', tab);
      } finally {
        chrome.sidePanel.open = open;
      }
    });
    await panel.selectOption('#scrollPicker', { label: 'Create · Translate' });
    await panel.getByLabel('Target language', { exact: true }).fill('French');
    await panel.getByLabel('Tone', { exact: true }).fill('formal language');
    await panel.click('#submitRun');
    await panel.waitForSelector('.message.assistant .message-copy-btn');
    assert.match(requests.at(-1).messages.at(-1).content, /Translate to French. Use formal language. We need support./);
    assert.equal(requests.at(-1).model, 'edit');
    assert.equal(await editor.inputValue(), 'We need support.');
    assert.equal(await panel.inputValue('#chatProfile'), 'one');
    // Instant rewrites stay in the service worker and use the pinned model.
    await editor.fill('We needs help.');
    await editor.selectText();
    await editor.dispatchEvent('contextmenu');
    const model = await worker.evaluate(async () => {
      await chrome.storage.local.set({ previewRewrites: false });
      const tab = (await chrome.tabs.query({ url: 'https://example.org/editor' }))[0];
      const originalFetch = globalThis.fetch;
      let requestedModel;
      globalThis.fetch = async (_, options) => {
        requestedModel = JSON.parse(options.body).model;
        return new Response('data: {"choices":[{"delta":{"content":"Instant edit"}}]}\n\ndata: [DONE]\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } });
      };
      try {
        const info = { selectionText: 'We needs help.', editable: true, menuItemId: 'sel-rewrite-improve' };
        await handleContextMenuClick(info, tab, parseMenuItemId(info.menuItemId), false, null);
        return requestedModel;
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
    assert.equal(model, 'edit');
    assert.equal(await editor.inputValue(), 'Instant edit');
    for (const length of ['shorter', 'longer']) {
      await editor.fill('We needs help.');
      await editor.selectText();
      await editor.dispatchEvent('contextmenu');
      await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ url: 'https://example.org/editor' });
        const info = { selectionText: 'We needs help.', editable: true, menuItemId: 'panel-sel-rewrite-length-shorter' };
        await handleContextMenuClick(info, tab, { actionId: 'length-shorter', mode: 'rewrite', context: 'sel' }, false, Promise.resolve());
      });
      const choice = panel.getByLabel('Length', { exact: true });
      await choice.waitFor();
      assert.equal(await choice.evaluate(element => element.checkValidity()), false);
      await choice.selectOption(length);
      await panel.click('#submitRun');
      await panel.waitForSelector('#scrollRunner', { state: 'hidden' });
      assert.ok(requests.at(-1).messages.at(-1).content.includes('Make the following text ' + length + '.'));
      assert.equal(await editor.inputValue(), 'We need support.');
    }
    await worker.evaluate(async () => {
      const { profiles } = await chrome.storage.local.get('profiles');
      await chrome.storage.local.set({ profiles: profiles.slice(0, 1) });
    });
    await editor.fill('We needs help.');
    await editor.selectText();
    await worker.evaluate(async () => {
      const { actions } = await chrome.storage.local.get('actions');
      const tab = (await chrome.tabs.query({ url: 'https://example.org/editor' }))[0];
      await deliverToSidePanel(tab.windowId, { type: 'RUN_SCROLL', action: actions.find(a => a.id === 'improve'), text: 'We needs help.' });
    });
    await panel.getByText(/profile was deleted/).waitFor();
    assert.equal(await panel.isDisabled('#submitRun'), true);
    assert.equal(requests.length, 7);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

testWriting().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
