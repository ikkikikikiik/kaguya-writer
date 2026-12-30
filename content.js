// Kaguya Writer - Content Script
(() => {
  if (window.__kaguyaWriterContentLoaded) return;
  window.__kaguyaWriterContentLoaded = true;

  let generatingToast = null;
  let generatingInterval = null;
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
        showToast(message.message, 'info', message.duration || 3000);
        sendResponse({ success: true });
        break;
      case 'GENERATING_START':
        showGeneratingToast();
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
            hasCode: Boolean(document.querySelector('pre code, pre.highlight')),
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
      showToast('Result copied! Paste with Ctrl+V to insert.', 'info', 5000);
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

  function hideGeneratingToast(immediate = false) {
    clearInterval(generatingInterval);
    generatingInterval = null;
    const toastToRemove = generatingToast;
    generatingToast = null;
    if (!toastToRemove) return;
    if (immediate) {
      toastToRemove.remove();
    } else {
      toastToRemove.style.animation = 'kaguya-toast-out 0.3s ease forwards';
      setTimeout(() => toastToRemove.remove(), 300);
    }
  }

  // Show generating toast with spinner
  function showGeneratingToast() {
    if (!document.body) return;
    hideGeneratingToast(true);
    ensureStylesInjected();

    const toast = document.createElement('div');
    toast.id = 'kaguya-writer-generating';

    // Spinner + text
    toast.innerHTML = `
      <span class="kaguya-spinner"></span>
      <span class="kaguya-text">Rewriting</span>
    `;

    toast.style.cssText = `
      position: fixed;
      bottom: 24px;
      right: 24px;
      background: rgba(100, 200, 255, 0.08);
      backdrop-filter: blur(20px) saturate(180%);
      -webkit-backdrop-filter: blur(20px) saturate(180%);
      border: 1px solid rgba(100, 220, 255, 0.2);
      border-radius: 16px;
      color: #64dcff;
      padding: 16px 24px;
      font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif;
      font-size: 14px;
      font-weight: 500;
      z-index: 2147483647;
      box-shadow: 0 4px 20px rgba(100, 200, 255, 0.15), 0 8px 32px rgba(0, 0, 0, 0.3);
      display: flex;
      align-items: center;
      gap: 12px;
      animation: kaguya-toast-in 0.4s cubic-bezier(0.34, 1.56, 0.64, 1);
      text-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
      letter-spacing: 0.01em;
    `;

    document.body.appendChild(toast);
    generatingToast = toast;

    // Animate dots
    const textEl = toast.querySelector('.kaguya-text');
    let dots = 0;
    generatingInterval = setInterval(() => {
      dots = (dots + 1) % 4;
      textEl.textContent = 'Rewriting' + '.'.repeat(dots);
    }, 400);
  }

  function ensureStylesInjected() {
    if (!document.getElementById('kaguya-writer-styles')) {
      const style = document.createElement('style');
      style.id = 'kaguya-writer-styles';
      style.textContent = `
        @keyframes kaguya-toast-in {
          from { transform: translateY(100px) scale(0.95); opacity: 0; }
          to { transform: translateY(0) scale(1); opacity: 1; }
        }
        @keyframes kaguya-toast-out {
          from { transform: translateY(0) scale(1); opacity: 1; }
          to { transform: translateY(100px) scale(0.95); opacity: 0; }
        }
        @keyframes toast-in {
          from { transform: translateY(100px) scale(0.95); opacity: 0; }
          to { transform: translateY(0) scale(1); opacity: 1; }
        }
        @keyframes toast-out {
          from { transform: translateY(0) scale(1); opacity: 1; }
          to { transform: translateY(100px) scale(0.95); opacity: 0; }
        }
        @keyframes kaguya-spin {
          to { transform: rotate(360deg); }
        }
        .kaguya-spinner {
          display: inline-block;
          width: 18px;
          height: 18px;
          border: 2px solid rgba(100, 220, 255, 0.2);
          border-top-color: #64dcff;
          border-radius: 50%;
          animation: kaguya-spin 0.8s linear infinite;
          box-shadow: 0 0 10px rgba(100, 200, 255, 0.3);
        }
        .kaguya-dots::after {
          content: '';
          animation: kaguya-dots 1.5s steps(4, end) infinite;
        }
        @keyframes kaguya-dots {
          0% { content: ''; }
          25% { content: '.'; }
          50% { content: '..'; }
          75% { content: '...'; }
          100% { content: ''; }
        }
      `;
      (document.head || document.documentElement).appendChild(style);
    }
  }

  // Show toast notification - Liquid Glass style
  function showToast(message, type = 'info', duration = 3000) {
    if (!document.body) return;
    ensureStylesInjected();
    clearTimeout(toastHideTimer);
    // Remove existing toast
    const existing = document.getElementById('kaguya-writer-toast');
    if (existing) {
      existing.remove();
    }

    // Create toast element
    const toast = document.createElement('div');
    toast.id = 'kaguya-writer-toast';
    toast.textContent = message;

    // Glass morphism colors based on type
    const glassStyles = {
      success: {
        bg: 'rgba(100, 255, 150, 0.12)',
        border: 'rgba(100, 255, 150, 0.25)',
        glow: '0 4px 20px rgba(100, 255, 150, 0.15)',
        text: '#6bff9e'
      },
      info: {
        bg: 'rgba(100, 200, 255, 0.12)',
        border: 'rgba(100, 220, 255, 0.25)',
        glow: '0 4px 20px rgba(100, 200, 255, 0.15)',
        text: '#64dcff'
      },
      error: {
        bg: 'rgba(255, 100, 100, 0.12)',
        border: 'rgba(255, 100, 100, 0.25)',
        glow: '0 4px 20px rgba(255, 100, 100, 0.15)',
        text: '#ff6b6b'
      }
    };

    const style = glassStyles[type] || glassStyles.info;

    toast.style.cssText = `
      position: fixed;
      bottom: 24px;
      right: 24px;
      background: ${style.bg};
      backdrop-filter: blur(20px) saturate(180%);
      -webkit-backdrop-filter: blur(20px) saturate(180%);
      border: 1px solid ${style.border};
      border-radius: 16px;
      color: ${style.text};
      padding: 16px 24px;
      font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif;
      font-size: 14px;
      font-weight: 500;
      z-index: 2147483647;
      box-shadow: ${style.glow}, 0 8px 32px rgba(0, 0, 0, 0.3);
      animation: toast-in 0.4s cubic-bezier(0.34, 1.56, 0.64, 1);
      max-width: 320px;
      word-wrap: break-word;
      letter-spacing: 0.01em;
      text-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
    `;

    document.body.appendChild(toast);

    // Auto remove with smooth exit
    toastHideTimer = setTimeout(() => {
      toastHideTimer = null;
      toast.style.animation = 'toast-out 0.3s cubic-bezier(0.4, 0, 0.2, 1) forwards';
      setTimeout(() => toast.remove(), 300);
    }, duration);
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
