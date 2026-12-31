// Only saved data belongs in a backup. Never serialize the whole storage area:
// it also contains a legacy copy of the active profile and its credentials.
const localBackup = (() => {
  const format = 'kaguya-writer';
  const version = 1;
  const storageKeys = ['profiles', 'activeProfileId', 'actions', 'previewRewrites', 'themeColor', 'themeColorEnd'];

  function profileFields({ id, name, apiUrl, model, apiKey }, includeKeys) {
    const profile = { id, name, apiUrl, model };
    if (includeKeys) profile.apiKey = apiKey || '';
    return profile;
  }

  async function create(includeKeys) {
    await actionWrite;
    const stored = await chrome.storage.local.get(storageKeys);
    return {
      format, version, exportedAt: new Date().toISOString(),
      profiles: stored.profiles.map(profile => profileFields(profile, includeKeys)),
      activeProfileId: stored.activeProfileId,
      themeColor: stored.themeColor || '',
      themeColorEnd: stored.themeColorEnd || stored.themeColor || '',
      previewRewrites: Boolean(stored.previewRewrites),
      actions: migrateStoredActions(stored.actions).actions,
      ...await chatHistory.snapshot()
    };
  }

  function validate(data) {
    function check(valid) {
      if (!valid) throw new Error('Invalid or unsupported Kaguya Writer backup.');
    }
    const string = value => typeof value === 'string';
    const date = value => Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
    const tags = values => Array.isArray(values) && values.every(string);
    function records(items) {
      check(Array.isArray(items));
      const ids = new Set();
      for (const item of items) {
        check(string(item?.id) && /^[\w-]+$/.test(item.id) && !ids.has(item.id));
        ids.add(item.id);
      }
      return ids;
    }
    check(data?.format === format && data.version === version && typeof data.previewRewrites === 'boolean');
    for (const color of [data.themeColor, data.themeColorEnd]) {
      check(color === undefined || color === '' || (string(color) && /^#[0-9a-f]{6}$/i.test(color)));
    }
    check(records(data.profiles).has(data.activeProfileId));
    for (const p of data.profiles) {
      check(string(p.name) && string(p.model) && string(p.apiUrl) && isValidHttpUrl(p.apiUrl));
      check(p.apiKey === undefined || string(p.apiKey));
    }
    records(data.actions);
    for (const action of data.actions) {
      check(string(action.label) && string(action.prompt_template) && ['create', 'rewrite'].includes(action.mode));
      check((action.tags == null || tags(action.tags)) && (action.profileId == null || string(action.profileId)));
    }
    records(data.quotes);
    for (const quote of data.quotes) {
      check([quote.text, quote.url, quote.title, quote.notes].every(string) && tags(quote.tags) && date(quote.createdAt));
    }
    check(Array.isArray(data.chats));
    records(data.chats.map(chat => chat?.summary));
    for (const { summary, messages } of data.chats) {
      check(string(summary.title) && string(summary.preview) && date(summary.updatedAt));
      const ids = records(messages);
      check(messages.length && summary.lastId === messages.at(-1).id);
      for (const m of messages) {
        check(['user', 'assistant'].includes(m.role) && string(m.content) && !m.isStreaming);
        check((m.apiContent == null || string(m.apiContent)) && (m.scrollTemplate == null || string(m.scrollTemplate)));
        const attachments = Array.isArray(m.attachment) ? m.attachment : [m.attachment];
        for (const item of attachments.filter(Boolean)) {
          check(string(item.name));
          if (item.type === 'image') check(string(item.data) && /^data:image\//i.test(item.data));
          else if (item.type === 'pdf') check(string(item.data));
          else if (item.type === 'quote') check(string(item.data?.text) && string(item.data.url));
          else check(item.type === 'page' && string(item.data?.content) && string(item.data.url));
        }
        check(m.sources == null || Array.isArray(m.sources));
        for (const source of m.sources || []) {
          check(ids.has(source?.messageId) && string(source.name) && string(source.url) && Number.isInteger(source.index));
          check(Array.isArray(source.passages) && source.passages.every(p =>
            Number.isInteger(p?.start) && Number.isInteger(p.end) && p.start >= 0 && p.end >= p.start));
        }
      }
    }
  }

  function mergeSettings(stored, data) {
    const local = stored.profiles || [];
    const fresh = !local.length || local.length === 1 && Object.keys(DEFAULT_PROFILE).every(key => local[0][key] === DEFAULT_PROFILE[key]);
    const profiles = fresh ? [] : [...local];
    const mapping = new Map();
    const updates = {};
    const used = new Set();
    for (const incoming of data.profiles) {
      // Match the full endpoint before reusing a local credential.
      const candidates = profiles.filter(p => !used.has(p.id) && p.apiUrl === incoming.apiUrl &&
        p.model === incoming.model && p.name === incoming.name && (!incoming.apiKey || !p.apiKey || p.apiKey === incoming.apiKey));
      const match = candidates.find(p => p.id === incoming.id) || candidates.find(p => p.apiKey === incoming.apiKey) || candidates[0];
      if (match) {
        if (incoming.apiKey) match.apiKey = incoming.apiKey;
        used.add(match.id);
        mapping.set(incoming.id, match.id);
        continue;
      }
      const copy = profileFields(incoming, true);
      if (profiles.some(p => p.id === copy.id)) copy.id = 'profile-' + crypto.randomUUID();
      mapping.set(incoming.id, copy.id);
      used.add(copy.id);
      profiles.push(copy);
    }
    const activeProfileId = fresh ? mapping.get(data.activeProfileId) : stored.activeProfileId;
    updates.profiles = profiles;
    updates.activeProfileId = activeProfileId;
    updates.settings = profiles.find(p => p.id === activeProfileId);
    if (stored.themeColor === undefined && data.themeColor !== undefined) {
      updates.themeColor = data.themeColor;
      updates.themeColorEnd = data.themeColorEnd || data.themeColor;
    }
    updates.previewRewrites = stored.previewRewrites ?? data.previewRewrites;

    const actions = migrateStoredActions(stored.actions).actions.slice();
    for (const action of data.actions) {
      const index = actions.findIndex(a => a.id === action.id);
      const original = DEFAULT_ACTIONS.find(a => a.id === action.id);
      const current = actions[index];
      if (current && (!original || current.hidden || current.profileId ||
          current.label !== original.label || current.mode !== original.mode ||
          current.prompt_template !== original.prompt_template ||
          JSON.stringify(current.tags) !== JSON.stringify(original.tags))) continue;
      const copy = { ...action };
      if (copy.profileId) copy.profileId = mapping.get(copy.profileId) || 'missing-' + crypto.randomUUID();
      if (index === -1) actions.push(copy);
      else actions[index] = copy;
    }
    updates.actions = actions;
    return updates;
  }

  function setup() {
    const save = document.getElementById('exportBackup');
    const restore = document.getElementById('restoreBackup');
    const file = document.getElementById('backupFile');
    const keys = document.getElementById('includeKeys');
    const warning = document.getElementById('backupWarning');
    const status = document.getElementById('backupStatus');
    const notify = (message, type) => showStatus(status, message, type, 'status', 0);
    if (privateWindow) {
      save.disabled = restore.disabled = keys.disabled = true;
      notify('Backups are unavailable in incognito windows.');
      return;
    }
    const normal = warning.textContent;
    keys.checked = false;
    keys.onchange = () => {
      warning.textContent = keys.checked ? 'Anyone with the file can read and use your API keys.' : normal;
    };
    async function perform(operation) {
      save.disabled = restore.disabled = keys.disabled = true;
      try {
        await operation();
      } catch (error) {
        notify(error.message, 'error');
      } finally {
        save.disabled = restore.disabled = keys.disabled = false;
      }
    }
    save.onclick = () => perform(async () => {
      if (keys.checked && !confirm('Export API keys in plain text? Keep this backup private.')) return;
      notify('Preparing backup…');
      const backup = await create(keys.checked);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: 'application/json' }));
      link.download = 'Kaguya-' + backup.exportedAt.slice(0, 10) + (keys.checked ? '-with-keys' : '') + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      notify(keys.checked ? 'Download requested with API keys.' : 'Download requested without API keys.', 'success');
      keys.checked = false;
      keys.onchange();
    });
    restore.onclick = () => file.click();
    file.onchange = () => perform(async () => {
      const selected = file.files[0];
      file.value = '';
      if (!selected) return;
      let data;
      try {
        data = JSON.parse(await selected.text());
      } catch {
        throw new Error('Could not read this JSON backup.');
      }
      validate(data);
      const keyCount = data.profiles.filter(p => p.apiKey).length;
      const summary = data.chats.length + ' chats, ' + data.quotes.length + ' quotes, ' +
        data.actions.length + ' scrolls, ' + data.profiles.length + ' profiles and ' + keyCount + ' API keys.';
      if (!confirm('Restore ' + summary + '\n\nOnly restore files you trust. Existing chats, quotes and customized scrolls take priority. Conflicting profiles are added separately.')) return;
      notify('Restoring backup…');
      await actionWrite;
      const stored = await chrome.storage.local.get(storageKeys);
      const updates = mergeSettings(stored, data);
      const added = await chatHistory.restore(data);
      try {
        await chrome.storage.local.set(updates);
      } catch {
        throw new Error('History restored, but profiles and scrolls could not be saved. Check storage and retry.');
      }
      await loadProfiles();
      await loadActions();
      document.getElementById('previewRewrites').checked = updates.previewRewrites;
      renderPageActions();
      notify('Restored profiles and scrolls. Added ' + added + ' new chats or quotes.' +
        (keyCount ? '' : ' New profiles may need API keys.'), 'success');
    });
  }

  return { setup };
})();
