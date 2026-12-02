import {
  assembleDocument,
  fontFaceCss,
  mergeSettings,
  printReset,
  renderVersion,
} from './assemble';
import { defaultHelpers } from './helpers';
import {
  flowDocument,
  pagedDocument,
  pageNumberSpans,
  stillDocument,
} from './preview';
import { inferSchema, schemaPaths } from './schema';
import type { RenderContext } from './types';

describe('inferSchema', () => {
  it('infers objects, arrays with unions, formats and examples', () => {
    const schema = inferSchema({
      invoice: {
        number: '2026-1',
        date: '2026-09-07',
        total: 12.5,
        paid: false,
        customer: { email: 'a@b.co' },
      },
      lines: [
        { sku: 'A', qty: 1 },
        { sku: 'B', qty: 2, note: 'x' },
      ],
      tags: [],
      nothing: null,
    });
    expect(schema.$schema).toContain('2020-12');
    expect(schema.properties?.['invoice']?.properties?.['date']?.format).toBe(
      'date',
    );
    expect(schema.properties?.['invoice']?.properties?.['total']?.type).toBe(
      'number',
    );
    expect(schema.properties?.['invoice']?.properties?.['paid']?.type).toBe(
      'boolean',
    );
    expect(
      schema.properties?.['invoice']?.properties?.['customer']?.properties?.[
        'email'
      ]?.format,
    ).toBe('email');
    const lines = schema.properties?.['lines'];
    expect(lines?.type).toBe('array');
    expect(Object.keys(lines?.items?.properties ?? {})).toEqual([
      'sku',
      'qty',
      'note',
    ]);
    expect(lines?.items?.required).toEqual(['sku', 'qty']);
    expect(lines?.items?.properties?.['qty']?.type).toBe('integer');
    expect(schema.properties?.['tags']?.items).toBeUndefined();
    expect(schema.properties?.['nothing']?.type).toBe('null');
    const paths = schemaPaths(schema).map((p) => p.path.join('.'));
    expect(paths).toContain('lines.[].note');
    expect(paths).toContain('invoice.customer.email');
  });
});

describe('settings and assembly', () => {
  it('merges settings deeply with defaults and null removals', () => {
    const s = mergeSettings(
      { paper: { landscape: true }, header: { html: '<b>h</b>' } },
      { header: null, margin: { top: '5mm' } },
    );
    expect(s.paper).toEqual({
      format: 'A4',
      width: null,
      height: null,
      unit: 'mm',
      landscape: true,
    });
    expect(s.header).toBeNull();
    expect(s.margin?.top).toBe('5mm');
    expect(s.margin?.left).toBe('15mm');
  });

  it('emits the print reset with @page from the settings', () => {
    const css = printReset(
      mergeSettings({
        paper: { format: 'Letter', landscape: true },
        margin: { top: '1in', right: '1in', bottom: '1in', left: '1in' },
      }),
    );
    expect(css).toContain(
      '@page { size: Letter landscape; margin: 1in 1in 1in 1in; }',
    );
    expect(css).toContain('thead { display: table-header-group; }');
    expect(
      printReset(mergeSettings({ paper: { width: '80mm', height: '200mm' } })),
    ).toContain('size: 80mm 200mm');
    expect(printReset({}, 'image')).not.toContain('@page');
  });

  it('leaves the preview header and footer boxes out of the reset, as Chromium header templates are', () => {
    // a collapsed header table ignored its padding in the preview; the PDF header never gets the reset
    const css = printReset({});
    expect(css).toContain(
      ':where(table):where(:not(.ff-running-header *, .ff-running-footer *, .formfeed-chrome *)) { break-inside: auto; border-collapse: collapse; }',
    );
    expect(css).toContain(
      ':where(img, svg):where(:not(.ff-running-header *, .ff-running-footer *, .formfeed-chrome *)) { max-width: 100%; }',
    );
    expect(css).not.toMatch(/^table \{/m);
  });

  it('assembles a complete document', () => {
    const doc = assembleDocument({
      html: '<main>x</main>',
      css: 'main{color:red}',
      head: '<link rel="stylesheet" href="x.css">',
      settings: { locale: 'de-DE' },
      assetBaseUrl: 'https://cdn.formfeed.test/a/ws',
      mode: 'preview',
      title: 'Rechnung <1>',
    });
    expect(doc.startsWith('<!doctype html>')).toBe(true);
    expect(doc).toContain('<html lang="de-DE">');
    expect(doc).toContain('<base href="https://cdn.formfeed.test/a/ws/">');
    expect(doc).toContain('<title>Rechnung &lt;1&gt;</title>');
    expect(doc).toContain('<link rel="stylesheet" href="x.css">');
    expect(doc).toContain(
      '<style data-formfeed="template">main{color:red}</style>',
    );
    expect(doc).toContain(
      '<body class="formfeed-body formfeed-pdf formfeed-preview">',
    );
  });

  it('renders body, header, footer and title with the same engine', async () => {
    const ctx: RenderContext = {
      locale: 'en',
      timezone: 'UTC',
      currency: 'EUR',
      partials: () => undefined,
      helpers: defaultHelpers(),
      limits: { ms: 5000, outputBytes: 1e7, includeDepth: 8 },
    };
    const out = await renderVersion(
      {
        engine: 'liquid',
        html: '<h1>{{ invoice.number }}</h1>',
        css: 'h1{font-size:2em}',
        settings: {
          locale: 'de-DE',
          header: { html: '<div>{{ company }}</div>', height: '10mm' },
          footer: { html: '<span class="pageNumber"></span>' },
          pdf: { metadata: { title: 'Rechnung {{ invoice.number }}' } },
        },
      },
      { invoice: { number: '42' }, company: 'Fennlor' },
      ctx,
    );
    expect(out.document).toContain('<h1>42</h1>');
    expect(out.document).toContain('lang="de-DE"');
    expect(out.headerHtml).toBe('<div>Fennlor</div>');
    expect(out.footerHtml).toBe('<span class="pageNumber"></span>');
    expect(out.title).toBe('Rechnung 42');
    expect(out.settings.locale).toBe('de-DE');
  });

  it('renders author, subject and keywords with the data, as it does the title', async () => {
    const ctx: RenderContext = {
      locale: 'en',
      timezone: 'UTC',
      currency: 'EUR',
      partials: () => undefined,
      helpers: defaultHelpers(),
      limits: { ms: 5000, outputBytes: 1e7, includeDepth: 8 },
    };
    const out = await renderVersion(
      {
        engine: 'jinja2',
        html: '<p>x</p>',
        settings: {
          pdf: {
            metadata: {
              author: '{{ report.company }}',
              subject: 'Annual report {{ report.year }}',
              keywords: '{{ missing }}',
            },
          },
        },
      },
      { report: { company: 'Fennlor Studio GmbH', year: 2026 } },
      ctx,
    );
    // until 2026-10-19 they went into the PDF as written, template syntax and all; one that renders
    // empty is left out rather than written as its template text
    expect(out.metadata).toEqual({
      author: 'Fennlor Studio GmbH',
      subject: 'Annual report 2026',
    });
  });
});

describe('paged preview document', () => {
  it('fills page number placeholders that carry other attributes, as Chromium does', () => {
    const footer =
      '<p>Page <span class="pageNumber" data-ff-src="footer:1:9"></span> of <span class="small totalPages"></span> <span class="pageNumbers"></span></p>';
    expect(pageNumberSpans(footer, '2', '5')).toBe(
      '<p>Page <span class="pageNumber" data-ff-src="footer:1:9">2</span> of <span class="small totalPages">5</span> <span class="pageNumbers"></span></p>',
    );
    const paged = pagedDocument(
      {
        document: assembleDocument({ html: '<p>x</p>' }),
        footerHtml: footer,
        settings: {},
        kind: 'pdf',
      },
      { pagedScriptUrl: 'https://app.example/paged.js' },
    );
    expect(paged).toContain(
      'data-ff-src="footer:1:9"><span class="ff-page-no"></span></span>',
    );
  });

  it('guards selector queries before Paged.js loads, so an unusable stylesheet cannot blank the preview', () => {
    const doc = pagedDocument(
      {
        document: assembleDocument({ html: '<p>x</p>' }),
        settings: {},
        kind: 'pdf',
      },
      {
        pagedScriptUrl:
          'https://app.example/vendor/pagedjs/paged.polyfill.min.js',
      },
    );
    const guard = doc.indexOf('DocumentFragment.prototype.querySelectorAll');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(doc.indexOf('paged.polyfill.min.js'));
    // Paged.js's border-box rule for everything on a page is narrowed to its own boxes as it arrives
    const boxSizing = doc.indexOf(`'.pagedjs_pagebox [class*="pagedjs_"]'`);
    expect(boxSizing).toBeGreaterThan(-1);
    expect(boxSizing).toBeLessThan(doc.indexOf('paged.polyfill.min.js'));
  });

  it('repeats table heads and footer groups as Chromium prints them, from a script after Paged.js', () => {
    const draft = {
      document: assembleDocument({
        html: '<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>',
      }),
      settings: {},
      kind: 'pdf' as const,
    };
    const doc = pagedDocument(draft, {
      pagedScriptUrl:
        'https://app.example/vendor/pagedjs/paged.polyfill.min.js',
    });
    // the runtime extends `Paged.Handler`, which exists once Paged.js's script has run
    const tables = doc.indexOf('<script data-formfeed="paged-print">');
    expect(tables).toBeGreaterThan(doc.indexOf('paged.polyfill.min.js'));
    // and Paged.js moves footer groups before it takes the document, through its config
    expect(doc.indexOf('window.formfeedMoveTableFeet()')).toBeGreaterThan(-1);
    expect(doc.indexOf('window.PagedConfig')).toBeLessThan(
      doc.indexOf('paged.polyfill.min.js'),
    );
    // the flow preview is one long page: nothing to repeat
    expect(flowDocument(draft)).not.toContain('paged-print');
  });

  it('puts its styles and scripts before the template head, which may end the head early with text', () => {
    const document = assembleDocument({ html: '<p>x</p>', head: 'stray text' });
    const draft = {
      document,
      headerHtml: '<div>h</div>',
      settings: {},
      kind: 'pdf' as const,
    };
    const paged = pagedDocument(draft, {
      pagedScriptUrl: 'https://app.example/paged.js',
    });
    expect(paged.indexOf('data-formfeed="paged"')).toBeGreaterThan(
      paged.indexOf('name="viewport"'),
    );
    expect(paged.indexOf('data-formfeed="paged"')).toBeLessThan(
      paged.indexOf('stray text'),
    );
    expect(paged.indexOf('https://app.example/paged.js')).toBeLessThan(
      paged.indexOf('stray text'),
    );
    const flow = flowDocument(draft);
    expect(flow.indexOf('data-formfeed="preview"')).toBeLessThan(
      flow.indexOf('stray text'),
    );
  });

  it('names the document for the edit session, before the session script reads the name', () => {
    const draft = {
      document: assembleDocument({ html: '<p>x</p>' }),
      settings: {},
      kind: 'pdf' as const,
    };
    const meta = '<meta name="formfeed:document" content="17">';
    const flow = flowDocument(draft, { editing: true, document: '17' });
    expect(flow).toContain(meta);
    expect(flow.indexOf(meta)).toBeLessThan(
      flow.indexOf('formfeed:edit-request'),
    );
    const paged = pagedDocument(draft, {
      pagedScriptUrl: 'https://app.example/paged.js',
      editing: true,
      document: '17',
    });
    expect(paged.indexOf(meta)).toBeLessThan(
      paged.indexOf('formfeed:edit-request'),
    );
    // the session learns that the pages are laid out from the document's own config
    expect(paged).toContain(
      'if (window.formfeedEditReady) window.formfeedEditReady();',
    );
    // a name is letters and digits; anything else never reaches the markup
    expect(flowDocument(draft, { document: '"><script>x' })).toContain(
      'content="scriptx"',
    );
    // no name, no meta: API renders and saved versions are never named
    expect(flowDocument(draft)).not.toContain('formfeed:document');
    expect(
      pagedDocument(draft, { pagedScriptUrl: 'https://app.example/paged.js' }),
    ).not.toContain('name="formfeed:document"');
  });

  it('lays out bare pages for the playground, with a nonce on its own scripts and on no other', () => {
    const draft = {
      document: assembleDocument({ html: '<p>x</p><script>typed()</script>' }),
      footerHtml: '<span class="pageNumber"></span>',
      settings: {},
      kind: 'pdf' as const,
    };
    const paged = pagedDocument(draft, {
      pagedScriptUrl: 'formfeed:pagedjs',
      bare: true,
      nonce: 'n0nce_-',
    });
    const tags = paged.match(/<script\b[^>]*>/g) ?? [];
    // the two guards, the config, Paged.js and the table runtime, and none of the editor's scripts
    expect(tags.filter((tag) => tag.includes('nonce="n0nce_-"'))).toHaveLength(
      5,
    );
    expect(tags.filter((tag) => !tag.includes('nonce='))).toEqual(['<script>']);
    expect(paged).toContain(
      '<script nonce="n0nce_-" src="formfeed:pagedjs"></script>',
    );
    // a nonce is letters and digits, and never the end of an attribute
    expect(() =>
      pagedDocument(draft, {
        pagedScriptUrl: 'formfeed:pagedjs',
        bare: true,
        nonce: '" onload="x',
      }),
    ).toThrow();
  });

  it('puts the flow preview header and footer into the page margins, from the page edges', () => {
    const document = assembleDocument({ html: '<p>x</p>' });
    const flow = flowDocument({
      document,
      headerHtml: '<div>h</div>',
      footerHtml: '<div>f</div>',
      settings: {
        margin: { top: '130px', bottom: '95px' },
        header: { padding: '0' },
      },
      kind: 'pdf',
    });
    expect(flow).toContain('body.formfeed-preview { position: relative;');
    // each box says which it is, so the template check tells a page header from the body (plan 21 §6)
    expect(flow).toContain(
      '<div class="formfeed-chrome" data-ff-chrome="header" style="position:absolute;top:0;left:0;width:100%;box-sizing:border-box;padding:0;"><div>h</div></div>',
    );
    expect(flow).toContain(
      'style="position:absolute;bottom:0;left:0;width:100%;box-sizing:border-box;padding:0 10mm;"><div>f</div>',
    );
  });

  it('makes a still of the flow preview: the same sheet and its header and footer, no pane, no script', () => {
    const draft = {
      document: assembleDocument({ html: '<p>x</p>', mode: 'preview' }),
      headerHtml: '<div>h</div>',
      footerHtml:
        '<span class="pageNumber"></span>/<span class="totalPages"></span>',
      settings: {
        paper: { format: 'A5' },
        margin: { top: '20mm', right: '18mm', bottom: '22mm', left: '18mm' },
      },
      kind: 'pdf' as const,
    };
    const still = stillDocument(draft);
    const flow = flowDocument(draft);
    const sheet =
      'body.formfeed-preview { position: relative; box-sizing: border-box; width: 148mm; min-height: 210mm; background: #fff; padding: 20mm 18mm 22mm 18mm; margin: ';
    expect(still).toContain(`${sheet}0; }`);
    expect(flow).toContain(`${sheet}24px auto;`);
    expect(still).not.toContain('<script');
    expect(still).not.toContain('#e5e7eb');
    const body = (doc: string) =>
      doc.slice(doc.indexOf('<body class="formfeed-body'));
    expect(body(still)).toBe(body(flow));
    expect(body(still)).toContain('>1</span>/<span class="totalPages">1<');

    const image = stillDocument({
      document: assembleDocument({
        html: '<p>x</p>',
        kind: 'image',
        mode: 'preview',
      }),
      settings: {},
      kind: 'image',
    });
    expect(image).toContain(
      'body.formfeed-preview { margin: 0; background: #fff; }',
    );
  });

  // The template check's runtime parses header and footer templates, so its source holds `<body>`
  // and `</body>`. It stands in the head, and "after the first <body" was inside that script: with
  // the check on, both previews lost their header and footer, and the check never saw a footer.
  it('puts header and footer into the document’s own body, also when a script of the head holds a body tag', () => {
    const draft = {
      // a head of the template's own that names the tag as well, and text that `replace` would read
      // as a pattern
      document: assembleDocument({
        html: '<p>x</p>',
        head: '<script>var s = "<body>y</body>";</script>',
      }),
      headerHtml: '<div>h $1 $&</div>',
      footerHtml: '<div>f `x` ${y}</div>',
      settings: {},
      kind: 'pdf' as const,
    };
    const ownBody = (doc: string) =>
      doc.slice(doc.indexOf('<body class="formfeed-body'));

    const paged = pagedDocument(draft, {
      pagedScriptUrl: 'https://app.example/paged.js',
      audit: true,
    });
    expect(ownBody(paged)).toMatch(
      /^<body[^>]*><div class="ff-running-header"><div>h \$1 \$&<\/div><\/div><div class="ff-running-footer"><div>f `x` \$\{y\}<\/div><\/div>/,
    );
    // once each, and nothing of them before the body: no script was written into
    expect(paged.split('<div class="ff-running-footer">').length - 1).toBe(1);
    expect(
      paged.slice(0, paged.indexOf('<body class="formfeed-body')),
    ).not.toContain('<div>f `x`');
    expect(paged).toContain('var s = "<body>y</body>";');

    const flow = flowDocument(draft, { audit: true });
    expect(ownBody(flow)).toMatch(
      /^<body[^>]*><div class="formfeed-chrome" data-ff-chrome="header"[^>]*><div>h \$1 \$&<\/div><\/div>/,
    );
    // the footer closes the page: it is the last thing of the body
    expect(flow).toMatch(
      /<div class="formfeed-chrome" data-ff-chrome="footer"[^>]*><div>f `x` \$\{y\}<\/div><\/div><\/body>\s*<\/html>\s*$/,
    );
    expect(
      flow.slice(0, flow.indexOf('<body class="formfeed-body')),
    ).not.toContain('formfeed-chrome" data-ff-chrome');
    expect(flow).toContain('var s = "<body>y</body>";');
    // the check's script is in both, with the tag it holds in its source
    for (const doc of [paged, flow]) {
      expect(doc).toContain('window.formfeedRunAudit');
      expect(doc.slice(0, doc.indexOf('<body class="formfeed-body'))).toContain(
        '<!doctype html><body>',
      );
    }
  });
});

describe('assembly extras (fonts, charts, tailwind)', () => {
  const fonts = [
    {
      family: 'Inter',
      weight: 400,
      format: 'woff2' as const,
      url: 'https://s.example/inter.woff2',
    },
    {
      family: 'Fraunces',
      weight: 700,
      style: 'italic' as const,
      format: 'ttf' as const,
      url: 'https://s.example/f.ttf',
    },
  ];

  it('injects @font-face only for families the template references', () => {
    const css = fontFaceCss(fonts, 'body { font-family: "inter", sans-serif }');
    expect(css).toContain('font-family: "Inter"');
    expect(css).toContain('format("woff2")');
    expect(css).not.toContain('Fraunces');
    expect(fontFaceCss(fonts, 'nothing')).toBe('');
    expect(fontFaceCss(undefined, 'Inter')).toBe('');
    const doc = assembleDocument({
      html: '<p>x</p>',
      css: 'p { font-family: Fraunces }',
      fonts,
    });
    expect(doc).toContain('data-formfeed="fonts"');
    expect(doc).toContain('font-style: italic');
    expect(doc).toContain('format("truetype")');
  });

  it('adds Chart.js and the init script only when a chart is placed', () => {
    const vendor = { chartJs: { src: 'https://app.example/vendor/chart.js' } };
    const plain = assembleDocument({ html: '<p>x</p>', vendor });
    expect(plain).not.toContain('vendor/chart.js');
    const withChart = assembleDocument({
      html: '<canvas data-ff-chart="{}"></canvas>',
      vendor,
    });
    expect(withChart).toContain(
      '<script data-formfeed="chartjs" src="https://app.example/vendor/chart.js"></script>',
    );
    expect(withChart).toContain('canvas[data-ff-chart]');
    const inline = assembleDocument({
      html: '<canvas data-ff-chart="{}"></canvas>',
      vendor: { chartJs: { inline: 'window.Chart=1' } },
    });
    expect(inline).toContain(
      '<script data-formfeed="chartjs">window.Chart=1</script>',
    );
  });

  it('marks every script it writes, so the render-worker can tell them from the template', () => {
    const html = assembleDocument({
      html: '<canvas data-ff-chart="{}"></canvas><p data-ff-fit>x</p><script>own()</script>',
      vendor: { chartJs: { inline: 'window.Chart=1' } },
    });
    const scripts = html.match(/<script[^>]*>/g) ?? [];
    expect(scripts).toEqual([
      '<script data-formfeed="chartjs">',
      '<script>',
      '<script data-formfeed="charts">',
      '<script data-formfeed="fit">',
    ]);
  });

  it('uses compiled Tailwind CSS in the worker and the browser build in the preview', () => {
    const settings = { tailwind: true };
    const worker = assembleDocument({
      html: '<p class="p-4">x</p>',
      settings,
      extraCss: '.p-4{padding:1rem}',
    });
    expect(worker).toContain(
      '<style data-formfeed="tailwind">.p-4{padding:1rem}</style>',
    );
    expect(worker).not.toContain('<script src');
    const preview = assembleDocument({
      html: '<p class="p-4">x</p>',
      settings,
      vendor: { tailwind: { src: '/vendor/tailwind.js' } },
    });
    expect(preview).toContain(
      '<script data-formfeed="tailwind" src="/vendor/tailwind.js"></script>',
    );
    const off = assembleDocument({
      html: '<p>x</p>',
      vendor: { tailwind: { src: '/vendor/tailwind.js' } },
    });
    expect(off).not.toContain('/vendor/tailwind.js');
  });

  it('returns the inline CSS header and footer templates need', async () => {
    const ctx: RenderContext = {
      locale: 'de-DE',
      timezone: 'Europe/Berlin',
      currency: 'EUR',
      partials: () => undefined,
      helpers: defaultHelpers(),
      limits: { ms: 5000, outputBytes: 1e7, includeDepth: 8 },
    };
    const rendered = await renderVersion(
      {
        engine: 'jinja2',
        html: '<p>{{ a }}</p>',
        settings: {
          header: { html: '<span style="font-family: Inter">{{ a }}</span>' },
        },
      },
      { a: 'x' },
      ctx,
      'print',
      { fonts, extraCss: '.x{}' },
    );
    expect(rendered.inlineCss).toContain('font-family: "Inter"');
    expect(rendered.inlineCss).toContain('.x{}');
    expect(rendered.document).toContain('.x{}');
  });
});
