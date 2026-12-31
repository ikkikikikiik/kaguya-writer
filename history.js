// Keep large attachments out of the list query. Save transcripts, summary and search text atomically.
const chatHistory = (() => {
  let database;

  // Only index visible text, never image data, hidden prompts or page snapshots.
  function searchable(messages) {
    return messages.map(({ id, content }) => ({ id, content }));
  }

  function open() {
    if (!database) database = new Promise((resolve, reject) => {
      const request = indexedDB.open('kaguya-chats', 2);
      request.onupgradeneeded = event => {
        const db = request.result;
        if (event.oldVersion === 0) {
          db.createObjectStore('summaries', { keyPath: 'id' });
          db.createObjectStore('messages');
        }
        db.createObjectStore('quotes', { keyPath: 'id' });
        const text = db.createObjectStore('text');
        const scan = request.transaction.objectStore('messages').openCursor();
        scan.onsuccess = () => {
          const cursor = scan.result;
          if (!cursor) return;
          text.put(searchable(cursor.value), cursor.key);
          cursor.continue();
        };
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          database = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        database = null;
        reject(request.error);
      };
    });
    return database;
  }

  async function run(mode, operation, stores = ['summaries', 'messages', 'text']) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      tx.onabort = () => reject(tx.error || new Error('Conversation changed in another window.'));
      const result = operation(...stores.map(name => tx.objectStore(name)));
      tx.oncomplete = () => resolve(result?.result);
    });
  }

  function save(chat) {
    const messages = chat.messages.slice();
    const first = messages[0];
    const page = first.attachment?.find(item => item.type === 'page');
    const title = (page && first.content === 'Summarize this page' ? page.name : first.content)
      || first.attachment?.[0]?.name || 'Untitled chat';
    const summary = {
      id: chat.id, updatedAt: Date.now(), title: title.replace(/\s+/g, ' ').slice(0, 120),
      preview: messages.length > 1 ? messages.at(-1).content.slice(0, 180) : '',
      lastId: messages.at(-1).id
    };
    return run('readwrite', (summaries, transcripts, text) => {
      const existing = summaries.get(chat.id);
      existing.onsuccess = () => {
        // Don't overwrite a newer branch or resurrect a deleted conversation.
        if (existing.result?.lastId !== chat.savedId) {
          summaries.transaction.abort();
          return;
        }
        if (existing.result?.renamed) {
          summary.title = existing.result.title;
          summary.renamed = true;
        }
        summary.pinned = Boolean(existing.result?.pinned);
        summaries.put(summary);
        text.put(searchable(messages), chat.id);
        transcripts.put(messages, chat.id);
      };
    }).then(() => { chat.savedId = summary.lastId; });
  }

  async function search(query, isCurrent) {
    const matches = new Map();
    await run('readonly', text => {
      const scan = text.openCursor();
      scan.onsuccess = () => {
        const cursor = scan.result;
        if (!cursor || !isCurrent()) return;
        for (const message of cursor.value) {
          const index = message.content.toLowerCase().indexOf(query);
          if (index < 0) continue;
          const start = Math.max(0, index - 24);
          matches.set(cursor.key, {
            id: message.id, snippet: (start ? '…' : '') + message.content.slice(start, index + 120)
          });
          break;
        }
        cursor.continue();
      };
    }, ['text']);
    return matches;
  }

  function update(store, id, changes) {
    return run('readwrite', records => {
      const existing = records.get(id);
      existing.onsuccess = () => {
        if (existing.result) records.put({ ...existing.result, ...changes });
        else records.transaction.abort();
      };
    }, [store]);
  }

  // Keep summaries and transcripts from the same point in time.
  async function snapshot() {
    const chats = [];
    const quotes = await run('readonly', (summaries, messages, quotes) => {
      const scan = summaries.openCursor();
      scan.onsuccess = () => {
        const cursor = scan.result;
        if (!cursor) return;
        const summary = cursor.value;
        const request = messages.get(summary.id);
        request.onsuccess = () => chats.push({ summary, messages: request.result });
        cursor.continue();
      };
      return quotes.getAll();
    }, ['summaries', 'messages', 'quotes']);
    return { chats, quotes };
  }

  async function restore({ chats, quotes }) {
    let added = 0;
    await run('readwrite', (summaries, messages, text, notebook) => {
      for (const chat of chats) {
        const { id } = chat.summary;
        const check = summaries.getKey(id);
        check.onsuccess = () => {
          if (check.result !== undefined) return;
          summaries.add(chat.summary);
          messages.add(chat.messages, id);
          text.add(searchable(chat.messages), id);
          added++;
        };
      }
      for (const quote of quotes) {
        const check = notebook.getKey(quote.id);
        check.onsuccess = () => {
          if (check.result !== undefined) return;
          notebook.add(quote);
          added++;
        };
      }
    }, ['summaries', 'messages', 'text', 'quotes']);
    return added;
  }

  return {
    save, search, snapshot, restore,
    updateChat: (id, changes) => update('summaries', id, changes),
    addQuote: quote => run('readwrite', quotes => quotes.add(quote), ['quotes']),
    listQuotes: () => run('readonly', quotes => quotes.getAll(), ['quotes']),
    updateQuote: (id, changes) => update('quotes', id, changes),
    removeQuote: id => run('readwrite', quotes => quotes.delete(id), ['quotes']),
    list: () => run('readonly', summaries => summaries.getAll(), ['summaries']),
    load: id => run('readonly', transcripts => transcripts.get(id), ['messages']),
    remove: id => run('readwrite', (...stores) => {
      for (const store of stores) {
        if (id === undefined) store.clear();
        else store.delete(id);
      }
    })
  };
})();
