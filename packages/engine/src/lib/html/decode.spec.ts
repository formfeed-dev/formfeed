import { describe, expect, it } from 'vitest';
import { HtmlCharsetError, decodeHtml } from './decode';

const encoder = new TextEncoder();
const bytes = (...parts: Array<string | number>) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === 'number' ? [part] : [...encoder.encode(part)],
    ),
  );
const eAcute = String.fromCharCode(0xe9);

function refusal(run: () => unknown): HtmlCharsetError {
  try {
    run();
  } catch (e) {
    if (e instanceof HtmlCharsetError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
}

describe('decodeHtml', () => {
  it('reads UTF-8 without its byte order mark', () => {
    expect(decodeHtml(bytes(0xef, 0xbb, 0xbf, '<p>Caf', 0xc3, 0xa9))).toEqual({
      text: `<p>Caf${eAcute}`,
      charset: 'utf-8',
      from: 'bom',
    });
  });

  it('reads UTF-16 by its byte order mark', () => {
    const text = '<p>Gr' + String.fromCharCode(0xfc) + 'n';
    const utf16 = [0xff, 0xfe];
    for (const ch of text) utf16.push(ch.charCodeAt(0), 0);
    expect(decodeHtml(new Uint8Array(utf16))).toEqual({
      text,
      charset: 'utf-16le',
      from: 'bom',
    });
  });

  it('reads the charset a meta element names, in either of its forms', () => {
    expect(
      decodeHtml(bytes('<meta charset="windows-1252"><p>Caf', 0xe9)),
    ).toEqual({
      text: `<meta charset="windows-1252"><p>Caf${eAcute}`,
      charset: 'windows-1252',
      from: 'meta',
    });
    expect(
      decodeHtml(
        bytes(
          '<meta http-equiv="Content-Type" content="text/html; charset=ISO-8859-1"><p>',
          0xe9,
        ),
      ).charset,
    ).toBe('windows-1252');
  });

  it('reads UTF-8 that names no charset, and guesses windows-1252 for anything else', () => {
    expect(decodeHtml(bytes('<p>Caf', 0xc3, 0xa9))).toEqual({
      text: `<p>Caf${eAcute}`,
      charset: 'utf-8',
      from: 'utf-8',
    });
    expect(decodeHtml(bytes('<p>Caf', 0xe9))).toEqual({
      text: `<p>Caf${eAcute}`,
      charset: 'windows-1252',
      from: 'guess',
    });
  });

  it('skips a meta element inside a comment', () => {
    expect(
      decodeHtml(
        bytes('<!-- <meta charset="windows-1252"> --><p>Caf', 0xc3, 0xa9),
      ),
    ).toMatchObject({ charset: 'utf-8', from: 'utf-8' });
  });

  it('reads a page that names UTF-16 in its own bytes as UTF-8, as browsers do', () => {
    expect(
      decodeHtml(bytes('<meta charset="utf-16"><p>Caf', 0xc3, 0xa9)),
    ).toMatchObject({
      text: `<meta charset="utf-16"><p>Caf${eAcute}`,
      charset: 'utf-8',
    });
  });

  it('reads ASCII as UTF-8 whatever it names', () => {
    expect(
      decodeHtml(bytes('<meta charset="iso-8859-1"><p>Caf&eacute;'), {
        utf8Only: true,
      }),
    ).toEqual({
      text: '<meta charset="iso-8859-1"><p>Caf&eacute;',
      charset: 'utf-8',
      from: 'utf-8',
    });
  });

  it('refuses a charset it does not know', () => {
    const error = refusal(() =>
      decodeHtml(bytes('<meta charset="klingon"><p>', 0xe9), {
        name: 'page.html',
      }),
    );
    expect(error.message).toBe(
      'page.html names the charset klingon, which is not read here; save it as UTF-8',
    );
  });

  it('reads UTF-8 alone where asked to and says what to do with the rest', () => {
    expect(
      refusal(() =>
        decodeHtml(bytes('<meta charset="windows-1252"><p>', 0xe9), {
          utf8Only: true,
          name: 'page.html',
        }),
      ).message,
    ).toBe(
      'page.html is written in windows-1252, which is not read here; save it as UTF-8',
    );
    expect(
      refusal(() => decodeHtml(bytes('<p>', 0xe9), { utf8Only: true })).message,
    ).toBe('The document is not UTF-8 and names no charset; save it as UTF-8');
    expect(
      refusal(() =>
        decodeHtml(new Uint8Array([0xff, 0xfe, 0x3c, 0]), { utf8Only: true }),
      ).charset,
    ).toBe('utf-16le');
    expect(
      decodeHtml(bytes('<p>Caf', 0xc3, 0xa9), { utf8Only: true }).text,
    ).toBe(`<p>Caf${eAcute}`);
  });
});
