// Run with Playwright and its Chromium installed: node tests/history.browser.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function testHistory() {
  const root = path.resolve(__dirname, '..');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: ['--disable-extensions-except=' + root, '--load-extension=' + root]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const panel = await context.newPage();
    panel.setDefaultTimeout(5000);
    const requests = [];
    await panel.route('https://example.org/chat', route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({
        contentType: 'text/event-stream',
        body: 'data: {"choices":[{"delta":{"content":"Wetlands store excess water."}}]}\n\ndata: [DONE]\n\n'
      });
    });

    const site = await context.newPage();
    await site.route('https://example.org/river', route => route.fulfill({
      contentType: 'text/html',
      body: '<title>Urban rivers</title><article>Floodplain restoration</article>'
    }));
    await site.goto('https://example.org/river');
    await worker.evaluate(() => chrome.storage.local.set({
      profiles: [{ id: 'test', name: 'Test', model: 'mock', apiUrl: 'https://example.org/chat', apiKey: 'test' }],
      activeProfileId: 'test'
    }));
    await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/sidepanel.html');
    await panel.click('[data-action=summary]');
    await panel.waitForSelector('.message.assistant .message-copy-btn');
    await panel.bringToFront();
    await panel.click('#newChat');
    await panel.fill('#chatInput', 'Another topic');
    await panel.click('#sendMessage');
    await panel.waitForSelector('.message.assistant .message-copy-btn');
    await panel.reload();
    await panel.click('[data-tab=history]');
    await panel.waitForSelector('.history-row');
    assert.equal(await panel.locator('.history-row').count(), 2);
    await panel.fill('#historySearch', 'urban');
    await panel.click('.history-open');
    await panel.waitForSelector('.message-attachment');
    assert.equal(requests.length, 2);
    await panel.fill('#chatInput', 'Explain further');
    await panel.click('#sendMessage');
    await panel.locator('.message.assistant .message-copy-btn').nth(1).waitFor();
    assert.match(JSON.stringify(requests.at(-1)), /Floodplain restoration/);
    assert.match(JSON.stringify(requests.at(-1)), /Wetlands store/);

    await panel.click('[data-tab=history]');
    await panel.waitForFunction(() => document.querySelector('.history-open span')?.textContent === 'Urban rivers');
    panel.on('dialog', dialog => dialog.accept());
    await panel.locator('.history-delete').first().click();
    await panel.waitForFunction(() => document.querySelectorAll('.history-row').length === 1);
    await panel.click('#clearHistory');
    await panel.waitForSelector('.history-row', { state: 'detached' });
    await panel.reload();
    await panel.click('[data-tab=history]');
    await panel.getByText(/will appear here/).waitFor();
  } finally {
    await context.close();
  }
}

testHistory().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
