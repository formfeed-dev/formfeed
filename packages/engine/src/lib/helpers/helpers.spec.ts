import { toSVG } from 'bwip-js';
import type { HelperContext } from '../types';
import { epcPayload, svgDataUri } from '../codes';
import { CHART_PALETTE, chartDataFromPlain, chartPayload } from './document';
import { createHelperRegistry, helperDocs } from './index';

const ctx: HelperContext = {
  locale: 'de-DE',
  timezone: 'Europe/Berlin',
  currency: 'EUR',
  i18n: { de: { greeting: 'Hallo {name}' }, en: { greeting: 'Hello {name}' } },
  assetBaseUrl: 'https://cdn.formfeed.test/a/ws1',
};
const registry = createHelperRegistry();
const helper = (name: string) => {
  const def = registry.get(name);
  if (!def) throw new Error(`helper ${name} missing`);
  return def;
};
const call = (name: string, ...args: unknown[]) =>
  helper(name).fn(ctx, ...args);

describe('format helpers', () => {
  it('formats money with context defaults and explicit overrides', () => {
    expect(call('money', 1234.5)).toBe('1.234,50\u00a0€');
    expect(call('money', 1234.5, 'USD', 'en-US')).toBe('$1,234.50');
    expect(call('money', '12,5')).toBe('12,50\u00a0€');
  });

  it('stops on a calculation that is not a number instead of printing NaN', () => {
    // `net * invoice.vat_rate / 100` with a rate of "19 %" is NaN; no document may say so
    for (const name of ['money', 'number', 'numToWords']) {
      expect(() => call(name, Number.NaN)).toThrow(
        `${name}: got NaN, the result of a calculation with a value that is missing or not a number`,
      );
      expect(() => call(name, Number.POSITIVE_INFINITY)).toThrow(
        `${name}: got Infinity`,
      );
    }
    // text and missing values are not calculations: they pass through as before
    expect(call('money', 'on request')).toBe('on request');
    expect(call('money', undefined)).toBe('');
    expect(call('number', null)).toBe('');
  });

  it('formats numbers and dates in the render timezone', () => {
    expect(call('number', 1234.567, 2)).toBe('1.234,57');
    expect(call('date', '2026-09-07', 'dd.MM.yyyy')).toBe('07.09.2026');
    expect(call('date', '2026-09-07T23:30:00Z', 'dd.MM.yyyy HH:mm')).toBe(
      '08.09.2026 01:30',
    );
    expect(call('date', '2026-09-07T23:30:00Z', 'HH:mm', 'UTC')).toBe('23:30');
    expect(call('date', 1788781842, 'yyyy')).toBe('2026');
  });

  it('reads a date without a time as that day in the render timezone, however it is written', () => {
    // It used to be midnight where the code runs, which is the day before further west and the day
    // after further east. The zones lie so far apart that this fails on a machine in any of them.
    const zones = [
      'Pacific/Pago_Pago',
      'America/New_York',
      'UTC',
      'Europe/Berlin',
      'Pacific/Kiritimati',
    ];
    for (const written of [
      '2026-09-07',
      '20260907',
      '2026-250',
      '2026-9-7',
      '2026/09/07',
      '09/07/2026',
      '7 September 2026',
      '7 Sep 2026',
      'September 7, 2026',
      'Mon Sep 07 2026',
      ' 2026-09-07 ',
    ])
      for (const zone of zones)
        expect(
          call('date', written, 'yyyy-MM-dd HH:mm', zone),
          `${written} in ${zone}`,
        ).toBe('2026-09-07 00:00');
    for (const zone of zones) {
      expect(call('date', '2026-09', 'yyyy-MM', zone)).toBe('2026-09');
      expect(call('date', '2026', 'yyyy', zone)).toBe('2026');
      expect(call('date', 'September 2026', 'yyyy-MM', zone)).toBe('2026-09');
    }
  });

  it('keeps the moment a date names with a time and a zone', () => {
    for (const written of [
      '2026-09-07T23:30:00Z',
      '2026-09-08T01:30:00+02:00',
      '2026-09-07 23:30Z',
      'Mon, 07 Sep 2026 23:30:00 GMT',
      '7 September 2026 23:30 UTC',
      '7 September 2026 19:30 EDT',
      '8 September 2026 01:30 +0200',
      '11:30 PM UTC 9/7/2026',
      '09/07/2026 19:30 -04:00',
    ]) {
      expect(call('date', written, 'yyyy-MM-dd HH:mm'), written).toBe(
        '2026-09-08 01:30',
      );
      expect(
        call('date', written, 'yyyy-MM-dd HH:mm', 'America/New_York'),
        written,
      ).toBe('2026-09-07 19:30');
    }
    // a zone alone names a moment as well: midnight there
    expect(call('date', '7 September 2026 GMT', 'dd.MM. HH:mm')).toBe(
      '07.09. 02:00',
    );
  });

  it.each([
    ['12.03.2026', '2026-03-12'],
    ['31.12.2026', '2026-12-31'],
    ['1.2.2026', '2026-02-01'],
    ['12. 3. 2026', '2026-03-12'],
    ['12.3.26', '2026-03-12'],
    ['01.05.68', '1968-05-01'],
    ['Do., 12.03.2026', '2026-03-12'],
    ['Do 12.3.2026', '2026-03-12'],
    ['12. März 2026', '2026-03-12'],
    ['12.März 2026', '2026-03-12'],
    ['12 MÄRZ 2026', '2026-03-12'],
    ['12. Ma\u0308rz 2026', '2026-03-12'],
    ['12. Mrz. 2026', '2026-03-12'],
    ['15. Jänner 2026', '2026-01-15'],
    ['3. Okt. 2026', '2026-10-03'],
    ['Donnerstag, 24. Dezember 2026', '2026-12-24'],
    ['Donnerstag, den 12. März 2026', '2026-03-12'],
    ['den 12.03.2026', '2026-03-12'],
    ['Mai 2026', '2026-05-01'],
    ['März 2026', '2026-03-01'],
    ['2026/03', '2026-03-01'],
    ['12. April 2026 (Sonntag)', '2026-04-12'],
    // the other languages the helper writes
    ['12 février 2026', '2026-02-12'],
    ['jeudi 12 mars 2026', '2026-03-12'],
    ['12 maart 2026', '2026-03-12'],
    ['12 agosto 2026', '2026-08-12'],
    ['Tues 8 September 2026', '2026-09-08'],
  ])('reads %s as that day in every timezone', (written, day) => {
    for (const zone of ['America/Los_Angeles', 'Europe/Berlin', 'Asia/Tokyo'])
      expect(call('date', written, 'yyyy-MM-dd HH:mm', zone), zone).toBe(
        `${day} 00:00`,
      );
  });

  it('reads every date and time as Intl writes it in German', () => {
    const styles = ['short', 'medium', 'long', 'full'] as const;
    for (const locale of ['de-DE', 'de-AT', 'de-CH'])
      for (const dateStyle of styles)
        for (let month = 0; month < 12; month++) {
          const at = new Date(2026, month, month + 1, 9, 5, 0);
          const write = (options: Intl.DateTimeFormatOptions) =>
            new Intl.DateTimeFormat(locale, options).format(at);
          const day = write({ dateStyle });
          expect(call('date', day, 'M/d/yyyy'), day).toBe(
            `${month + 1}/${month + 1}/2026`,
          );
          // a time without a zone is read as in the same date in ISO 8601
          const iso = `2026-${String(month + 1).padStart(2, '0')}-${String(month + 1).padStart(2, '0')}T09:05`;
          for (const timeStyle of ['short', 'medium'] as const) {
            const time = write({ dateStyle, timeStyle });
            for (const written of [time, `${time} Uhr`])
              expect(call('dateAdd', written, 0, 'days'), written).toBe(
                call('dateAdd', iso, 0, 'days'),
              );
          }
        }
  });

  it.each([
    'KW 12',
    'KW 12/2026',
    'Ende März 2026',
    'Ende April 2026',
    'bis 30. April 2026',
    'ab 01.04.2026',
    'März 26',
    'April 26',
    '1. September',
    'Sonntag, 1. September',
    '12.-14. April 2026',
    '12. April 2026, 10:00-12:00',
    'April - Juni 2026',
    '31.02.2026',
    '31 February 2026',
    '12.13.2026',
    '12.03.',
    '12.5',
    '12,5',
    '12/24',
    'Rechnung 2026',
    '2026 Marketing',
    'nach Vereinbarung',
  ])('prints %s as it is', (written) => {
    expect(call('date', written)).toBe(written);
    expect(call('dateAdd', written, 14, 'days')).toBe(written);
  });

  it('gives up on a long text at once', () => {
    for (const part of [
      'Mo',
      'den ',
      '1',
      '1.',
      '1. ',
      ' ',
      '1:',
      '(',
      'März 2',
    ])
      expect(call('date', `Mo ${part.repeat(100_000)}x`)).toHaveLength(
        `Mo ${part.repeat(100_000)}x`.length,
      );
  });

  it('rounds as Jinja2 does, with the method as a third or a named argument', () => {
    expect(call('round', 2.345, 2)).toBe(2.35);
    expect(call('round', -2.5)).toBe(-3);
    expect(call('round', 2.999, 2, 'floor')).toBe(2.99);
    expect(call('round', 1.001, 0, 'ceil')).toBe(2);
    // binary products that land just below the cut are not floored one step too far
    expect(call('round', 1.15, 2, 'floor')).toBe(1.15);
    expect(call('round', 4.35, 1, { __keywords: true, method: 'ceil' })).toBe(
      4.4,
    );
    expect(call('round', 12.7, { precision: 0, method: 'floor' })).toBe(12);
    expect(call('round', 'n/a', 2, 'floor')).toBe('');
    expect(() => call('round', 1.5, 0, 'down')).toThrow(
      /method must be 'common', 'floor' or 'ceil'/,
    );
  });

  it('adds to dates', () => {
    expect(
      call('date', call('dateAdd', '2026-01-31', 1, 'month'), 'yyyy-MM-dd'),
    ).toBe('2026-02-28');
    expect(
      call('date', call('dateAdd', '31.12.2026', 14, 'days'), 'dd.MM.yyyy'),
    ).toBe('14.01.2027');
  });

  it('spells numbers out', () => {
    expect(call('numToWords', 243)).toBe('zweihundertdreiundvierzig');
    expect(call('numToWords', 21, 'en')).toBe('twenty-one');
  });

  it('translates with the template dictionary', () => {
    expect(call('t', 'greeting', { name: 'Ada' })).toBe('Hallo Ada');
    expect(
      helper('t').fn({ ...ctx, locale: 'fr' }, 'greeting', { name: 'Ada' }),
    ).toBe('Hello Ada');
    expect(call('t', 'missing.key')).toBe('missing.key');
  });

  it('handles text helpers', () => {
    expect(call('truncate', 'Hello world', 8)).toBe('Hello w…');
    expect(call('title', 'hello wORLD')).toBe('Hello World');
    expect(call('nl2br', 'a<b\nc')).toBe('a&lt;b<br>\nc');
    expect(call('markdown', '# Hi\n\n**bold**')).toContain(
      '<strong>bold</strong>',
    );
    expect(call('default', '', 'x')).toBe('x');
    expect(call('default', 0, 'x')).toBe(0);
  });

  it('converts Markdown with raw HTML by default, as text with html: safe', () => {
    const text = 'A <span onclick="x()">tag</span>\n\n<script>x()</script>';
    expect(call('markdown', text)).toBe(
      '<p>A <span onclick="x()">tag</span></p>\n<script>x()</script>',
    );
    expect(call('markdown', text, { html: 'safe' })).toBe(
      '<p>A &lt;span onclick=&quot;x()&quot;&gt;tag&lt;/span&gt;</p>\n<p class="ff-raw">&lt;script&gt;x()&lt;/script&gt;</p>\n',
    );
    expect(call('markdown', 'one\ntwo', { breaks: true })).toBe(
      '<p>one<br>\ntwo</p>\n',
    );
    // Nunjucks' keyword arguments carry their marker
    expect(
      call('markdown', 'one\ntwo', { __keywords: true, breaks: true }),
    ).toBe('<p>one<br>\ntwo</p>\n');
    expect(call('markdown', null)).toBe('');
  });

  it('stops on an option of markdown that does not exist', () => {
    expect(() => call('markdown', 'x', { html: 'sanitize' })).toThrow(
      `markdown: html is "sanitize"; it is 'safe' or 'allow'`,
    );
    expect(() => call('markdown', 'x', { breaks: 'yes' })).toThrow(
      'markdown: breaks is true or false',
    );
    expect(() => call('markdown', 'x', { sanitize: true })).toThrow(
      'markdown: sanitize is not an option; the options are html and breaks',
    );
    expect(() => call('markdown', 'x', 'safe')).toThrow(
      'markdown: the options are named',
    );
    // one call is one step the time limit cannot interrupt, so it takes what a Markdown source may be
    expect(call('markdown', 'a'.repeat(1024 * 1024))).toContain('<p>a');
    expect(() => call('markdown', 'a'.repeat(1024 * 1024 + 1))).toThrow(
      'markdown: the text is larger than 1 MB, the most one conversion takes',
    );
  });

  it('in a Markdown document converts as the document does', () => {
    const inDocument: HelperContext = {
      ...ctx,
      markdown: {
        html: 'safe',
        keep: (html) => html,
        kept: { nonce: 'n', html: [] },
      },
    };
    expect(helper('markdown').fn(inDocument, '<b>x</b>')).toBe(
      '<p>&lt;b&gt;x&lt;/b&gt;</p>\n',
    );
    expect(
      helper('markdown').fn(inDocument, '<b>x</b>', { html: 'allow' }),
    ).toBe('<p><b>x</b></p>\n');
    expect(call('asset', '/logo.png')).toBe(
      'https://cdn.formfeed.test/a/ws1/logo.png',
    );
  });
});

describe('collection helpers', () => {
  const lines = [
    { sku: 'B', total: 20, cat: 'x' },
    { sku: 'A', total: 5, cat: 'y' },
    { sku: 'C', total: 15, cat: 'x' },
  ];
  it('aggregates and groups', () => {
    expect(call('sum', lines, 'total')).toBe(40);
    expect(call('avg', [2, 4])).toBe(3);
    expect(call('max', lines, 'total')).toBe(20);
    expect(call('groupBy', lines, 'cat')).toEqual([
      { key: 'x', items: [lines[0], lines[2]] },
      { key: 'y', items: [lines[1]] },
    ]);
    expect(
      (call('sortBy', lines, 'sku') as typeof lines).map((l) => l.sku),
    ).toEqual(['A', 'B', 'C']);
    expect(
      (call('sortBy', lines, 'total', 'desc') as typeof lines).map(
        (l) => l.total,
      ),
    ).toEqual([20, 15, 5]);
    expect(call('where', lines, 'cat', 'x')).toHaveLength(2);
    expect(call('pluck', lines, 'sku')).toEqual(['B', 'A', 'C']);
    expect(call('chunk', [1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(call('range', 1, 4)).toEqual([1, 2, 3]);
    expect(call('range', 3)).toEqual([0, 1, 2]);
    expect(call('length', { a: 1 })).toBe(1);
  });
});

describe('code helpers', () => {
  it('produces SVG data URIs', () => {
    const qr = call('qrcode', 'https://formfeed.dev', { size: 100 }) as string;
    expect(qr.startsWith('data:image/svg+xml;utf8,')).toBe(true);
    expect(decodeURIComponent(qr)).toContain('<svg');
    const bc = call('barcode', '4006381333931', { type: 'ean13' }) as string;
    expect(decodeURIComponent(bc)).toContain('<svg');
  });

  it('names the helper when there is nothing to encode', () => {
    // the libraries said only "No input text" and "bar code text not specified"
    for (const value of [undefined, null, '']) {
      expect(() => call('qrcode', value)).toThrow(
        'qrcode: nothing to encode, the value is empty or missing from the data',
      );
      expect(() => call('qr', value, { size: 96 })).toThrow(
        'qrcode: nothing to encode',
      );
      expect(() => call('barcode', value, { type: 'ean13' })).toThrow(
        'barcode: nothing to encode, the value is empty or missing from the data',
      );
    }
    // a zero is a value
    expect(decodeURIComponent(call('barcode', 0) as string)).toContain('<svg');
  });

  it('leaves EAN and UPC digits where the symbology puts them', () => {
    // centring the whole number under an EAN-13 drew its long guard bars through the digits
    const bwip = (
      bcid: string,
      text: string,
      extra: Partial<Parameters<typeof toSVG>[0]> = {},
    ) =>
      svgDataUri(
        toSVG({
          bcid,
          text,
          height: 12,
          scale: 2,
          includetext: true,
          ...extra,
        }),
      );
    expect(call('barcode', '2000000010014', { type: 'ean13' })).toBe(
      bwip('ean13', '2000000010014'),
    );
    expect(call('barcode', '20000004', { type: 'ean8' })).toBe(
      bwip('ean8', '20000004'),
    );
    expect(call('barcode', '000000000000', { type: 'upc' })).toBe(
      bwip('upca', '000000000000'),
    );
    // everything else centres its text under the bars
    expect(call('barcode', 'R-2026-0001', {})).toBe(
      bwip('code128', 'R-2026-0001', { textxalign: 'center' }),
    );
  });

  it('draws a barcode in the colours it is given', () => {
    const svgOf = (options: Record<string, unknown>) =>
      decodeURIComponent(call('barcode', 'R-2026-0001', options) as string);
    // black is what it always was
    expect(call('barcode', 'R-2026-0001', { color: '#000000' })).toBe(
      call('barcode', 'R-2026-0001', {}),
    );
    const coloured = svgOf({ color: '#1F2937', background: 'fff7ed' });
    expect(coloured).toContain(
      '<rect width="100%" height="100%" fill="#fff7ed" />',
    );
    expect(coloured).toContain('stroke="#1f2937"');
    expect(coloured).toContain('fill="#1f2937"');
    expect(svgOf({ color: '#369' })).toContain('stroke="#336699"');
    // bwip-js refuses an alpha channel, so the SVG draws it: the code's on a group around bars and
    // digits, the background's on its rectangle
    const faded = svgOf({ color: '#1f293780', background: '#fff7ed40' });
    expect(faded).toContain(
      '<rect width="100%" height="100%" fill="#fff7ed" fill-opacity="0.251" />',
    );
    expect(faded).toMatch(
      /<g opacity="0\.502">\s*<path stroke="#1f2937"[^]*<\/g><\/svg>\s*$/,
    );
    // a background without any opacity is none
    expect(svgOf({ background: '#ffffff00' })).not.toContain('<rect');
    expect(() => call('barcode', 'R-2026-0001', { color: 'navy' })).toThrow(
      'barcode: color must be a hex colour such as #1f2937, not "navy"',
    );
  });

  it('builds a valid EPC payload', () => {
    const payload = epcPayload({
      name: 'Fennlor Studio GmbH',
      iban: 'DE36 0000 0000 0000 0000 00',
      bic: 'XXXXDEXXXXX',
      amount: 123.4,
      reference: 'RE-2026-0042',
    });
    expect(payload.split('\n')).toEqual([
      'BCD',
      '002',
      '1',
      'SCT',
      'XXXXDEXXXXX',
      'Fennlor Studio GmbH',
      'DE36000000000000000000',
      'EUR123.40',
      '',
      'RE-2026-0042',
    ]);
  });
});

describe('registry', () => {
  it('resolves aliases, deprecations and docs', () => {
    expect(registry.get('currency_format')?.name).toBe('money');
    expect(registry.deprecationOf('currency_format')).toBe('money');
    expect(registry.deprecationOf('money')).toBeUndefined();
    expect(registry.names()).toContain('tojson');
    const docs = helperDocs(registry);
    expect(docs.find((d) => d.name === 'epcQr')?.category).toBe('code');
    expect(docs.every((d) => d.signature && d.description && d.example)).toBe(
      true,
    );
  });
});

describe('document helpers', () => {
  it('emits a chart canvas with deterministic options and a sized image', () => {
    const chart = String(
      call('chart', { type: 'pie', data: { labels: ['a'] } }, { width: 200 }),
    );
    expect(chart).toContain('class="ff-chart"');
    expect(chart).toContain('width="200"');
    expect(chart).toContain('&quot;animation&quot;:false');
    expect(chart).toContain('&quot;type&quot;:&quot;pie&quot;');
    expect(
      String(
        call('image', 'https://x/y.png', {
          width: '4cm',
          fit: 'contain',
          alt: 'Logo <1>',
        }),
      ),
    ).toBe(
      '<img src="https://x/y.png" alt="Logo &lt;1&gt;" style="width:4cm;object-fit:contain">',
    );
    expect(helperDocs().map((d) => d.name)).toEqual(
      expect.arrayContaining(['chart', 'image']),
    );
  });

  it('names a chart for whoever cannot see it, from either argument, and keeps the text out of the drawing', () => {
    // without a text the canvas is as before: a picture without a name, which the audit reports
    expect(
      String(call('chart', { type: 'bar', labels: ['a'], values: [1] })),
    ).not.toContain('role=');
    for (const chart of [
      String(
        call('chart', {
          type: 'bar',
          labels: ['a'],
          values: [1],
          alt: ' Sales "2026" <by quarter> ',
        }),
      ),
      String(
        call(
          'chart',
          { type: 'bar', labels: ['a'], values: [1] },
          { alt: 'Sales "2026" <by quarter>' },
        ),
      ),
    ]) {
      expect(chart).toContain(
        ' role="img" aria-label="Sales &quot;2026&quot; &lt;by quarter&gt;" ',
      );
      // Chart.js gets data and options, never the words
      expect(chart.split('data-ff-chart=')[1]).not.toContain('Sales');
    }
    expect(
      String(
        call('chart', { type: 'bar', labels: ['a'], values: [1], alt: '   ' }),
      ),
    ).not.toContain('role=');
  });

  it('builds chart data from labels and values or series', () => {
    // numbers from strings, gaps for anything else; one series takes the first palette colour
    expect(
      chartDataFromPlain({ labels: ['a', 'b', 'c'], values: [1, '2', 'n/a'] }),
    ).toEqual({
      labels: ['a', 'b', 'c'],
      datasets: [
        {
          data: [1, 2, null],
          backgroundColor: CHART_PALETTE[0],
          borderColor: CHART_PALETTE[0],
        },
      ],
    });
    // named series, each with its own or the next palette colour
    const series = chartDataFromPlain({
      type: 'line',
      labels: ['Q1'],
      series: [
        { label: '2025', values: [3] },
        { label: '2026', values: [4], color: '#111111' },
      ],
    });
    expect(series.datasets).toEqual([
      {
        label: '2025',
        data: [3],
        backgroundColor: CHART_PALETTE[0],
        borderColor: CHART_PALETTE[0],
        fill: false,
      },
      {
        label: '2026',
        data: [4],
        backgroundColor: '#111111',
        borderColor: '#111111',
        fill: false,
      },
    ]);
    // a pie colours every slice, unless the data gives a list
    expect(
      chartDataFromPlain({ type: 'pie', labels: ['a', 'b'], values: [1, 2] })
        .datasets[0]?.['backgroundColor'],
    ).toEqual(CHART_PALETTE.slice(0, 2));
    expect(
      chartDataFromPlain({
        type: 'doughnut',
        labels: ['a', 'b'],
        values: [1, 2],
        color: ['#000', '#fff'],
      }).datasets[0]?.['backgroundColor'],
    ).toEqual(['#000', '#fff']);
  });

  it('hides the legend of one unnamed series, but keeps the options a template sets', () => {
    const payload = (spec: object) => chartPayload(spec);
    expect(payload({ labels: ['a'], values: [1] }).options['plugins']).toEqual({
      legend: { display: false },
    });
    expect(
      payload({ labels: ['a'], values: [1], label: 'Revenue' }).options[
        'plugins'
      ],
    ).toBeUndefined();
    expect(
      payload({ type: 'pie', labels: ['a'], values: [1] }).options['plugins'],
    ).toBeUndefined();
    expect(
      payload({
        labels: ['a'],
        values: [1],
        options: { plugins: { legend: { position: 'bottom' } } },
      }).options['plugins'],
    ).toEqual({ legend: { position: 'bottom' } });
    // a full Chart.js configuration wins over plain fields
    expect(payload({ data: { datasets: [] }, values: [1] }).data).toEqual({
      datasets: [],
    });
    // a missing colour (an empty brand kit) falls back to the palette
    expect(
      chartDataFromPlain({ labels: ['a'], values: [1], color: '' })
        .datasets[0]?.['backgroundColor'],
    ).toBe(CHART_PALETTE[0]);
  });
});
