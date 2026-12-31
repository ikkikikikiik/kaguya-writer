const test = require('node:test');
const assert = require('node:assert/strict');
const { Marked } = require('../marked.min.js');
const shared = require('../shared.js');

const {
  DEFAULT_ACTIONS,
  DEFAULT_PROFILE,
  GLOBAL_INSTRUCTIONS,
  applyPromptTemplate,
  extractSSEEvents,
  streamOpenAIChat,
  requestOpenAIChatCompletion,
  buildChatAPIMessages,
  isValidHttpUrl,
  isLocalApiUrl,
  isProfileConfigured,
  buildRequestHeaders,
  buildMenuItemId,
  parseMenuItemId,
  migrateLegacyStorage,
  cloneDefaultActions,
  migrateStoredActions,
  escapeHtml,
  isSafeUrl,
  createSafeMarkdownParser
} = shared;

const localProfile = { apiUrl: 'http://127.0.0.1:11434/v1/chat/completions', model: 'local-model', apiKey: '' };
const messages = [{ role: 'user', content: 'Hello' }];

function streamingResponse(chunks) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    }
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

function delta(content) {
  return JSON.stringify({ choices: [{ delta: { content } }] });
}

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

test('the CommonJS module also assigns the shared browser global', () => {
  assert.equal(globalThis.KaguyaShared, shared);
});

test('prompt placeholders preserve literal dollar replacement patterns', () => {
  const text = "$& $$ $` $'";
  assert.equal(applyPromptTemplate('Before {{text}}, after {{text}}', text, false),
    `Before ${text}, after ${text}`);
  assert.equal(applyPromptTemplate('Explain', text, false), `Explain\n\n${text}`);
  assert.equal(applyPromptTemplate('', text, false), `\n\n${text}`);
  assert.equal(applyPromptTemplate('Explain', undefined, false), 'Explain');
  assert.equal(applyPromptTemplate('{{text}}', text), GLOBAL_INSTRUCTIONS + text);
  assert.match(GLOBAL_INSTRUCTIONS, /PRESERVE the original language/);
});

test('SSE extraction retains split JSON and CRLF across chunks', () => {
  const data = delta('first');
  const prefix = extractSSEEvents('', 'data:' + data.slice(0, 17));
  assert.deepEqual(prefix, { events: [], remainingBuffer: 'data:' + data.slice(0, 17), done: false });
  const splitCRLF = extractSSEEvents(prefix.remainingBuffer, data.slice(17) + '\r');
  assert.equal(splitCRLF.events.length, 0);
  const result = extractSSEEvents(splitCRLF.remainingBuffer,
    '\n: keep-alive\r\ndata: ' + delta('second') + '\n\ndata:[DONE]\r\ndata: ignored\n');
  assert.deepEqual(result, { events: [data, delta('second')], remainingBuffer: '', done: true });
});

test('streaming keeps split UTF-8 characters, split events, and a final line without a newline', async t => {
  const bytes = new TextEncoder().encode(`data:${delta('🌙')}\r\ndata: ${delta('done')}`);
  const moonIndex = bytes.indexOf(0xf0);
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    streamingResponse([bytes.slice(0, 12), bytes.slice(12, moonIndex + 2), bytes.slice(moonIndex + 2)]));
  assert.deepEqual(await collect(streamOpenAIChat(localProfile, messages)), ['🌙', 'done']);
  const [url, request] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, localProfile.apiUrl);
  assert.deepEqual(request.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(request.body), { model: localProfile.model, messages, stream: true });
});

test('streaming stops at DONE and accepts JSON if a provider ignores stream', async t => {
  const encode = value => new TextEncoder().encode(value);
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    streamingResponse([encode(`data: ${delta('one')}\r\ndata: [DONE]\r\ndata: ${delta('two')}\n`)]));
  assert.deepEqual(await collect(streamOpenAIChat(localProfile, messages)), ['one']);
  fetchMock.mock.mockImplementation(async () =>
    Response.json({ choices: [{ message: { content: 'JSON completion' } }] }));
  assert.deepEqual(await collect(streamOpenAIChat(localProfile, messages)), ['JSON completion']);
});

test('request helpers surface API error messages and validate completion content', async t => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    error: { message: 'Model unavailable', type: 'provider_error' }
  }, { status: 404 }));
  await assert.rejects(collect(streamOpenAIChat(localProfile, messages)), /API error \(404\): Model unavailable/);
  await assert.rejects(requestOpenAIChatCompletion(localProfile, messages), /Model unavailable/);

  fetchMock.mock.mockImplementation(async () => Response.json({ choices: [] }));
  await assert.rejects(requestOpenAIChatCompletion(localProfile, messages), /did not contain a text completion/);
  fetchMock.mock.mockImplementation(async () => Response.json({ choices: [{ message: { content: null } }] }));
  await assert.rejects(requestOpenAIChatCompletion(localProfile, messages), /did not contain a text completion/);

  const signal = new AbortController().signal;
  fetchMock.mock.mockImplementation(async () => Response.json({ choices: [{ message: { content: 'completed' } }] }));
  assert.equal(await requestOpenAIChatCompletion(localProfile, messages, { temperature: 0.7, maxTokens: 100, signal }),
    'completed');
  const [, request] = fetchMock.mock.calls.at(-1).arguments;
  assert.equal(request.signal, signal);
  assert.deepEqual(JSON.parse(request.body), {
    model: localProfile.model, messages, stream: false, temperature: 0.7, max_tokens: 100
  });
});

test('streaming forwards and respects an AbortSignal during a pending read', async t => {
  const controller = new AbortController();
  let startRead;
  const waiting = new Promise(resolve => { startRead = resolve; });
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    assert.equal(signal, controller.signal);
    return new Response(new ReadableStream({
      start(stream) {
        signal.addEventListener('abort', () => stream.error(signal.reason), { once: true });
      },
      pull() {
        startRead();
      }
    }), { headers: { 'Content-Type': 'text/event-stream' } });
  });

  const result = assert.rejects(collect(streamOpenAIChat(localProfile, messages, { signal: controller.signal })),
    { name: 'AbortError' });
  await waiting;
  controller.abort();
  await result;
});

const page = (title, content) => ({
  type: 'page',
  name: title,
  data: { title, url: `https://example.com/${title}`, content }
});
const pdf = { type: 'pdf', name: 'document.pdf', data: 'PDF excerpt' };
const image = { type: 'image', name: 'image.png', data: 'data:image/png;base64,AA==' };
const imagePart = { type: 'image_url', image_url: { url: image.data } };

test('chat serializes plain text and merges consecutive user turns without losing content', () => {
  assert.deepEqual(buildChatAPIMessages(messages), messages);
  assert.deepEqual(buildChatAPIMessages([
    messages[0], messages[0], { role: 'user', content: 'Again' },
    { role: 'assistant', content: 'In progress', isStreaming: true }
  ]), [{ role: 'user', content: 'Hello\n\nAgain' }]);
});

test('one or several webpages appear exactly once in their user turn', () => {
  const pages = [page('first', 'Page body alpha'), page('second', 'Page body beta')];
  for (const attachments of [pages.slice(0, 1), pages]) {
    const result = buildChatAPIMessages([{ role: 'user', content: 'Question', attachment: attachments }]);
    assert.equal(result.length, 1);
    assert.equal(result[0].content.match(/Question/g).length, 1);
    assert.equal(result[0].content.match(/Attached Webpage/g).length, attachments.length);
    for (const attachment of attachments) {
      assert.equal(result[0].content.split(attachment.data.content).length, 2);
    }
  }
});

test('PDFs and full context-menu prompts are preserved across follow-up turns', () => {
  const fullPrompt = 'Full selection: ' + 'selected text '.repeat(40);
  const turns = [
    { role: 'user', content: 'Excerpt', apiContent: fullPrompt, attachment: pdf },
    { role: 'assistant', content: 'First reply' },
    { role: 'user', content: 'Follow-up' }
  ];
  const result = buildChatAPIMessages(turns);
  assert.deepEqual(result.map(item => item.role), ['user', 'assistant', 'user']);
  assert.ok(result[0].content.startsWith(fullPrompt));
  assert.ok(result[0].content.includes(pdf.data));
  assert.ok(!result[0].content.includes('Excerpt'));
  assert.equal(result[2].content, 'Follow-up');
});

test('chat preserves mixed attachment turns and handles attachment-only messages', () => {
  const mixed = { role: 'user', content: '', attachment: [image, page('source', 'Source page'), pdf] };
  const turns = [mixed, { role: 'assistant', content: 'Reply' }, mixed];
  const result = buildChatAPIMessages(turns);
  assert.deepEqual(result[0], result[2]);
  assert.match(result[0].content[0].text, /Source page[\s\S]*PDF excerpt/);
  assert.deepEqual(result[0].content[1], imagePart);
  assert.deepEqual(buildChatAPIMessages([{ role: 'user', content: '', attachment: [image] }]), [
    { role: 'user', content: [{ type: 'text', text: 'Please analyze the attached image(s).' }, imagePart] }
  ]);
});

test('page and PDF attachment bodies truncate independently', () => {
  const attachments = [page('source', 'a'.repeat(15000) + 'PAGE OVERFLOW'),
    { ...pdf, data: 'b'.repeat(15000) + 'PDF OVERFLOW' }];
  const [{ content }] = buildChatAPIMessages([{ role: 'user', content: '', attachment: attachments }]);
  assert.match(content, /a{15000}\n\n\[Page content truncated due to length/);
  assert.match(content, /b{15000}\n\n\[PDF truncated due to length/);
  assert.doesNotMatch(content, /OVERFLOW/);
});

test('HTTP and local URL validation and optional Authorization headers', () => {
  for (const url of ['http://localhost:1234/v1', localProfile.apiUrl, 'http://[::1]:1234/v1']) {
    assert.ok(isValidHttpUrl(url));
    assert.ok(isLocalApiUrl(url));
    assert.ok(isProfileConfigured({ ...localProfile, apiUrl: url, apiKey: '  ' }));
  }
  for (const url of ['https://example.com/', 'https://localhost.example.com/']) {
    assert.ok(isValidHttpUrl(url));
    assert.equal(isLocalApiUrl(url), false);
    assert.equal(isProfileConfigured({ ...localProfile, apiUrl: url }), false);
    assert.ok(isProfileConfigured({ ...localProfile, apiUrl: url, apiKey: ' secret ' }));
  }
  for (const url of ['not a url', 'file:///tmp/example', 'ftp://localhost/file', 'javascript:void(0)']) {
    assert.equal(isValidHttpUrl(url), false);
    assert.equal(isLocalApiUrl(url), false);
    assert.equal(isProfileConfigured({ ...localProfile, apiUrl: url, apiKey: 'nonempty' }), false);
  }
  assert.equal(isProfileConfigured(null), false);
  assert.equal(isProfileConfigured({ ...localProfile, model: ' ' }), false);
  assert.equal(isProfileConfigured({ ...localProfile, model: 42 }), false);
  assert.deepEqual(buildRequestHeaders({ ...localProfile, apiKey: ' ' }), { 'Content-Type': 'application/json' });
  assert.deepEqual(buildRequestHeaders({ ...localProfile, apiKey: ' key ' }), {
    'Content-Type': 'application/json', Authorization: 'Bearer key'
  });
});

test('menu IDs encode context and mode while preserving hyphenated action IDs', () => {
  const examples = [
    ['page', 'create', 'summarize'],
    ['sel', 'rewrite', 'tone-academic'],
    ['sel', 'create', 'social-media'],
    ['sel', 'create', 'scroll-123'],
    ['sel', 'rewrite', 'scroll-123'],
    ['sel', 'create', 'tone-academic']
  ];
  for (const [context, mode, actionId] of examples) {
    const id = buildMenuItemId(context, mode, actionId);
    assert.equal(id, `${context}-${mode}-${actionId}`);
    assert.deepEqual(parseMenuItemId(id), { context, mode, actionId });
  }
  for (const id of ['kaguya-writer-page', 'sep-mode', 'page-custom-instruction', 'sel-rewrite-', 'page-rewrite-x', 21]) {
    assert.equal(parseMenuItemId(id), null);
  }
});

test('legacy settings migrate when profiles are missing or empty and existing profiles are preserved', () => {
  const settings = { customUrl: localProfile.apiUrl, apiKey: 'old-key', model: 'old-model' };
  const migrated = migrateLegacyStorage({ profiles: [], settings });
  assert.deepEqual(migrated.profiles, [{
    id: DEFAULT_PROFILE.id, name: 'Migrated Profile', apiUrl: settings.customUrl,
    apiKey: settings.apiKey, model: settings.model
  }]);
  assert.equal(migrated.activeProfileId, migrated.profiles[0].id);
  assert.equal(migrated.settings, migrated.profiles[0]);
  const remote = { ...settings, customUrl: undefined, apiUrl: 'https://example.com/v1' };
  assert.equal(migrateLegacyStorage({ settings: remote }).profiles[0].apiUrl, remote.apiUrl);
  assert.equal(migrateLegacyStorage({ settings: { apiKey: 'old-key' } }).profiles[0].apiKey, 'old-key');
  assert.deepEqual(migrateLegacyStorage({ settings: {} }).profiles, [DEFAULT_PROFILE]);

  const configured = { profiles: [localProfile], settings, activeProfileId: 'existing' };
  assert.equal(migrateLegacyStorage(configured), configured);
});

test('Shoin has three default scrolls for each mode', () => {
  const labels = mode => DEFAULT_ACTIONS.filter(action => action.mode === mode).map(action => action.label);
  assert.deepEqual(labels('create'), ['Summarize', 'Explain', 'Extract action items']);
  assert.deepEqual(labels('rewrite'), ['Improve', 'Professional', 'Adjust length']);
  assert.ok(DEFAULT_ACTIONS.every(action => action.prompt_template.includes('{{text}}')));
});

test('Shoin replaces untouched retired defaults once and preserves edits and custom scrolls', () => {
  const retired = {
    id: 'tagline', label: 'Tagline', mode: 'create', tags: ['create', 'marketing'],
    prompt_template: 'Generate a catchy tagline based on the following text.\n\n{{text}}'
  };
  const edited = {
    id: 'tone-funny', label: 'Funny', mode: 'rewrite', tags: ['my-tag'],
    prompt_template: 'Rewrite the following text to be humorous and entertaining.\n\n{{text}}'
  };
  const custom = { ...retired, id: 'scroll-123' };
  const kept = cloneDefaultActions().filter(action => action.id !== 'action-items');
  kept[0].hidden = true;
  const { actions, changed } = migrateStoredActions([...kept, retired, edited, custom]);
  assert.equal(changed, true);
  assert.deepEqual(actions.slice(0, -1), [...kept, edited, custom]);
  assert.equal(actions.at(-1).id, 'action-items');
  assert.deepEqual(migrateStoredActions(actions), { actions, changed: false });
  assert.deepEqual(migrateStoredActions([custom]), { actions: [custom], changed: false });
});

test('default actions clone independently and backfill only undefined metadata', () => {
  const defaults = cloneDefaultActions();
  assert.deepEqual(defaults, DEFAULT_ACTIONS);
  defaults[0].hidden = true;
  defaults[0].tags.push('new');
  assert.equal(DEFAULT_ACTIONS[0].hidden, undefined);
  assert.ok(!DEFAULT_ACTIONS[0].tags.includes('new'));
  assert.ok(DEFAULT_ACTIONS.every(action => action.tags.length && action.createdAt));

  const action = { id: 'summarize', label: 'Modified', hidden: true };
  const edited = { id: 'explain', tags: [], createdAt: 0 };
  const withExplicitNulls = { id: 'improve', tags: null, createdAt: null };
  const custom = { id: 'scroll-123', label: 'Custom' };
  const { actions, changed } = migrateStoredActions([action, edited, withExplicitNulls, custom]);
  assert.equal(changed, true);
  assert.deepEqual(actions[0], { ...action, tags: DEFAULT_ACTIONS[0].tags, createdAt: DEFAULT_ACTIONS[0].createdAt });
  assert.notEqual(actions[0].tags, DEFAULT_ACTIONS[0].tags);
  assert.equal(action.tags, undefined);
  assert.deepEqual(actions.slice(1), [edited, withExplicitNulls, custom]);
  assert.deepEqual(migrateStoredActions(actions), { actions, changed: false });

  const halfMissing = migrateStoredActions([{ id: 'explain', tags: [] }]).actions[0];
  assert.deepEqual(halfMissing, { id: 'explain', tags: [], createdAt: DEFAULT_ACTIONS[1].createdAt });
});

test('safe URLs and escaping work without a browser DOM', () => {
  assert.equal(escapeHtml(`<&>"'`), '&lt;&amp;&gt;&quot;&#39;');
  for (const url of ['https://example.com/', 'http://localhost/', 'mailto:person@example.com']) {
    assert.ok(isSafeUrl(url));
  }
  for (const url of ['javascript:void(0)', 'java\nscript:void(0)', 'data:text/plain,example', '/relative', '//example.com', 'https://', null]) {
    assert.equal(isSafeUrl(url), false);
  }
});

test('safe Markdown escapes raw HTML and disables unsafe links and remote images', () => {
  const parser = createSafeMarkdownParser(Marked);
  const html = parser.parse([
    '<script>example</script>',
    '<img src="image.png" onerror="void(0)">',
    '[**unsafe**](javascript:void%280%29) [data](data:text/plain,example)',
    '![external image](https://example.com/image.png)',
    '[site](https://example.com/) [email](mailto:person@example.com)'
  ].join('\n\n'));

  assert.match(html, /&lt;script&gt;example&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=&quot;image.png&quot; onerror=&quot;void\(0\)&quot;&gt;/);
  assert.doesNotMatch(html, /<script|<img|href="(?:javascript|data):|image\.png[^&\s]/);
  assert.match(html, /<strong>unsafe<\/strong>/);
  assert.match(html, /external image/);
  assert.match(html, /<a href="https:\/\/example\.com\/" target="_blank" rel="noopener noreferrer">site<\/a>/);
  assert.match(html, /<a href="mailto:person@example\.com" target="_blank" rel="noopener noreferrer">email<\/a>/);
});

test('safe Markdown preserves GFM tables and fenced code blocks', () => {
  const parser = createSafeMarkdownParser(Marked);
  const html = parser.parse('| Column |\n| :--- |\n| Row |\n\n```js\nconst html = "<b>";\n```');
  assert.match(html, /<table>[\s\S]*<th align="left">Column<\/th>[\s\S]*<td align="left">Row<\/td>/);
  assert.match(html, /<pre><code class="language-js">const html = &quot;&lt;b&gt;&quot;;/);
});

test('question requests retry a reasoning-only or truncated completion once and read final text parts', async t => {
  const replies = [
    { message: { content: null, reasoning: 'private' }, finish_reason: 'length' },
    { message: { content: [
      { type: 'reasoning', text: 'private' },
      { type: 'text', text: '["First?",' },
      { type: 'text', text: '"Second?"]' }
    ] } },
    { message: { content: '["partial' }, finish_reason: 'length' },
    { message: { content: '', reasoning: 'private' }, finish_reason: 'stop' }
  ];
  const limits = [];
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    limits.push(JSON.parse(request.body).max_tokens);
    return Response.json({ choices: [replies.shift()] });
  });
  const options = { maxTokens: 512, retryMaxTokens: 3072 };
  assert.equal(await requestOpenAIChatCompletion(localProfile, messages, options), '["First?","Second?"]');
  await assert.rejects(requestOpenAIChatCompletion(localProfile, messages, options), /without a final answer/);
  assert.deepEqual(limits, [512, 3072, 512, 3072]);
});

test('provider errors, refusals and cancelled requests do not trigger a token retry', async t => {
  const ctrl = new AbortController();
  const options = { maxTokens: 512, retryMaxTokens: 3072, signal: ctrl.signal };
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ error: { message: 'Model offline' } }] }));
  await assert.rejects(requestOpenAIChatCompletion(localProfile, messages, options), /Model offline/);
  mock.mock.mockImplementation(async () => Response.json({ choices: [{ finish_reason: 'content_filter' }] }));
  await assert.rejects(requestOpenAIChatCompletion(localProfile, messages, options), /declined/);
  mock.mock.mockImplementation(async () => {
    ctrl.abort();
    return Response.json({ choices: [{ finish_reason: 'length' }] });
  });
  await assert.rejects(requestOpenAIChatCompletion(localProfile, messages, options), { name: 'AbortError' });
  assert.equal(mock.mock.calls.length, 3);
});

test('scroll naming retries truncated responses and falls back to a clean label on exhaustion', async t => {
  const prompt = 'Translate the following text to Japanese: {{text}}';
  const limits = [];
  const replies = [null, 'Translate to Japanese', null, null];
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    limits.push(JSON.parse(request.body).max_tokens);
    const name = replies.shift();
    return Response.json({ choices: [{
      finish_reason: name ? 'stop' : 'length', message: { content: name || 'Unfinished' }
    }] });
  });
  assert.equal(await shared.generateScrollName(prompt, localProfile), 'Translate to Japanese');
  assert.equal(await shared.generateScrollName(prompt, localProfile), 'Translate the following text to Japanese');
  assert.deepEqual(limits, [512, 3072, 512, 3072]);
});

test('scroll naming preserves provider errors without retrying them', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { message: 'Invalid API key' } }, { status: 401 }));
  await assert.rejects(shared.generateScrollName('Rewrite {{text}}', localProfile), /Invalid API key/);
  assert.equal(mock.mock.calls.length, 1);
});

test('named questions share answers, respect order and do not expand answers or selected text', () => {
  const template = '{{ask:Tone}} {{ask:Key points}} {{ask: Tone }} {{text}} {{other}}';
  assert.deepEqual(shared.scrollVariables(template), ['Tone', 'Key points']);
  const fields = { Tone: '$&', 'Key points': '{{text}}\nSecond line' };
  assert.equal(applyPromptTemplate(template, '{{ask:Tone}}', false, fields),
    '$& {{text}}\nSecond line $& {{ask:Tone}} {{other}}');
  assert.deepEqual(shared.scrollVariables('{{ask: }} {{ask}} {{url}} {{title}} {{language}} {{clipboard}}'), []);
});

test('Adjust length upgrades the original scroll and preserves custom edits and preferences', () => {
  const original = {
    id: 'length-shorter', mode: 'rewrite', label: 'Make shorter', hidden: true, profileId: 'local',
    prompt_template: 'Rewrite the following text to be more concise and shorter.\n\n{{text}}',
    tags: ['personal'], createdAt: 10000
  };
  const { actions, changed } = migrateStoredActions([original]);
  assert.equal(changed, true);
  assert.deepEqual(actions[0], { ...original, label: 'Adjust length',
    prompt_template: DEFAULT_ACTIONS.find(item => item.id === original.id).prompt_template });
  assert.deepEqual(shared.scrollVariables(actions[0].prompt_template), ['Length']);
  assert.equal(migrateStoredActions(actions).changed, false);
  const edited = { ...original, prompt_template: 'Cut to ten words: {{text}}' };
  assert.deepEqual(migrateStoredActions([edited]), { actions: [edited], changed: false });
});

test('rewrite previews preserve both texts including whitespace and long replacements', () => {
  for (const [original, rewrite] of [
    ['This is a test.', 'This was a test.'],
    ['Same', 'Same'], ['', 'New'], ['Removed', ''],
    ['日本語の文です。', '日本語の文章です。'], ['A\nB   C', 'A\nB C!'],
    ['start ' + 'old '.repeat(1000) + 'end', 'start ' + 'new '.repeat(1000) + 'end']
  ]) {
    const diff = shared.rewriteDiff(original, rewrite);
    assert.equal(diff.filter(part => part.type !== 'ins').map(part => part.text).join(''), original);
    assert.equal(diff.filter(part => part.type !== 'del').map(part => part.text).join(''), rewrite);
  }
});
