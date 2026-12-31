// Run with Playwright and Chromium installed: node tests/research.browser.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function testResearch() {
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
        profiles: [{ id: 'one', name: 'Test', model: 'mock', apiKey: 'test', apiUrl: 'https://example.org/chat' }],
        activeProfileId: 'one'
      });
    });
    const panel = await context.newPage();
    const requests = [], errors = [];
    panel.on('pageerror', error => errors.push(error.message));
    panel.setDefaultTimeout(5000);
    await panel.setViewportSize({ width: 360, height: 670 });
    await panel.route('https://example.org/chat', route => {
      requests.push(route.request().postDataJSON());
      const content = requests.length === 1
        ? 'River [1] and garden [2] differ. See the report [3]. Unknown [91]. Code `[2]`.'
        : requests.length === 2 ? 'The permit expires in July [1].'
        : 'Source [1] reports a decline [1]. It mentions soil [1] and yield [1]. Code `[1]`.';
      const chunk = JSON.stringify({ choices: [{ delta: { content } }] });
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + chunk + '\n\ndata: [DONE]\n\n' });
    });
    const print = await context.newPage();
    await print.setContent('<p>Survey overview</p><p style="break-before:page">Second page of findings</p>');
    const pdf = await print.pdf();
    await print.close();
    async function openPage(slug, title, text) {
      const page = await context.newPage();
      const url = 'https://example.org/' + slug;
      await context.route(url, route => route.fulfill({ contentType: 'text/html', body: '<title>' + title + '</title><article>' + text + '</article>' }));
      await page.goto(url);
      return page;
    }
    await openPage('private', 'Other document', 'UNSELECTED DATA');
    await openPage('garden', 'Garden project', 'Garden design. ' + 'Water capture. '.repeat(1400));
    const river = await openPage('river', 'River project', 'River plan. ' + 'River restoration. '.repeat(1900) +
      'The unique zebra permit expires in July. ' + 'Green space. '.repeat(1800));
    await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/sidepanel.html');
    await panel.waitForSelector('.attachment-item:not(.loading)');
    await panel.bringToFront();
    const activeId = await worker.evaluate(async () => {
      const [active] = await chrome.tabs.query({ active: true });
      for (const slug of ['garden', 'private']) {
        const [tab] = await chrome.tabs.query({ url: 'https://example.org/' + slug });
        await chrome.tabs.discard(tab.id);
      }
      return active.id;
    });
    await panel.click('#attachBtn');
    await panel.click('#attachTabs');
    assert.ok(await panel.getByRole('checkbox', {name: /River project/}).isDisabled());
    await panel.fill('#tabFilter', 'garden');
    await panel.getByRole('checkbox', { name: /Garden project.*Sleeping/ }).check();
    await panel.click('#addTabs');
    await panel.waitForSelector('[data-action=compare]:enabled');
    const restored = await worker.evaluate(async () => {
      const [active] = await chrome.tabs.query({ active: true });
      const [garden] = await chrome.tabs.query({ url: 'https://example.org/garden' });
      const [other] = await chrome.tabs.query({ url: 'https://example.org/private' });
      return [active.id, garden.discarded, other.discarded];
    });
    assert.deepEqual(restored, [activeId, false, true]);
    await panel.setInputFiles('#pdfInput', { name: 'Survey.pdf', mimeType: 'application/pdf', buffer: pdf });
    await panel.waitForSelector('[data-action=compare]:enabled');
    assert.equal(await panel.textContent('[data-action=compare]'), 'Compare 3 sources');
    assert.equal(await panel.textContent('[data-action=summaries]'), 'Summarize 3 sources');
    assert.equal(requests.length, 0);
    await panel.fill('#chatInput', 'When does the zebra permit expire?');
    await panel.click('[data-action=compare]');
    await panel.waitForSelector('.source-list');
    const first = requests[0].messages.at(-1).content;
    assert.match(first, /River plan/);
    assert.match(first, /Garden design/);
    assert.match(first, /Second page of findings/);
    assert.doesNotMatch(first, /UNSELECTED DATA/);
    assert.equal(await panel.locator('.message-content .source-link').count(), 3);
    await panel.locator('.message-content .source-link').nth(2).click();
    await panel.getByText('Page 2', { exact: true }).waitFor();
    await panel.click('#sourceReader button');
    await river.close();
    assert.equal(await panel.inputValue('#chatInput'), 'When does the zebra permit expire?');
    await panel.click('#sendMessage');
    await panel.locator('.source-list').nth(1).waitFor();
    assert.match(JSON.stringify(requests[1]), /unique zebra permit expires in July/);
    await panel.reload();
    await panel.click('[data-tab=history]');
    await panel.click('.history-open');
    await panel.locator('.message-content .source-link').last().click();
    await panel.getByText(/unique zebra permit expires in July/).waitFor();
    assert.match(await panel.locator('#readerPassages a').first().getAttribute('href'), /^https:\/\/example.org\/river#:~:text=/);
    assert.equal(requests.length, 2);
    // Simulate the frozen flag and focus transitions without relying on memory pressure.
    const focusChanges = await panel.evaluate(async () => {
      const { get, query, update, reload } = chrome.tabs;
      const extract = extractPageContent;
      const chosen = { id: 2, windowId: 4, url: 'https://example.org/garden' };
      const changes = [];
      let active = 1;
      let frozen = true;
      let switchAway = false;
      try {
        chrome.tabs.get = async id => ({ ...chosen, id, active: active === id, frozen, status: 'complete' });
        chrome.tabs.query = async () => [{ id: active, windowId: 4 }];
        chrome.tabs.update = async id => {
          changes.push(id);
          active = id;
          frozen = false;
        };
        chrome.tabs.reload = async () => { throw new Error('Must not reload frozen tabs'); };
        extractPageContent = async () => {
          if (switchAway) active = 3;
          return { url: chosen.url, content: 'Ready' };
        };
        await sourcesUI.readTab(chosen, new AbortController().signal);
        frozen = switchAway = true;
        await sourcesUI.readTab(chosen, new AbortController().signal);
        return { changes, active };
      } finally {
        Object.assign(chrome.tabs, { get, query, update, reload });
        extractPageContent = extract;
      }
    });
    assert.deepEqual(focusChanges, { changes: [2, 1, 2], active: 3 });
    await panel.click('#sourceReader button');
    await panel.evaluate(async () => {
      resetChat({ id: crypto.randomUUID(), messages: [], isStreaming: false });
      addMessage('user', 'Why?', false, [{
        type: 'page', name: 'Crop study', data: { content: 'Soil and yield findings', url: 'https://example.org/crops' }
      }]);
      await sendChatMessage(getActiveProfile(), conversation.messages, 'Reading');
    });
    assert.match(requests[2].messages[0].content, /Omit inline citation/);
    assert.match(requests[0].messages[0].content, /exact number/);
    assert.equal(await panel.locator('.assistant .message-content').innerText(),
      'The source reports a decline. It mentions soil and yield. Code [1].');
    assert.equal(await panel.locator('.source-link').count(), 1);
    await panel.getByText('Crop study', { exact: true }).and(panel.locator('.single-source')).click();
    await panel.getByText('Soil and yield findings', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

testResearch().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
