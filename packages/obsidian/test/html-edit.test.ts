import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'parse5';
import { htmlTextPreview, replaceHtmlText } from '../src/core/html-edit';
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

test('the isolated static preview has no active elements, network URLs, source-provided markers or nested edit targets', () => {
  const preview = htmlTextPreview(Buffer.from(`<!doctype html><meta http-equiv="refresh" content="0; url=https://example.com/"><base href="https://example.com/"><link rel=stylesheet href="https://example.com/">
    <h2 onclick="x()" data-docshelf-edit-text="999">Fixed &lt;script&gt;</h2>
    <p id="nested">Keep <em>emphasis</em></p><p id="dynamic"></p><section aria-live="polite"><p>Static fallback</p></section><p role="status">Waiting for report</p>
    <script>document.querySelector('#dynamic').textContent = 'Generated'</script>
    <a href="https://example.com/">link</a><img src="https://example.com/" onerror="x()">
    <iframe src="https://example.com/"></iframe><svg onload="x()"></svg><form action="https://example.com/"><input></form>`));
  assert.deepEqual(preview.targets.map(t => t.text), ['Fixed <script>']);
  assert.doesNotMatch(preview.markup, /<script|<iframe|<svg|<form|<base|<link|onclick=|onerror=|src=|href=|data-docshelf-edit-text="999"|Generated/);
  assert.match(preview.markup, /<em>emphasis<\/em>/);
  assert.equal(parse(preview.markup).mode, 'no-quirks');
  assert.throws(() => htmlTextPreview(Buffer.from('<meta charset=windows-1252><p>Plain</p>')), /UTF-8/);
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
