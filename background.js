// Kaguya Writer - Background Service Worker

importScripts('shared.js', 'history.js');

const {
  migrateStoredActions,
  migrateLegacyStorage,
  applyPromptTemplate,
  scrollVariables,
  isProfileConfigured,
  streamOpenAIChat,
  buildMenuItemId,
  parseMenuItemId
} = globalThis.KaguyaShared;

let menuBuildInProgress;
let menuBuildPending = false;

const PANEL_MESSAGE_TTL = 15000;
const PANEL_QUEUE_KEY = 'pendingPanelMessages';
let pendingPanelMessages = [];
let mirroredDeliveryIds = new Set();
let panelQueueLoaded = false;
let panelQueueOperation = Promise.resolve();
let panelExpiryTimer;

chrome.runtime.onInstalled.addListener(() => {
  initializeStorage().then(buildContextMenus).catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  buildContextMenus().catch(console.error);
});

chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace !== 'local') return;
  if (changes.actions || changes.previewRewrites || changes.profiles) {
    buildContextMenus().catch(console.error);
  }
});

async function initializeStorage() {
  const result = await chrome.storage.local.get(['profiles', 'activeProfileId', 'actions', 'settings']);
  const updates = {};
  const { actions, changed } = migrateStoredActions(result.actions);
  if (changed) updates.actions = actions;

  const migrated = migrateLegacyStorage(result);
  if (migrated !== result) {
    const { profiles, activeProfileId, settings } = migrated;
    Object.assign(updates, { profiles, activeProfileId, settings });
  }
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
}

function buildContextMenus() {
  menuBuildPending = true;
  if (!menuBuildInProgress) {
    menuBuildInProgress = (async () => {
      try {
        do {
          menuBuildPending = false;
          try {
            await rebuildContextMenus();
          } catch (error) {
            if (!menuBuildPending) throw error;
            console.error('[Kaguya Writer] Retrying context menu build:', error);
          }
        } while (menuBuildPending);
      } finally {
        menuBuildInProgress = null;
      }
    })();
  }
  return menuBuildInProgress;
}

function createContextMenu(properties) {
  return new Promise((resolve, reject) => {
    chrome.contextMenus.create(properties, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

async function rebuildContextMenus() {
  const { actions: stored, previewRewrites, profiles = [] } =
    await chrome.storage.local.get(['actions', 'previewRewrites', 'profiles']);
  const { actions } = migrateStoredActions(stored);
  const menuTitle = action => {
    if (!action.profileId) return action.label;
    const profile = profiles.find(item => item.id === action.profileId);
    return action.label + ' · ' + (profile?.name || 'Missing profile');
  };
  const visibleActions = actions.filter(action => !action.hidden);
  const rewriteActions = visibleActions.filter(action => action.mode === 'rewrite');
  const createActions = visibleActions.filter(action => action.mode === 'create');

  await chrome.contextMenus.removeAll();

  const pageMenu = { parentId: 'kaguya-writer-page', contexts: ['page'] };
  await createContextMenu({ id: pageMenu.parentId, title: 'Kaguya Writer', contexts: pageMenu.contexts });
  await createContextMenu({ ...pageMenu, id: 'page-custom-instruction', title: '✨ Custom Instruction...' });
  if (createActions.length) {
    await createContextMenu({ ...pageMenu, id: 'sep-page-custom', type: 'separator' });
  }
  for (const action of createActions) {
    await createContextMenu({
      ...pageMenu,
      id: buildMenuItemId('page', 'create', action.id),
      title: menuTitle(action)
    });
  }

  const selectionMenu = { parentId: 'kaguya-writer-selection', contexts: ['selection'] };
  await createContextMenu({ id: selectionMenu.parentId, title: 'Kaguya Writer', contexts: selectionMenu.contexts });
  await createContextMenu({ ...selectionMenu, id: 'sel-custom-instruction', title: '✨ Custom Instruction...' });
  await createContextMenu({ ...selectionMenu, id: 'save-quote', title: 'Save quote' });
  if (rewriteActions.length || createActions.length) {
    await createContextMenu({ ...selectionMenu, id: 'sep-selection-custom', type: 'separator' });
  }
  for (const action of rewriteActions) {
    await createContextMenu({
      ...selectionMenu,
      id: (previewRewrites || scrollVariables(action.prompt_template).length ? 'panel-' : '') +
        buildMenuItemId('sel', action.mode, action.id),
      title: menuTitle(action)
    });
  }
  if (rewriteActions.length && createActions.length) {
    await createContextMenu({ ...selectionMenu, id: 'sep-mode', type: 'separator' });
  }
  for (const action of createActions) {
    await createContextMenu({
      ...selectionMenu,
      id: buildMenuItemId('sel', action.mode, action.id),
      title: menuTitle(action)
    });
  }
}

// Serialize queue reads and acknowledgments so only one panel can claim a delivery.
function accessPanelQueue(operation, acknowledgedId) {
  const result = panelQueueOperation.then(async () => {
    if (!panelQueueLoaded) {
      panelQueueLoaded = true;
      try {
        const stored = await chrome.storage.session?.get(PANEL_QUEUE_KEY);
        pendingPanelMessages = stored?.[PANEL_QUEUE_KEY] ?? [];
        mirroredDeliveryIds = new Set(pendingPanelMessages.map(message => message.deliveryId));
      } catch (error) {
        console.warn('[Kaguya Writer] Could not restore pending panel messages:', error);
      }
    }

    const previous = pendingPanelMessages;
    const now = Date.now();
    if (previous.some(message => message.expiresAt <= now)) {
      pendingPanelMessages = previous.filter(message => message.expiresAt > now);
    }
    const response = operation();
    if (previous !== pendingPanelMessages && chrome.storage.session) {
      try {
        await chrome.storage.session.set({ [PANEL_QUEUE_KEY]: pendingPanelMessages });
        mirroredDeliveryIds = new Set(pendingPanelMessages.map(message => message.deliveryId));
      } catch (error) {
        if (response?.received && mirroredDeliveryIds.has(acknowledgedId)) {
          pendingPanelMessages = previous;
          throw error;
        }
        console.warn('[Kaguya Writer] Could not persist pending panel messages:', error);
      }
    }

    clearTimeout(panelExpiryTimer);
    if (pendingPanelMessages.length) {
      const nextExpiry = Math.min(...pendingPanelMessages.map(message => message.expiresAt));
      panelExpiryTimer = setTimeout(() => accessPanelQueue(() => {}).catch(console.error),
        Math.max(0, nextExpiry - Date.now()));
    }
    return response;
  });
  panelQueueOperation = result.catch(() => {});
  return result;
}

async function deliverToSidePanel(windowId, message) {
  const delivery = {
    ...message,
    windowId,
    deliveryId: crypto.randomUUID(),
    expiresAt: Date.now() + PANEL_MESSAGE_TTL
  };
  await accessPanelQueue(() => {
    pendingPanelMessages = [...pendingPanelMessages, delivery];
  });
  // A newly opened panel may still be loading. Its readiness request can claim the queued message.
  await chrome.runtime.sendMessage(delivery).catch(() => {});
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  let response;
  switch (message.type) {
    case 'REFRESH_MENUS':
      response = buildContextMenus().then(() => ({ success: true }));
      break;
    case 'SIDE_PANEL_READY':
    case 'GET_PENDING_PANEL_MESSAGE':
      // Chrome can retain old registrations across worker restarts. Repair them
      // without delaying delivery of the action that opened this panel.
      if (message.type === 'SIDE_PANEL_READY') buildContextMenus().catch(console.error);
      response = accessPanelQueue(() => ({
        pendingMessage: pendingPanelMessages.find(item => item.windowId === message.windowId) ?? null
      }));
      break;
    case 'ACK_PANEL_MESSAGE':
      response = accessPanelQueue(() => {
        const delivery = pendingPanelMessages.find(item =>
          item.deliveryId === message.deliveryId && item.windowId === message.windowId);
        if (delivery) pendingPanelMessages = pendingPanelMessages.filter(item => item !== delivery);
        return { received: Boolean(delivery) };
      }, message.deliveryId);
      break;
    case 'EXTRACT_PAGE_CONTENT':
      response = extractTabPageContent(message.tabId, message.research);
      break;
    default:
      return;
  }

  response.then(sendResponse).catch(error => sendResponse({ success: false, error: error.message }));
  return true;
});

chrome.commands.onCommand.addListener(runShortcut);

function runShortcut(command, tab) {
  if (command !== 'run-scroll' || tab?.id == null) return;
  const selection = { tabId: tab.id, frameId: 0, requestId: crypto.randomUUID() };
  const capture = sendToContentScript(tab.id, { type: 'SHORTCUT_SELECTION', requestId: selection.requestId });
  const opened = chrome.sidePanel.open({ windowId: tab.windowId });
  return Promise.all([capture, opened]).then(([result]) => {
    if (!result?.text?.trim()) throw new Error('Select text on the page before choosing a scroll.');
    return deliverToSidePanel(tab.windowId, {
      type: 'RUN_SCROLL', text: result.text, selection
    });
  }).catch(error => deliverToSidePanel(tab.windowId, { type: 'STREAM_ERROR', error: error.message }));
}

async function saveQuote(info, tab) {
  const notify = (message, success = false) => sendToContentScript(tab.id,
    { type: 'SHOW_TOAST', message, success }, info.frameId ?? 0);
  if (tab.incognito) return notify('Quotes are disabled in incognito windows.');
  const text = info.selectionText?.trim();
  if (!text) return notify('Select some text to save first.');
  const url = info.pageUrl || tab.url || '';
  try {
    await chatHistory.addQuote({
      id: crypto.randomUUID(), text, title: tab.title || 'Untitled page',
      url: /^https?:\/\//i.test(url) ? url : '', createdAt: Date.now(), notes: '', tags: []
    });
  } catch {
    return notify('Could not save quote. Check local storage.');
  }
  chrome.runtime.sendMessage({ type: 'QUOTES_CHANGED' }).catch(() => {});
  return notify('Quote saved in History → Quotes.', true);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'save-quote' && tab?.id != null) {
    saveQuote(info, tab).catch(console.error);
    return;
  }
  // Encode panel routing in the menu so open() runs in the click gesture even on cold starts.
  const panelRewrite = String(info.menuItemId).startsWith('panel-');
  const parsed = parseMenuItemId(String(info.menuItemId).replace(/^panel-/, ''));
  const customInstruction = ['sel-custom-instruction', 'page-custom-instruction'].includes(info.menuItemId);
  if ((!parsed && !customInstruction) || tab?.id == null) return;

  // Open within the click gesture, including after a cold worker start.
  const panelOpened = customInstruction || panelRewrite || parsed.mode === 'create'
    ? chrome.sidePanel.open({ windowId: tab.windowId })
    : null;
  handleContextMenuClick(info, tab, parsed, customInstruction, panelOpened).catch(console.error);
});

async function handleContextMenuClick(info, tab, parsed, customInstruction, panelOpened) {
  const text = info.selectionText || '';
  const needsTarget = parsed?.mode === 'rewrite' || info.menuItemId === 'sel-custom-instruction';
  const selection = text && needsTarget
    ? { tabId: tab.id, frameId: info.frameId ?? 0, requestId: crypto.randomUUID() }
    : null;
  const capture = selection && sendToContentScript(tab.id, {
    type: 'CAPTURE_SELECTION', requestId: selection.requestId,
    editable: info.editable, originalText: text
  }, selection.frameId).catch(error => {
    console.warn('[Kaguya Writer] Selection capture unavailable:', error.message);
  });
  await Promise.all([panelOpened, capture]);
  if (customInstruction) {
    await deliverToSidePanel(tab.windowId, {
      type: 'SHOW_CUSTOM_INSTRUCTION',
      text,
      isPageContent: info.menuItemId === 'page-custom-instruction',
      tabId: tab.id, selection
    });
    return;
  }

  const { actions } = migrateStoredActions((await chrome.storage.local.get('actions')).actions);
  const action = actions.find(item => item.id === parsed.actionId && item.mode === parsed.mode && !item.hidden);
  if (!action) {
    await buildContextMenus();
    return;
  }

  if (parsed.mode === 'rewrite' && !panelOpened) {
    if (text) await handleRewriteMode(action, text, selection);
    return;
  }

  const isPageContent = parsed.context === 'page';
  try {
    const content = isPageContent ? (await extractTabPageContent(tab.id)).content : text;
    await deliverToSidePanel(tab.windowId, {
      type: 'RUN_SCROLL', action, text: content, selection, isPageContent
    });
  } catch (error) {
    await deliverToSidePanel(tab.windowId, { type: 'STREAM_ERROR', error: error.message });
  }
}

async function sendToContentScript(tabId, message, frameId = 0) {
  const options = { frameId };
  try {
    return await chrome.tabs.sendMessage(tabId, message, options);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      files: ['content.js']
    });
    return chrome.tabs.sendMessage(tabId, message, options);
  }
}

async function extractTabPageContent(tabId, research = false) {
  if (tabId == null) throw new Error('No tab was available to read.');
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new Error('The tab is no longer available.');

  const url = tab.url || '';
  if (/^(chrome|chrome-extension|edge|about|devtools|view-source):/i.test(url) ||
      /^https?:\/\/(webstore\.chrome\.google\.com(?:[/:?#]|$)|chrome\.google\.com\/webstore(?:[/?#]|$))/i.test(url)) {
    throw new Error('This browser page is restricted. Open a regular webpage to extract its text.');
  }

  let extracted;
  try {
    extracted = await sendToContentScript(tabId, { type: 'GET_PAGE_CONTENT', research });
  } catch {
    throw new Error('Cannot read this page. Open a webpage the extension can access, or select text instead.');
  }
  if (!extracted?.success) throw new Error(extracted?.error || 'Could not read this page.');
  if (!extracted.content?.trim()) throw new Error('No readable text was found. Try selecting text instead.');
  return extracted;
}

async function getInstantRewriteProfile(profileId) {
  const result = await chrome.storage.local.get(['profiles', 'activeProfileId', 'settings', 'previewRewrites']);
  if (result.previewRewrites) throw new Error('Preview was enabled. Reopen the menu to review your rewrite.');
  const { profiles, activeProfileId } = migrateLegacyStorage(result);
  if (profileId) {
    const pinned = profiles.find(profile => profile.id === profileId);
    if (!pinned) throw new Error('Choose a new profile for this scroll in Shoin.');
    return pinned;
  }
  return profiles.find(profile => profile.id === activeProfileId) || profiles[0];
}

async function handleRewriteMode(action, selectedText, { tabId, frameId, requestId }) {
  const send = message => sendToContentScript(tabId, message, frameId);
  await send({ type: 'GENERATING_START' }).catch(error => {
    console.warn('[Kaguya Writer] Could not show generating indicator:', error);
  });

  try {
    if (scrollVariables(action.prompt_template).length) throw new Error('Reopen the menu to fill in this scroll.');
    const profile = await getInstantRewriteProfile(action.profileId);
    if (!isProfileConfigured(profile)) {
      throw new Error('Configure an API URL, model, and any required API key in Settings.');
    }

    const prompt = applyPromptTemplate(action.prompt_template, selectedText);
    let fullText = '';
    for await (const chunk of streamOpenAIChat(profile, [{ role: 'user', content: prompt }])) {
      fullText += chunk;
    }
    if (!fullText.trim()) throw new Error('The API returned no text to insert.');
    await send({ type: 'REPLACE_TEXT', newText: fullText, requestId });
  } catch (error) {
    console.error('[Kaguya Writer] Rewrite error:', error);
    await send({ type: 'SHOW_TOAST', message: error.message, duration: 3000 }).catch(() => {});
  } finally {
    await send({ type: 'GENERATING_END' }).catch(() => {});
  }
}

// The toolbar button and _execute_action share the browser's native panel toggle.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
