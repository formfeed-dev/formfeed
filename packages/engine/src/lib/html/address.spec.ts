import { describe, expect, it } from 'vitest';
import { checkPageAddress, pageFileName } from './address';

describe('checkPageAddress', () => {
  it('takes an https address', () => {
    const checked = checkPageAddress(' https://example.com/blog/post.html ');
    expect(checked.ok && checked.url.href).toBe(
      'https://example.com/blog/post.html',
    );
  });

  it.each([
    ['https://localhost:3000/', 'private', 'localhost'],
    ['http://127.0.0.1:8080/report', 'private', '127.0.0.1'],
    ['localhost:3000', 'private', 'localhost'],
    ['https://10.1.2.3/', 'private', '10.1.2.3'],
    ['https://intranet.internal/', 'private', 'intranet.internal'],
    ['https://[::1]/', 'private', '[::1]'],
    ['http://example.com/', 'scheme', 'only https pages are rendered'],
    ['ftp://example.com/a.html', 'scheme', 'no web page'],
    ['file:///C:/site/index.html', 'scheme', 'no web page'],
    [
      'https://user:secret@example.com/',
      'credentials',
      'user name or password',
    ],
    ['example.com/page', 'invalid', 'starts with https://'],
    ['', 'invalid', 'An empty text'],
  ])('refuses %s as %s', (input, problem, words) => {
    const checked = checkPageAddress(input);
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.problem).toBe(problem);
    expect(checked.message).toContain(words);
  });

  it('names the host a local address leads to', () => {
    const checked = checkPageAddress('http://localhost:4321/invoice');
    expect(!checked.ok && checked.message).toBe(
      'localhost is a local or private host, which the render service cannot reach',
    );
  });
});

describe('pageFileName', () => {
  it.each([
    ['https://example.com/blog/my-post.html', 'my-post.pdf'],
    ['https://example.com/docs/', 'docs.pdf'],
    ['https://www.example.com/', 'example.com.pdf'],
    ['https://example.com/report.php?id=3', 'report.pdf'],
    ['https://example.com/r%C3%A9sum%C3%A9', 'résumé.pdf'],
    ['https://example.com/a%3Ab%7Cc', 'a-b-c.pdf'],
    ['https://example.com/v1.2', 'v1.2.pdf'],
    ['https://example.com/...', 'example.com.pdf'],
  ])('names a file from %s', (address, name) => {
    expect(pageFileName(address)).toBe(name);
  });

  it('takes the extension asked for', () => {
    expect(pageFileName(new URL('https://example.com/card'), 'png')).toBe(
      'card.png',
    );
  });
});
