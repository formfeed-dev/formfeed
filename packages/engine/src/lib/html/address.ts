import { checkPublicUrl, isBlockedHost } from '@formfeed/api-types';

/**
 * A web page's address as `formfeed pdf convert <address>` and the MCP server's `url_to_pdf` take it
 * (plan 40, decisions 3, 6 and 9): checked before anything is sent, by the rules the gateway and the
 * render-worker hold every address to (`checkPublicUrl` of `@formfeed/api-types`), with https only,
 * because the worker refuses to load a page over http. The messages say what is wrong; each caller
 * adds what to do instead, which differs between the CLI and the two MCP servers.
 */

export type PageAddressProblem =
  /** Not an address at all. */
  | 'invalid'
  /** Another scheme than https: http, or no web page at all (`file:`, `ftp:`). */
  | 'scheme'
  /** A user name or password in the address. */
  | 'credentials'
  /** A host the render service cannot reach: this machine, a private network, an internal name. */
  | 'private';

export type PageAddressCheck =
  | { ok: true; url: URL }
  | { ok: false; problem: PageAddressProblem; message: string };

export function checkPageAddress(input: string): PageAddressCheck {
  const text = input.trim();
  const invalid: PageAddressCheck = {
    ok: false,
    problem: 'invalid',
    message: `${text || 'An empty text'} is not a web address; give one that starts with https://`,
  };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return invalid;
  }
  if (!text.includes('://')) {
    // `localhost:3000` reads as the scheme `localhost:`: say what the host is, if it is one
    try {
      const host = new URL(`https://${text}`).hostname;
      if (isBlockedHost(host))
        return {
          ok: false,
          problem: 'private',
          message: `${host} is a local or private host, which the render service cannot reach`,
        };
    } catch {
      // not a host either
    }
    if (url.protocol !== 'file:') return invalid;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    return {
      ok: false,
      problem: 'scheme',
      message: `${text} is no web page; only https addresses are rendered`,
    };
  if (isBlockedHost(url.hostname))
    return {
      ok: false,
      problem: 'private',
      message: `${url.hostname} is a local or private host, which the render service cannot reach`,
    };
  if (url.protocol === 'http:')
    return {
      ok: false,
      problem: 'scheme',
      message: `${text} is an http address; only https pages are rendered, so give its https address`,
    };
  if (url.username || url.password)
    return {
      ok: false,
      problem: 'credentials',
      message:
        'The address carries a user name or password, which is never sent; a page behind a sign-in cannot be rendered by its address',
    };
  const checked = checkPublicUrl(text, { schemes: ['https:'] });
  if (!checked.ok)
    return {
      ok: false,
      problem: 'invalid',
      message: `${text} cannot be rendered: ${checked.reason}`,
    };
  return { ok: true, url: checked.url };
}

/** Extensions of pages and of the files a page address may end in, which a file name drops. */
const PAGE_EXTENSION = /\.(?:html?|xhtml|shtml|php\d?|aspx?|jspx?|cfm|pdf)$/i;

/** A text as a file name: no characters a file system refuses, at most 100 characters. */
function asFileName(text: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are what a file name may not hold
  const refused = /[\x00-\x1f<>:"/\\|?*]+/g;
  return text
    .replace(refused, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.-]+|[\s.-]+$/g, '')
    .slice(0, 100)
    .replace(/[\s.-]+$/, '');
}

/**
 * The name of a file made from a web page: the address's last path segment without a page extension
 * (`https://example.com/blog/my-post.html` gives `my-post.pdf`), else its host without `www.`
 * (`https://www.example.com/` gives `example.com.pdf`).
 */
export function pageFileName(address: string | URL, extension = 'pdf'): string {
  const url = typeof address === 'string' ? new URL(address) : address;
  const segment = url.pathname.split('/').filter(Boolean).at(-1) ?? '';
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // a lone `%` stays as written
  }
  const name =
    asFileName(decoded.replace(PAGE_EXTENSION, '')) ||
    asFileName(url.hostname.replace(/^www\./i, '')) ||
    'page';
  return `${name}.${extension}`;
}
