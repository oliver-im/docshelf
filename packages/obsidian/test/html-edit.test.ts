import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'parse5';
import { copyHtmlDraft, encodeHtmlDraft, htmlTextPreview, replaceHtmlText, restoreHtmlDraft } from '../src/core/html-edit';
import { readEditableFile, saveEditableBytes } from '../src/core/editing';

test('edits only the selected duplicate wording, preserving BOM, mixed line endings, markup and scripts', () => {
  const source = '\uFEFF<!DOCTYPE HTML>\r\n<meta charset="utf-8">\n<h2 class="test">🙂 같은 &amp; 말</h2>\r\n<h2>🙂 같은 &amp; 말</h2>\n<script>window.report = true;</script>\r\n';
  const preview = htmlTextPreview(Buffer.from(source));
  assert.deepEqual(preview.targets.map(t => t.text), ['🙂 같은 & 말', '🙂 같은 & 말']);
  assert.deepEqual(replaceHtmlText(preview, new Map([[1, '한글 <새> & 🙂']])), Buffer.from(
    '\uFEFF<!DOCTYPE HTML>\r\n<meta charset="utf-8">\n<h2 class="test">🙂 같은 &amp; 말</h2>\r\n<h2>한글 &lt;새&gt; &amp; 🙂</h2>\n<script>window.report = true;</script>\r\n'));
  assert.deepEqual(replaceHtmlText(preview, new Map([[1, '🙂 같은 & 말']])), Buffer.from(source));
  assert.throws(() => replaceHtmlText(preview, new Map([[1, '  ']])), /Enter text/);
});

test('mixed wording has separate source ranges and leaves spacing, tags, URLs and unedited entities intact', () => {
  const source = '\uFEFF<!DOCTYPE HTML>\r\n<p> Before &#38; 🙂\r\n'
    + '<strong>bold <em>same</em> after</strong> then '
    + '<a HREF="https://example.com/?x=1&amp;y=2" CLASS=report>same <abbr title="Application">API</abbr></a> '
    + '<code>use(&lt;x&gt;)</code> end &copy;. </p>\r\n';
  const preview = htmlTextPreview(Buffer.from(source));
  assert.deepEqual(preview.targets.map(t => t.text), ['Before & 🙂', 'bold', 'same', 'after', 'then', 'same', 'API', 'end ©.']);
  assert.deepEqual(preview.targets.map(t => source.slice(t.start, t.end)),
    ['Before &#38; 🙂', 'bold', 'same', 'after', 'then', 'same', 'API', 'end &copy;.']);
  assert.deepEqual(replaceHtmlText(preview, new Map([[0, 'Before & 🙂'], [3, 'following'], [5, 'See <more>'], [7, 'done.']])), Buffer.from(
    '\uFEFF<!DOCTYPE HTML>\r\n<p> Before &#38; 🙂\r\n'
    + '<strong>bold <em>same</em> following</strong> then '
    + '<a HREF="https://example.com/?x=1&amp;y=2" CLASS=report>See &lt;more&gt; <abbr title="Application">API</abbr></a> '
    + '<code>use(&lt;x&gt;)</code> done. </p>\r\n'));
});

test('the isolated static preview strips active elements, action URLs and source-provided markers', () => {
  const preview = htmlTextPreview(Buffer.from(`<!doctype html><meta http-equiv="refresh" content="0; url=https://example.com/"><base href="https://example.com/"><link rel=stylesheet href="https://example.com/">
    <h2 onclick="x()" data-docshelf-edit-text="999">Fixed &lt;script&gt;</h2>
    <p>Keep <em>emphasis</em> <code data-docshelf-edit-text="0"><b>sample</b></code><span hidden>Invisible</span></p>
    <p id="dynamic"></p><section aria-live="polite"><p>Static fallback</p></section><p role="status">Waiting for report</p>
    <nav><p>Navigation</p></nav><div role="navigation"><p>Other navigation</p></div><pre>Technical text</pre>
    <script>document.querySelector('#dynamic').textContent = 'Generated'</script>
    <a href="https://example.com/" data-docshelf-edit-text="1">link outside prose</a><img src="https://example.com/" onerror="x()">
    <iframe src="https://example.com/"></iframe><svg onload="x()"><foreignObject><p>Foreign</p></foreignObject></svg>
    <form action="https://example.com/"><p>Form copy</p><input></form><custom-widget><p>Widget copy</p></custom-widget>`));
  assert.deepEqual(preview.targets.map(t => t.text), ['Fixed <script>', 'Keep', 'emphasis']);
  assert.doesNotMatch(preview.markup, /<script|<iframe|<svg|<form|<base|<link|onclick=|onerror=|src=|href=|data-docshelf-edit-text="999"|Generated/);
  assert.match(preview.markup, /<code><b>sample<\/b><\/code>/);
  assert.deepEqual([...preview.markup.matchAll(/ data-docshelf-edit-text="(\d+)"/g)].map(m => m[1]), ['0', '1', '2']);
  assert.match(preview.markup, /default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'/);
  assert.equal(parse(preview.markup).mode, 'no-quirks');
  assert.throws(() => htmlTextPreview(Buffer.from('<meta charset=windows-1252><p>Plain</p>')), /UTF-8/);
});

test('parser repairs cannot turn markup into an editable text range', () => {
  // The parser joins and relocates these table text nodes around a nested element.
  const source = '<table><strong>Before<tr><td>Cell</td></tr>After</strong></table><p>Safe</p>';
  const preview = htmlTextPreview(Buffer.from(source));
  assert.deepEqual(preview.targets.map(target => target.text), ['Safe']);
  const malformed = htmlTextPreview(Buffer.from('<p>Keep <b>not closed</p><p>Next</p>'));
  assert.deepEqual(malformed.targets.map(target => target.text), ['Keep']);
});

test('replacement and recovery reject invalid, overlapping or duplicate spans', () => {
  const preview = htmlTextPreview(Buffer.from('<p>🙂 Some <b>text</b></p>'));
  const [first, second] = preview.targets;
  const draft = encodeHtmlDraft(preview, new Map([[0, 'Start'], [1, 'End']]));
  const [edit] = JSON.parse(draft).edits;
  assert.equal(restoreHtmlDraft(preview, JSON.stringify({ version: 1, edits: [edit, edit] })), null);
  for (const targets of [
    [{ ...first, start: -1 }, second],
    [{ ...first, start: first.start + 1 }, second],
    [first, { ...second, end: preview.source.length + 1 }],
    [first, { ...second, start: second.end }],
    [first, { ...second, end: second.end + 1 }],
    [first, { ...first, start: first.start + 2 }],
    [first, first],
  ]) {
    const invalid = { ...preview, targets };
    assert.throws(() => replaceHtmlText(invalid, new Map([[0, 'Start']])), /invalid source range/);
    assert.equal(restoreHtmlDraft(invalid, draft), null);
  }
});

test('a 0.11.1 draft still matches the complete plain run after new mixed targets', () => {
  const plain = '\r\n  Same &#38; 🙂  \r\n';
  const source = '\uFEFF<p>Start <i>here</i></p>\r\n<h2>' + plain + '</h2>\r\n';
  const start = source.indexOf(plain);
  const draft = JSON.stringify({ version: 1, edits: [{ start, end: start + plain.length, original: plain, value: 'Recovered' }] });
  const preview = htmlTextPreview(Buffer.from(source));
  assert.deepEqual(restoreHtmlDraft(preview, draft), new Map([[2, 'Recovered']]));
  assert.deepEqual(replaceHtmlText(preview, restoreHtmlDraft(preview, draft)!), Buffer.from(source.replace(plain, 'Recovered')));
});

test('recovery matches exact spans and original spelling even if preview order changes', () => {
  const source = '<p>Same &amp; text</p><p>Same &#38; text</p>';
  const preview = htmlTextPreview(Buffer.from(source));
  const draft = encodeHtmlDraft(preview, new Map([[1, 'Latest wording']]));
  const { start, end } = preview.targets[1];
  assert.deepEqual(JSON.parse(draft), {
    version: 1,
    edits: [{ start, end, original: 'Same &#38; text', value: 'Latest wording' }],
  });
  const reordered = { ...preview, targets: [...preview.targets].reverse() };
  assert.deepEqual(restoreHtmlDraft(reordered, draft), new Map([[0, 'Latest wording']]));
  assert.equal(replaceHtmlText(reordered, restoreHtmlDraft(reordered, draft)!).toString(), '<p>Same &amp; text</p><p>Latest wording</p>');
  assert.equal(restoreHtmlDraft({ ...preview, targets: preview.targets.slice(0, 1) }, draft), null);
  assert.equal(restoreHtmlDraft(preview, draft.replace('Same &#38;', 'Same &amp;')), null);
  assert.equal(restoreHtmlDraft(preview, draft.replace('"version":1', '"version":2')), null);
  assert.equal(copyHtmlDraft(draft), 'Latest wording');
});

test('legacy and malformed drafts are copy-only and never use the current ordinal', () => {
  const preview = htmlTextPreview(Buffer.from('<p>Current passage</p>'));
  for (const [draft, wording] of [
    ['[[0,"Legacy <script>"],[1,"second"]]', 'Legacy <script>\n\nsecond'],
    ['{"version":1,"edits":[{"start":"unknown","value":"Unmatched"}]}', 'Unmatched'],
    ['{"version":1,"edits":[null,{"value":"Partial"}]}', '{"version":1,"edits":[null,{"value":"Partial"}]}'],
    ['{"version":1,"edits":[{"value":"Incomplete', '{"version":1,"edits":[{"value":"Incomplete'],
  ]) {
    assert.equal(restoreHtmlDraft(preview, draft), null);
    assert.equal(copyHtmlDraft(draft), wording);
  }
});

test('guarded HTML write does not overwrite another edit or a same-byte replacement', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'docshelf-html-edit-')));
  try {
    const file = path.join(root, 'report.html');
    const initial = '<h2>Before</h2>';
    writeFileSync(file, initial);
    const baseline = readEditableFile(file, [root]);
    const next = replaceHtmlText(htmlTextPreview(baseline.bytes), new Map([[0, 'After']]));
    writeFileSync(file, '<h2>Codex</h2>');
    assert.throws(() => saveEditableBytes(file, [root], baseline, next, true), /changed outside/);
    assert.equal(readFileSync(file, 'utf8'), '<h2>Codex</h2>');
    writeFileSync(file + '.new', initial);
    renameSync(file + '.new', file);
    assert.throws(() => saveEditableBytes(file, [root], baseline, next, true), /replaced/);
    saveEditableBytes(file, [root], readEditableFile(file, [root]), next, true);
    assert.equal(readFileSync(file, 'utf8'), '<h2>After</h2>');
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('mixed fields preserve literal and encoded boundary whitespace with its source spelling', () => {
  const source = '<p>Hello&nbsp;<strong>&#32;world&ThickSpace;</strong>\u00a0again&#x202F;<em>safe</em></p>'
    + '<p>&#32Glue<strong>stays</strong></p>';
  const preview = htmlTextPreview(Buffer.from(source));
  assert.deepEqual(preview.targets.map(target => target.text), ['Hello', 'world', 'again', 'safe', 'stays']);
  const edited = replaceHtmlText(preview, new Map([[0, 'Hi'], [1, 'there'], [2, 'today']]));
  assert.equal(edited.toString(), '<p>Hi&nbsp;<strong>&#32;there&ThickSpace;</strong>\u00a0today&#x202F;<em>safe</em></p>'
    + '<p>&#32Glue<strong>stays</strong></p>');
});
