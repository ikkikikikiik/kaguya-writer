// Keep large attachments out of the list query. Both stores change atomically.
const chatHistory = (() => {
  let database;

  function open() {
    if (!database) database = new Promise((resolve, reject) => {
      const request = indexedDB.open('kaguya-chats', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('summaries', { keyPath: 'id' });
        request.result.createObjectStore('messages');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        database = null;
        reject(request.error);
      };
    });
    return database;
  }

  async function run(mode, operation) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['summaries', 'messages'], mode);
      tx.onabort = () => reject(tx.error || new Error('Conversation changed in another window.'));
      const result = operation(tx.objectStore('summaries'), tx.objectStore('messages'));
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
    return run('readwrite', (summaries, transcripts) => {
      const existing = summaries.get(chat.id);
      existing.onsuccess = () => {
        // Don't overwrite a newer branch or resurrect a deleted conversation.
        if (existing.result?.lastId !== chat.savedId) {
          summaries.transaction.abort();
          return;
        }
        summaries.put(summary);
        transcripts.put(messages, chat.id);
      };
    }).then(() => { chat.savedId = summary.lastId; });
  }

  return {
    save,
    list: () => run('readonly', summaries => summaries.getAll()),
    load: id => run('readonly', (_, transcripts) => transcripts.get(id)),
    remove: id => run('readwrite', (summaries, transcripts) => {
      for (const store of [summaries, transcripts]) {
        if (id === undefined) store.clear();
        else store.delete(id);
      }
    })
  };
})();
