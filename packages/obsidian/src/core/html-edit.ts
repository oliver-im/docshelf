import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { DecodingMode, EntityDecoder, htmlDecodeTree } from 'entities/decode';
import { MAX_DOCUMENT_BYTES } from './types';

const blocks = new Set('h1 h2 h3 h4 h5 h6 p figcaption caption'.split(' '));
const inlineWording = new Set('a abbr b bdi bdo cite del dfn em i ins mark q s small span strong sub sup time u'.split(' '));
const readOnlyTags = new Set('code kbd nav pre samp summary var'.split(' '));
const readOnlyRoles = new Set('alert button img log marquee menu menubar navigation progressbar status tablist timer toolbar'.split(' '));
const previewTags = new Set([
  ...blocks, ...inlineWording, ...readOnlyTags,
  ...'main section article header footer aside div figure table thead tbody tfoot tr th td colgroup col ul ol li dl dt dd details blockquote br hr img'.split(' '),
]);
const voidTags = new Set(['br', 'hr', 'img', 'col']);
const htmlNamespace = 'http://www.w3.org/1999/xhtml';
export const HTML_EDIT_TARGET = 'data-docshelf-edit-text';

interface SourceSpan { start: number; end: number }
export interface HtmlTextTarget extends SourceSpan { text: string }
export interface HtmlTextPreview { source: string; markup: string; targets: HtmlTextTarget[] }

interface DraftEdit { start: number; end: number; original: string; value: string }

export function encodeHtmlDraft(preview: HtmlTextPreview, changes: ReadonlyMap<number, string>): string {
  const edits: DraftEdit[] = [...changes].map(([index, value]) => {
    const { start, end } = preview.targets[index];
    return { start, end, original: preview.source.slice(start, end), value };
  });
  return JSON.stringify({ version: 1, edits });
}

function parseDraft(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

/** Restore only against a verified baseline. Ordinals belong to the preview, not recovery. */
export function restoreHtmlDraft(preview: HtmlTextPreview, text: string): Map<number, string> | null {
  const payload = parseDraft(text) as { version?: unknown; edits?: unknown } | null | undefined;
  if (payload?.version !== 1 || !Array.isArray(payload.edits) || !validSourceSpans(preview.source, preview.targets)) return null;
  const positions = new Map<string, number>();
  for (const [index, { start, end }] of preview.targets.entries()) {
    positions.set(`${start}:${end}`, index);
  }
  const changes = new Map<number, string>();
  for (const edit of payload.edits as (Partial<DraftEdit> | null)[]) {
    if (!edit || !Number.isSafeInteger(edit.start) || !Number.isSafeInteger(edit.end)
        || typeof edit.original !== 'string' || typeof edit.value !== 'string') return null;
    const index = positions.get(`${edit.start}:${edit.end}`);
    if (index === undefined || changes.has(index)) return null;
    const { start, end } = preview.targets[index];
    if (edit.original !== preview.source.slice(start, end)) return null;
    changes.set(index, edit.value);
  }
  return changes;
}

/** Legacy and unmatched drafts are text only. Keep the full payload if it cannot be decoded. */
export function copyHtmlDraft(text: string): string {
  const payload = parseDraft(text) as { edits?: unknown } | null | undefined;
  const values = Array.isArray(payload)
    ? payload.map((entry: unknown) => Array.isArray(entry) ? (entry as unknown[])[1] : undefined)
    : Array.isArray(payload?.edits) ? payload.edits.map((edit: { value?: unknown } | null) => edit?.value) : null;
  return values && values.every((value: unknown) => typeof value === 'string') ? values.join('\n\n') : text;
}

function escapeText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function previewText(text: string): string { return escapeText(text).replaceAll('\r', '&#13;'); }

function attr(text: string): string { return escapeText(text).replaceAll('"', '&quot;'); }

function validSourceSpans(source: string, spans: readonly SourceSpan[]): boolean {
  let limit = source.startsWith('\uFEFF') ? 1 : 0;
  const splitsPair = (offset: number) => /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(source.slice(Math.max(0, offset - 1), offset + 1));
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < limit || end <= start
        || end > source.length || splitsPair(start) || splitsPair(end) || /[<\0]/.test(source.slice(start, end))) return false;
    limit = end;
  }
  return true;
}

/** Locate raw boundaries using the same character-reference decoder as parse5. */
function mixedWording(raw: string, decoded: string) {
  let entity = '';
  const decoder = new EntityDecoder(htmlDecodeTree, cp => { entity += String.fromCodePoint(cp); });
  let sourceStart = -1, sourceEnd = -1, textStart = 0, textEnd = 0, textOffset = 0;
  let openLeadingEntity = false;
  for (let i = 0; i < raw.length;) {
    let next = i + 1;
    let value = raw[i];
    let openEntity = false;
    if (value === '&') {
      entity = '';
      decoder.startEntity(DecodingMode.Legacy);
      let consumed = decoder.write(raw, i + 1);
      if (consumed < 0) consumed = decoder.end();
      if (consumed > 0 && entity) {
        next = i + consumed;
        value = entity;
        openEntity = raw[next - 1] !== ';';
      }
    } else if (value === '\r') {
      if (raw[next] === '\n') next++;
      value = '\n';
    }
    if (!decoded.startsWith(value, textOffset)) return;
    if (/^\s+$/.test(value)) {
      if (sourceStart < 0) openLeadingEntity = openEntity;
    } else {
      // An unterminated prefix reference can absorb characters from a changed run.
      if (sourceStart < 0) {
        if (openLeadingEntity) return;
        sourceStart = i;
        textStart = textOffset;
      }
      sourceEnd = next;
      textEnd = textOffset + value.length;
    }
    textOffset += value.length;
    i = next;
  }
  if (sourceStart < 0 || textOffset !== decoded.length) return;
  return { sourceStart, sourceEnd, textStart, textEnd };
}

function suppressWording(node: Tree.Element): boolean {
  return readOnlyTags.has(node.tagName) || node.attrs.some(a =>
    ['aria-live', 'contenteditable', 'hidden', 'inert'].includes(a.name)
    || (a.name === 'aria-hidden' && a.value.toLowerCase().trim() === 'true')
    || (a.name === 'role' && a.value.toLowerCase().split(/\s+/).some(role => readOnlyRoles.has(role))));
}

export function htmlTextPreview(bytes: Buffer): HtmlTextPreview {
  const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const bom = source.startsWith('\uFEFF') ? 1 : 0;
  const document = parse(source.slice(bom), { sourceCodeLocationInfo: true });
  const root = document.childNodes.find((n): n is Tree.Element => 'tagName' in n && n.tagName === 'html');
  const head = root?.childNodes.find((n): n is Tree.Element => 'tagName' in n && n.tagName === 'head');
  const body = root?.childNodes.find((n): n is Tree.Element => 'tagName' in n && n.tagName === 'body');
  const targets: HtmlTextTarget[] = [];
  const styles: string[] = [];
  function collectStyle(node: Tree.Element): void {
    const css = node.childNodes.map(n => 'value' in n ? n.value : '').join('');
    // Raw-text HTML element: do not allow any closing element to be emitted.
    if (!css.includes('<')) styles.push('<style>' + css + '</style>');
  }
  for (const node of head?.childNodes ?? []) {
    if (!('tagName' in node)) continue;
    if (node.tagName === 'style') collectStyle(node);
    if (node.tagName !== 'meta') continue;
    const charset = node.attrs.find(a => a.name === 'charset')?.value
      ?? node.attrs.find(a => a.name === 'content')?.value.match(/charset\s*=\s*([\w-]+)/i)?.[1];
    if (charset && !/^utf-?8$/i.test(charset.trim())) throw new Error('Edit text supports UTF-8 HTML only.');
  }
  function attrs(node: Tree.Element): string {
    // The source never supplies an edit marker or an action/URL attribute.
    return node.attrs.filter(a => !a.namespace && ['class', 'id', 'style', 'dir', 'lang', 'colspan', 'rowspan', 'alt', 'hidden'].includes(a.name))
      .map(a => ' ' + a.name + '="' + attr(a.value) + '"').join('');
  }
  function mark(target: HtmlTextTarget): string {
    const index = targets.push(target) - 1;
    return ' ' + HTML_EDIT_TARGET + '="' + index + '"';
  }
  function rawText(node: Tree.TextNode, bounds: SourceSpan): HtmlTextTarget | undefined {
    const location = node.sourceCodeLocation;
    if (!location || !node.value.trim()) return;
    const start = location.startOffset + bom;
    const end = location.endOffset + bom;
    // Parser repairs can relocate or join text. Do not use ranges that cross markup or their container.
    if (start < bounds.start || end > bounds.end || start >= end || /[<\0]/.test(source.slice(start, end))) return;
    return { start, end, text: node.value };
  }
  function renderText(node: Tree.TextNode, wording?: SourceSpan): string {
    const run = wording && rawText(node, wording);
    if (!run) return previewText(node.value);
    const raw = source.slice(run.start, run.end);
    // Boundary whitespace belongs between runs, even when the author used entities.
    const bounds = mixedWording(raw, run.text);
    if (!bounds) return previewText(node.value);
    const { sourceStart, sourceEnd, textStart, textEnd } = bounds;
    const text = run.text.slice(textStart, textEnd);
    return previewText(run.text.slice(0, textStart))
      + '<span' + mark({ start: run.start + sourceStart, end: run.start + sourceEnd, text }) + '>' + previewText(text) + '</span>'
      + previewText(run.text.slice(textEnd));
  }
  function render(node: Tree.Node, depth: number, allowEdit: boolean, parentWording?: SourceSpan): string {
    if (depth > 100) return '';
    if (node.nodeName === '#text' && 'value' in node) return renderText(node, parentWording);
    if (!('tagName' in node) || node.namespaceURI !== htmlNamespace) return '';
    if (node.tagName === 'style') { collectStyle(node); return ''; }
    const tag = node.tagName;
    if (!previewTags.has(tag)) return '';
    const canEdit = allowEdit && !suppressWording(node);
    const { startTag, endTag } = node.sourceCodeLocation ?? {};
    const block = canEdit && blocks.has(tag);
    const inline = canEdit && parentWording && inlineWording.has(tag);
    const wording = startTag && endTag && (block || (inline
      && startTag.startOffset + bom >= parentWording.start && endTag.endOffset + bom <= parentWording.end))
      ? { start: startTag.endOffset + bom, end: endTag.startOffset + bom } : undefined;
    const first = node.childNodes[0];
    const plain = block && wording && node.childNodes.length === 1 && first?.nodeName === '#text' && 'value' in first
      ? rawText(first, wording) : undefined;
    // Keep the complete run and the block-level field for existing 0.11.1 drafts.
    if (plain && plain.start === wording?.start && plain.end === wording.end)
      return '<' + tag + attrs(node) + mark(plain) + '>' + previewText(plain.text) + '</' + tag + '>';
    // The replica never loads report scripts, links, external styles, images, or forms.
    return '<' + tag + attrs(node) + '>' + (voidTags.has(tag) ? '' :
      node.childNodes.map(child => render(child, depth + 1, canEdit, wording)).join('') + '</' + tag + '>');
  }
  const allowEdit = !!root && !!body && !suppressWording(root) && !suppressWording(body);
  const content = body?.childNodes.map(node => render(node, 0, allowEdit)).join('') ?? '';
  if (!validSourceSpans(source, targets)) throw new Error('Could not locate distinct wording in this report.');
  const marker = '[' + HTML_EDIT_TARGET + ']';
  const markup = '<!doctype html><html' + (root ? attrs(root) : '') + '><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'
    + styles.join('') + '<style>:where(span)' + marker + '{all:unset}' + marker + '{cursor:text;outline:1px dashed #7778;outline-offset:2px}'
    + marker + ':hover,' + marker + ':focus-visible{outline:2px solid #6975ed}'
    + 'textarea{box-sizing:border-box;width:100%;font:inherit;color:inherit;background:transparent;resize:vertical}'
    + 'span' + marker + ' textarea{width:auto;max-width:100%;vertical-align:middle}</style>'
    + '</head><body' + (body ? attrs(body) : '') + '>' + content + '</body></html>';
  return { source, markup, targets };
}

export function replaceHtmlText(preview: HtmlTextPreview, changes: ReadonlyMap<number, string>): Buffer {
  if (!validSourceSpans(preview.source, preview.targets)) throw new Error('This wording edit has an invalid source range.');
  let result = preview.source;
  const edits = [...changes].map(([index, value]) => {
    const target = preview.targets[index];
    if (!target || !Number.isSafeInteger(index) || value.includes('\0')) throw new Error('This wording edit is not valid.');
    if (!value.trim()) throw new Error('Enter text before saving.');
    return { target, value };
  }).filter(({ target, value }) => value !== target.text).sort((a, b) => b.target.start - a.target.start);
  for (const { target, value } of edits) {
    result = result.slice(0, target.start) + escapeText(value) + result.slice(target.end);
  }
  const bytes = Buffer.from(result);
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new Error('Document exceeds the 8 MB limit.');
  return bytes;
}
