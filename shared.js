const KaguyaShared = (() => {
  const DEFAULT_PROFILE = {
    id: 'default',
    name: 'OpenAI',
    apiUrl: 'https://api.openai.com/v1/chat/completions',
    apiKey: '',
    model: 'gpt-4o'
  };

  const GLOBAL_INSTRUCTIONS = `CRITICAL INSTRUCTIONS:
- Output ONLY the result, with no introduction or explanation
- NO "Here is" or "Here are" phrases
- NO multiple versions - provide ONE result only
- NO questions at the end
- NO formatting markers like ** or > unless necessary for the output
- PRESERVE the original language of the input text, detecting nuances and generating output in the same language variant unless explicitly instructed to translate or change languages

`;

  // Default actions organized by category
  const DEFAULT_ACTIONS = [
    // Quick Actions (Create mode)
    {
      id: 'summarize',
      label: 'Summarize',
      prompt_template: 'Summarize the following text concisely.\n\n{{text}}',
      mode: 'create',
      category: 'quick',
      createdAt: 1000,
      tags: ['quick', 'create']
    },
    {
      id: 'explain',
      label: 'Explain',
      prompt_template: 'Explain the following text in simple terms.\n\n{{text}}',
      mode: 'create',
      category: 'quick',
      createdAt: 2000,
      tags: ['quick', 'create']
    },
    {
      id: 'action-items',
      label: 'Extract action items',
      prompt_template: 'List the action items in the following text as concise bullets. Include owners and deadlines only when explicitly stated. If there are no action items, say so.\n\n{{text}}',
      mode: 'create',
      category: 'quick',
      createdAt: 3000,
      tags: ['quick', 'create']
    },

    // Rewrite Actions
    {
      id: 'improve',
      label: 'Improve',
      prompt_template: 'Improve the following text by fixing grammar, clarity, and flow.\n\n{{text}}',
      mode: 'rewrite',
      category: 'rewrite',
      createdAt: 4000,
      tags: ['rewrite', 'grammar']
    },
    {
      id: 'tone-professional',
      label: 'Professional',
      prompt_template: 'Rewrite the following text in a professional tone.\n\n{{text}}',
      mode: 'rewrite',
      category: 'tone',
      createdAt: 6000,
      tags: ['tone', 'business']
    },
    {
      id: 'length-shorter',
      label: 'Adjust length',
      prompt_template: 'Make the following text {{ask:Length}}. Preserve the meaning and tone. Do not invent facts.\n\n{{text}}',
      mode: 'rewrite',
      category: 'length',
      createdAt: 10000,
      tags: ['length', 'rewrite']
    }
  ];

  // Match the original editable fields so customized scrolls survive upgrades.
  const RETIRED_ACTIONS = new Map([
    ['paraphrase', { label: 'Paraphrase', mode: 'rewrite', tags: ['rewrite'],
      prompt_template: 'Paraphrase the following text using different words while keeping the same meaning.\n\n{{text}}' }],
    ['tone-academic', { label: 'Academic', mode: 'rewrite', tags: ['tone', 'formal'],
      prompt_template: 'Rewrite the following text in an academic tone.\n\n{{text}}' }],
    ['tone-persuasive', { label: 'Persuasive', mode: 'rewrite', tags: ['tone', 'marketing'],
      prompt_template: 'Rewrite the following text to be more persuasive and compelling.\n\n{{text}}' }],
    ['tone-casual', { label: 'Casual', mode: 'rewrite', tags: ['tone', 'informal'],
      prompt_template: 'Rewrite the following text in a casual, conversational tone.\n\n{{text}}' }],
    ['tone-funny', { label: 'Funny', mode: 'rewrite', tags: ['tone', 'creative'],
      prompt_template: 'Rewrite the following text to be humorous and entertaining.\n\n{{text}}' }],
    ['length-longer', { label: 'Make longer', mode: 'rewrite', tags: ['length', 'expand'],
      prompt_template: 'Expand the following text with more detail and depth.\n\n{{text}}' }],
    ['tagline', { label: 'Tagline', mode: 'create', tags: ['create', 'marketing'],
      prompt_template: 'Generate a catchy tagline based on the following text.\n\n{{text}}' }],
    ['social-media', { label: 'Social media post', mode: 'create', tags: ['create', 'social'],
      prompt_template: 'Create a social media post based on the following text.\n\n{{text}}' }],
  ]);

  function isUnmodifiedRetiredAction(action) {
    const original = RETIRED_ACTIONS.get(action.id);
    return original && !action.profileId && action.label === original.label && action.mode === original.mode &&
      action.prompt_template === original.prompt_template &&
      (action.tags === undefined || JSON.stringify(action.tags) === JSON.stringify(original.tags));
  }

  function cloneDefaultActions() {
    return DEFAULT_ACTIONS.map(action => ({ ...action, tags: [...action.tags] }));
  }

  function migrateStoredActions(actions) {
    if (actions == null) return { actions: cloneDefaultActions(), changed: true };
    const retained = actions.filter(action => !isUnmodifiedRetiredAction(action));
    let changed = retained.length !== actions.length;
    if (actions.some(action => RETIRED_ACTIONS.has(action.id)) &&
        !actions.some(action => action.id === 'action-items')) {
      retained.push(cloneDefaultActions().find(action => action.id === 'action-items'));
      changed = true;
    }

    const updatedActions = retained.map(action => {
      const defaults = DEFAULT_ACTIONS.find(item => item.id === action.id);
      // Upgrade the original length scroll without replacing user edits or preferences.
      if (action.id === 'length-shorter' && action.label === 'Make shorter' &&
          action.mode === 'rewrite' && action.prompt_template === 'Rewrite the following text to be more concise and shorter.\n\n{{text}}') {
        changed = true;
        const originalTags = action.tags === undefined || JSON.stringify(action.tags) === '["length","condense"]';
        return {
          ...action, label: defaults.label, prompt_template: defaults.prompt_template,
          tags: originalTags ? [...defaults.tags] : action.tags,
          createdAt: action.createdAt ?? defaults.createdAt
        };
      }
      if (!defaults || (action.tags !== undefined && action.createdAt !== undefined)) return action;

      changed = true;
      return {
        ...action,
        tags: action.tags === undefined ? [...defaults.tags] : action.tags,
        createdAt: action.createdAt === undefined ? defaults.createdAt : action.createdAt
      };
    });
    return { actions: changed ? updatedActions : actions, changed };
  }

  function migrateLegacyStorage(result) {
    if (result.profiles?.length) return result;

    const legacy = result.settings;
    const profile = legacy && (legacy.apiUrl || legacy.customUrl || legacy.apiKey)
      ? {
          ...DEFAULT_PROFILE,
          name: 'Migrated Profile',
          apiUrl: legacy.customUrl || legacy.apiUrl || DEFAULT_PROFILE.apiUrl,
          apiKey: legacy.apiKey || '',
          model: legacy.model || DEFAULT_PROFILE.model
        }
      : { ...DEFAULT_PROFILE };

    return {
      ...result,
      profiles: [profile],
      activeProfileId: profile.id,
      settings: profile
    };
  }

  const templateField = /{{(?:text|ask:([^{}\r\n]+))}}/g;

  function scrollVariables(template) {
    const fields = new Set();
    for (const [, label] of template.matchAll(templateField)) {
      if (label?.trim()) fields.add(label.trim());
    }
    return [...fields];
  }

  function applyPromptTemplate(template, text, includeGlobalInstructions = true, variables = {}) {
    const safeText = String(text ?? '');
    const source = String(template ?? '');
    // Substitute once so text and answers can safely contain other placeholders.
    const filled = source.replace(templateField, (token, label) => {
      if (label === undefined) return safeText;
      const name = label.trim();
      return name && Object.hasOwn(variables, name) ? variables[name] : token;
    });
    const prompt = source.includes('{{text}}') || !safeText ? filled : filled + '\n\n' + safeText;
    return includeGlobalInstructions ? GLOBAL_INSTRUCTIONS + prompt : prompt;
  }

  function isValidHttpUrl(url) {
    try {
      return ['http:', 'https:'].includes(new URL(url).protocol);
    } catch {
      return false;
    }
  }

  function isLocalApiUrl(url) {
    if (!isValidHttpUrl(url)) return false;
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
  }

  function isProfileConfigured(profile) {
    return Boolean(
      profile && isValidHttpUrl(profile.apiUrl) &&
      typeof profile.model === 'string' && profile.model.trim() &&
      (isLocalApiUrl(profile.apiUrl) || (typeof profile.apiKey === 'string' && profile.apiKey.trim()))
    );
  }

  function buildRequestHeaders(profile) {
    const headers = { 'Content-Type': 'application/json' };
    const apiKey = typeof profile?.apiKey === 'string' ? profile.apiKey.trim() : '';
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    return headers;
  }

  function extractSSEEvents(buffer, chunkText) {
    const lines = (buffer + chunkText).split('\n');
    const remainingBuffer = lines.pop();
    const events = [];
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return { events, remainingBuffer: '', done: true };
      if (data) events.push(data);
    }
    return { events, remainingBuffer, done: false };
  }

  async function fetchChatResponse(profile, messages, options, signal) {
    if (!isProfileConfigured(profile)) {
      throw new Error('Configure an API URL, model, and any required API key in Settings.');
    }
    const response = await fetch(profile.apiUrl, {
      method: 'POST',
      headers: buildRequestHeaders(profile),
      body: JSON.stringify({ model: profile.model.trim(), messages, ...options }),
      signal
    });
    if (response.ok) return response;

    const body = await response.text();
    let detail = body.trim() || response.statusText;
    try {
      detail = JSON.parse(body)?.error?.message || detail;
    } catch {
      // Providers may return plain text errors.
    }
    throw new Error(`API error (${response.status}): ${detail}`);
  }

  async function readCompletion(response) {
    const data = await response.json();
    if (data?.error?.message) throw new Error(data.error.message);
    const choice = data?.choices?.[0];
    if (choice?.error?.message) throw new Error(choice.error.message);
    if (choice?.finish_reason === 'content_filter' || choice?.message?.refusal) {
      throw new Error('The provider declined this request. Try a different page or model.');
    }

    // Read only final answer text, never a model's reasoning or tool calls.
    const content = choice?.message?.content;
    const text = Array.isArray(content)
      ? content.filter(part => ['text', 'output_text'].includes(part?.type) && typeof part.text === 'string')
          .map(part => part.text).join('')
      : content ?? choice?.text;
    const hasText = typeof text === 'string' && text.trim();
    const limited = choice?.finish_reason === 'length' || choice?.native_finish_reason === 'MAX_TOKENS';
    if (limited || !hasText) {
      const reasoning = choice?.message?.reasoning || choice?.message?.reasoning_details?.length ||
        data?.usage?.completion_tokens_details?.reasoning_tokens;
      const error = new Error(limited ? 'The model reached its token limit before finishing. Try a different model.'
        : reasoning ? 'The model returned reasoning without a final answer. Try a non-reasoning model.'
        : 'API response did not contain a text completion. Check the selected model.');
      error.retryWithMoreTokens = limited || Boolean(reasoning);
      throw error;
    }
    return text;
  }

  async function* streamOpenAIChat(profile, messages, { signal } = {}) {
    const response = await fetchChatResponse(profile, messages, { stream: true }, signal);
    if (response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
      const content = await readCompletion(response);
      signal?.throwIfAborted();
      yield content;
      return;
    }
    if (!response.body) throw new Error('API response did not contain a stream.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let streamEnded = false;
    try {
      while (true) {
        signal?.throwIfAborted();
        const { done, value } = await reader.read();
        streamEnded = done;
        signal?.throwIfAborted();
        const chunk = done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true });
        const result = extractSSEEvents(buffer, chunk);
        buffer = result.remainingBuffer;

        for (const event of result.events) {
          let data;
          try {
            data = JSON.parse(event);
          } catch {
            continue;
          }
          if (data?.error?.message) throw new Error(data.error.message);
          const content = data?.choices?.[0]?.delta?.content;
          if (typeof content === 'string' && content) {
            signal?.throwIfAborted();
            yield content;
          }
        }
        if (done || result.done) break;
      }
    } finally {
      if (!streamEnded) void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async function requestOpenAIChatCompletion(profile, messages, { temperature, maxTokens, retryMaxTokens, signal } = {}) {
    const request = async limit => {
      const response = await fetchChatResponse(profile, messages, {
        stream: false,
        temperature,
        max_tokens: limit
      }, signal);
      return readCompletion(response);
    };
    try {
      return await request(maxTokens);
    } catch (error) {
      if (!error.retryWithMoreTokens || !(retryMaxTokens > maxTokens)) throw error;
      signal?.throwIfAborted();
      return request(retryMaxTokens);
    }
  }

  async function generateScrollName(prompt, profile) {
    try {
      const name = await requestOpenAIChatCompletion(profile, [
        { role: 'system', content: 'Name the writing action described by the user. Return only a concise 2-4 word name.' },
        { role: 'user', content: prompt }
      ], { temperature: 0.7, maxTokens: 512, retryMaxTokens: 3072 });
      return name.trim();
    } catch (error) {
      // A truncated title should never prevent saving an otherwise complete scroll.
      if (!error.retryWithMoreTokens) throw error;
      const line = prompt.replaceAll('{{text}}', '').trim().split(/\r?\n/, 1)[0]
        .replace(/[:：.。!?！？\s]+$/u, '').trim();
      const characters = Array.from(line);
      return characters.length > 60 ? characters.slice(0, 59).join('') + '…' : line || 'Custom scroll';
    }
  }

  // Bound the longest-common-subsequence table for long documents.
  function rewriteDiff(before, after) {
    if (before === after) return [{ type: 'span', text: before }];
    if (before.length + after.length > 100000) return [{ type: 'del', text: before }, { type: 'ins', text: after }];
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
    const words = value => Array.from(segmenter.segment(value), part => part.segment);
    const a = words(before), b = words(after);
    const parts = [];
    function append(type, text) {
      if (!text) return;
      if (parts.at(-1)?.type === type) parts.at(-1).text += text;
      else parts.push({ type, text });
    }
    let i = 0, j = 0, m = a.length, n = b.length;
    while (i < m && j < n && a[i] === b[j]) { i++; j++; }
    append('span', a.slice(0, i).join(''));
    while (m > i && n > j && a[m - 1] === b[n - 1]) { m--; n--; }
    if (i === m || j === n || (m - i + 1) * (n - j + 1) > 500000) {
      append('del', a.slice(i, m).join(''));
      append('ins', b.slice(j, n).join(''));
    } else {
      const width = n - j + 1;
      const table = new Uint32Array((m - i + 1) * width);
      const at = (x, y) => (m - x) * width + n - y;
      for (let x = m - 1; x >= i; x--) {
        for (let y = n - 1; y >= j; y--) {
          table[at(x, y)] = a[x] === b[y] ? 1 + table[at(x + 1, y + 1)]
            : Math.max(table[at(x + 1, y)], table[at(x, y + 1)]);
        }
      }
      while (i < m || j < n) {
        if (i < m && j < n && a[i] === b[j]) { append('span', a[i++]); j++; }
        else if (j === n || (i < m && table[at(i + 1, j)] >= table[at(i, j + 1)])) append('del', a[i++]);
        else append('ins', b[j++]);
      }
    }
    append('span', a.slice(m).join(''));
    return parts;
  }

  function buildMenuItemId(context, mode, actionId) {
    return `${context}-${mode}-${actionId}`;
  }

  function parseMenuItemId(menuItemId) {
    if (typeof menuItemId !== 'string') return null;
    const match = /^(page-create|sel-create|sel-rewrite)-(.+)$/.exec(menuItemId);
    if (!match) return null;
    const [context, mode] = match[1].split('-');
    return { context, mode, actionId: match[2] };
  }

  function buildChatAPIMessages(conversationMessages, currentContext = null) {
    const messages = [];
    if (currentContext) {
      messages.push({
        role: 'system',
        content: `The user is asking about this content:\n\n${currentContext}\n\nRespond to their questions about this content.`
      });
    }

    function truncateAttachment(content, label) {
      const text = String(content ?? '');
      return text.length > 15000 ? text.slice(0, 15000) + `\n\n[${label} truncated due to length...]` : text;
    }

    for (const msg of conversationMessages) {
      if (msg.isStreaming) continue;
      const textParts = [msg.apiContent ?? msg.content];
      const imageParts = [];
      const attachments = Array.isArray(msg.attachment) ? msg.attachment : [msg.attachment];
      for (const attachment of attachments) {
        if (attachment?.type === 'evidence') {
          textParts.push(attachment.data);
        } else if (attachment?.type === 'image') {
          imageParts.push({ type: 'image_url', image_url: { url: attachment.data } });
        } else if (attachment?.type === 'pdf') {
          textParts.push(`[Attached PDF: ${attachment.name}]\n\n${truncateAttachment(attachment.data, 'PDF')}`);
        } else if (attachment?.type === 'quote') {
          const { text, url } = attachment.data;
          textParts.push(`[Saved quote: ${attachment.name}]\n${url ? url + '\n' : ''}${truncateAttachment(text, 'Quote')}`);
        } else if (attachment?.type === 'page') {
          const { title, url, content } = attachment.data;
          textParts.push(`[Attached Webpage: ${title || attachment.name}]\nURL: ${url}\n\n${truncateAttachment(content, 'Page content')}`);
        }
      }

      const combinedText = textParts.filter(Boolean).join('\n\n');
      if (!combinedText && imageParts.length === 0) continue;

      const content = imageParts.length
        ? [{ type: 'text', text: combinedText || 'Please analyze the attached image(s).' }, ...imageParts]
        : combinedText;
      const previous = messages.at(-1);
      if (msg.role === 'user' && previous?.role === 'user') {
        if (JSON.stringify(previous.content) === JSON.stringify(content)) continue;
        if (typeof previous.content === 'string' && typeof content === 'string') {
          previous.content += '\n\n' + content;
        } else {
          const asParts = value => typeof value === 'string' ? [{ type: 'text', text: value }] : value;
          previous.content = [...asParts(previous.content), ...asParts(content)];
        }
      } else {
        messages.push({ role: msg.role, content });
      }
    }
    return messages;
  }

  function escapeHtml(text) {
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(text ?? '').replace(/[&<>"']/g, character => entities[character]);
  }

  function normalizeLinkUrl(url) {
    return typeof url === 'string' ? url.replace(/[\s\u0000-\u001f\u007f-\u009f]/g, '') : '';
  }

  function isSafeUrl(url) {
    try {
      return ['http:', 'https:', 'mailto:'].includes(new URL(normalizeLinkUrl(url)).protocol);
    } catch {
      return false;
    }
  }

  function createSafeMarkdownParser(Marked) {
    const parser = new Marked({ gfm: true, breaks: true });
    parser.use({
      renderer: {
        html(token) {
          return escapeHtml(typeof token === 'string' ? token : token.text);
        },
        link(token) {
          const text = this.parser.parseInline(token.tokens);
          const href = normalizeLinkUrl(token.href);
          if (!isSafeUrl(href)) return text;
          return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
        },
        image(token) {
          return escapeHtml(token.text || '');
        }
      }
    });
    return parser;
  }

  return {
    DEFAULT_PROFILE,
    GLOBAL_INSTRUCTIONS,
    DEFAULT_ACTIONS,
    cloneDefaultActions,
    migrateStoredActions,
    migrateLegacyStorage,
    applyPromptTemplate,
    scrollVariables,
    rewriteDiff,
    isValidHttpUrl,
    isLocalApiUrl,
    isProfileConfigured,
    buildRequestHeaders,
    extractSSEEvents,
    streamOpenAIChat,
    requestOpenAIChatCompletion,
    generateScrollName,
    buildMenuItemId,
    parseMenuItemId,
    buildChatAPIMessages,
    escapeHtml,
    isSafeUrl,
    createSafeMarkdownParser
  };
})();

globalThis.KaguyaShared = KaguyaShared;
if (typeof module !== 'undefined' && module.exports) module.exports = KaguyaShared;
