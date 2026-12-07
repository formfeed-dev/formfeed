/**
 * The text of an HTML file from its bytes (plan 40, decision 8), read as a browser that opens the
 * file reads it: a byte order mark first, then the charset a `<meta>` names in the first 1024 bytes,
 * then UTF-8 when the bytes are UTF-8, and windows-1252 as a guess for anything else, which the
 * caller reports. A file of ASCII alone reads the same in every charset that names one, so it is
 * read as UTF-8 whatever it says.
 *
 * `utf8Only` is for a place that decodes UTF-8 alone (the hosted MCP server: a Worker has no other
 * decoder): every other charset is refused there with the advice to save the file as UTF-8.
 */

export class HtmlCharsetError extends Error {
  constructor(
    /** The charset the file has or names, as far as it is known. */
    readonly charset: string,
    message: string,
  ) {
    super(message);
    this.name = 'HtmlCharsetError';
  }
}

export interface DecodedHtml {
  /** The text, without a byte order mark. */
  text: string;
  /** The charset it was read in, by its WHATWG name (`utf-8`, `windows-1252`, …). */
  charset: string;
  /**
   * How the charset was decided: by a byte order mark, by the file's `<meta>`, because the bytes are
   * UTF-8 (or ASCII), or as a guess, which a caller should report.
   */
  from: 'bom' | 'meta' | 'utf-8' | 'guess';
}

export interface DecodeHtmlOptions {
  /** The file's name, for the messages. */
  name?: string;
  /** Read UTF-8 only and refuse every other charset. */
  utf8Only?: boolean;
}

/** The labels of UTF-8 (WHATWG Encoding), which a place without other decoders can still read. */
const UTF8_LABELS = new Set([
  'utf-8',
  'utf8',
  'unicode-1-1-utf-8',
  'unicode11utf8',
  'unicode20utf8',
  'x-unicode20utf8',
]);

/** Text in the named charset, or null when this runtime cannot decode it. */
export function decodeWith(label: string, bytes: Uint8Array): string | null {
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return null;
  }
}

/** A charset's WHATWG name, or null when this runtime does not know the label. */
function charsetName(label: string): string | null {
  if (UTF8_LABELS.has(label.toLowerCase())) return 'utf-8';
  try {
    return new TextDecoder(label).encoding;
  } catch {
    return null;
  }
}

/** The charset a `<meta>` in the first 1024 bytes names, outside comments; null when none does. */
function metaCharset(bytes: Uint8Array): string | null {
  let head = '';
  const end = Math.min(bytes.length, 1024);
  for (let i = 0; i < end; i++) head += String.fromCharCode(bytes[i]!);
  head = head.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  for (const tag of head.matchAll(/<meta\b[^>]*>?/gi)) {
    const charset = /\bcharset\s*=\s*["']?\s*([^\s"';>/]+)/i.exec(tag[0]);
    if (charset) return charset[1]!;
  }
  return null;
}

/** Whether every byte is ASCII, an escape (ISO-2022) excepted. */
function isAscii(bytes: Uint8Array): boolean {
  for (const byte of bytes) if (byte >= 0x80 || byte === 0x1b) return false;
  return true;
}

export function decodeHtml(
  bytes: Uint8Array,
  options: DecodeHtmlOptions = {},
): DecodedHtml {
  const name = options.name ?? 'The document';
  const refuse = (charset: string, why: string) =>
    new HtmlCharsetError(charset, `${name} ${why}; save it as UTF-8`);

  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return {
      text: new TextDecoder().decode(bytes.subarray(3)),
      charset: 'utf-8',
      from: 'bom',
    };
  const utf16 =
    bytes[0] === 0xfe && bytes[1] === 0xff
      ? 'utf-16be'
      : bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : null;
  if (utf16) {
    const text = options.utf8Only ? null : decodeWith(utf16, bytes.subarray(2));
    if (text === null)
      throw refuse(utf16, `is ${utf16.toUpperCase()}, which is not read here`);
    return { text, charset: utf16, from: 'bom' };
  }

  if (isAscii(bytes))
    return {
      text: new TextDecoder().decode(bytes),
      charset: 'utf-8',
      from: 'utf-8',
    };

  const label = metaCharset(bytes);
  if (label !== null) {
    let charset = charsetName(label);
    if (charset === null)
      throw refuse(label, `names the charset ${label}, which is not read here`);
    // a page cannot declare UTF-16 in its own bytes; browsers read such a page as UTF-8
    if (charset === 'utf-16le' || charset === 'utf-16be') charset = 'utf-8';
    if (charset === 'x-user-defined') charset = 'windows-1252';
    if (charset !== 'utf-8' && options.utf8Only)
      throw refuse(charset, `is written in ${charset}, which is not read here`);
    const text = decodeWith(charset, bytes);
    if (text === null)
      throw refuse(
        charset,
        `names the charset ${label}, which is not read here`,
      );
    return { text, charset, from: 'meta' };
  }

  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      charset: 'utf-8',
      from: 'utf-8',
    };
  } catch {
    // not UTF-8, and nothing says what it is
  }
  const guess = options.utf8Only ? null : decodeWith('windows-1252', bytes);
  if (guess === null)
    throw refuse('unknown', 'is not UTF-8 and names no charset');
  return { text: guess, charset: 'windows-1252', from: 'guess' };
}
