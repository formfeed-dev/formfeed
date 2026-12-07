import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run, type ProgramContext } from './commands';

// Plan 40: `formfeed pdf convert` prints a web page by its address and an HTML file with the files
// beside it, and `formfeed render <file>` fills a template file before it goes out as `html`.

const PDF = new Uint8Array([37, 80, 68, 70, 45, 49]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function fakeApi(render: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = new URL(String(input));
    calls.push({
      method: init?.method ?? 'GET',
      path: url.pathname,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    });
    if (url.hostname === 'cdn.test') return new Response(PDF, { status: 200 });
    if (url.pathname === '/v1/renders' && init?.method === 'POST')
      return json({
        id: 'rnd_page',
        status: 'succeeded',
        output: 'pdf',
        page_count: 1,
        units: 1,
        download_url: 'https://cdn.test/o/page.pdf',
        accessibility: null,
        pdfa: null,
        ...render,
      });
    return json({ code: 'not_found', title: 'Not found', status: 404 }, 404);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe('formfeed pdf convert and render: web pages and HTML files', () => {
  let dir: string;
  let out: string[];
  let err: string[];
  let api: ReturnType<typeof fakeApi>;
  let ctx: ProgramContext;
  const renders = () =>
    api.calls.filter((c) => c.method === 'POST' && c.path === '/v1/renders');
  const body = () => renders()[0]!.body as Record<string, unknown>;
  const write = (path: string, content: string | Uint8Array) => {
    const file = join(dir, ...path.split('/'));
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
  };
  const refused = async (args: string[], message: string) => {
    err = [];
    expect(await run(args, ctx), args.join(' ')).toBe(2);
    expect(err.join('\n')).toContain(message);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'formfeed-html-'));
    out = [];
    err = [];
    api = fakeApi();
    ctx = {
      cwd: dir,
      env: {
        FORMFEED_CONFIG_DIR: join(dir, 'user'),
        FORMFEED_API_KEY: 'ff_test_k',
      },
      fetch: api.fetchImpl,
      out: (t) => out.push(t),
      err: (t) => err.push(t),
    };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('prints a web page by its address, the options over the settings file', async () => {
    write(
      'page.json',
      JSON.stringify({
        margin: { top: '12mm' },
        paper: { format: 'A3' },
        waitFor: { timeoutMs: 10000 },
      }),
    );
    const code = await run(
      [
        'pdf',
        'convert',
        'https://example.com/pricing',
        '--paper',
        'letter',
        '--landscape',
        '--page-ranges',
        '1-2',
        '--wait-for',
        '#plans',
        '--settings',
        'page.json',
      ],
      ctx,
    );
    expect(code, err.join('\n')).toBe(0);
    expect(renders()).toHaveLength(1);
    expect(body()).toEqual({
      url: 'https://example.com/pricing',
      settings: {
        margin: { top: '12mm' },
        paper: { format: 'Letter', landscape: true },
        waitFor: { timeoutMs: 10000, selector: '#plans' },
        pageRanges: '1-2',
      },
      output: 'pdf',
      filename: 'pricing.pdf',
      meta: { source: 'formfeed pdf convert' },
    });
    expect(new Uint8Array(readFileSync(join(dir, 'pricing.pdf')))).toEqual(PDF);
    expect(out.join('\n')).toContain(
      'rnd_page: 1 page(s), 1 unit(s) -> pricing.pdf',
    );
  });

  it('names a file after the host when the address has no path', async () => {
    expect(
      await run(
        ['pdf', 'convert', 'https://www.example.com/', '--no-download'],
        ctx,
      ),
    ).toBe(0);
    expect(body()).toEqual({
      url: 'https://www.example.com/',
      output: 'pdf',
      filename: 'example.com.pdf',
      meta: { source: 'formfeed pdf convert' },
    });
    expect(existsSync(join(dir, 'example.com.pdf'))).toBe(false);
    expect(out.join('\n')).toContain('https://cdn.test/o/page.pdf');
  });

  it('refuses an address the API would refuse, and the options that do not apply, before sending', async () => {
    write('report.docx', new Uint8Array([1, 2, 3]));
    write('notes.md', '# A');
    const convert = (...args: string[]) => ['pdf', 'convert', ...args];
    await refused(convert('http://example.com/'), 'is an http address');
    await refused(
      convert('https://localhost:3000/invoice'),
      'localhost is a local or private host',
    );
    await refused(
      convert('https://192.168.1.20/'),
      'save the page as HTML in the browser and convert the file',
    );
    await refused(
      convert('localhost:3000/invoice'),
      'localhost is a local or private host',
    );
    await refused(
      convert('https://user:secret@example.com/'),
      'carries a user name or password',
    );
    await refused(
      convert('file:///C:/site/page.html'),
      "give the file's path instead",
    );
    await refused(
      convert('nothing-here'),
      'is not a render id (rnd_…) or an https address',
    );
    await refused(
      convert('https://example.com/', '--root', '.'),
      '--root applies to an HTML file',
    );
    await refused(
      convert('https://example.com/', '--theme', 'none'),
      '--theme applies to a Markdown file',
    );
    await refused(
      convert('https://example.com/', '--single-page-sheets'),
      'applies to spreadsheets',
    );
    await refused(
      convert('https://example.com/', '--paper', 'B5'),
      '--paper is one of A0',
    );
    await refused(
      convert('https://example.com/', '--wait-for', ' '),
      '--wait-for takes a CSS selector',
    );
    await refused(
      convert('report.docx', '--paper', 'A4'),
      '--paper applies to a Markdown or HTML file or a web address',
    );
    await refused(
      convert('report.docx', '--settings', 'page.json'),
      '--settings applies to a Markdown or HTML file or a web address',
    );
    await refused(
      convert('report.docx', '--wait-for', '#x'),
      '--wait-for applies to an HTML file or a web address',
    );
    await refused(
      convert('notes.md', '--wait-for', '#x'),
      '--wait-for applies to an HTML file or a web address',
    );
    expect(renders()).toHaveLength(0);
    expect(api.calls.some((c) => c.path === '/v1/pdf/convert')).toBe(false);
  });

  it('prints an HTML fragment with the files beside it, and leaves a name with no file to the library', async () => {
    write('docs/look.css', 'h1 { background: url(img/bg.png) }');
    write('docs/img/logo.png', PNG);
    write('docs/img/bg.png', PNG);
    write(
      'docs/invoice.html',
      '<link rel="stylesheet" href="look.css"><h1>Invoice</h1><img src="img/logo.png"><img src="seal.png">',
    );
    const code = await run(
      ['pdf', 'convert', 'docs/invoice.html', '--landscape'],
      ctx,
    );
    expect(code, err.join('\n')).toBe(0);
    expect(body()).toEqual({
      html: '<style>h1 { background: url("data:image/png;base64,iVBORw==") }</style><h1>Invoice</h1><img src="data:image/png;base64,iVBORw=="><img src="seal.png">',
      settings: { paper: { landscape: true } },
      output: 'pdf',
      filename: 'invoice.pdf',
      meta: { source: 'formfeed pdf convert' },
    });
    // the LibreOffice converter is not asked, whatever the plan
    expect(api.calls.some((c) => c.path === '/v1/pdf/convert')).toBe(false);
    expect(new Uint8Array(readFileSync(join(dir, 'invoice.pdf')))).toEqual(PDF);
    const printed = out.join('\n');
    expect(printed).toContain('look.css sent along');
    expect(printed).toContain('img/logo.png sent along');
    expect(printed).toContain('img/bg.png sent along');
    expect(printed).toContain('seal.png named in the file library');
  });

  it('reads the files of a complete document from --root, and warns of what loads nothing', async () => {
    write('site/css/site.css', '@import "fonts.css"; body { margin: 0 }');
    write('site/css/fonts.css', '@font-face { src: url(inter.woff2) }');
    write('site/css/inter.woff2', new Uint8Array([1, 2, 3]));
    write('site/images/cover.png', PNG);
    write(
      'site/blog/post.htm',
      '<!doctype html><html><head><link rel="stylesheet" href="/css/site.css"></head><body><img src="../images/cover.png"><img src="missing.png"><iframe src="frame.html"></iframe></body></html>',
    );
    const code = await run(
      [
        'pdf',
        'convert',
        'site/blog/post.htm',
        '--root',
        'site',
        '--no-download',
        '--json',
      ],
      ctx,
    );
    expect(code, err.join('\n')).toBe(0);
    const html = body()['html'] as string;
    expect(html).toContain(
      '<style>@font-face { src: url("data:font/woff2;base64,AQID") }',
    );
    expect(html).toContain('<img src="data:image/png;base64,iVBORw==">');
    expect(html).toContain('<img src="missing.png">');
    expect(body()['filename']).toBe('post.pdf');
    const printed = JSON.parse(out.join('\n')) as Record<string, unknown>;
    expect(printed['files']).toEqual({
      inlined: [
        'css/site.css',
        'css/fonts.css',
        'css/inter.woff2',
        'images/cover.png',
      ],
      library: [],
      missing: ['missing.png'],
      skipped: [{ path: 'frame.html', reason: 'document' }],
    });
    expect(printed['warnings']).toEqual([
      'missing.png has no file beside the document, and a complete document does not reach the file library, so it loads nothing',
      'frame.html is a document of its own (a frame, object, embed or SVG use) and was not sent, so it stays empty',
    ]);
  });

  it('reads a file that is not UTF-8 as windows-1252, and says so', async () => {
    write(
      'page.html',
      new Uint8Array([
        ...new TextEncoder().encode('<p>caf'),
        0xe9,
        ...new TextEncoder().encode('</p>'),
      ]),
    );
    expect(await run(['pdf', 'convert', 'page.html'], ctx)).toBe(0);
    expect(body()['html']).toBe('<p>café</p>');
    expect(out.join('\n')).toContain(
      'warn   page.html names no charset and is not UTF-8, so it was read as windows-1252',
    );
  });

  it('refuses an HTML file whose files cannot go along, before sending', async () => {
    write('secret.png', PNG);
    write('docs/up.html', '<img src="../secret.png">');
    write(
      'docs/odd.html',
      '<meta charset="x-nothing"><p>caf' + String.fromCharCode(233) + '</p>',
    );
    write('other/page.html', '<p>A</p>');
    write('page.html', '<p>A</p>');
    await refused(
      ['pdf', 'convert', 'docs/up.html'],
      "lies outside the document's folder",
    );
    await refused(
      ['pdf', 'convert', 'docs/odd.html'],
      'names the charset x-nothing, which is not read here; save it as UTF-8',
    );
    await refused(
      ['pdf', 'convert', 'page.html', '--root', 'other'],
      'does not lie inside --root',
    );
    await refused(
      ['pdf', 'convert', 'page.html', '--root', 'nowhere'],
      '--root names no folder',
    );
    expect(renders()).toHaveLength(0);
  });

  it('fills a template file with its data, then sends the files beside it along', async () => {
    write('logo.png', PNG);
    // minified CSS opens a Jinja2 comment with `{#`: it is taken in after the template is filled
    write('print.css', '@media print{#nav{display:none}}');
    write(
      'invoice.html',
      '<link rel="stylesheet" href="print.css"><h1>{{ customer.name }}</h1><img src="logo.png">',
    );
    write(
      'invoice.json',
      JSON.stringify({ customer: { name: 'Olvarest GmbH' }, number: 'RE-1' }),
    );
    write(
      'settings.json',
      JSON.stringify({
        footer: { html: '<span>{{ customer.name }}</span>', height: '10mm' },
        pdf: {
          metadata: {
            title: 'Invoice {{ number }}',
            author: 'Fennlor Studio GmbH',
          },
        },
      }),
    );
    const code = await run(
      [
        'render',
        'invoice.html',
        '--data',
        'invoice.json',
        '--settings',
        'settings.json',
      ],
      ctx,
    );
    expect(code, err.join('\n')).toBe(0);
    expect(body()).toEqual({
      html: '<style>@media print{#nav{display:none}}</style><h1>Olvarest GmbH</h1><img src="data:image/png;base64,iVBORw==">',
      settings: {
        footer: { html: '<span>Olvarest GmbH</span>', height: '10mm' },
        pdf: {
          metadata: { title: 'Invoice RE-1', author: 'Fennlor Studio GmbH' },
        },
      },
      output: 'pdf',
      filename: 'invoice.pdf',
      meta: { source: 'formfeed render' },
    });
    expect(new Uint8Array(readFileSync(join(dir, 'invoice.pdf')))).toEqual(PDF);
    expect(out.join('\n')).toContain('logo.png sent along');
  });

  it('takes another engine and an image output', async () => {
    api = fakeApi({ output: 'png' });
    ctx = { ...ctx, fetch: api.fetchImpl };
    write('card.html', '<p>{{ name | upcase }}</p>');
    write('card.json', JSON.stringify({ name: 'jane' }));
    expect(
      await run(
        [
          'render',
          'card.html',
          '--engine',
          'liquid',
          '--data',
          'card.json',
          '--output',
          'png',
        ],
        ctx,
      ),
    ).toBe(0);
    expect(body()).toEqual({
      html: '<p>JANE</p>',
      output: 'png',
      filename: 'card.png',
      meta: { source: 'formfeed render' },
    });
    expect(existsSync(join(dir, 'card.png'))).toBe(true);
  });

  it("sends an e-invoice's block with a PDF its settings declare one for", async () => {
    const invoice = { number: 'RE-1', seller: { name: 'Fennlor Studio GmbH' } };
    write('invoice.html', '<h1>{{ _invoice.number }}</h1>');
    write(
      'invoice.json',
      JSON.stringify({ _invoice: invoice, note: 'kept here' }),
    );
    write(
      'einvoice.json',
      JSON.stringify({ einvoice: { profile: 'en16931' } }),
    );
    expect(
      await run(
        [
          'render',
          'invoice.html',
          '--data',
          'invoice.json',
          '--settings',
          'einvoice.json',
        ],
        ctx,
      ),
    ).toBe(0);
    expect(body()['data']).toEqual({ _invoice: invoice });
    expect(body()['settings']).toEqual({ einvoice: { profile: 'en16931' } });
  });

  it('reports a template that cannot be filled as a finding naming its part', async () => {
    write('broken.html', '<h1>{{ customer.name </h1>');
    write('fine.html', '<h1>{{ customer.name }}</h1>');
    write(
      'footer.json',
      JSON.stringify({ footer: { html: '<span>{% if %}</span>' } }),
    );
    err = [];
    expect(await run(['render', 'broken.html'], ctx)).toBe(1);
    expect(err.join('\n')).toContain('error  broken.html:1:');
    expect(err.join('\n')).toContain('[syntax-error]');
    err = [];
    expect(
      await run(['render', 'fine.html', '--settings', 'footer.json'], ctx),
    ).toBe(1);
    expect(err.join('\n')).toContain('footer.json › footer.html:1:');
    expect(renders()).toHaveLength(0);
  });

  it('refuses what a template file cannot take, and the file options beside a slug', async () => {
    write('invoice.html', '<h1>A</h1>');
    write('notes.md', '# A');
    write('list.json', '[1, 2]');
    await refused(
      ['render', 'notes.md'],
      'to turn notes.md into a PDF as it is: formfeed pdf convert notes.md',
    );
    await refused(
      ['render', 'invoice.html', '--remote'],
      '--remote renders a pushed template',
    );
    await refused(
      ['render', 'invoice.html', '--output', 'docx'],
      'A template file renders to pdf, png, jpg or webp, not docx',
    );
    await refused(['render', 'missing.html'], 'No file');
    await refused(
      ['render', 'invoice.html', '--data', 'list.json'],
      'must hold a JSON object of data',
    );
    await refused(
      ['render', 'invoice', '--engine', 'liquid'],
      '--engine applies to a template file (.html)',
    );
    await refused(
      ['render', 'invoice', '--root', '.'],
      '--root applies to a template file (.html)',
    );
    expect(renders()).toHaveLength(0);
  });
});
