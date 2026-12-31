// Run with Playwright and Chromium installed: node tests/menus.browser.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function testMenus() {
  const root = path.resolve(__dirname, '..');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + root, '--load-extension=' + root]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const items = await worker.evaluate(async () => {
      await initializeStorage();
      const actions = KaguyaShared.cloneDefaultActions().filter(a => a.id !== 'action-items');
      actions.push(
        { id: 'tagline', label: 'Tagline', mode: 'create', prompt_template: 'Generate a catchy tagline based on the following text.\n\n{{text}}' },
        { id: 'tone-funny', label: 'Funny', mode: 'rewrite', prompt_template: 'Rewrite the following text to be humorous and entertaining.\n\n{{text}}' },
        { id: 'scroll-123', label: 'Japanese translation', mode: 'create', prompt_template: 'Translate {{text}} to Japanese.' },
        { id: 'scroll-456', label: 'Hidden', mode: 'create', prompt_template: 'Hidden {{text}}', hidden: true }
      );
      // Simulate old data becoming available after install, without rerunning onInstalled.
      await chrome.storage.local.set({ actions });
      await buildContextMenus();
      const original = createContextMenu;
      const items = [];
      createContextMenu = async item => {
        await original(item);
        if (item.parentId && item.title && !item.id.endsWith('custom-instruction')) items.push(item);
      };
      try {
        await buildContextMenus();
        return items;
      } finally {
        createContextMenu = original;
      }
    });
    const titles = context => items.filter(item => item.contexts.includes(context)).map(item => item.title);
    assert.deepEqual(titles('page').sort(), ['Explain', 'Extract action items', 'Japanese translation', 'Summarize']);
    assert.deepEqual(titles('selection').sort(), [...titles('page'), 'Improve', 'Professional', 'Adjust length', 'Save quote'].sort());
    const panel = await context.newPage();
    await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/sidepanel.html');
    await panel.click('[data-tab=shoin]');
    await panel.waitForSelector('.scroll-card');
    assert.equal(await panel.locator('.scroll-card:not(.hidden-scroll)').count(), 7);
    await panel.evaluate(() => startScrollRun({ text: 'Test selection' }));
    const labels = await panel.locator('#scrollPicker option').allTextContents();
    assert.deepEqual(labels.map(label => label.split(' · ')[1]).sort(), titles('selection').filter(title => title !== 'Save quote').sort());
  } finally {
    await context.close();
  }
}

testMenus().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
