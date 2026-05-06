// Kaguya Writer - Background Service Worker

// Global instructions applied to all actions
const GLOBAL_INSTRUCTIONS = `CRITICAL INSTRUCTIONS:
- Output ONLY the result, with no introduction or explanation
- NO "Here is" or "Here are" phrases
- NO multiple versions - provide ONE result only
- NO questions at the end
- NO formatting markers like ** or > unless necessary for the output
- PRESERVE the original language of the input text, detecting nuances and generating output in the same language variant

`;

// Default actions
const DEFAULT_ACTIONS = [
  // Quick Actions (Create mode)
  { id: 'summarize', label: 'Summarize', prompt_template: 'Summarize the following text concisely.\n\n{{text}}', mode: 'create', category: 'quick' },
  { id: 'explain', label: 'Explain', prompt_template: 'Explain the following text in simple terms.\n\n{{text}}', mode: 'create', category: 'quick' },
  
  // Rewrite Actions
  { id: 'paraphrase', label: 'Paraphrase', prompt_template: 'Paraphrase the following text using different words while keeping the same meaning.\n\n{{text}}', mode: 'rewrite', category: 'rewrite' },
  { id: 'improve', label: 'Improve', prompt_template: 'Improve the following text by fixing grammar, clarity, and flow.\n\n{{text}}', mode: 'rewrite', category: 'rewrite' },
  
  // Change Tone
  { id: 'tone-academic', label: 'Academic', prompt_template: 'Rewrite the following text in an academic tone.\n\n{{text}}', mode: 'rewrite', category: 'tone' },
  { id: 'tone-professional', label: 'Professional', prompt_template: 'Rewrite the following text in a professional tone.\n\n{{text}}', mode: 'rewrite', category: 'tone' },
  { id: 'tone-persuasive', label: 'Persuasive', prompt_template: 'Rewrite the following text to be more persuasive and compelling.\n\n{{text}}', mode: 'rewrite', category: 'tone' },
  { id: 'tone-casual', label: 'Casual', prompt_template: 'Rewrite the following text in a casual, conversational tone.\n\n{{text}}', mode: 'rewrite', category: 'tone' },
  { id: 'tone-funny', label: 'Funny', prompt_template: 'Rewrite the following text to be humorous and entertaining.\n\n{{text}}', mode: 'rewrite', category: 'tone' },
  
  // Change Length
  { id: 'length-shorter', label: 'Make shorter', prompt_template: 'Rewrite the following text to be more concise and shorter.\n\n{{text}}', mode: 'rewrite', category: 'length' },
  { id: 'length-longer', label: 'Make longer', prompt_template: 'Expand the following text with more detail and depth.\n\n{{text}}', mode: 'rewrite', category: 'length' },
  
  // Create Actions
  { id: 'tagline', label: 'Tagline', prompt_template: 'Generate a catchy tagline based on the following text.\n\n{{text}}', mode: 'create', category: 'create' },
  { id: 'social-media', label: 'Social media post', prompt_template: 'Create a social media post based on the following text.\n\n{{text}}', mode: 'create', category: 'create' }
];

// Default profile
const DEFAULT_PROFILE = {
  id: 'default',
  name: 'OpenAI',
  apiUrl: 'https://api.openai.com/v1/chat/completions',
  apiKey: '',
  model: 'gpt-4o'
};

// Track side panel status
let sidePanelOpen = false;

// Cache for quick access
let actionsCache = null;

// Initialize extension
chrome.runtime.onInstalled.addListener(async () => {
  console.log('[Kaguya Writer] Extension installed');
  await initializeStorage();
  await buildContextMenus();
  await refreshCache();
});

// Also run on service worker startup (for reloads)
chrome.runtime.onStartup.addListener(async () => {
  console.log('[Kaguya Writer] Extension started');
  await refreshCache();
  await buildContextMenus();
});

// Refresh cache when storage changes
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === 'local') {
    if (changes.actions) {
      actionsCache = changes.actions.newValue;
      buildContextMenus();
    }
  }
});

// Ensure cache is fresh before handling clicks
// Service workers can be terminated/restarted at any time
async function ensureCacheLoaded() {
  if (!actionsCache) {
    await refreshCache();
  }
  return actionsCache || DEFAULT_ACTIONS;
}

// Force fresh cache refresh from storage - use when handling user actions
async function getFreshActions() {
  await refreshCache();
  return actionsCache || DEFAULT_ACTIONS;
}

// Refresh cache from storage
async function refreshCache() {
  const result = await chrome.storage.local.get(['actions']);
  actionsCache = result.actions || DEFAULT_ACTIONS;
}

// Initialize storage with defaults
async function initializeStorage() {
  const result = await chrome.storage.local.get(['profiles', 'actions', 'settings']);
  
  if (!result.actions) {
    await chrome.storage.local.set({ actions: DEFAULT_ACTIONS });
  }
  
  if (!result.profiles || result.profiles.length === 0) {
    const defaultProfile = { ...DEFAULT_PROFILE, id: 'profile-' + Date.now() };
    await chrome.storage.local.set({ 
      profiles: [defaultProfile],
      activeProfileId: defaultProfile.id,
      settings: defaultProfile
    });
  } else if (result.settings && !result.profiles) {
    const migratedProfile = {
      id: 'profile-' + Date.now(),
      name: 'Migrated Profile',
      apiUrl: result.settings.customUrl || result.settings.apiUrl || 'https://api.openai.com/v1/chat/completions',
      apiKey: result.settings.apiKey || '',
      model: result.settings.model || 'gpt-4o'
    };
    await chrome.storage.local.set({
      profiles: [migratedProfile],
      activeProfileId: migratedProfile.id,
      settings: migratedProfile
    });
  }
}

// Handle messages from sidepanel
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'REFRESH_MENUS') {
    refreshCache().then(() => {
      buildContextMenus();
      sendResponse({ success: true });
    });
    return true;
  } else if (message.type === 'SIDE_PANEL_OPEN') {
    sidePanelOpen = true;
    sendResponse({ received: true });
  } else if (message.type === 'SIDE_PANEL_CLOSED') {
    sidePanelOpen = false;
    sendResponse({ received: true });
  } else if (message.type === 'EXECUTE_EPHEMERAL_REWRITE') {
    // Handle ephemeral rewrite action from custom instruction
    handleRewriteMode(message.action, message.text, { id: message.tabId })
      .then(() => sendResponse({ success: true }))
      .catch(error => {
        console.error('[Kaguya Writer] Ephemeral rewrite error:', error);
        sendResponse({ success: false, error: error.message });
      });
    return true;
  }
  return true;
});

// Build context menus - flat structure with single separator by mode
async function buildContextMenus() {
  try {
    await chrome.contextMenus.removeAll();
    
    // Ensure cache is loaded before building menus
    const actions = await ensureCacheLoaded();
    // Filter out hidden actions from context menu
    const visibleActions = actions.filter(a => !a.hidden);
    
    // Group by mode (for selection context)
    const rewriteActions = visibleActions.filter(a => a.mode === 'rewrite');
    const createActions = visibleActions.filter(a => a.mode === 'create');
    
    // Create parent menu for page context (create mode only)
    if (createActions.length > 0 || true) {
      chrome.contextMenus.create({
        id: 'kaguya-writer-page',
        title: 'Kaguya Writer',
        contexts: ['page']
      });
      
      // Custom Instruction for page context
      chrome.contextMenus.create({
        id: 'page-custom-instruction',
        parentId: 'kaguya-writer-page',
        title: '✨ Custom Instruction...',
        contexts: ['page']
      });
      
      // Separator
      if (createActions.length > 0) {
        chrome.contextMenus.create({
          id: 'sep-page-custom',
          parentId: 'kaguya-writer-page',
          title: '────────────',
          contexts: ['page'],
          enabled: false
        });
      }
      
      for (const action of createActions) {
        chrome.contextMenus.create({
          id: `page-${action.id}`,
          parentId: 'kaguya-writer-page',
          title: action.label,
          contexts: ['page']
        });
      }
    }
    
    // Create parent menu for text selection
    if (rewriteActions.length > 0 || createActions.length > 0 || true) {
      chrome.contextMenus.create({
        id: 'kaguya-writer-selection',
        title: 'Kaguya Writer',
        contexts: ['selection']
      });
      
      // Custom Instruction for selection context
      chrome.contextMenus.create({
        id: 'sel-custom-instruction',
        parentId: 'kaguya-writer-selection',
        title: '✨ Custom Instruction...',
        contexts: ['selection']
      });
      
      // Separator before saved scrolls
      chrome.contextMenus.create({
        id: 'sep-selection-custom',
        parentId: 'kaguya-writer-selection',
        title: '────────────',
        contexts: ['selection'],
        enabled: false
      });
      
      // Rewrite Actions (all actions with mode: 'rewrite')
      for (const action of rewriteActions) {
        chrome.contextMenus.create({
          id: `sel-${action.id}`,
          parentId: 'kaguya-writer-selection',
          title: action.label,
          contexts: ['selection']
        });
      }
      
      // Single separator between rewrite and create modes
      if (rewriteActions.length > 0 && createActions.length > 0) {
        chrome.contextMenus.create({
          id: 'sep-mode',
          parentId: 'kaguya-writer-selection',
          title: '────────────',
          contexts: ['selection'],
          enabled: false
        });
      }
      
      // Create Actions (all actions with mode: 'create')
      for (const action of createActions) {
        chrome.contextMenus.create({
          id: `sel-${action.id}`,
          parentId: 'kaguya-writer-selection',
          title: action.label,
          contexts: ['selection']
        });
      }
    }
    
    console.log('[Kaguya Writer] Context menus built - flat structure');
  } catch (error) {
    console.error('[Kaguya Writer] Error building context menus:', error);
  }
}

// Get active profile from storage
async function getActiveProfile() {
  const result = await chrome.storage.local.get(['profiles', 'activeProfileId', 'settings']);
  
  if (result.profiles && result.profiles.length > 0) {
    const activeId = result.activeProfileId || result.profiles[0].id;
    return result.profiles.find(p => p.id === activeId) || result.profiles[0];
  }
  
  if (result.settings && result.settings.apiUrl) {
    return result.settings;
  }
  
  return DEFAULT_PROFILE;
}

// Known create mode action IDs (default actions for immediate side panel open before async)
const CREATE_MODE_IDS = new Set([
  'summarize', 'explain', 'tagline', 'social-media'
]);

// Known rewrite mode action IDs (default actions for immediate side panel open before async)
const REWRITE_MODE_IDS = new Set([
  'paraphrase', 'improve', 'tone-academic', 'tone-professional', 
  'tone-persuasive', 'tone-casual', 'tone-funny', 
  'length-shorter', 'length-longer'
]);

// Handle context menu clicks
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'kaguya-writer-page' || 
      info.menuItemId === 'kaguya-writer-selection' ||
      info.menuItemId.startsWith('sep-')) {
    return;
  }
  
  // Handle Custom Instruction
  if (info.menuItemId === 'sel-custom-instruction' || info.menuItemId === 'page-custom-instruction') {
    const isPageContext = info.menuItemId === 'page-custom-instruction';
    const selectedText = info.selectionText || '';
    
    // Open side panel immediately (synchronously) to preserve user gesture
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(error => {
      console.error('[Kaguya Writer] Failed to open side panel:', error);
    });
    sidePanelOpen = true;
    
    // Send message to side panel to show custom instruction modal
    setTimeout(() => {
      chrome.runtime.sendMessage({
        type: 'SHOW_CUSTOM_INSTRUCTION',
        text: selectedText,
        isPageContent: isPageContext,
        tabId: tab.id,
        url: tab.url
      }).catch(error => {
        console.error('[Kaguya Writer] Failed to send custom instruction message:', error);
      });
    }, 300);
    
    return;
  }
  
  // IMPORTANT: For create mode, we must open the side panel IMMEDIATELY 
  // before any async operations to preserve the user gesture context
  // https://stackoverflow.com/questions/77213045/error-sidepanel-open-may-only-be-called-in-response-to-a-user-gesture-re
  
  // Get the action ID synchronously
  let actionId = info.menuItemId;
  if (actionId.startsWith('page-')) {
    actionId = actionId.replace('page-', '');
  } else if (actionId.startsWith('sel-')) {
    actionId = actionId.replace('sel-', '');
  }
  
  // First, check the cache synchronously to determine the action mode
  // This is necessary because we need to decide whether to open the side panel
  // BEFORE any async operations (to preserve user gesture context)
  let isCreateMode = null; // null = unknown, will need to check storage
  
  // Check cache first for known default actions
  if (CREATE_MODE_IDS.has(actionId)) {
    isCreateMode = true;
  } else if (REWRITE_MODE_IDS.has(actionId)) {
    isCreateMode = false;
  } else if (actionsCache) {
    // Check the cache for custom scrolls (action-*, scroll-*)
    const cachedAction = actionsCache.find(a => a.id === actionId);
    if (cachedAction) {
      isCreateMode = cachedAction.mode === 'create';
    }
  }
  
  // If still unknown, make an educated guess based on ID patterns
  // Custom scrolls default to create mode for safety (old behavior)
  // But we'll correct this after checking storage
  let guessedCreateMode = isCreateMode;
  if (guessedCreateMode === null) {
    // Unknown action ID - could be a newly created custom scroll not in cache yet
    // Default to NOT opening side panel for unknown IDs (safer for rewrite mode)
    // We'll open it later if needed after checking storage
    guessedCreateMode = false;
  }
  
  // For create mode, open side panel IMMEDIATELY before any async work
  let sidePanelPromise = null;
  if (isCreateMode === true || (isCreateMode === null && guessedCreateMode)) {
    // This MUST be called synchronously before any await
    sidePanelPromise = chrome.sidePanel.open({ windowId: tab.windowId });
  }
  
  // Now we can do async work
  // IMPORTANT: Always get fresh actions from storage to avoid executing stale/wrong action
  const actions = await getFreshActions();
  
  const action = actions.find(a => a.id === actionId);
  
  if (!action) {
    console.error('[Kaguya Writer] Action not found:', actionId, 'from', info.menuItemId);
    await refreshCache();
    await buildContextMenus();
    return;
  }
  
  let selectedText = info.selectionText || '';
  
  if (action.mode === 'create') {
    // Open side panel if not already opened
    if (!sidePanelPromise) {
      try {
        await chrome.sidePanel.open({ windowId: tab.windowId });
        sidePanelOpen = true;
      } catch (error) {
        console.error('[Kaguya Writer] Failed to open side panel:', error);
        return;
      }
    } else {
      try {
        await sidePanelPromise;
        sidePanelOpen = true;
      } catch (error) {
        console.error('[Kaguya Writer] Failed to open side panel:', error);
        return;
      }
    }
    
    if (selectedText && info.menuItemId.startsWith('sel-')) {
      sendActionToSidePanel(action, selectedText, false);
    } else {
      handleCreateModeWithPageContent(action, tab);
    }
  } else if (action.mode === 'rewrite') {
    if (!selectedText) {
      console.error('[Kaguya Writer] Rewrite mode requires text selection');
      return;
    }
    handleRewriteMode(action, selectedText, tab);
  }
});

// Send action to side panel for processing
function sendActionToSidePanel(action, text, isPageContent) {
  setTimeout(() => {
    chrome.runtime.sendMessage({
      type: 'ACTION_CREATE',
      action: action,
      text: text,
      isPageContent: isPageContent
    }).catch(error => {
      console.error('[Kaguya Writer] Failed to send action:', error);
    });
  }, 300);
}

// Handle create mode with page content
async function handleCreateModeWithPageContent(action, tab) {
  try {
    let pageContent = '';
    try {
      const response = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_CONTENT' });
      pageContent = response.content;
    } catch (e) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js']
      });
      await new Promise(r => setTimeout(r, 100));
      const response = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_CONTENT' });
      pageContent = response.content;
    }
    
    if (!pageContent || pageContent.trim().length === 0) {
      chrome.runtime.sendMessage({
        type: 'STREAM_ERROR',
        error: 'Could not extract page content. Try selecting text instead.'
      }).catch(() => {});
      return;
    }
    
    sendActionToSidePanel(action, pageContent, true);
  } catch (error) {
    console.error('[Kaguya Writer] Create mode error:', error);
    chrome.runtime.sendMessage({
      type: 'STREAM_ERROR',
      error: 'Failed to extract page content: ' + error.message
    }).catch(() => {});
  }
}

// Handle rewrite mode
async function handleRewriteMode(action, selectedText, tab) {
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'GENERATING_START' });
  } catch (e) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js']
      });
      await new Promise(r => setTimeout(r, 100));
      await chrome.tabs.sendMessage(tab.id, { type: 'GENERATING_START' });
    } catch (injectErr) {
      console.warn('[Kaguya Writer] Could not show generating indicator:', injectErr);
    }
  }
  
  try {
    const profile = await getActiveProfile();
    
    if (!profile || !profile.apiKey) {
      await chrome.tabs.sendMessage(tab.id, { type: 'GENERATING_END' }).catch(() => {});
      await chrome.tabs.sendMessage(tab.id, {
        type: 'SHOW_TOAST',
        message: 'Please configure API key in settings',
        duration: 3000
      }).catch(() => {});
      return;
    }
    
    const fullPrompt = GLOBAL_INSTRUCTIONS + action.prompt_template;
    const prompt = fullPrompt.replace(/\{\{text\}\}/g, selectedText);
    
    const stream = await makeAIRequest(profile, prompt);
    let fullText = '';
    
    for await (const chunk of stream) {
      fullText += chunk;
      chrome.tabs.sendMessage(tab.id, { type: 'GENERATING_CHUNK' }).catch(() => {});
    }
    
    await chrome.tabs.sendMessage(tab.id, { type: 'GENERATING_END' }).catch(() => {});
    
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'REPLACE_TEXT', newText: fullText, originalText: selectedText });
    } catch (err) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js']
      });
      await new Promise(r => setTimeout(r, 100));
      await chrome.tabs.sendMessage(tab.id, { type: 'REPLACE_TEXT', newText: fullText, originalText: selectedText });
    }
  } catch (error) {
    console.error('[Kaguya Writer] Rewrite error:', error);
    await chrome.tabs.sendMessage(tab.id, { type: 'GENERATING_END' }).catch(() => {});
    await chrome.tabs.sendMessage(tab.id, {
      type: 'SHOW_TOAST',
      message: 'Error: ' + error.message,
      duration: 3000
    }).catch(() => {});
  }
}

// Make AI request - OpenAI-compatible format only
async function* makeAIRequest(profile, prompt) {
  const { apiUrl, apiKey, model } = profile || {};
  
  if (!apiKey) throw new Error('API key not configured');
  if (!apiUrl) throw new Error('API URL not configured');
  
  const requestBody = {
    model: model || 'gpt-4o',
    messages: [{ role: 'user', content: prompt }],
    stream: true
  };
  
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(requestBody)
  });
  
  if (!response.ok) {
    const error = await response.text();
    throw new Error(`API Error: ${response.status} - ${error}`);
  }
  
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    
    const chunk = decoder.decode(value, { stream: true });
    const lines = chunk.split('\n');
    
    for (const line of lines) {
      if (!line.trim() || line.trim() === 'data: [DONE]') continue;
      
      try {
        if (line.startsWith('data: ')) {
          const data = JSON.parse(line.slice(6));
          if (data.choices?.[0]?.delta?.content) {
            yield data.choices[0].delta.content;
          }
        }
      } catch (e) {
        continue;
      }
    }
  }
}

// Handle extension icon click
chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
    sidePanelOpen = true;
  } catch (error) {
    console.error('[Kaguya Writer] Failed to open side panel:', error);
  }
});

// Build menus on startup
buildContextMenus().catch(console.error);
refreshCache().catch(console.error);
