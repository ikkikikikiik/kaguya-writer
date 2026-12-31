const test = require('node:test');
const assert = require('node:assert/strict');
const { prepare } = require('../research.js');

function page(content) {
  return { type: 'page', name: 'Page', data: { content, url: 'https://example.org' } };
}

test('follow-ups target rare terms late in the saved source without changing earlier references', () => {
  const source = page('water quality '.repeat(7500) + 'iridium reading 42. ' + 'water quality '.repeat(7000));
  const question = { role: 'user', id: 'original', content: 'Summarize', attachment: [source] };
  const first = prepare([question]);
  const follow = prepare([question, { role: 'user', content: 'What is the water quality iridium reading?' }]);
  assert.doesNotMatch(first.turns[0].attachment[0].data, /iridium/);
  assert.match(follow.turns[0].attachment[0].data, /iridium reading 42/);
  const match = follow.sources[0];
  assert.equal(match.messageId, 'original');
  assert.ok(match.bestStart > 100000);
  assert.equal(match.partial, true);
  assert.equal(question.attachment[0], source);
});

test('long PDF excerpts retain page numbers and share the character budget with other sources', () => {
  const pdf = { type: 'pdf', name: 'report', data: Array.from({ length: 60 }, (_, i) =>
    '--- Page ' + (i + 1) + ' ---\n' + 'Overview '.repeat(240) + (i === 41 ? '糧食安全指標' : '')).join('\n\n') };
  const image = { type: 'image', data: 'image-data' };
  const attachment = [image, pdf, ...Array.from({ length: 6 }, () => page('example '.repeat(2000)))];
  const result = prepare([{ id: 'first', role: 'user', content: '糧食安全指標如何計算？', attachment }]);
  assert.equal(result.sources.length, 7);
  assert.equal(result.sources[0].index, 1);
  assert.ok(result.sources[0].passages.some(p => p.page === 42));
  assert.equal(result.turns[0].attachment[0], image);
  const lengths = result.sources.map(s => s.passages.reduce((sum, p) => sum + p.end - p.start, 0));
  assert.ok(lengths.every(n => n > 0 && n <= 6000));
  assert.ok(lengths.reduce((a,b) => a+b, 0) <= 18000);
});

test('plain conversations bypass retrieval and quotes exclude private notes', () => {
  const chat = [{ role: 'user', content: 'Hello' }];
  assert.equal(prepare(chat).turns, chat);
  const quote = { type: 'quote', name: 'Book', data: { text: 'Quoted words', notes: 'private', url: '' } };
  const result = prepare([{ role: 'user', content: 'Explain', attachment: quote }]);
  assert.equal(result.turns[0].attachment[0].data, 'Source [1] Book\n\nQuoted words');
  assert.equal(result.sources[0].partial, false);
});
