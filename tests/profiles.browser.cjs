const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function testProfiles() {
  const root = path.resolve(__dirname, '..');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + root, '--load-extension=' + root]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const original = { id: 'one', name: 'Mock', model: 'alpha', apiUrl: 'https://example.org/chat', apiKey: 'test' };
    await worker.evaluate(async profile => {
      await initializeStorage();
      const actions = KaguyaShared.cloneDefaultActions();
      actions[0].profileId = profile.id;
      await chrome.storage.local.set({ profiles: [profile], activeProfileId: profile.id, actions });
    }, original);
    const panel = await context.newPage();
    panel.setDefaultTimeout(5000);
    await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/sidepanel.html');
    await panel.click('[data-tab=settings]');
    await panel.getByText('API Profiles', { exact: true }).click();
    const reference = panel.getByText('Quick Reference', { exact: true });
    await reference.click();
    await panel.waitForSelector('#profileSettings .hint-list');
    await panel.evaluate(() => {
      navigator.clipboard.writeText = async value => { window.copied = value; };
    });
    const rows = panel.locator('.hint-list li');
    assert.equal(await rows.count(), 8);
    for (const row of await rows.all()) {
      await row.getByRole('button').click();
      assert.equal(await panel.evaluate(() => window.copied), await row.locator('span').textContent());
      assert.equal(await row.getByRole('status').textContent(), 'Copied!');
    }
    assert.equal(await panel.inputValue('#apiUrl'), original.apiUrl);
    await panel.fill('#model', 'draft');
    await panel.locator('#profileSettings > summary').press('Enter');
    assert.equal(await panel.isVisible('#model'), false);
    await panel.locator('#profileSettings > summary').press('Enter');
    assert.equal(await panel.inputValue('#model'), 'draft');
    assert.ok(await panel.isVisible('.hint-list'));
    await panel.fill('#model', original.model);
    await reference.click();
    const clone = panel.getByRole('button', { name: 'Clone profile' });
    await clone.click();
    await panel.waitForFunction(() => document.querySelector('#profileName').value === 'Mock (copy)');
    const id = await panel.inputValue('#profileSelect');
    assert.notEqual(id, original.id);
    assert.equal(await panel.inputValue('#chatProfile'), id);
    assert.equal(await panel.inputValue('#apiKey'), original.apiKey);
    assert.equal(await panel.inputValue('#model'), original.model);
    await panel.fill('#model', 'beta');
    panel.once('dialog', dialog => dialog.dismiss());
    await clone.click();
    assert.equal(await panel.inputValue('#model'), 'beta');
    await panel.click('#saveProfile');
    await panel.getByText('Profile saved!', { exact: true }).waitFor();
    await panel.reload();
    await panel.click('[data-tab=settings]');
    await panel.getByText('API Profiles', { exact: true }).click();
    assert.equal(await panel.inputValue('#profileSelect'), id);
    const stored = await panel.evaluate(() => chrome.storage.local.get(['profiles', 'actions', 'settings']));
    const copy = { ...original, id, name: 'Mock (copy)', model: 'beta' };
    assert.deepEqual(stored.profiles, [original, copy]);
    assert.deepEqual(stored.settings, copy);
    assert.equal(stored.actions[0].profileId, original.id);
    await panel.selectOption('#profileSelect', original.id);
    await clone.click();
    await panel.waitForFunction(() => document.querySelector('#profileName').value === 'Mock (copy) 2');
  } finally {
    await context.close();
  }
}

testProfiles().catch(error => { console.error(error); process.exitCode = 1; });
