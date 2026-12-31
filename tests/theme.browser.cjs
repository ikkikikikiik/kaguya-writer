const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function testTheme() {
  const root = path.resolve(__dirname, '..');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + root, '--load-extension=' + root]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const panel = await context.newPage();
    panel.setDefaultTimeout(5000);
    await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/sidepanel.html');
    const background = () => panel.locator('.container').evaluate(el => getComputedStyle(el).background);
    const initial = await background();
    await panel.click('[data-tab=settings]');
    await panel.getByText('Appearance', { exact: true }).click();
    await panel.click('[data-tint="#ad7aff"]');
    assert.notEqual(await background(), initial);
    const preset = await background();
    for (const [width, height] of [[380, 800], [260, 430], [220, 210]]) {
      await panel.setViewportSize({ width, height });
      await panel.click('#themeColor');
      const dialog = panel.locator('#colorDialog:modal');
      const box = await dialog.boundingBox();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height);
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
      await panel.locator('#colorDialog input[type=range]').first().press('Home');
      assert.notEqual(await background(), preset);
      if (height === 210) await panel.click('#cancelColor');
      else await panel.keyboard.press('Escape');
      assert.equal(await background(), preset);
    }
    await panel.click('#themeColor');
    await panel.fill('#colorHex', '#ef2345');
    await panel.click('#colorDialog button[type=submit]');
    await panel.waitForFunction(async () => (await chrome.storage.local.get('themeColor')).themeColor === '#ef2345');
    const first = await background();
    await panel.click('#themeColorEnd');
    await panel.fill('#colorHex', '24beef');
    assert.equal(await panel.textContent('#themeValue'), '#EF2345');
    assert.notEqual(await background(), first);
    await panel.click('#colorDialog button[type=submit]');
    await panel.waitForFunction(async () => (await chrome.storage.local.get('themeColorEnd')).themeColorEnd === '#24beef');
    const custom = await background();
    assert.notEqual(custom, initial);
    await panel.reload();
    await panel.waitForSelector('html[data-themed]');
    assert.equal(await background(), custom);
    await panel.click('[data-tab=settings]');
    await panel.getByText('Appearance', { exact: true }).click();
    assert.equal(await panel.textContent('#themeEndValue'), '#24BEEF');
    await panel.click('#themeColorEnd');
    await panel.fill('#colorHex', '#aaaaaa');
    await panel.keyboard.press('Escape');
    assert.equal(await background(), custom);
    await panel.evaluate(() => chrome.storage.local.remove('themeColorEnd'));
    await panel.waitForFunction(() => document.querySelector('#themeEndValue').textContent === '#EF2345');
    await panel.click('#resetTheme');
    assert.equal(await background(), initial);
    await panel.waitForFunction(async () => (await chrome.storage.local.get('themeColor')).themeColor === '');
  } finally {
    await context.close();
  }
}

testTheme().catch(error => { console.error(error); process.exitCode = 1; });
