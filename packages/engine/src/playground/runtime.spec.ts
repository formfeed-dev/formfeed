import { createContext, runInContext } from 'node:vm';
import { brotliCompressSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import type { VersionSource } from '../lib/assemble';
import {
  PLAYGROUND_FRAMES,
  PLAYGROUND_PROTOCOL,
  playgroundFrameFor,
  type PlaygroundAnswer,
  type PlaygroundFrame,
  type PlaygroundRequest,
} from './protocol';
import { runPlayground } from './run';

/**
 * The playground's engine frame (plan 38) as the site serves it: the document `build-playground.mjs`
 * writes, its script run in a realm of its own with a parent and ports of ours. What a browser adds (the
 * frame's policy, its opaque origin) is the site's browser check.
 */

let document: string;
let script: string;
/** Every frame of `PLAYGROUND_FRAMES` as the site serves it, by its name. */
const documents = new Map<string, string>();
let built: Record<string, PlaygroundFrame>;

const scriptOf = (text: string) =>
  /<script>([\s\S]*)<\/script>/.exec(text)?.[1] ?? '';

beforeAll(async () => {
  const { buildPlaygroundRuntime, playgroundDocument, playgroundFrames } =
    (await import('../../scripts/build-playground.mjs')) as {
      buildPlaygroundRuntime(options?: {
        minify?: boolean;
        frame?: PlaygroundFrame;
      }): Promise<string>;
      playgroundDocument(runtime: string): string;
      playgroundFrames(): Promise<Record<string, PlaygroundFrame>>;
    };
  built = await playgroundFrames();
  for (const [name, frame] of Object.entries(built))
    documents.set(
      name,
      playgroundDocument(await buildPlaygroundRuntime({ frame })),
    );
  document = documents.get('jinja2') ?? '';
  script = scriptOf(document);
}, 180_000);

class Port {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  private readonly waiting: Array<(answer: PlaygroundAnswer) => void> = [];

  postMessage(answer: PlaygroundAnswer): void {
    this.waiting.shift()?.(structuredClone(answer));
  }

  ask(request: PlaygroundRequest): Promise<PlaygroundAnswer> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      this.onmessage?.({ data: structuredClone(request) });
    });
  }
}

/** The frame with its parent: what it said, and a way to send it a message from anywhere. */
function frame(code = script) {
  const said: unknown[] = [];
  const listeners: Array<(event: unknown) => void> = [];
  const parent = { postMessage: (message: unknown) => said.push(message) };
  runInContext(
    code,
    createContext({
      parent,
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        if (type === 'message') listeners.push(listener);
      },
      performance,
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      TextEncoder,
      TextDecoder,
      URL,
      URLSearchParams,
      btoa,
      atob,
    }),
  );
  const send = (data: unknown, ports: Port[] = [], source: unknown = parent) =>
    listeners.forEach((listen) => listen({ data, ports, source }));
  return { said, parent, send };
}

function connected(code = script): Port {
  const { send } = frame(code);
  const port = new Port();
  send({ type: 'formfeed:playground-port' }, [port]);
  return port;
}

const version: VersionSource = {
  engine: 'jinja2',
  kind: 'pdf',
  html: `<h1>Rechnung {{ invoice.number }}</h1>
{% for line in invoice.lines %}
<p>{{ line.description }}: {{ line.total | money }}</p>
{% endfor %}
<img src="{{ qrcode('https://example.test', { size: 96 }) }}" alt="">`,
  css: 'h1 { color: #312e81; }',
  settings: {
    paper: { format: 'A4' },
    margin: { top: '20mm', right: '18mm', bottom: '22mm', left: '18mm' },
    footer: {
      height: '12mm',
      html: '<span>{{ company.name }}</span> <span class="pageNumber"></span>/<span class="totalPages"></span>',
    },
    pdf: { metadata: { title: 'Rechnung {{ invoice.number }}' } },
    locale: 'de-DE',
    currency: 'EUR',
  },
};
const data = {
  company: { name: 'Fennlor Studio GmbH' },
  invoice: {
    number: '2026-0042',
    lines: [{ description: 'Beratung', total: 960 }],
  },
};
const request = (
  change: Partial<VersionSource> = {},
  limits?: PlaygroundRequest['context']['limits'],
): PlaygroundRequest => ({
  id: 7,
  version: { ...version, ...change },
  data,
  context: {
    locale: 'de-DE',
    timezone: 'Europe/Berlin',
    currency: 'EUR',
    limits,
  },
});

describe("the playground's frame", () => {
  it('is one document with the runtime inline and nothing to fetch', () => {
    // the only end tag is the script's own, and no comment keeps the parser from taking it for one
    expect(document.match(/<\/script/gi)).toHaveLength(1);
    expect(document).not.toContain('<!--');
    const around = document.replace(script, '');
    expect(around).not.toMatch(/\b(src|href)=/);
    expect(around).toContain('<meta name="robots" content="noindex">');
  });

  it('leaves the other engines, the barcodes and the previews of the editor out', () => {
    for (const other of ['bwip', 'pagedjs_', 'formfeed:inspect', 'docx'])
      expect(script, other).not.toContain(other);
    // a visitor on a phone waits for this: 110 kB on 2026-12-01
    expect(brotliCompressSync(document).length / 1024).toBeLessThan(130);
  }, 30_000);

  it('says once that it is ready, to its parent', () => {
    const { said } = frame();
    expect(said).toEqual([
      {
        type: 'formfeed:playground-ready',
        protocol: PLAYGROUND_PROTOCOL,
        compiles: true,
      },
    ]);
  });

  it('takes the first port its parent hands it and no other', async () => {
    const { send } = frame();
    const stranger = new Port();
    send({ type: 'formfeed:playground-port' }, [stranger], {});
    expect(stranger.onmessage).toBeNull();
    const early = new Port();
    send({ type: 'something-else' }, [early]);
    expect(early.onmessage).toBeNull();
    const port = new Port();
    send({ type: 'formfeed:playground-port' }, [port]);
    expect(port.onmessage).not.toBeNull();
    const late = new Port();
    send({ type: 'formfeed:playground-port' }, [late]);
    expect(late.onmessage).toBeNull();
  });

  it('answers with the document the engine makes in process', async () => {
    const answer = await connected().ask(request());
    const here = await runPlayground(request());
    if (!answer.ok || !here.ok) throw new Error(JSON.stringify([answer, here]));
    expect(answer.id).toBe(7);
    expect(answer.document).toBe(here.document);
    expect(answer.document).toContain('960,00 €');
    expect(answer.document).toContain('<title>Rechnung 2026-0042</title>');
    expect(answer.document).toContain('data:image/svg+xml');
    expect(answer.document).not.toContain('<script');
  });

  it('names the line of a mistake in the template', async () => {
    const port = connected();
    const answer = await port.ask(
      request({ html: '<p>one</p>\n<p>two</p>\n{% for x in %}' }),
    );
    expect(answer).toMatchObject({
      ok: false,
      error: { kind: 'syntax', line: 3, part: 'template' },
    });
    const runtime = await port.ask(
      request({ html: '<p>one</p>\n{{ 1 | nosuchfilter }}' }),
    );
    expect(runtime).toMatchObject({ ok: false, error: { part: 'template' } });
  });

  it('tells a mistake in the footer from one in the template', async () => {
    const answer = await connected().ask(
      request({
        settings: { footer: { html: '{% if %}', height: '10mm' } },
      }),
    );
    expect(answer).toMatchObject({ ok: false, error: { part: 'other' } });
  });

  it('stops a template that does not end, and goes on answering', async () => {
    const port = connected();
    const loop = `{% for a in range(0, 90000) %}${'{% for b in range(0, 90000) %}x{% endfor %}'}{% endfor %}`;
    const stopped = await port.ask(request({ html: loop }, { ms: 100 }));
    expect(stopped).toMatchObject({ ok: false, error: { kind: 'limit' } });
    expect((await port.ask(request())).ok).toBe(true);
  });

  it('says what a barcode is missing here', async () => {
    const answer = await connected().ask(
      request({ html: "<p>one</p>\n{{ '12345' | barcode }}" }),
    );
    expect(answer).toMatchObject({ ok: false });
    if (!answer.ok)
      expect(answer.error.message).toContain(
        'barcodes are not part of this playground',
      );
  });

  it('hands a long document over as a draft, which the pages frame lays out', async () => {
    const answer = await connected().ask({ ...request(), paged: true });
    if (!answer.ok || !answer.draft) throw new Error(JSON.stringify(answer));
    expect(answer.draft.document).toBe(answer.document);
    expect(answer.draft.document).toContain('Rechnung 2026-0042');
    expect(answer.draft.footerHtml).toContain('Fennlor Studio GmbH');
    expect(answer.draft.settings).toMatchObject({ paper: { format: 'A4' } });
    // a document the page shows as it is comes without one
    const shown = await connected().ask(request());
    expect(shown).not.toHaveProperty('draft');
  });
});

describe('the pages frame', () => {
  let pages = '';
  beforeAll(async () => {
    const { buildPagesRuntime, playgroundDocument } =
      (await import('../../scripts/build-playground.mjs')) as {
        buildPagesRuntime(): Promise<string>;
        playgroundDocument(runtime: string): string;
      };
    pages = playgroundDocument(await buildPagesRuntime());
  }, 120_000);

  it('is one document with Paged.js inline, no engine and nothing to fetch', () => {
    expect(pages.match(/<\/script/gi)).toHaveLength(1);
    expect(pages).not.toContain('<!--');
    expect(pages.replace(scriptOf(pages), '')).not.toMatch(/\b(src|href)=/);
    expect(pages).toContain('pagedjs_');
    // the editor's scripts stand in it as text, since `bare` is chosen when it runs; the engines do not
    for (const other of ['bwip', 'nunjucks', 'liquidjs', 'Handlebars'])
      expect(pages, other).not.toContain(other);
    // a visitor waits for it only once a document runs past its first page: 91 kB on 2026-12-02
    expect(brotliCompressSync(pages).length / 1024).toBeLessThan(110);
  }, 30_000);

  it('says once that it is ready, to its parent', () => {
    const { said } = frame(scriptOf(pages));
    expect(said).toEqual([
      {
        type: 'formfeed:playground-ready',
        protocol: PLAYGROUND_PROTOCOL,
        compiles: true,
      },
    ]);
  });
});

// The tests that compress a frame with brotli at its highest quality, as the frame goes over the
// wire, have 30 s: the table below through this describe, the two above on their own. On GitHub's
// hosted runners a frame with barcodes took up to 6 s, past Vitest's 5 s.
describe('the frames for the other examples', { timeout: 30_000 }, () => {
  const ask = (name: string, change: Partial<VersionSource>) =>
    connected(scriptOf(documents.get(name) ?? '')).ask(request(change));

  it('are the ones the protocol names, each with one engine', () => {
    expect(built).toEqual(PLAYGROUND_FRAMES);
    for (const [name, frame] of Object.entries(PLAYGROUND_FRAMES))
      expect(playgroundFrameFor(frame), name).toBe(name);
    expect(playgroundFrameFor({ engine: 'handlebars', charts: true })).toBe(
      undefined,
    );
  });

  // a visitor on a phone waits for this, measured on 2026-12-02
  it.each([
    ['jinja2', 130],
    ['liquid', 130],
    ['handlebars', 130],
    ['jinja2-charts', 190],
    ['liquid-tailwind', 190],
    ['jinja2-barcodes', 310],
    ['liquid-barcodes', 310],
  ])('%s stays under %i kB on the wire', (name, limit) => {
    const text = documents.get(name) ?? '';
    expect(text.length).toBeGreaterThan(0);
    expect(brotliCompressSync(text).length / 1024).toBeLessThan(limit);
    // nothing of the editor's previews, the Word renderer or another engine's frame
    for (const other of ['pagedjs_', 'formfeed:inspect', 'docx'])
      expect(text, other).not.toContain(other);
    expect(text.includes('bwip'), 'barcodes').toBe(name.includes('barcodes'));
  });

  it('render their engine, and refuse another', async () => {
    const liquid = await ask('liquid', {
      engine: 'liquid',
      html: '<h1>Rechnung {{ invoice.number }}</h1>',
      settings: {},
    });
    expect(liquid).toMatchObject({ ok: true });
    if (liquid.ok) expect(liquid.document).toContain('Rechnung 2026-0042');
    const handlebars = await ask('handlebars', {
      engine: 'handlebars',
      html: '<h1>Rechnung {{invoice.number}}</h1>',
      settings: {},
    });
    expect(handlebars).toMatchObject({ ok: true });
    if (handlebars.ok)
      expect(handlebars.document).toContain('Rechnung 2026-0042');
    const jinja2 = await ask('liquid', { settings: {} });
    expect(jinja2).toMatchObject({ ok: false });
  });

  it('draw barcodes where they hold them', async () => {
    const answer = await ask('jinja2-barcodes', {
      html: `<img src="{{ barcode('4006381333931', { type: 'ean13' }) }}" alt="">`,
      settings: {},
    });
    expect(answer).toMatchObject({ ok: true });
    if (answer.ok) expect(answer.document).toContain('data:image/svg+xml');
  });

  it('compile Tailwind for a template that says so, where the PDF has it', async () => {
    const answer = await ask('liquid-tailwind', {
      engine: 'liquid',
      html: '<p class="text-red-500 p-4">{{ invoice.number }}</p>',
      css: 'p { margin: 0 }',
      settings: { tailwind: true },
    });
    if (!answer.ok) throw new Error(JSON.stringify(answer));
    expect(answer.document).toContain('.text-red-500');
    expect(answer.document).toContain('<style data-formfeed="tailwind">');
    // and only for one that does
    const plain = await ask('liquid-tailwind', {
      engine: 'liquid',
      html: '<p class="text-red-500">x</p>',
      settings: {},
    });
    if (plain.ok) expect(plain.document).not.toContain('.text-red-500');
  });

  it('leave a chart as it is where nothing can draw it', async () => {
    // a realm without a page has no canvas; the browser check sees the picture
    const answer = await ask('jinja2-charts', {
      html: "{{ chart({ type: 'bar', data: { labels: ['a'], datasets: [{ data: [1] }] } }) }}",
      settings: {},
    });
    expect(answer).toMatchObject({ ok: true });
    if (answer.ok) expect(answer.document).toContain('data-ff-chart');
  });
});
