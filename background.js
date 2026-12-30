// Kaguya Writer - Background Service Worker

importScripts('shared.js');

const {
  cloneDefaultActions,
  backfillDefaultActionMetadata,
  migrateLegacyStorage,
  applyPromptTemplate,
  isProfileConfigured,
  streamOpenAIChat,
  buildMenuItemId,
  parseMenuItemId
} = globalThis.KaguyaShared;

let actionsCache;
let actionsRevision = 0;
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
  refreshCache().then(buildContextMenus).catch(console.error);
});

chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === 'local' && changes.actions) {
    actionsRevision++;
    actionsCache = changes.actions.newValue ?? cloneDefaultActions();
    buildContextMenus().catch(console.error);
  }
});

async function refreshCache() {
  const revision = actionsRevision;
  const { actions } = await chrome.storage.local.get('actions');
  if (actionsRevision === revision) actionsCache = actions ?? cloneDefaultActions();
  return actionsCache;
}

async function initializeStorage() {
  const result = await chrome.storage.local.get(['profiles', 'activeProfileId', 'actions', 'settings']);
  const updates = {};
  if (result.actions == null) {
    updates.actions = cloneDefaultActions();
  } else {
    const { actions, changed } = backfillDefaultActionMetadata(result.actions);
    if (changed) updates.actions = actions;
  }

  const migrated = migrateLegacyStorage(result);
  if (migrated !== result) {
    const { profiles, activeProfileId, settings } = migrated;
    Object.assign(updates, { profiles, activeProfileId, settings });
  }
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
  await refreshCache();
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
  const actions = actionsCache ?? await refreshCache();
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
      title: action.label
    });
  }

  const selectionMenu = { parentId: 'kaguya-writer-selection', contexts: ['selection'] };
  await createContextMenu({ id: selectionMenu.parentId, title: 'Kaguya Writer', contexts: selectionMenu.contexts });
  await createContextMenu({ ...selectionMenu, id: 'sel-custom-instruction', title: '✨ Custom Instruction...' });
  if (rewriteActions.length || createActions.length) {
    await createContextMenu({ ...selectionMenu, id: 'sep-selection-custom', type: 'separator' });
  }
  for (const action of rewriteActions) {
    await createContextMenu({
      ...selectionMenu,
      id: buildMenuItemId('sel', action.mode, action.id),
      title: action.label
    });
  }
  if (rewriteActions.length && createActions.length) {
    await createContextMenu({ ...selectionMenu, id: 'sep-mode', type: 'separator' });
  }
  for (const action of createActions) {
    await createContextMenu({
      ...selectionMenu,
      id: buildMenuItemId('sel', action.mode, action.id),
      title: action.label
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
      response = refreshCache().then(buildContextMenus).then(() => ({ success: true }));
      break;
    case 'SIDE_PANEL_READY':
    case 'GET_PENDING_PANEL_MESSAGE':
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
      response = extractTabPageContent(message.tabId);
      break;
    default:
      return;
  }

  response.then(sendResponse).catch(error => sendResponse({ success: false, error: error.message }));
  return true;
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const parsed = parseMenuItemId(info.menuItemId);
  const customInstruction = ['sel-custom-instruction', 'page-custom-instruction'].includes(info.menuItemId);
  if ((!parsed && !customInstruction) || tab?.id == null) return;

  // Open within the click gesture, including after a cold worker start.
  const panelOpened = customInstruction || parsed.mode === 'create'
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

  const actions = await refreshCache();
  const action = actions.find(item => item.id === parsed.actionId && item.mode === parsed.mode && !item.hidden);
  if (!action) {
    await buildContextMenus();
    return;
  }

  if (parsed.mode === 'rewrite') {
    if (text) await handleRewriteMode(action, text, selection);
  } else if (parsed.context === 'page') {
    await handleCreateModeWithPageContent(action, tab);
  } else {
    await deliverToSidePanel(tab.windowId, { type: 'ACTION_CREATE', action, text, isPageContent: false });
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

async function extractTabPageContent(tabId) {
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
    extracted = await sendToContentScript(tabId, { type: 'GET_PAGE_CONTENT' });
  } catch {
    throw new Error('Cannot read this page. Open a webpage the extension can access, or select text instead.');
  }
  if (!extracted?.success) throw new Error(extracted?.error || 'Could not read this page.');
  if (!extracted.content?.trim()) throw new Error('No readable text was found. Try selecting text instead.');
  return extracted;
}

async function handleCreateModeWithPageContent(action, tab) {
  let message;
  try {
    const { content } = await extractTabPageContent(tab.id);
    message = { type: 'ACTION_CREATE', action, text: content, isPageContent: true };
  } catch (error) {
    message = { type: 'STREAM_ERROR', error: error.message };
  }
  await deliverToSidePanel(tab.windowId, message);
}

async function getActiveProfile() {
  const result = await chrome.storage.local.get(['profiles', 'activeProfileId', 'settings']);
  const { profiles, activeProfileId } = migrateLegacyStorage(result);
  return profiles.find(profile => profile.id === activeProfileId) || profiles[0];
}

async function handleRewriteMode(action, selectedText, { tabId, frameId, requestId }) {
  const send = message => sendToContentScript(tabId, message, frameId);
  await send({ type: 'GENERATING_START' }).catch(error => {
    console.warn('[Kaguya Writer] Could not show generating indicator:', error);
  });

  try {
    const profile = await getActiveProfile();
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

chrome.action.onClicked.addListener(tab => {
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);
});

refreshCache().catch(console.error);
