// Run with Playwright and Chromium installed: node tests/toggle.browser.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function testToggle() {
  const root = path.resolve(__dirname, '..');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + root, '--load-extension=' + root]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = context.pages()[0];
    await page.goto('data:text/html,Shortcut test');
    const session = await context.newCDPSession(page);
    const panelCount = () => worker.evaluate(async () =>
      (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })).length);
    assert.equal(await panelCount(), 0);
    for (const expected of [1, 0, 1]) {
      // Send Alt+Shift+Y to Chromium so the test exercises _execute_action itself.
      for (const type of ['rawKeyDown', 'keyUp']) {
        await session.send('Input.dispatchKeyEvent', {
          type, modifiers: 9, key: 'Y', code: 'KeyY', windowsVirtualKeyCode: 89, nativeVirtualKeyCode: 89, isSystemKey: true
        });
      }
      const deadline = Date.now() + 4000;
      while (await panelCount() !== expected && Date.now() < deadline) {
        await page.waitForTimeout(50);
      }
      assert.equal(await panelCount(), expected);
      await page.waitForTimeout(400);
    }
  } finally {
    await context.close();
  }
}

testToggle().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
