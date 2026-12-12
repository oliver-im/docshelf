import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { MAX_DOCUMENT_BYTES } from './types';

const blocks = new Set('h1 h2 h3 h4 h5 h6 p figcaption caption'.split(' '));
const previewTags = new Set('main section article header footer aside nav div span h1 h2 h3 h4 h5 h6 p figure figcaption table caption thead tbody tfoot tr th td colgroup col ul ol li dl dt dd details summary blockquote pre code strong em b i u s small sub sup mark time a br hr img'.split(' '));
const voidTags = new Set(['br', 'hr', 'img', 'col']);
const htmlNamespace = 'http://www.w3.org/1999/xhtml';
export const HTML_EDIT_TARGET = 'data-docshelf-edit-text';

export interface HtmlTextTarget { start: number; end: number; text: string }
export interface HtmlTextPreview { source: string; markup: string; targets: HtmlTextTarget[] }

function escapeText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function attr(text: string): string { return escapeText(text).replaceAll('"', '&quot;'); }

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
    return node.attrs.filter(a => !a.namespace && ['class', 'id', 'style', 'dir', 'lang', 'colspan', 'rowspan', 'alt'].includes(a.name))
      .map(a => ' ' + a.name + '="' + attr(a.value) + '"').join('');
  }
  function render(node: Tree.Node, depth = 0, allowEdit = true): string {
    if (depth > 100) return '';
    if (node.nodeName === '#text' && 'value' in node) return escapeText(node.value);
    if (!('tagName' in node) || node.namespaceURI !== htmlNamespace) return '';
    if (node.tagName === 'style') { collectStyle(node); return ''; }
    const tag = node.tagName;
    if (!previewTags.has(tag)) return '';
    // A static fallback in a live region (or hidden/editable container) is not reliable report copy.
    const canEdit = allowEdit && !node.attrs.some(a => ['aria-live', 'contenteditable', 'hidden', 'inert'].includes(a.name)
      || (a.name === 'aria-hidden' && a.value.toLowerCase() === 'true')
      || (a.name === 'role' && a.value.toLowerCase().split(/\s+/).some(role => ['alert', 'log', 'marquee', 'status', 'timer', 'progressbar'].includes(role))));
    const first = node.childNodes[0];
    const location = first?.sourceCodeLocation;
    let marker = '';
    if (canEdit && blocks.has(tag) && node.sourceCodeLocation?.startTag && node.sourceCodeLocation.endTag
        && node.childNodes.length === 1 && first && 'value' in first && first.value.trim() && location
        && location.startOffset === node.sourceCodeLocation.startTag.endOffset
        && location.endOffset === node.sourceCodeLocation.endTag.startOffset) {
      const raw = source.slice(location.startOffset + bom, location.endOffset + bom);
      if (!raw.includes('<') && !raw.includes('\0')) {
        marker = ' ' + HTML_EDIT_TARGET + '="' + targets.length + '"';
        targets.push({ start: location.startOffset + bom, end: location.endOffset + bom, text: first.value });
      }
    }
    // The replica never loads report scripts, links, external styles, images, or forms.
    return '<' + tag + attrs(node) + marker + '>' + (voidTags.has(tag) ? '' :
      node.childNodes.map(child => render(child, depth + 1, canEdit)).join('') + '</' + tag + '>');
  }
  const content = body?.childNodes.map(node => render(node)).join('') ?? '';
  const markup = '<!doctype html><html' + (root ? attrs(root) : '') + '><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'
    + styles.join('') + '<style>[' + HTML_EDIT_TARGET + ']{cursor:text;outline:1px dashed #7778;outline-offset:2px}[' + HTML_EDIT_TARGET
    + ']:hover,[' + HTML_EDIT_TARGET + ']:focus-visible{outline:2px solid #6975ed}textarea{box-sizing:border-box;width:100%;font:inherit;color:inherit;background:transparent;resize:vertical}</style>'
    + '</head><body' + (body ? attrs(body) : '') + '>' + content + '</body></html>';
  return { source, markup, targets };
}

export function replaceHtmlText(preview: HtmlTextPreview, changes: ReadonlyMap<number, string>): Buffer {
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
