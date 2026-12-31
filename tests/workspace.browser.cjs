// Run with Playwright and Chromium installed: node tests/workspace.browser.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

async function testWorkspace() {
  const root = path.resolve(__dirname, '..');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + root, '--load-extension=' + root]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await worker.evaluate(async () => {
      await initializeStorage();
      await chrome.storage.local.set({
        profiles: [{ id: 'one', name: 'Mock', apiUrl: 'https://example.org/chat', model: 'mock', apiKey: 'test' }],
        activeProfileId: 'one'
      });
      // Seed the v1.1 schema before the panel or quote notebook first opens it.
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('kaguya-chats', 1);
        request.onupgradeneeded = () => {
          const summaries = request.result.createObjectStore('summaries', { keyPath: 'id' });
          const messages = request.result.createObjectStore('messages');
          for (const id of ['older', 'newer']) {
            summaries.put({ id, title: id, preview: 'Final answer', updatedAt: id === 'older' ? 1 : 2, lastId: '4' });
            messages.put([
              { id: '1', role: 'user', content: 'Explain the passage', apiContent: 'hidden instructions' },
              { id: '2', role: 'assistant', content: id === 'older' ? 'Pollination matters' : 'Soil health' },
              { id: '3', role: 'user', content: 'Make a checklist' },
              { id: '4', role: 'assistant', content: 'Final answer' }
            ], id);
          }
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => { request.result.close(); resolve(); };
      });
    });
    const site = await context.newPage();
    await site.route('https://example.org/article', route => route.fulfill({
      contentType: 'text/html', body: '<title>Garden guide</title><article>Bees visit flowers.</article>'
    }));
    await site.goto('https://example.org/article');
    const panel = await context.newPage();
    panel.setDefaultTimeout(4000);
    await panel.setViewportSize({ width: 350, height: 640 });
    const requests = [];
    const errors = [];
    panel.on('pageerror', error => errors.push(error.message));
    await panel.route('https://example.org/chat', route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ contentType: 'text/event-stream',
        body: 'data: {"choices":[{"delta":{"content":"Reply"}}]}\n\ndata: [DONE]\n\n' });
    });
    const download = async selector => {
      const [file] = await Promise.all([panel.waitForEvent('download'), panel.click(selector)]);
      assert.match(file.suggestedFilename(), /\.md$/);
      return fs.readFile(await file.path(), 'utf8');
    };
    await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/sidepanel.html');
    await panel.click('[data-tab=history]');
    await panel.fill('#historySearch', 'hidden instructions');
    await panel.getByText('No matching conversations.').waitFor();
    await panel.fill('#historySearch', 'POLLINATION');
    await panel.getByText('Pollination matters').click();
    assert.equal((await panel.textContent('.search-match .message-content')).trim(), 'Pollination matters');
    await panel.locator('.save-scroll-btn').last().click();
    assert.equal(await panel.inputValue('#scrollPrompt'), 'Make a checklist\n\n{{text}}');
    assert.equal(await panel.inputValue('#scrollMode'), 'create');
    await panel.fill('#scrollName', 'Checklist');
    await panel.click('#craftScrollBtn');
    await panel.locator('.scroll-name').filter({ hasText: 'Checklist' }).waitFor();
    await panel.click('[data-tab=history]');
    await panel.locator('.history-more').last().click();
    await panel.getByRole('button', { name: 'Pin', exact: true }).click();
    await panel.waitForSelector('.history-open.pinned');
    assert.equal(await panel.locator('.history-open span').first().textContent(), 'older');
    await panel.locator('.history-more').first().click();
    await panel.getByText('Rename', { exact: true }).click();
    await panel.fill('#libraryValue', 'Garden planning');
    await panel.click('#libraryForm .btn-primary');
    await panel.getByText('Garden planning').click();
    assert.equal(requests.length, 0);
    await panel.fill('#chatInput', 'One more question');
    await panel.click('#sendMessage');
    await panel.locator('.message.assistant .message-copy-btn').nth(2).waitFor();
    await panel.reload();
    await panel.click('[data-tab=history]');
    await panel.waitForSelector('.history-open.pinned');
    assert.equal(await panel.textContent('.pinned span'), 'Garden planning');
    await panel.locator('.history-more').first().click();
    const chat = await download('.library-actions button:last-child');
    assert.match(chat, /# Garden planning[\s\S]*Pollination matters[\s\S]*One more question/);
    assert.doesNotMatch(chat, /hidden instructions/);
    await panel.click('#showQuotes');
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://example.org/article' });
      await saveQuote({ selectionText: 'Bees visit flowers.', pageUrl: tab.url }, tab);
    });
    await panel.click('.edit-quote');
    await panel.fill('#quoteNotes', 'Private annotation');
    await panel.fill('#quoteTags', 'nature, insects');
    await panel.click('#libraryForm .btn-primary');
    await panel.getByText('Private annotation').waitFor();
    await panel.fill('#historySearch', 'insects');
    await panel.waitForSelector('.quote-card');
    const quotes = await download('#exportQuotes');
    assert.match(quotes, /> Bees visit flowers\.[\s\S]*example.org\/article[\s\S]*Private annotation[\s\S]*#insects/);
    assert.equal(requests.length, 1);
    await panel.click('.use-quote');
    await panel.fill('#chatInput', 'Explain this quote');
    await panel.click('#sendMessage');
    await panel.waitForSelector('.message.assistant .message-copy-btn');
    const prompt = JSON.stringify(requests.at(-1));
    assert.match(prompt, /Bees visit flowers/);
    assert.doesNotMatch(prompt, /Private annotation|insects/);
    await panel.click('#attachBtn');
    await panel.click('#attachQuote');
    panel.on('dialog', dialog => dialog.accept());
    await panel.click('#showChats');
    await panel.click('#clearHistory');
    await panel.getByText(/will appear here/).waitFor();
    assert.equal(await panel.evaluate(async () => (await chatHistory.search('pollination', () => true)).size), 0);
    await panel.click('#showQuotes');
    await panel.waitForSelector('.quote-card');
    await panel.click('.delete-quote');
    await panel.getByText(/Select text on a webpage/).waitFor();
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://example.org/article' });
      await saveQuote({ selectionText: 'Private selection' }, { ...tab, incognito: true });
    });
    assert.deepEqual(await panel.evaluate(() => chatHistory.listQuotes()), []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

testWorkspace().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
