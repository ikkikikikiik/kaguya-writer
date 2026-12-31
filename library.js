// History and quote notebook UI for the side panel.
const library = (() => {
  const historyView = document.getElementById('history');
  const historyList = document.getElementById('historyList');
  const historyStatus = document.getElementById('historyStatus');
  const historySearch = document.getElementById('historySearch');
  const clearHistory = document.getElementById('clearHistory');
  const chatTab = document.getElementById('showChats');
  const quoteTab = document.getElementById('showQuotes');
  const exportQuotes = document.getElementById('exportQuotes');
  let showingQuotes = false;
  let savedQuotes = [];
  let searchRevision = 0;
  let searchTimer;
  let savedChats = [];
  let historyRevision = 0;
  let openRevision = 0;

  function saveConversation() {
    if (privateWindow) return;
    const chat = conversation;
    chatHistory.save(chat).then(() => {
      if (!showingQuotes && historyView.classList.contains('active')) showHistory();
    }).catch(error => {
      const warning = error.name === 'QuotaExceededError'
        ? 'Storage full. Delete older chats to save this conversation.'
        : 'Could not save this chat. Check storage or reopen the latest version from History.';
      if (conversation === chat) showChatStatus(warning, 'error');
      if (historyView.classList.contains('active')) historyStatus.textContent = warning;
    });
  }

  function selectLibrary(quotes) {
    openRevision++;
    showingQuotes = quotes;
    chatTab.setAttribute('aria-pressed', String(!quotes));
    quoteTab.setAttribute('aria-pressed', String(quotes));
    historySearch.placeholder = quotes ? 'Search quotes, sources, notes and tags' : 'Search conversations';
    historySearch.setAttribute('aria-label', historySearch.placeholder);
    historySearch.value = '';
    historyList.replaceChildren();
    historyStatus.textContent = '';
    clearHistory.hidden = exportQuotes.hidden = true;
    showHistory();
  }

  async function showHistory() {
    const revision = ++historyRevision;
    searchRevision++;
    clearTimeout(searchTimer);
    if (privateWindow) {
      historyStatus.textContent = 'History and quotes are disabled in incognito windows.';
      historySearch.disabled = true;
      return;
    }
    try {
      const rows = showingQuotes ? await chatHistory.listQuotes() : await chatHistory.list();
      if (revision !== historyRevision) return;
      if (showingQuotes) savedQuotes = rows.sort((a, b) => b.createdAt - a.createdAt);
      else savedChats = rows.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt);
      renderHistory();
    } catch {
      if (revision === historyRevision) historyStatus.textContent = 'Could not load saved items.';
    }
  }

  function renderHistory() {
    const query = historySearch.value.trim().toLowerCase();
    const revision = ++searchRevision;
    clearTimeout(searchTimer);
    historyList.replaceChildren();
    clearHistory.hidden = showingQuotes || !savedChats.length;
    exportQuotes.hidden = !showingQuotes || !savedQuotes.length;
    if (showingQuotes) return renderQuotes(query);
    if (!query) return renderChats(query, new Map());
    historyStatus.textContent = 'Searching…';
    searchTimer = setTimeout(async () => {
      const current = () => revision === searchRevision && !showingQuotes;
      try {
        const matches = await chatHistory.search(query, current);
        if (current()) renderChats(query, matches);
      } catch {
        if (current()) historyStatus.textContent = 'Could not search saved messages.';
      }
    }, 100);
  }

  function renderChats(query, matches) {
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    for (const chat of savedChats) {
      const match = matches.get(chat.id);
      if (!chat.title.toLowerCase().includes(query) && !match) continue;
      const row = document.getElementById('historyRow').content.cloneNode(true);
      const open = row.querySelector('.history-open');
      if (chat.id === conversation.id) open.setAttribute('aria-current', 'true');
      open.classList.toggle('pinned', Boolean(chat.pinned));
      open.querySelector('span').textContent = chat.title;
      open.querySelector('small').textContent = match?.snippet || chat.preview;
      open.querySelector('time').textContent = date.format(chat.updatedAt);
      open.onclick = () => openConversation(chat.id, match?.id);
      const more = row.querySelector('.history-more');
      more.onclick = () => {
        const card = more.parentElement;
        const existing = card.querySelector('.library-actions');
        more.setAttribute('aria-expanded', String(!existing));
        if (existing) return existing.remove();
        const actions = document.createElement('div');
        actions.className = 'library-actions';
        for (const [label, handler] of [
          [chat.pinned ? 'Unpin' : 'Pin', () => changeLibrary(() => chatHistory.updateChat(chat.id, { pinned: !chat.pinned }))],
          ['Rename', () => editLibrary(chat, false)],
          ['Export .md', () => exportChat(chat)]
        ]) {
          const button = document.createElement('button');
          button.textContent = label;
          button.onclick = handler;
          actions.append(button);
        }
        card.append(actions);
        actions.scrollIntoView({ block: 'nearest' });
      };
      const remove = row.querySelector('.history-delete');
      remove.setAttribute('aria-label', 'Delete ' + chat.title);
      remove.onclick = () => deleteHistory(chat);
      historyList.append(row);
    }
    historyStatus.textContent = !savedChats.length ? 'Your conversations will appear here after you send a message.'
      : !historyList.childElementCount ? 'No matching conversations.' : '';
  }

  async function changeLibrary(operation) {
    try {
      await operation();
      await showHistory();
    } catch {
      historyStatus.textContent = 'Could not update this item. Reopen History and try again.';
    }
  }

  function editLibrary(item, quote) {
    const dialog = document.getElementById('libraryEditor');
    const title = document.getElementById('libraryValue');
    const notes = document.getElementById('quoteNotes');
    const tags = document.getElementById('quoteTags');
    document.getElementById('libraryTitle').textContent = quote ? 'Edit quote notes' : 'Rename chat';
    title.parentElement.hidden = title.disabled = quote;
    title.value = item.title;
    document.getElementById('quoteFields').hidden = !quote;
    notes.value = item.notes || '';
    tags.value = item.tags?.join(', ') || '';
    document.getElementById('cancelLibrary').onclick = () => dialog.close();
    document.getElementById('libraryForm').onsubmit = event => {
      event.preventDefault();
      if (!quote && !title.value.trim()) return title.select();
      const changes = quote ? {
        notes: notes.value.trim(),
        tags: [...new Set(tags.value.split(',').map(tag => tag.trim()).filter(Boolean))]
      } : { title: title.value.trim(), renamed: true };
      dialog.close();
      changeLibrary(() => quote ? chatHistory.updateQuote(item.id, changes) : chatHistory.updateChat(item.id, changes));
    };
    dialog.showModal();
    (quote ? notes : title).select();
  }

  function renderQuotes(query) {
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
    for (const quote of savedQuotes) {
      const { text, title, url, notes, tags } = quote;
      if (![text, title, url, notes, ...tags].some(value => value.toLowerCase().includes(query))) continue;
      const row = document.getElementById('quoteRow').content.cloneNode(true);
      const source = row.querySelector('a');
      source.textContent = title;
      if (isValidHttpUrl(url)) {
        source.href = url;
        source.title = url;
      }
      row.querySelector('blockquote').textContent = text;
      row.querySelector('.quote-notes').textContent = notes;
      row.querySelector('small').textContent = [date.format(quote.createdAt), ...tags.map(tag => '#' + tag)].join('  ');
      const attach = row.querySelector('.use-quote');
      attach.title = 'Include the quote and source in a message. Notes and tags stay local.';
      if (currentAttachments.some(item => item.quoteId === quote.id)) {
        attach.textContent = 'Attached';
        attach.disabled = true;
      }
      attach.onclick = () => {
        currentAttachments.push({ type: 'quote', quoteId: quote.id, name: title, data: { text, url } });
        switchTab('chat');
        showAttachmentPreview();
        elements.chatInput.focus();
      };
      row.querySelector('.edit-quote').onclick = () => editLibrary(quote, true);
      row.querySelector('.delete-quote').onclick = () => {
        if (confirm('Delete this quote and its notes?')) changeLibrary(() => chatHistory.removeQuote(quote.id));
      };
      historyList.append(row);
    }
    historyStatus.textContent = !savedQuotes.length ? 'Select text on a webpage and right-click → Kaguya Writer → Save quote.'
      : !historyList.childElementCount ? 'No matching quotes.' : '';
  }

  function downloadMarkdown(name, text) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    link.download = (name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').slice(0, 90) || 'Kaguya') + '.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  async function exportChat(chat) {
    try {
      const messages = await chatHistory.load(chat.id);
      if (!messages) throw new Error();
      const sections = messages.map(message => {
        const body = [message.content];
        const attachments = Array.isArray(message.attachment) ? message.attachment : [message.attachment];
        for (const item of attachments.filter(Boolean)) {
          body.push('Attachment: ' + item.name);
          if (item.type === 'quote') body.push(markdownQuote(item.data.text, item.data.url));
        }
        if (message.sources?.length) {
          const references = message.sources.map((source, index) => {
            const pages = [...new Set(source.passages.map(p => p.page).filter(Boolean))];
            const detail = pages.length ? ' (pages ' + pages.join(', ') + ')' : '';
            return '- [' + (index + 1) + '] ' + source.name + detail + (source.url ? ' — ' + source.url : '');
          });
          body.push('### Sources sent\n\n' + references.join('\n'));
        }
        return '## ' + (message.role === 'user' ? 'You' : 'Kaguya') + '\n\n' + body.join('\n\n');
      });
      downloadMarkdown(chat.title, ['# ' + chat.title, ...sections].join('\n\n') + '\n');
    } catch {
      historyStatus.textContent = 'Could not export this conversation.';
    }
  }

  function markdownQuote(text, url) {
    return '> ' + text.replace(/\r?\n/g, '\n> ') + (url ? '\n\nSource: ' + url : '');
  }

  function exportNotebook() {
    const sections = savedQuotes.map(quote => [
      '## ' + quote.title, new Date(quote.createdAt).toISOString(),
      markdownQuote(quote.text, quote.url), quote.notes, quote.tags.map(tag => '#' + tag).join(' ')
    ].filter(Boolean).join('\n\n'));
    downloadMarkdown('Kaguya quotes', ['# Saved quotes', ...sections].join('\n\n') + '\n');
  }

  function focusMatch(messageId) {
    elements.chatMessages.querySelector('.search-match')?.classList.remove('search-match');
    if (!messageId) return;
    const target = elements.chatMessages.querySelector('[data-message-id="' + CSS.escape(messageId) + '"]');
    target?.classList.add('search-match');
    target?.scrollIntoView({ block: 'center' });
  }

  async function openConversation(id, matchId) {
    const revision = ++openRevision;
    if (conversation.id === id && conversation.isStreaming) {
      switchTab('chat');
      return focusMatch(matchId);
    }
    try {
      const messages = await chatHistory.load(id);
      if (revision !== openRevision || !historyView.classList.contains('active')) return;
      if (!messages?.length) return showHistory();
      if (conversation.id === id && messages.at(-1).id === conversation.messages.at(-1)?.id) {
        switchTab('chat');
        return focusMatch(matchId);
      }
      if ((elements.chatInput.value.trim() || currentAttachments.some(item => !item.automatic)) &&
          !confirm('Discard the unsent draft and open this conversation?')) return;
      abortActiveStream();
      switchTab('chat');
      resetChat({ id, messages, savedId: messages.at(-1).id, isStreaming: false });
      focusMatch(matchId);
    } catch {
      historyStatus.textContent = 'Could not open this conversation.';
    }
  }

  async function deleteHistory(chat) {
    if (!confirm(chat ? `Delete “${chat.title}” and its attachments?` : 'Delete all conversations and their attachments? This cannot be undone.')) return;
    openRevision++;
    const current = conversation;
    const deletingCurrent = !chat || current.id === chat.id;
    if (deletingCurrent) abortActiveStream();
    try {
      await chatHistory.remove(chat?.id);
      if (deletingCurrent && current === conversation && current.messages.length) startNewChat();
      await showHistory();
    } catch {
      historyStatus.textContent = 'Could not delete history. Please try again.';
    }
  }

  function setup() {
    historySearch.addEventListener('input', renderHistory);
    chatTab.onclick = () => selectLibrary(false);
    quoteTab.onclick = () => selectLibrary(true);
    exportQuotes.onclick = exportNotebook;
    document.getElementById('attachQuote').onclick = () => {
      hideAttachMenu();
      showingQuotes = true;
      switchTab('history');
    };
    clearHistory.addEventListener('click', () => deleteHistory());
  }

  function switchView(tabId) {
    if (tabId === 'history') selectLibrary(showingQuotes);
    else {
      openRevision++;
      historyRevision++;
      searchRevision++;
      clearTimeout(searchTimer);
    }
  }

  function refreshQuotes() {
    if (showingQuotes && historyView.classList.contains('active')) showHistory();
  }

  return { setup, switchView, refreshQuotes, saveConversation };
})();
