// Kaguya Writer - Content Script
(() => {
  if (window.__kaguyaWriterContentLoaded) return;
  window.__kaguyaWriterContentLoaded = true;

  let activeToast = null;
  let toastHideTimer = null;

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message.type) {
      case 'REPLACE_TEXT':
        handleTextReplacement(message.newText, message.originalText)
          .then(success => sendResponse({ success }))
          .catch(error => {
            showToast('Error: ' + error.message, 'error');
            sendResponse({ success: false, error: error.message });
          })
          .finally(() => hideGeneratingToast());
        return true;
      case 'SHOW_TOAST':
        showToast(message.message, 'error', message.duration || 3000);
        sendResponse({ success: true });
        break;
      case 'GENERATING_START':
        showToast('Rewriting…', 'loading');
        sendResponse({ success: true });
        break;
      case 'GENERATING_END':
        hideGeneratingToast();
        sendResponse({ success: true });
        break;
      case 'GET_PAGE_CONTENT':
        try {
          sendResponse({
            success: true,
            content: extractPageContent(),
            heading: document.querySelector('h1')?.innerText?.trim(),
            sections: [...document.querySelectorAll('h2, h3')]
              .filter(el => !el.closest('nav, aside, footer'))
              .map(el => el.innerText?.trim())
              .filter(text => text && text.length <= 60)
              .slice(0, 8),
            title: document.title || '',
            url: window.location.href
          });
        } catch (error) {
          sendResponse({ success: false, error: error.message });
        }
        break;
    }
  });

  function isEditableTextControl(element) {
    return Boolean(element && !element.disabled && !element.readOnly &&
      (element.localName === 'textarea' ||
        (element.localName === 'input' && ['text', 'search', 'url', 'tel', 'password', 'email'].includes(element.type))));
  }

  function isEditableElement(element) {
    if (!element) return false;
    if (element.isContentEditable) return true;
    return document.designMode.toLowerCase() === 'on' && !element.closest('[contenteditable="false"]');
  }

  function insertTextWithUndo(text) {
    try {
      return document.execCommand('insertText', false, text);
    } catch {
      return false;
    }
  }

  function replaceInTextControl(element, start, end, newText) {
    const supportsSelection = element.selectionStart != null;
    if (supportsSelection) {
      element.setSelectionRange(start, end);
      if (insertTextWithUndo(newText)) return;
    }

    if (supportsSelection && typeof element.setRangeText === 'function') {
      element.setRangeText(newText, start, end, 'end');
    } else {
      element.value = element.value.slice(0, start) + newText + element.value.slice(end);
      if (supportsSelection) element.setSelectionRange(start + newText.length, start + newText.length);
    }
    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function replaceInEditableElement(element, range, selection, newText) {
    const active = document.activeElement;
    if ((active?.contains(element) || document.designMode.toLowerCase() === 'on') && insertTextWithUndo(newText)) return;

    const fragment = document.createDocumentFragment();
    newText.split(/\r?\n/).forEach((line, index) => {
      if (index) fragment.append(document.createElement('br'));
      fragment.append(document.createTextNode(line));
    });
    const lastNode = fragment.lastChild;
    range.deleteContents();
    range.insertNode(fragment);
    range.setStartAfter(lastNode);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  }

  async function handleTextReplacement(newText, originalText) {
    const active = document.activeElement;
    const activeIsTextControl = isEditableTextControl(active);

    if (activeIsTextControl) {
      const { selectionStart: start, selectionEnd: end } = active;
      if (start != null && end != null && start !== end &&
          (!originalText || active.value.slice(start, end) === originalText)) {
        replaceInTextControl(active, start, end, newText);
        showToast('Text replaced!', 'success');
        return true;
      }
    }

    const selection = window.getSelection();
    if (!activeIsTextControl && selection?.rangeCount && !selection.isCollapsed &&
        (!originalText || selection.toString() === originalText)) {
      const range = selection.getRangeAt(0);
      const nodeElement = node => node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      const editable = nodeElement(range.commonAncestorContainer);
      if (isEditableElement(editable) && isEditableElement(nodeElement(range.startContainer)) &&
          isEditableElement(nodeElement(range.endContainer))) {
        const editor = active?.isContentEditable && active.contains(editable) ? active : editable;
        replaceInEditableElement(editor, range, selection, newText);
        showToast('Text replaced!', 'success');
        return true;
      }
    }

    if (activeIsTextControl && originalText) {
      const start = active.value.indexOf(originalText);
      if (start !== -1 && active.value.indexOf(originalText, start + 1) === -1) {
        replaceInTextControl(active, start, start + originalText.length, newText);
        showToast('Text replaced!', 'success');
        return true;
      }
    }

    try {
      await copyResult(newText);
      const shortcut = navigator.platform.startsWith('Mac') ? '⌘ V' : 'Ctrl+V';
      showToast('Result copied.', 'success', 5000, shortcut);
      return true;
    } catch (error) {
      console.error('[Kaguya Writer] Clipboard fallback failed:', error);
      showToast('Could not replace text or copy the result. Please try again.', 'error', 5000);
      return false;
    }
  }

  async function copyResult(text) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }

    const previousFocus = document.activeElement;
    const selection = window.getSelection();
    const ranges = Array.from({ length: selection?.rangeCount || 0 }, (_, i) => selection.getRangeAt(i).cloneRange());
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.cssText = 'position: fixed; left: -10000px; top: 0;';
    document.body.append(field);
    try {
      field.select();
      if (!document.execCommand('copy')) throw new Error('Clipboard access was denied.');
    } finally {
      field.remove();
      previousFocus?.focus({ preventScroll: true });
      selection?.removeAllRanges();
      ranges.forEach(range => selection.addRange(range));
    }
  }

  // Keep the page's styles out of the notification and our styles off the page.
  function showToast(message, type = 'info', duration = 3000, shortcut = '') {
    if (!document.body) return;
    clearTimeout(toastHideTimer);
    activeToast?.remove();

    const toast = document.createElement('div');
    const loading = type === 'loading';
    toast.id = loading ? 'kaguya-writer-generating' : 'kaguya-writer-toast';
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    const root = toast.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host {
        all: initial !important;
        position: fixed !important;
        bottom: 20px !important;
        right: min(20px, 4vw) !important;
        z-index: 2147483647 !important;
        pointer-events: none !important;
        direction: ltr !important;
      }
      .bubble {
        display: flex;
        align-items: center;
        gap: 10px;
        box-sizing: border-box;
        max-width: min(380px, 92vw);
        padding: 9px 16px 9px 10px;
        border: 1px solid #d4e6ff32;
        border-radius: 20px;
        background: linear-gradient(115deg, #38597a55, #282e551a 50%, #58468e55), #0b1020eb;
        backdrop-filter: blur(20px) saturate(145%);
        box-shadow: inset 0 1px #ffffff26, inset 0 -1px #bddcff10, 0 6px 20px #03071930;
        color: #f2f6ff;
        font: 500 14px/1.5 system-ui, sans-serif;
        overflow-wrap: anywhere;
        animation: appear 160ms ease-out;
      }
      .icon {
        flex: none;
        display: grid;
        place-items: center;
        width: 30px;
        height: 30px;
        border-radius: 50%;
        background: #bbdaff1a;
        box-shadow: inset 0 1px #ffffff26;
        color: #addfff;
      }
      .success .icon { color: #89dcb6; }
      .error .icon { color: #ff9b99; }
      .loading .icon::before {
        content: "";
        width: 13px;
        height: 13px;
        border: 2px solid #addfff40;
        border-top-color: currentColor;
        border-radius: 50%;
        animation: spin 800ms linear infinite;
      }
      kbd {
        padding: 2px 6px;
        border-radius: 6px;
        background: #d4e6ff16;
        border: 1px solid #d4e6ff30;
        font: 500 12px system-ui, sans-serif;
        white-space: nowrap;
      }
      @keyframes spin { to { transform: rotate(360deg); } }
      @keyframes appear { from { opacity: 0; transform: translateY(6px); } }
      @media (prefers-reduced-motion: reduce) {
        .bubble, .loading .icon::before { animation: none; }
      }
      @media (prefers-reduced-transparency: reduce) {
        .bubble { background: #202a41; backdrop-filter: none; }
      }
    `);
    root.adoptedStyleSheets = [sheet];
    const bubble = document.createElement('div');
    bubble.className = 'bubble ' + type;
    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.setAttribute('aria-hidden', 'true');
    if (!loading) {
      const paths = {
        success: 'M5 12l5 5L19 7',
        error: 'M12 7v6m0 4h.01M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
        info: 'M12 11v6m0-10h.01M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0'
      };
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '18');
      svg.setAttribute('height', '18');
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', paths[type]);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '2');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.append(path);
      icon.append(svg);
    }
    const label = document.createElement('span');
    label.textContent = message;
    if (shortcut) {
      const key = document.createElement('kbd');
      key.textContent = shortcut;
      label.append(' Paste with ', key);
    }
    bubble.append(icon, label);
    root.append(bubble);
    document.body.append(toast);
    activeToast = toast;
    if (!loading) toastHideTimer = setTimeout(dismissToast, duration);
  }

  function dismissToast() {
    const toast = activeToast;
    if (!toast) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      toast.remove();
      activeToast = null;
      return;
    }
    toast.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, fill: 'forwards' });
    toastHideTimer = setTimeout(() => {
      toast.remove();
      if (activeToast === toast) activeToast = null;
    }, 150);
  }

  function hideGeneratingToast() {
    if (activeToast?.id === 'kaguya-writer-generating') dismissToast();
  }

  function extractPageContent() {
    if (!document.body) return '';

    const contentSelectors = [
      'article', 'main', '[role="main"]', '.content', '.post-content',
      '.entry-content', '.article-content', '#content', '#main-content'
    ];
    const unwanted = [
      'script', 'style', 'nav', 'header', 'footer', 'aside', '[role="navigation"]',
      '[role="complementary"]', '.sidebar', '.menu', '.navigation', '.ads',
      '.advertisement', '.social-share', '.comments', '.related-posts', '.tag-cloud',
      'iframe', 'button', 'input', 'select', 'textarea', 'noscript', 'template',
      'svg', '[hidden]', '[aria-hidden="true"]', '#kaguya-writer-toast', '#kaguya-writer-generating'
    ].join(', ');
    const blocks = 'p, div, h1, h2, h3, h4, h5, h6, li, tr, br, section, article, blockquote, pre, td, th';

    function cleanText(element) {
      if (element.closest(unwanted)) return '';
      const clone = element.cloneNode(true);
      clone.querySelectorAll(unwanted).forEach(node => node.remove());
      clone.querySelectorAll(blocks).forEach(node => {
        node.before('\n');
        node.after('\n');
      });
      return clone.textContent
        .replace(/[^\S\n]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    let text = '';
    for (const selector of contentSelectors) {
      for (const candidate of document.querySelectorAll(selector)) {
        const candidateText = cleanText(candidate);
        if (candidateText.length >= 100) {
          text = candidateText;
          break;
        }
      }
      if (text) break;
    }
    if (!text) text = cleanText(document.body);

    const maxLength = 20000;
    return text.length > maxLength ? text.slice(0, maxLength) + '\n\n[Page content truncated due to length...]' : text;
  }
})();
