import { createContext, runInContext } from 'node:vm';
import { brotliCompressSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import type { VersionSource } from '../lib/assemble';
import {
  PLAYGROUND_PROTOCOL,
  type PlaygroundAnswer,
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

beforeAll(async () => {
  const { buildPlaygroundRuntime, playgroundDocument } =
    (await import('../../scripts/build-playground.mjs')) as {
      buildPlaygroundRuntime(options?: { minify?: boolean }): Promise<string>;
      playgroundDocument(runtime: string): string;
    };
  document = playgroundDocument(await buildPlaygroundRuntime());
  script = /<script>([\s\S]*)<\/script>/.exec(document)?.[1] ?? '';
}, 60_000);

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
function frame() {
  const said: unknown[] = [];
  const listeners: Array<(event: unknown) => void> = [];
  const parent = { postMessage: (message: unknown) => said.push(message) };
  runInContext(
    script,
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

function connected(): Port {
  const { send } = frame();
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
  });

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
});
