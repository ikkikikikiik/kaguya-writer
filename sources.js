// Side-panel controls for explicitly chosen tabs and saved source excerpts.
const sourcesUI = (() => {
  const picker = document.getElementById('tabPicker');
  const choices = document.getElementById('tabChoices');
  const filter = document.getElementById('tabFilter');
  const add = document.getElementById('addTabs');
  const status = document.getElementById('tabStatus');
  const compare = document.getElementById('compareSources');

  // Reload discarded pages in the background. Frozen pages still have live
  // state, so briefly activate them instead and serialize those focus changes.
  let activationQueue = Promise.resolve();

  async function readTab(chosen, signal) {
    async function current() {
      signal.throwIfAborted();
      const tab = await chrome.tabs.get(chosen.id).catch(() => null);
      if (!tab) throw new Error('The tab was closed.');
      if (tab.windowId !== chosen.windowId || tab.url !== chosen.url ||
          (tab.pendingUrl && tab.pendingUrl !== chosen.url)) {
        throw new Error('Tab changed. Choose it again.');
      }
      signal.throwIfAborted();
      return tab;
    }

    async function readWhenReady() {
      const deadline = Date.now() + 15000;
      const timeout = new Error('This tab took too long to wake. Open it and try again.');
      let attempts = 0;
      let reloading = false;
      while (Date.now() < deadline) {
        const tab = await current();
        if (tab.discarded && !reloading) {
          reloading = true;
          await chrome.tabs.reload(tab.id);
        } else if (!tab.discarded && !tab.frozen && tab.status === 'complete') {
          let timer;
          try {
            const page = await Promise.race([
              extractPageContent(tab.id, true),
              new Promise((_, reject) => { timer = setTimeout(reject, deadline - Date.now(), timeout); })
            ]);
            if (page.url !== chosen.url) throw new Error('Tab changed. Choose it again.');
            return page;
          } catch (error) {
            // A restored single-page app can finish loading before its text appears.
            if (++attempts >= 4 || !error.message.startsWith('No readable text')) throw error;
          } finally {
            clearTimeout(timer);
          }
        }
        await new Promise(resolve => setTimeout(resolve, attempts ? 500 : 150));
      }
      throw timeout;
    }

    const tab = await current();
    if (tab.discarded || !tab.frozen) return readWhenReady();

    const task = activationQueue.then(async () => {
      const [previous] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
      const latest = await current();
      if (!latest.frozen || latest.active) return readWhenReady();
      await chrome.tabs.update(tab.id, { active: true });
      try {
        return await readWhenReady();
      } finally {
        const [active] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
        if (previous && active?.id === tab.id) {
          const original = await chrome.tabs.get(previous.id).catch(() => null);
          if (original?.windowId === tab.windowId) {
            await chrome.tabs.update(original.id, { active: true }).catch(() => {});
          }
        }
      }
    });
    activationQueue = task.catch(() => {});
    return task;
  }

  async function chooseTabs() {
    hideAttachMenu();
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const attached = new Set(currentAttachments.filter(item => item.type === 'page').map(item => item.data?.url));
    const selected = new Map();
    const seen = new Set();
    filter.value = '';
    choices.replaceChildren();
    const rows = [];
    function update() {
      const query = filter.value.trim().toLowerCase();
      for (const { row, search } of rows) row.hidden = !search.includes(query);
      status.textContent = rows.some(item => !item.row.hidden) ? '' : 'No matching accessible tabs.';
      add.textContent = selected.size ? 'Attach (' + selected.size + ')' : 'Attach';
      add.disabled = !selected.size;
    }
    for (const tab of tabs) {
      if (!isValidHttpUrl(tab.url) || tab.incognito !== privateWindow || seen.has(tab.url)) continue;
      seen.add(tab.url);
      const row = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.disabled = checkbox.checked = attached.has(tab.url);
      checkbox.onchange = () => {
        if (checkbox.checked) selected.set(tab.id, tab);
        else selected.delete(tab.id);
        update();
      };
      const info = document.createElement('span');
      info.textContent = tab.title || tab.url;
      const domain = document.createElement('small');
      const state = checkbox.disabled ? ' · Attached' : tab.discarded || tab.frozen ? ' · Sleeping' : '';
      domain.textContent = new URL(tab.url).hostname + state;
      info.append(domain);
      row.title = tab.url;
      row.append(checkbox, info);
      choices.append(row);
      rows.push({ row, search: (tab.title + ' ' + tab.url).toLowerCase() });
    }
    filter.oninput = update;
    add.onclick = async () => {
      picker.close();
      const results = await Promise.all([...selected.values()].map(tab => attachCurrentPage(false, tab)));
      const failures = results.filter(Boolean);
      if (failures.length) showChatStatus(failures.join(' '), 'error', 6500);
    };
    update();
    picker.showModal();
    filter.focus();
  }

  function updateCompare() {
    const count = currentAttachments.filter(research.isSource).length;
    const welcome = elements.chatMessages.querySelector('.chat-welcome');
    compare.classList.toggle('hidden', count < 2 || Boolean(welcome));
    compare.textContent = welcome ? '' : 'Compare ' + count + ' sources';
    compare.disabled = conversation.isStreaming || currentAttachments.some(item => item.loading);
    if (!welcome) return;
    for (const action of ['compare', 'summaries']) {
      const button = welcome.querySelector('[data-action="' + action + '"]');
      button.classList.toggle('hidden', count < 2);
      button.disabled = compare.disabled;
      button.textContent = (action === 'compare' ? 'Compare ' : 'Summarize ') + count + ' sources';
    }
  }

  function sendSources(action) {
    if (compare.disabled || conversation.isStreaming) return;
    const sources = currentAttachments.filter(research.isSource);
    if (sources.length < 2) return;
    const profile = getActiveProfile();
    if (!isProfileConfigured(profile)) return showChatStatus(profileSetupMessage, 'error');
    const comparing = action === 'compare';
    const prompt = comparing
      ? 'Compare the sources attached to this message. Explain agreements, disagreements and unique contributions. Cite each source and flag gaps in the evidence.'
      : 'Summarize each source attached to this message separately with citations, then give the main takeaways.';
    const label = (comparing ? 'Compare ' : 'Summarize ') + sources.length + ' sources';
    addMessage('user', label, false, sources, prompt);
    currentAttachments = currentAttachments.filter(item => !sources.includes(item));
    showAttachmentPreview();
    return sendChatMessage(profile, conversation.messages, comparing ? 'Comparing sources…' : 'Summarizing sources…');
  }

  function openSource(source, number) {
    const dialog = document.getElementById('sourceReader');
    const list = document.getElementById('readerPassages');
    const turn = conversation.messages.find(item => item.id === source.messageId);
    const attachment = Array.isArray(turn?.attachment) ? turn.attachment[source.index] : turn?.attachment;
    if (!attachment) return showChatStatus('This snapshot is unavailable.', 'error');
    const text = research.sourceText(attachment);
    document.getElementById('readerTitle').textContent = '[' + number + '] ' + source.name;
    document.getElementById('readerInfo').textContent = source.partial
      ? 'Selected excerpts sent for this answer. Some content was omitted.'
      : 'Source text sent for this answer.';
    list.replaceChildren();
    for (const { start, end, page } of source.passages) {
      const excerpt = text.slice(start, end);
      const section = document.createElement('section');
      if (start === source.bestStart && source.passages.length > 1) {
        const match = document.createElement('strong');
        match.textContent = 'Closest keyword match';
        section.append(match);
        section.className = 'best-match';
      }
      if (page) {
        const heading = document.createElement('strong');
        heading.textContent = 'Page ' + page;
        section.append(heading);
      }
      const passage = document.createElement('p');
      passage.dir = 'auto';
      passage.textContent = excerpt;
      section.append(passage);
      if (isValidHttpUrl(source.url)) {
        const url = new URL(source.url);
        const fragment = excerpt.trim().split(/\s+/).slice(0, 14).join(' ').slice(0, 160);
        if (fragment) {
          const anchor = url.hash.split(':~:')[0];
          url.hash = anchor + ':~:text=' + encodeURIComponent(fragment.toWellFormed()).replaceAll('-', '%2D');
        }
        const link = document.createElement('a');
        link.href = url.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Open on ' + url.hostname + ' ↗';
        section.append(link);
      }
      list.append(section);
    }
    dialog.showModal();
    list.scrollTop = 0;
    list.querySelector('.best-match')?.scrollIntoView({ block: 'start' });
  }

  function render(container, sources) {
    if (!sources?.length) return;
    function button(number, full) {
      const source = sources[number - 1];
      const link = document.createElement('button');
      link.className = 'source-link';
      link.title = source.name;
      link.textContent = '[' + number + ']' + (full ? ' ' + source.name : '');
      link.setAttribute('aria-label', 'View source ' + number + ': ' + source.name);
      link.onclick = () => openSource(source, number);
      return link;
    }
    const content = container.querySelector('.message-content');
    if (!content) return;
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      if (!walker.currentNode.parentElement.closest('a, pre, code')) nodes.push(walker.currentNode);
    }
    if (sources.length === 1) {
      // Clean up older answers and providers that still repeat the marker.
      // Only edit displayed prose, leaving stored Markdown, links and code intact.
      for (const node of nodes) {
        node.data = node.data
          .replace(/^Source \[1\]/, 'The source')
          .replace(/\b(according to|from|in|see|by) \[1\]/gi, '$1 the source')
          .replace(/[ \t]+\[1\](?=\s|[.,;:!?)]|$)/g, '')
          .replace(/^\[1\][ \t]*/, '');
      }
      const link = button(1, true);
      link.textContent = sources[0].name;
      link.classList.add('single-source');
      content.after(link);
      return;
    }
    const used = new Set();
    for (const node of nodes) {
      const parts = [];
      let offset = 0;
      for (const match of node.data.matchAll(/\[([1-9]\d*)\]/g)) {
        const number = Number(match[1]);
        if (number > sources.length) continue;
        parts.push(node.data.slice(offset, match.index), button(number, false));
        used.add(number);
        offset = match.index + match[0].length;
      }
      if (offset) node.replaceWith(...parts, node.data.slice(offset));
    }
    const details = document.createElement('details');
    details.className = 'source-list';
    const summary = document.createElement('summary');
    summary.textContent = 'Sources sent (' + sources.length + ')' +
      (used.size ? '' : ' · No inline citations');
    details.append(summary);
    sources.forEach((_, i) => details.append(button(i + 1, true)));
    content.after(details);
  }

  function setup() {
    document.getElementById('attachTabs').onclick = () => chooseTabs().catch(error => showChatStatus(error.message, 'error'));
    document.getElementById('cancelTabs').onclick = () => picker.close();
    compare.onclick = () => sendSources('compare');
  }

  return { setup, render, updateCompare, sendSources, readTab };
})();
