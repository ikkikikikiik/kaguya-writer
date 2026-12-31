const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

async function testBackup() {
  const root = path.resolve(__dirname, '..');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + root, '--load-extension=' + root]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await worker.evaluate(async () => {
      await initializeStorage();
      const profile = { id: 'default', name: 'Mock', apiUrl: 'https://example.org/chat', model: 'mock', apiKey: 'SYNTHETIC' };
      const actions = KaguyaShared.cloneDefaultActions();
      actions[0].profileId = profile.id;
      await chrome.storage.local.set({ profiles: [profile], settings: profile, activeProfileId: profile.id, actions });
    });
    const panel = await context.newPage();
    panel.setDefaultTimeout(5000);
    panel.on('pageerror', console.error);
    panel.on('dialog', dialog => dialog.accept());
    await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/sidepanel.html');
    await panel.click('[data-tab=settings]');
    await panel.getByText('Appearance', { exact: true }).click();
    await panel.getByRole('button', { name: 'Mint', exact: true }).click();
    await panel.getByText('Local backup', { exact: true }).click();
    await panel.evaluate(async () => {
      await chatHistory.save({ id: 'chat', messages: [{ id: 'one', role: 'user', content: 'Find me',
        attachment: [{ type: 'page', name: 'Page', data: { content: 'Snapshot', url: 'https://example.org/' } }] }] });
      await chatHistory.addQuote({ id: 'quote', text: 'Hello', title: 'Page', url: '', notes: '', tags: [], createdAt: Date.now() });
    });
    async function download() {
      const [file] = await Promise.all([panel.waitForEvent('download'), panel.click('#exportBackup')]);
      return JSON.parse(await fs.readFile(await file.path(), 'utf8'));
    }
    async function restore(data, expected = 'Restored') {
      await panel.evaluate(() => { document.querySelector('#backupStatus').textContent = ''; });
      await panel.setInputFiles('#backupFile', {
        name: 'test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
      });
      await panel.waitForFunction(() => /success|error/.test(document.querySelector('#backupStatus').className) &&
        document.querySelector('#backupStatus').textContent);
      assert.match(await panel.textContent('#backupStatus'), new RegExp(expected));
    }
    const clean = await download();
    assert.equal(clean.themeColorEnd, '#539aff');
    assert.equal(clean.themeColor, '#37cfa1');
    assert.equal(JSON.stringify(clean).includes('SYNTHETIC'), false);
    assert.equal('apiKey' in clean.profiles[0], false);
    await panel.check('#includeKeys');
    const full = await download();
    assert.equal(full.profiles[0].apiKey, 'SYNTHETIC');
    assert.equal(await panel.isChecked('#includeKeys'), false);
    await restore(clean);
    const profiles = () => panel.evaluate(async () => (await chrome.storage.local.get('profiles')).profiles);
    assert.deepEqual(await profiles(), full.profiles);
    await panel.evaluate(async () => {
      await chrome.storage.local.remove(['themeColor', 'themeColorEnd']);
      await chatHistory.remove();
      await chatHistory.removeQuote('quote');
      await chrome.storage.local.set({ profiles: [DEFAULT_PROFILE], actions: cloneDefaultActions() });
    });
    await restore({ ...full, chats: [null] }, 'Invalid');
    assert.equal((await profiles())[0].apiKey, '');
    await restore(clean);
    assert.equal((await profiles())[0].apiKey, '');
    await panel.waitForFunction(() => document.querySelector('#themeEndValue').textContent === '#539AFF');
    assert.equal(await panel.textContent('#themeValue'), '#37CFA1');
    assert.deepEqual(await panel.evaluate(() => chatHistory.snapshot()), { chats: clean.chats, quotes: clean.quotes });
    assert.ok(await panel.evaluate(async () => (await chatHistory.search('find', () => true)).has('chat')));
    assert.equal(await panel.evaluate(async () => (await chrome.storage.local.get('actions')).actions[0].profileId), 'default');
    await restore(full);
    assert.deepEqual(await profiles(), full.profiles);
    full.profiles[0].apiKey = 'OTHER';
    await restore(full);
    await restore(full);
    assert.deepEqual((await profiles()).map(p => p.apiKey), ['SYNTHETIC', 'OTHER']);
  } finally {
    await context.close();
  }
}

testBackup().catch(error => { console.error(error); process.exitCode = 1; });
