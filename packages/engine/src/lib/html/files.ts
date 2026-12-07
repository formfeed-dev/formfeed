import { decodeEntities } from '../office/sanitise';
import { decodeWith } from './decode';

/**
 * The files an HTML document names beside it on its author's disk (plan 40, decision 7). `formfeed
 * pdf convert page.html`, `formfeed render <file>` and the local MCP server's `convert_to_pdf` take
 * them into the document, because the API never reads the caller's disk: a stylesheet link becomes
 * a `<style>` with the stylesheet's own names taken in too, and a picture, a font or a script becomes
 * a `data:` address (a script keeps its element, so `defer`, `async` and modules run as written, and
 * nothing in its text has to be escaped). A name with no file behind it stays as written: in a
 * fragment the worker looks a relative name up in the workspace's file library, in a complete
 * document it loads nothing. A path that leaves the folder is refused, so a document cannot carry
 * `../../.ssh/id_rsa` along, and only pictures, fonts, stylesheets and scripts are read at all.
 *
 * The text is plain HTML. A template is filled first (`formfeed render <file>`), because a
 * stylesheet taken in could hold an engine's delimiters (minified CSS such as
 * `@media print{#nav{…}}` opens a Jinja2 comment). Pure and free of Node: the caller reads a file by
 * its path inside the folder (`HtmlFiles`).
 */

/** The most characters an `html` source may have (`renderRequestSchema` in the gateway). */
export const HTML_TEXT_LIMIT = 5 * 1024 * 1024;

/** The files that become `data:` addresses, by extension: the pictures Chromium draws, and fonts. */
export const HTML_DATA_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

const STYLESHEET = /\.css$/i;
const SCRIPT = /\.(?:js|mjs|cjs)$/i;
/** How deep stylesheets may import each other. */
const IMPORT_DEPTH = 16;

/** Why a document cannot go out with its files: a path outside the folder, an import circle, its size. */
export type HtmlFileProblem = 'outside' | 'cycle' | 'too_large';

export class HtmlFileError extends Error {
  constructor(
    readonly code: HtmlFileProblem,
    message: string,
    /** The name as the document wrote it; for `too_large`, the largest file. */
    readonly path: string,
  ) {
    super(message);
    this.name = 'HtmlFileError';
  }
}

/** The caller's folder: a file by its path inside it. */
export interface HtmlFiles {
  /**
   * The bytes of a file by its path inside the folder (`/`-separated, never `..` and never a leading
   * `/`), or null when there is no file.
   */
  read(path: string): Promise<Uint8Array | null>;
}

export interface InlineHtmlOptions {
  /**
   * Where the document lies inside the folder, `/`-separated (`blog/post.html`): its names are read
   * from its own folder, and a name that starts with `/` from the folder's top. The top by default.
   */
  path?: string;
  /** The most characters the result may have; `HTML_TEXT_LIMIT` by default. */
  limit?: number;
}

/** A local name that was left as written although a file may stand behind it, and why. */
export interface SkippedHtmlFile {
  /** The name as written; for a module script's imports, the script's path in the folder. */
  path: string;
  /**
   * `document`: a frame, object, embed or SVG `use` of another file, which is a document of its own;
   * `type`: a file that is no picture, font, stylesheet or script, which is never read; `imports`: a
   * module script whose own imports are not followed and will not load.
   */
  reason: 'document' | 'type' | 'imports';
}

export interface InlinedHtml {
  /** The document with its files inside it. */
  html: string;
  /** The files taken in, by their paths inside the folder. */
  inlined: string[];
  /** Names with no file beside the document that the worker looks up in the file library. */
  library: string[];
  /** Names with no file beside the document that load nothing. */
  missing: string[];
  skipped: SkippedHtmlFile[];
  /** A complete document (it starts with `<!doctype` or `<html>`), which the file library does not reach. */
  complete: boolean;
}

/** Elements whose content the HTML parser reads as text, so a tag inside is not an element. */
const RAW_TEXT = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
]);
/** Elements a `background` attribute paints a picture on, as Chromium still reads it. */
const BACKGROUND = new Set([
  'body',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
]);
/** What a script's `type` may be for its `src` to load as a script. */
const SCRIPT_TYPE =
  /^(?:|module|text\/javascript|application\/javascript|text\/ecmascript|application\/ecmascript|application\/x-javascript|text\/jscript)$/i;

interface Attribute {
  name: string;
  /** The value with the character references `decodeEntities` knows decoded, for reading. */
  value: string;
  /** The value as written, between its quotes, for writing back. */
  raw: string;
  /** The quote it is written in, or `''` for none. */
  quote: string;
  /** Where the attribute starts and ends in the text. */
  nameStart: number;
  end: number;
  /** Where the value stands, its quotes included; -1 for an attribute without one. */
  valueStart: number;
}

interface StartTag {
  name: string;
  start: number;
  end: number;
  attributes: Attribute[];
}

interface Element {
  tag: StartTag;
  /** For a raw text element: where its content ends. */
  contentEnd?: number;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** How the stylesheet being read is written. */
interface CssContext {
  /** The quote a rewritten `url()` or string is written in. */
  quote: '"' | "'";
  /** The stylesheet is an attribute's value as written, so its names carry character references. */
  attribute: boolean;
}

const IN_STYLE: CssContext = { quote: '"', attribute: false };

/** A `file:` address, a Windows drive path or a network path: on a disk, never inside the folder. */
function isDiskAddress(name: string): boolean {
  return /^(?:file:|[a-z]:[\\/]|\\\\)/i.test(name);
}

/** Whether a name points at the author's disk: no scheme, no host, not a fragment of the page. */
function isLocalName(name: string): boolean {
  if (!name || name.startsWith('#')) return false;
  if (isDiskAddress(name)) return true;
  return !name.startsWith('//') && !/^[a-z][a-z0-9+.-]*:/i.test(name);
}

/** The folder part of a path inside the folder: `''` or ending in `/`. */
function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash + 1);
}

const withoutSuffix = (name: string) => name.split('#')[0]!.split('?')[0]!;

/**
 * A local name read from `folder` (`''` or ending in `/`): its path inside the folder, or null when it
 * leaves the folder. A query and a fragment are dropped, percent-escapes decoded, a backslash read as
 * a slash, and a name that starts with `/` read from the folder's top.
 */
function resolvePath(name: string, folder: string): string | null {
  let path = withoutSuffix(name).replace(/\\/g, '/');
  try {
    path = decodeURIComponent(path);
  } catch {
    // a lone `%` stays as written
  }
  const out: string[] = [];
  for (const part of (path.startsWith('/') ? path : folder + path).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.length > 0 ? out.join('/') : null;
}

/** Whether the worker would look a missing name up in the file library: relative, inside its folder. */
function isLibraryName(name: string): boolean {
  const path = withoutSuffix(name).replace(/\\/g, '/');
  return !path.startsWith('/') && !path.split('/').includes('..');
}

const fragmentOf = (name: string) => {
  const hash = name.indexOf('#');
  return hash < 0 ? '' : name.slice(hash);
};

const extensionOf = (path: string) =>
  /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';

/** Base64 with Web APIs only, in chunks, since a file can be larger than an argument list. */
function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * A stylesheet file's text as a browser reads it: a byte order mark, else the charset of an
 * `@charset` rule at its very start, else UTF-8 (the charset the document goes out in).
 */
function stylesheetText(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return new TextDecoder().decode(bytes.subarray(3));
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return decodeWith('utf-16be', bytes.subarray(2)) ?? '';
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return decodeWith('utf-16le', bytes.subarray(2)) ?? '';
  let head = '';
  for (let i = 0; i < Math.min(bytes.length, 128); i++)
    head += String.fromCharCode(bytes[i]!);
  const label = /^@charset "([^"]*)";/.exec(head)?.[1]?.toLowerCase();
  const text =
    label && !/^utf-?8$|^utf-16/.test(label) ? decodeWith(label, bytes) : null;
  return (text ?? new TextDecoder().decode(bytes)).replace(
    /^@charset "[^"]*";/,
    '',
  );
}

/** A size as people read it: megabytes from one, kilobytes below. */
const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`
    : `${Math.max(1, Math.ceil(bytes / 1024))} kB`;

/** A stylesheet's text inside `<style>`: nothing in it may end the element. */
const styleText = (css: string) => css.replace(/<\/(style)/gi, '<\\/$1');

/** A CSS string in the given quote. */
function cssString(value: string, quote: '"' | "'"): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .split(quote)
    .join(`\\${quote}`)
    .replace(/\n/g, '\\a ');
  return `${quote}${escaped}${quote}`;
}

/** The start tag at `at` (a `<` before a letter), with each attribute's place. */
function readStartTag(html: string, at: number): StartTag | null {
  const tagName = /[A-Za-z][^\s/>]*/y;
  tagName.lastIndex = at + 1;
  const found = tagName.exec(html);
  if (!found) return null;
  const name = found[0].toLowerCase();
  const n = html.length;
  const attributes: Attribute[] = [];
  let i = at + 1 + found[0].length;
  while (i < n) {
    while (i < n && /[\s/]/.test(html[i]!)) i++;
    if (i >= n) break;
    if (html[i] === '>') return { name, start: at, end: i + 1, attributes };
    const nameStart = i;
    i++;
    while (i < n && !/[\s/>=]/.test(html[i]!)) i++;
    const attribute = html.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < n && /\s/.test(html[j]!)) j++;
    if (html[j] !== '=') {
      attributes.push({
        name: attribute,
        value: '',
        raw: '',
        quote: '',
        nameStart,
        end: i,
        valueStart: -1,
      });
      continue;
    }
    j++;
    while (j < n && /\s/.test(html[j]!)) j++;
    const quote = html[j] === '"' || html[j] === "'" ? html[j]! : '';
    let end: number;
    let raw: string;
    if (quote) {
      const close = html.indexOf(quote, j + 1);
      end = close < 0 ? n : close + 1;
      raw = html.slice(j + 1, close < 0 ? n : close);
    } else {
      let k = j;
      while (k < n && !/[\s>]/.test(html[k]!)) k++;
      end = k;
      raw = html.slice(j, k);
    }
    attributes.push({
      name: attribute,
      value: decodeEntities(raw),
      raw,
      quote,
      nameStart,
      end,
      valueStart: j,
    });
    i = end;
  }
  return { name, start: at, end: n, attributes };
}

/** Where the `</name` that closes a raw text element starts, or the end of the text. */
function closingTag(html: string, from: number, name: string): number {
  const close = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
  close.lastIndex = from;
  return close.exec(html)?.index ?? html.length;
}

/** The elements of a document in order, as the HTML parser meets their start tags. */
function* elements(html: string): Generator<Element> {
  const n = html.length;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) return;
    if (html.startsWith('<!--', lt)) {
      if (html.startsWith('<!-->', lt) || html.startsWith('<!--->', lt)) {
        i = html.indexOf('>', lt + 4) + 1;
        continue;
      }
      const close = html.indexOf('-->', lt + 4);
      i = close < 0 ? n : close + 3;
      continue;
    }
    const next = html[lt + 1] ?? '';
    if (next === '!' || next === '?' || next === '/') {
      const close = html.indexOf('>', lt + 2);
      i = close < 0 ? n : close + 1;
      continue;
    }
    const tag = /[A-Za-z]/.test(next) ? readStartTag(html, lt) : null;
    if (!tag) {
      i = lt + 1;
      continue;
    }
    if (tag.name === 'plaintext') return;
    if (RAW_TEXT.has(tag.name)) {
      const contentEnd = closingTag(html, tag.end, tag.name);
      const close = contentEnd < n ? html.indexOf('>', contentEnd) : -1;
      yield { tag, contentEnd };
      i = close < 0 ? n : close + 1;
      continue;
    }
    yield { tag };
    i = tag.end;
  }
}

const attributeOf = (tag: StartTag, name: string) =>
  tag.attributes.find((a) => a.name === name);

/** The candidates of a `srcset`: each address with its place in the value. */
function srcsetCandidates(
  value: string,
): Array<{ url: string; start: number; end: number }> {
  const out: Array<{ url: string; start: number; end: number }> = [];
  const n = value.length;
  let i = 0;
  while (i < n) {
    while (i < n && /[\s,]/.test(value[i]!)) i++;
    if (i >= n) break;
    const start = i;
    while (i < n && !/\s/.test(value[i]!)) i++;
    let end = i;
    // an address that ends in commas has no descriptors: the commas end the candidate
    while (end > start && value[end - 1] === ',') end--;
    out.push({ url: value.slice(start, end), start, end });
    if (end < i) continue;
    let depth = 0;
    while (i < n) {
      const ch = value[i]!;
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) break;
      i++;
    }
  }
  return out;
}

/** A CSS string's end: the index after its closing quote, a line break or the end of the text. */
function stringEnd(css: string, at: number): number {
  const quote = css[at];
  let i = at + 1;
  while (i < css.length) {
    const ch = css[i];
    if (ch === '\\') i += 2;
    else if (ch === quote) return i + 1;
    else if (ch === '\n') return i;
    else i++;
  }
  return css.length;
}

/** The value of a CSS string or an unquoted `url()` with its escapes read. */
function unescapeCss(value: string): string {
  return value.replace(
    /\\([0-9a-f]{1,6})\s?|\\([^\n])/gi,
    (_, hex: string | undefined, ch: string | undefined) => {
      if (hex === undefined) return ch ?? '';
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    },
  );
}

/** A `url(…)` at `at`: the address and where the token ends, or null when it is not one. */
function readUrl(
  css: string,
  at: number,
): { value: string; end: number } | null {
  let i = at + 4;
  while (i < css.length && /\s/.test(css[i]!)) i++;
  const quote = css[i];
  if (quote === '"' || quote === "'") {
    const end = stringEnd(css, i);
    if (css[end - 1] !== quote) return null;
    const value = unescapeCss(css.slice(i + 1, end - 1));
    i = end;
    while (i < css.length && /\s/.test(css[i]!)) i++;
    return css[i] === ')' ? { value, end: i + 1 } : null;
  }
  const start = i;
  while (i < css.length && css[i] !== ')' && !/\s/.test(css[i]!)) {
    if (css[i] === '\\') i++;
    i++;
  }
  const value = unescapeCss(css.slice(start, i));
  while (i < css.length && /\s/.test(css[i]!)) i++;
  return css[i] === ')' ? { value, end: i + 1 } : null;
}

/** A name read from an attribute's CSS: references decoded, and quotes written as references taken off. */
function attributeCssName(value: string): string {
  const decoded = decodeEntities(value).trim();
  const quoted = /^(["'])([\s\S]*)\1$/.exec(decoded);
  return quoted ? unescapeCss(quoted[2]!) : decoded;
}

const IDENT = /[\w-]/;

/**
 * The import conditions of an `@import` as the blocks its content goes into: a media query list,
 * then `supports(…)`, then `layer` or `layer(name)`.
 */
function importWrappers(conditions: string): { open: string; close: string } {
  let rest = conditions.trim();
  const opens: string[] = [];
  let layer = '';
  const named = /^layer(?:\(\s*([^)]*?)\s*\))?(?=\s|$)/i.exec(rest);
  if (named) {
    layer = named[1] ? `@layer ${named[1]} {` : '@layer {';
    rest = rest.slice(named[0].length).trim();
  }
  if (/^supports\(/i.test(rest)) {
    let depth = 0;
    let i = 0;
    for (; i < rest.length; i++) {
      if (rest[i] === '(') depth++;
      else if (rest[i] === ')' && --depth === 0) break;
    }
    const condition = rest.slice('supports('.length, i).trim();
    opens.push(
      `@supports ${/^[\w-]+\s*:/.test(condition) ? `(${condition})` : condition} {`,
    );
    rest = rest.slice(i + 1).trim();
  }
  if (rest) opens.unshift(`@media ${rest} {`);
  if (layer) opens.push(layer);
  return { open: opens.join('\n'), close: opens.map(() => '}').join('') };
}

/** Whether a module script imports files of its own, which are not followed. */
function importsFiles(js: string): boolean {
  const imports =
    /(?:^|[^.\w$])(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?(["'])([^"'\n]+)\1|(?:^|[^.\w$])import\s*\(\s*(["'])([^"'\n]+)\3/g;
  for (const m of js.matchAll(imports)) {
    const specifier = m[2] ?? m[4] ?? '';
    if (!/^(?:https?|data):/i.test(specifier)) return true;
  }
  return false;
}

/** The text with the edits made; edits never overlap. */
function applyEdits(text: string, edits: Edit[]): string {
  if (edits.length === 0) return text;
  let out = '';
  let at = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at);
}

class Inliner {
  private readonly bytes = new Map<string, Uint8Array | null>();
  private readonly uris = new Map<string, string>();
  readonly sizes = new Map<string, number>();
  readonly inlined = new Set<string>();
  readonly missing = new Set<string>();
  readonly skipped = new Map<string, SkippedHtmlFile>();
  /** The scripts read, by their `data:` address, for the check of a module's imports. */
  readonly scripts = new Map<string, { path: string; bytes: Uint8Array }>();

  constructor(private readonly files: HtmlFiles) {}

  private async read(path: string): Promise<Uint8Array | null> {
    if (!this.bytes.has(path))
      this.bytes.set(path, await this.files.read(path));
    return this.bytes.get(path) ?? null;
  }

  skip(path: string, reason: SkippedHtmlFile['reason']) {
    this.skipped.set(`${reason}:${path}`, { path, reason });
  }

  /** The path inside the folder a local name leads to; refused when it leaves the folder. */
  pathOf(name: string, folder: string): string {
    if (isDiskAddress(name))
      throw new HtmlFileError(
        'outside',
        `The file ${name} is named by its place on this disk; name it relative to the document to send it along`,
        name,
      );
    const path = resolvePath(name, folder);
    if (path === null)
      throw new HtmlFileError(
        'outside',
        `The file ${name} lies outside the document's folder; only files inside it are sent along`,
        name,
      );
    return path;
  }

  /** A local name of a document of its own (a frame, object or embed): left, and said so. */
  document(name: string | undefined) {
    const trimmed = name?.trim() ?? '';
    if (isLocalName(trimmed)) this.skip(trimmed, 'document');
  }

  /**
   * A picture's, a font's or a script's file as a `data:` address without the name's fragment, or
   * null when the name is not local, names no file, or a file of another type (which is not read).
   */
  async dataAddress(
    name: string,
    folder: string,
    kind: 'data' | 'script',
  ): Promise<string | null> {
    const trimmed = name.trim();
    if (!isLocalName(trimmed)) return null;
    const path = this.pathOf(trimmed, folder);
    const type =
      kind === 'script'
        ? SCRIPT.test(path)
          ? 'text/javascript'
          : undefined
        : HTML_DATA_TYPES[extensionOf(path)];
    if (!type) {
      this.skip(trimmed, 'type');
      return null;
    }
    let uri = this.uris.get(path);
    if (uri === undefined) {
      const bytes = await this.read(path);
      if (bytes === null) {
        this.missing.add(trimmed);
        return null;
      }
      uri = `data:${type};base64,${base64(bytes)}`;
      this.uris.set(path, uri);
      this.sizes.set(path, bytes.length);
      this.inlined.add(path);
      if (kind === 'script') this.scripts.set(uri, { path, bytes });
    }
    return uri;
  }

  /**
   * A stylesheet file's text with its own names taken in, or null when the name is not local, names
   * no file or no `.css` file.
   */
  async stylesheet(
    name: string,
    folder: string,
    chain: string[],
  ): Promise<string | null> {
    const trimmed = name.trim();
    if (!isLocalName(trimmed)) return null;
    const path = this.pathOf(trimmed, folder);
    if (!STYLESHEET.test(path)) {
      this.skip(trimmed, 'type');
      return null;
    }
    if (chain.includes(path))
      throw new HtmlFileError(
        'cycle',
        `The stylesheet ${path} imports itself (${[...chain, path].join(' → ')}); remove the @import that closes the circle`,
        trimmed,
      );
    if (chain.length >= IMPORT_DEPTH)
      throw new HtmlFileError(
        'cycle',
        `The stylesheets import each other more than ${IMPORT_DEPTH} deep (${chain.join(' → ')})`,
        trimmed,
      );
    const bytes = await this.read(path);
    if (bytes === null) {
      this.missing.add(trimmed);
      return null;
    }
    this.sizes.set(path, bytes.length);
    this.inlined.add(path);
    return this.css(stylesheetText(bytes), folderOf(path), [...chain, path]);
  }

  /**
   * A stylesheet with its local names taken in: `url()`, the strings of `image-set()`, and every
   * `@import`, whose file's content takes its place inside the blocks its conditions name. An
   * `@import` of the web goes to the top once a local one is taken in, where the browser still reads
   * it.
   */
  async css(
    css: string,
    folder: string,
    chain: string[],
    context: CssContext = IN_STYLE,
  ): Promise<string> {
    const edits: Edit[] = [];
    const remote: Edit[] = [];
    let local = false;
    const replacement = async (value: string) => {
      const name = context.attribute ? attributeCssName(value) : value;
      const uri = await this.dataAddress(name, folder, 'data');
      return uri && cssString(uri + fragmentOf(name.trim()), context.quote);
    };
    /** The functions the scan is inside, innermost last. */
    const functions: string[] = [];
    const n = css.length;
    let i = 0;
    while (i < n) {
      const ch = css[i]!;
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '/' && css[i + 1] === '*') {
        const close = css.indexOf('*/', i + 2);
        i = close < 0 ? n : close + 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const end = stringEnd(css, i);
        const inside = functions.at(-1);
        if (
          (inside === 'image-set' || inside === '-webkit-image-set') &&
          css[end - 1] === ch
        ) {
          const text = await replacement(
            unescapeCss(css.slice(i + 1, end - 1)),
          );
          if (text) edits.push({ start: i, end, text });
        }
        i = end;
        continue;
      }
      if (
        ch === '@' &&
        !context.attribute &&
        /^@import\b/i.test(css.slice(i, i + 8))
      ) {
        const rule = this.readImport(css, i);
        if (!rule) {
          i += '@import'.length;
          continue;
        }
        const content = await this.stylesheet(rule.target, folder, chain);
        if (content !== null) {
          local = true;
          const { open, close } = importWrappers(rule.conditions);
          edits.push({
            start: i,
            end: rule.end,
            text: open ? `${open}\n${content}\n${close}` : content,
          });
        } else if (!isLocalName(rule.target.trim()))
          remote.push({
            start: i,
            end: rule.end,
            text: css.slice(i, rule.end),
          });
        i = rule.end;
        continue;
      }
      if (
        (ch === 'u' || ch === 'U') &&
        /^url\(/i.test(css.slice(i, i + 4)) &&
        !IDENT.test(css[i - 1] ?? '')
      ) {
        const url = readUrl(css, i);
        if (url) {
          const text = await replacement(url.value);
          if (text)
            edits.push({ start: i, end: url.end, text: `url(${text})` });
          i = url.end;
          continue;
        }
      }
      if (ch === '(') {
        let k = i;
        while (k > 0 && IDENT.test(css[k - 1]!)) k--;
        functions.push(css.slice(k, i).toLowerCase());
      } else if (ch === ')') functions.pop();
      i++;
    }
    if (!local || remote.length === 0) return applyEdits(css, edits);
    const moved = remote.map((rule) => rule.text).join('\n');
    const removed = remote.map((rule) => ({ ...rule, text: '' }));
    return `${moved}\n${applyEdits(css, [...edits, ...removed])}`;
  }

  /** An `@import` rule at `at`: what it imports, its conditions and where it ends. */
  private readImport(
    css: string,
    at: number,
  ): { target: string; conditions: string; end: number } | null {
    let i = at + '@import'.length;
    while (i < css.length && /\s/.test(css[i]!)) i++;
    let target: string;
    if (/^url\(/i.test(css.slice(i, i + 4))) {
      const url = readUrl(css, i);
      if (!url) return null;
      target = url.value;
      i = url.end;
    } else if (css[i] === '"' || css[i] === "'") {
      const end = stringEnd(css, i);
      target = unescapeCss(css.slice(i + 1, end - 1));
      i = end;
    } else return null;
    const start = i;
    let depth = 0;
    while (i < css.length) {
      const ch = css[i]!;
      if (ch === '"' || ch === "'") {
        i = stringEnd(css, i);
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if ((ch === ';' || ch === '}') && depth === 0) break;
      i++;
    }
    return {
      target,
      conditions: css.slice(start, i),
      end: css[i] === ';' ? i + 1 : i,
    };
  }
}

/** An attribute's value written anew in its own quote (`"` where it had none). */
function writeValue(attribute: Attribute, raw: string): Edit {
  const quote = attribute.quote || '"';
  return {
    start: attribute.valueStart,
    end: attribute.end,
    text: `${quote}${raw}${quote}`,
  };
}

/** The fragment of an attribute's value, from its `#` on, as written. */
function rawFragment(attribute: Attribute): string {
  const hash = attribute.raw.indexOf('#');
  return hash < 0 ? '' : attribute.raw.slice(hash);
}

/**
 * Takes the files a document names beside it into the document. Throws `HtmlFileError` for a path
 * outside the folder, stylesheets that import each other in a circle, and a result longer than the
 * API takes, naming the largest files.
 */
export async function inlineHtmlFiles(
  html: string,
  files: HtmlFiles,
  options: InlineHtmlOptions = {},
): Promise<InlinedHtml> {
  const source = html.charCodeAt(0) === 0xfeff ? html.slice(1) : html;
  const complete = /^\s*(<!doctype|<html)/i.test(source);
  const inliner = new Inliner(files);
  let folder = folderOf(options.path ?? '');

  // the document's own <base> says where its names lead: an address of the web makes them all remote
  for (const { tag } of elements(source)) {
    const href = tag.name === 'base' ? attributeOf(tag, 'href') : undefined;
    const value = href?.value.trim();
    if (!value) continue;
    if (!isLocalName(value) || isDiskAddress(value))
      return {
        html: source,
        inlined: [],
        library: [],
        missing: [],
        skipped: [],
        complete,
      };
    const path = resolvePath(value.endsWith('/') ? `${value}x` : value, folder);
    if (path === null)
      throw new HtmlFileError(
        'outside',
        `The document's <base href="${value}"> leads outside its folder; only files inside it are sent along`,
        value,
      );
    folder = folderOf(path);
    break;
  }

  const edits: Edit[] = [];
  const rewrite = async (attribute: Attribute | undefined) => {
    if (!attribute || attribute.valueStart < 0) return;
    const uri = await inliner.dataAddress(attribute.value, folder, 'data');
    if (uri) edits.push(writeValue(attribute, uri + rawFragment(attribute)));
  };

  for (const { tag, contentEnd } of elements(source)) {
    const { name } = tag;

    if (name === 'link') {
      const rel = (attributeOf(tag, 'rel')?.value ?? '')
        .toLowerCase()
        .split(/\s+/);
      const href = attributeOf(tag, 'href');
      if (
        href &&
        rel.includes('stylesheet') &&
        !rel.includes('alternate') &&
        !attributeOf(tag, 'disabled')
      ) {
        const css = await inliner.stylesheet(href.value, folder, []);
        if (css !== null) {
          const kept = ['media', 'title']
            .map((attribute) => attributeOf(tag, attribute))
            .filter((a): a is Attribute => !!a && a.valueStart >= 0)
            .map((a) => ` ${a.name}=${a.quote || '"'}${a.raw}${a.quote || '"'}`)
            .join('');
          edits.push({
            start: tag.start,
            end: tag.end,
            text: `<style${kept}>${styleText(css)}</style>`,
          });
          continue;
        }
      }
    }

    if (name === 'img' || name === 'image')
      await rewrite(attributeOf(tag, 'src'));
    if (
      name === 'input' &&
      attributeOf(tag, 'type')?.value.trim().toLowerCase() === 'image'
    )
      await rewrite(attributeOf(tag, 'src'));
    if (name === 'img' || name === 'source') {
      const srcset = attributeOf(tag, 'srcset');
      if (srcset && srcset.valueStart >= 0) {
        let raw = srcset.raw;
        let changed = false;
        for (const candidate of srcsetCandidates(srcset.raw).reverse()) {
          const uri = await inliner.dataAddress(
            decodeEntities(candidate.url),
            folder,
            'data',
          );
          if (!uri) continue;
          raw = `${raw.slice(0, candidate.start)}${uri}${raw.slice(candidate.end)}`;
          changed = true;
        }
        if (changed) edits.push(writeValue(srcset, raw));
      }
    }
    if (name === 'video') await rewrite(attributeOf(tag, 'poster'));
    if (name === 'image') {
      await rewrite(attributeOf(tag, 'href'));
      await rewrite(attributeOf(tag, 'xlink:href'));
    }
    if (BACKGROUND.has(name)) await rewrite(attributeOf(tag, 'background'));
    if (name === 'use') {
      inliner.document(attributeOf(tag, 'href')?.value);
      inliner.document(attributeOf(tag, 'xlink:href')?.value);
    }
    if (name === 'iframe' || name === 'frame' || name === 'embed')
      inliner.document(attributeOf(tag, 'src')?.value);
    if (name === 'object') inliner.document(attributeOf(tag, 'data')?.value);

    const style = attributeOf(tag, 'style');
    if (style && style.valueStart >= 0) {
      const css = await inliner.css(style.raw, folder, [], {
        quote: style.quote === "'" ? '"' : "'",
        attribute: true,
      });
      if (css !== style.raw) edits.push(writeValue(style, css));
    }

    if (name === 'style' && contentEnd !== undefined) {
      const content = source.slice(tag.end, contentEnd);
      const css = await inliner.css(content, folder, []);
      if (css !== content)
        edits.push({ start: tag.end, end: contentEnd, text: styleText(css) });
    }

    if (name === 'script') {
      const src = attributeOf(tag, 'src');
      const type = (attributeOf(tag, 'type')?.value ?? '').trim();
      if (!src || src.valueStart < 0 || !SCRIPT_TYPE.test(type)) continue;
      const uri = await inliner.dataAddress(src.value, folder, 'script');
      if (!uri) continue;
      edits.push(writeValue(src, uri));
      // the file is the one the document names, so a check of its hash adds nothing
      const integrity = attributeOf(tag, 'integrity');
      if (integrity)
        edits.push({
          start: integrity.nameStart,
          end: integrity.end,
          text: '',
        });
      const script = inliner.scripts.get(uri);
      if (
        script &&
        type.toLowerCase() === 'module' &&
        importsFiles(new TextDecoder().decode(script.bytes))
      )
        inliner.skip(script.path, 'imports');
    }
  }

  const out = applyEdits(source, edits);
  const limit = options.limit ?? HTML_TEXT_LIMIT;
  if (out.length > limit) {
    const largest = [...inliner.sizes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    const named = largest
      .map(([path, bytes]) => `${path} is ${size(bytes)}`)
      .join(', ');
    throw new HtmlFileError(
      'too_large',
      `With the files beside it the document is ${size(out.length)}, more than the ${size(limit)} the API takes as html; ${
        complete
          ? 'name the larger files by an https address'
          : 'upload the larger files to the file library and name them there'
      }${named ? ` (${named})` : ''}`,
      largest[0]?.[0] ?? '',
    );
  }
  const missing = [...inliner.missing];
  const library = complete ? [] : missing.filter(isLibraryName);
  return {
    html: out,
    inlined: [...inliner.inlined],
    library,
    missing: missing.filter((name) => !library.includes(name)),
    skipped: [...inliner.skipped.values()],
    complete,
  };
}
