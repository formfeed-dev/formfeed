import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { invoiceSkeleton } from '@formfeed/engine';
import { createFormfeedServer } from './server';
import { startHttp } from './transports';

const template = {
  id: 'tpl_1',
  slug: 'invoice',
  name: 'Invoice',
  description: null,
  kind: 'pdf',
  engine: 'jinja2',
  tags: ['billing'],
  published_version: 2,
  latest_version: 2,
  created_at: '2026-09-01T00:00:00Z',
  updated_at: '2026-09-08T00:00:00Z',
};
const version = {
  id: 'v2',
  number: 2,
  status: 'published',
  checksum: 'c',
  change_note: null,
  created_at: '',
  published_at: '',
  html: '<h1>{{ invoice.number | money }}</h1>',
  css: '',
  head: '',
  settings: {},
  sample_data: { invoice: { number: 5 } },
  data_schema: null,
  i18n: null,
};
/** The settings of `banner`, a template made in the visual editor (plan 16): its design rides along. */
const bannerSettings = {
  image: { width: 1200, height: 630 },
  design: { version: 1, layers: [], output: '5d1f8a2c' },
};
/** What the validator said about a file that skips a heading level, delivered with `check: "report"`. */
const verdict = {
  standard: 'PDF/UA-1',
  check: 'report',
  conformant: false,
  validator: 'veraPDF 1.30.2',
  rules: { passed: 105, failed: 1 },
  failures: [
    {
      rule: '7.4.2-1',
      code: 'heading-order',
      count: 1,
      message:
        'This h3 follows an h1, so a heading level is skipped. Make it an h2 and size it with CSS.',
      elements: ['<h3>'],
    },
  ],
  warnings: [],
};

/** A 1x1 transparent PNG, as an image render's link serves it. */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const PNG = Uint8Array.from(atob(PNG_BASE64), (c) => c.charCodeAt(0));

function fakeApi(seenKeys: string[] = []) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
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
    const headers = new Headers(init?.headers);
    seenKeys.push(headers.get('authorization') ?? '');
    const body =
      init?.body instanceof FormData
        ? init.body
        : init?.body
          ? JSON.parse(String(init.body))
          : undefined;
    const call = { method: init?.method ?? 'GET', path: url.pathname, body };
    calls.push(call);
    // plan 25 §9: a render's stored report, or an upload the sidecar judged
    if (call.path === '/v1/einvoices/validate' && call.method === 'POST')
      return json({
        id: 'b0b5a7d4-0000-4000-8000-0000000000bb',
        result: 'failed',
        reason: null,
        explanation: null,
        source:
          body instanceof FormData
            ? { type: 'upload', filename: 'invoice.xml', bytes: 21 }
            : { type: 'render', render_id: 'rnd_1', stored: true },
        route: {
          syntax: 'cii',
          document: 'invoice',
          root: 'CrossIndustryInvoice',
          customization_id:
            'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
          rule_set: 'xrechnung',
        },
        validator: 'KoSIT validator 1.6.3',
        rules: 'XRechnung 3.0.2, configuration of 2026-08-31',
        scenario: 'EN16931 XRechnung (CII)',
        profile: null,
        checks: [
          {
            kind: 'rules',
            name: 'Schematron rules for CIUS XRechnung (CII)',
            result: 'failed',
            messages: [
              {
                part: 'xml',
                severity: 'error',
                rule: 'BR-DE-15',
                message:
                  'Das Element "Buyer reference" (BT-10) muss übermittelt werden.',
                location: '/rsm:CrossIndustryInvoice',
              },
              {
                part: 'xml',
                severity: 'warning',
                rule: 'BR-DE-21',
                message: 'Hinweis',
                location: null,
              },
            ],
          },
        ],
        truncated: false,
        versions: { kosit: '1.6.3' },
        xml_sha256: 'e'.repeat(64),
        pdf_sha256: null,
        display: null,
        validated_at: '2026-11-06T10:00:00Z',
        allowance:
          body instanceof FormData
            ? { limit: 100, used: 1, resets_at: '2026-11-07T00:00:00Z' }
            : null,
      });
    // the PDF tools of plan 30: a page drawn as a picture, a filled form, a redaction that left a
    // text behind, and the info of a form
    if (call.path === '/v1/pdf/info' && call.method === 'POST')
      return json({
        source: 'antrag.pdf',
        page_count: 1,
        pages: [
          {
            width_pt: 595.28,
            height_pt: 841.89,
            width_mm: 210,
            height_mm: 297,
          },
        ],
        encrypted: false,
        metadata: {
          title: 'Antrag',
          author: null,
          subject: null,
          producer: null,
          creator: null,
        },
        form: {
          type: 'acroform',
          signed: false,
          fields: [
            {
              name: 'customer.name',
              label: 'Name',
              type: 'text',
              value: null,
              options: null,
              required: true,
              readonly: false,
              calculated: false,
              format: null,
              pages: [1],
            },
          ],
        },
      });
    if (
      call.path === '/v1/pdf/redact' &&
      JSON.stringify(
        body instanceof FormData
          ? body.get('text')
          : (body as { text?: unknown })?.text,
      ).includes('Sticky')
    )
      return new Response(
        JSON.stringify({
          type: 'https://docs.formfeed.dev/errors/redaction-incomplete',
          title: 'Redaction incomplete',
          status: 422,
          code: 'redaction_incomplete',
          detail:
            'A named text could still be found on 1 page after redaction, so no file was delivered',
          text: [{ text: 1, page: 2 }],
        }),
        {
          status: 422,
          headers: { 'content-type': 'application/problem+json' },
        },
      );
    if (/^\/v1\/pdf\/(split|compress|to-image|redact|fill)$/.test(call.path))
      return json({
        id: `rnd_${call.path.slice('/v1/pdf/'.length).replace('-', '')}`,
        status: 'succeeded',
        output:
          call.path === '/v1/pdf/to-image'
            ? 'png'
            : call.path === '/v1/pdf/split'
              ? 'zip'
              : 'pdf',
        download_url:
          call.path === '/v1/pdf/to-image'
            ? 'https://cdn.test/o/card.png'
            : 'https://cdn.test/o/parts.zip',
        expires_at: '2026-10-21T00:00:00Z',
        page_count: null,
        units: 0.5,
        environment: 'live',
        template: null,
        error: null,
        form:
          call.path === '/v1/pdf/fill'
            ? {
                filled: 1,
                skipped: [],
                warnings: [{ field: 'total', code: 'calculation_not_run' }],
                xfa_removed: false,
              }
            : null,
      });
    if (call.path === '/v1/pdf/convert' && call.method === 'POST')
      return json({
        id: 'rnd_pdf',
        status: 'succeeded',
        download_url: 'https://cdn.test/o/report.pdf',
        expires_at: '2026-10-21T00:00:00Z',
        page_count: 2,
        units: 1,
        environment: 'live',
        template: null,
        error: null,
      });
    // save_template (spec 10 §3.2): a new template, a new version of `invoice`, the Word template
    // `offer`, and `locked`, which the gateway refuses as it refuses an agent without permission
    if (call.path === '/v1/templates' && call.method === 'POST') {
      const created = call.body as { slug: string; name: string };
      return json(
        {
          ...template,
          id: 'tpl_9',
          slug: created.slug,
          name: created.name,
          published_version: null,
          latest_version: 1,
        },
        201,
      );
    }
    if (call.path === '/v1/templates/agent-invoice')
      return json({
        ...template,
        id: 'tpl_9',
        slug: 'agent-invoice',
        name: 'Agent invoice',
        published_version: null,
      });
    if (call.path === '/v1/templates/agent-invoice/versions/latest')
      return json({
        ...version,
        id: 'v9',
        number: 1,
        status: 'draft',
        checksum: 'n1',
      });
    if (
      call.path === '/v1/templates/invoice/versions' &&
      call.method === 'POST'
    )
      return json(
        { ...version, id: 'v3', number: 3, status: 'draft', checksum: 'c3' },
        201,
      );
    if (call.path === '/v1/templates/offer')
      return json({ ...template, id: 'tpl_2', slug: 'offer', kind: 'docx' });
    if (call.path === '/v1/templates/locked')
      return json({ ...template, id: 'tpl_6', slug: 'locked' });
    if (
      call.path === '/v1/templates/offer/versions/latest' ||
      call.path === '/v1/templates/locked/versions/latest'
    )
      return json(version);
    if (call.path === '/v1/templates/locked/versions' && call.method === 'POST')
      return json(
        {
          type: 'https://docs.formfeed.dev/errors/forbidden',
          title: 'Forbidden',
          status: 403,
          code: 'forbidden',
          detail:
            'This agent may not save templates. Drafts are allowed per agent in Formfeed under Account → Connected agents, for members whose role may edit templates',
        },
        403,
      );
    if (call.path === '/v1/templates')
      return json({ data: [template], next_cursor: null });
    if (call.path === '/v1/account')
      return json({
        workspace: {
          id: 'f0000000-0000-4000-8000-000000000001',
          slug: 'production',
          name: 'Production',
          region: 'eu',
        },
        organization: {
          id: '0a000000-0000-4000-8000-00000000000a',
          slug: 'fennlor',
          name: 'Fennlor Studio',
        },
        plan: { id: 'starter', name: 'Starter', monthly_units: 3000 },
        period: { start: '2026-10-01T00:00:00Z', end: '2026-11-01T00:00:00Z' },
        units: { included: 3000, used: 12, overage_balance: 0 },
        limits: {},
        environment: 'live',
      });
    if (call.path === '/v1/templates/invoice') return json(template);
    if (call.path === '/v1/templates/banner')
      return json({
        ...template,
        id: 'tpl_7',
        slug: 'banner',
        name: 'Banner',
        kind: 'image',
      });
    if (call.path === '/v1/templates/banner/versions/latest')
      return json({
        ...version,
        id: 'v7',
        checksum: 'b',
        settings: bannerSettings,
      });
    if (call.path === '/v1/templates/banner/versions' && call.method === 'POST')
      return json(
        { ...version, id: 'v8', number: 3, status: 'draft', checksum: 'b3' },
        201,
      );
    const validate = /^\/v1\/templates\/([^/]+)\/validate$/.exec(call.path);
    if (validate && call.method === 'POST') {
      // the API's check (POST /templates/{id}/validate): the data against the stored schema
      const slug = validate[1];
      const { version: which, data } = call.body as {
        version: string;
        data?: { invoice?: { vat_rate?: unknown } };
      };
      if (slug === 'draft' && which === 'published')
        return json(
          {
            code: 'template_not_found',
            status: 404,
            detail: 'nothing published',
          },
          404,
        );
      if (slug === 'offer')
        return json({
          ok: false,
          template: { id: 'tpl_2', slug, version: 3 },
          diagnostics: [
            {
              severity: 'error',
              code: 'unknown-filter',
              message: 'Unknown filter or helper "nope"',
              part: 'word/document.xml',
              paragraph: 2,
            },
          ],
        });
      if (typeof data?.invoice?.vat_rate === 'string')
        return json({
          ok: false,
          template: { id: 'tpl_1', slug, version: 2 },
          diagnostics: [
            {
              severity: 'error',
              code: 'data-validation',
              path: 'data.invoice.vat_rate',
              message: 'data.invoice.vat_rate: must be number',
            },
          ],
        });
      return json({
        ok: true,
        template: { id: 'tpl_1', slug, version: which === 'latest' ? 1 : 2 },
        diagnostics: [],
      });
    }
    if (
      call.path === '/v1/templates/invoice/versions/published' ||
      call.path === '/v1/templates/invoice/versions/latest'
    )
      return json(version);
    if (call.path === '/v1/templates/nope/versions/published')
      return json({ code: 'template_not_found', status: 404 }, 404);
    if (call.path === '/v1/templates/nope/versions/latest')
      return json(
        { code: 'template_not_found', status: 404, detail: 'no such template' },
        404,
      );
    // `archiv` declares PDF/A-2b (plan 26): its render carries the validator's verdict; `archiv-cjk` fails it
    if (
      call.path === '/v1/renders' &&
      call.method === 'POST' &&
      (call.body as { template?: string }).template === 'archiv-cjk'
    )
      return json(
        {
          type: 'https://docs.formfeed.dev/errors/pdfa-validation-failed',
          title: 'PDF/A validation failed',
          status: 422,
          code: 'pdfa_validation_failed',
          detail: 'The PDF could not be made a valid PDF/A-2b: 1 finding',
          pdfa: {
            standard: 'PDF/A-2b',
            conformant: false,
            validator: 'veraPDF 1.30.2',
            id: 'a-2',
            versions: { verapdf: '1.30.2' },
            pdf_sha256: null,
            messages: [
              {
                severity: 'error',
                rule: '6.2.11.5-1',
                message: 'The widths of the font program disagree with the PDF',
                location: 'font(NotoSerifCJKsc)',
              },
            ],
          },
        },
        422,
      );
    if (
      call.path === '/v1/renders' &&
      call.method === 'POST' &&
      (call.body as { template?: string }).template === 'archiv'
    )
      return json(
        {
          id: 'rnd_7',
          status: 'succeeded',
          download_url: 'https://cdn.test/o/a.pdf',
          expires_at: '2026-10-21T00:00:00Z',
          page_count: 4,
          units: 1,
          environment: 'test',
          template: { id: 'tpl_7', slug: 'archiv', version: 1 },
          error: null,
          pdfa: {
            standard: 'PDF/A-2b',
            conformant: true,
            validator: 'veraPDF 1.30.2',
            id: 'a-1',
            versions: { verapdf: '1.30.2' },
            pdf_sha256: 'ee53',
            messages: [],
          },
        },
        201,
      );
    // `bescheid` declares PDF/UA-1 (plan 21): its render carries the validator's verdict; `streng` is strict and fails
    if (
      call.path === '/v1/renders' &&
      call.method === 'POST' &&
      (call.body as { template?: string }).template === 'streng'
    )
      return json(
        {
          type: 'https://docs.formfeed.dev/errors/pdfua-validation-failed',
          title: 'PDF/UA validation failed',
          status: 422,
          code: 'pdfua_validation_failed',
          detail: 'The PDF fails 1 rule of PDF/UA-1',
          accessibility: { ...verdict, check: 'strict' },
        },
        422,
      );
    if (
      call.path === '/v1/renders' &&
      call.method === 'POST' &&
      (call.body as { template?: string }).template === 'bescheid'
    )
      return json(
        {
          id: 'rnd_2',
          status: 'succeeded',
          download_url: 'https://cdn.test/o/b.pdf',
          expires_at: '2026-10-21T00:00:00Z',
          page_count: 1,
          units: 1,
          environment: 'test',
          template: { id: 'tpl_3', slug: 'bescheid', version: 1 },
          error: null,
          accessibility: verdict,
        },
        201,
      );
    // `rechnung` is an e-invoice template (spec 17): its render carries the report; `falsch` is refused
    if (
      call.path === '/v1/renders' &&
      call.method === 'POST' &&
      (call.body as { template?: string }).template === 'falsch'
    )
      return json(
        {
          type: 'https://docs.formfeed.dev/errors/einvoice-data-invalid',
          title: 'E-invoice data invalid',
          status: 422,
          code: 'einvoice_data_invalid',
          detail:
            '_invoice.totals.due is 1.00, but grand less prepaid plus rounding is 1142.40 (BR-CO-16)',
          errors: [
            {
              path: 'data._invoice.totals.due',
              message:
                '_invoice.totals.due is 1.00, but grand less prepaid plus rounding is 1142.40 (BR-CO-16)',
              rule: 'BR-CO-16',
            },
          ],
        },
        422,
      );
    // `gestoppt`: the validator's rules stopped (Mustang #904), so nothing in the block is to fix
    if (
      call.path === '/v1/renders' &&
      call.method === 'POST' &&
      (call.body as { template?: string }).template === 'gestoppt'
    )
      return json(
        {
          type: 'https://docs.formfeed.dev/errors/einvoice-validator-error',
          title: 'E-invoice could not be validated',
          status: 500,
          code: 'einvoice_validator_error',
          detail:
            'The validator could not check the e-invoice: its rules stopped before they finished',
          einvoice: {
            profile: 'en16931',
            flavour: 'factur-x',
            validation: {
              valid: false,
              messages: [
                {
                  part: 'xml',
                  severity: 'error',
                  rule: null,
                  message:
                    'The invoice could not be validated: its rules stopped before they finished.',
                  location: null,
                },
              ],
            },
          },
        },
        500,
      );
    if (
      call.path === '/v1/renders' &&
      call.method === 'POST' &&
      (call.body as { template?: string }).template === 'rechnung'
    )
      return json(
        {
          id: 'rnd_3',
          status: 'succeeded',
          download_url: 'https://cdn.test/o/rechnung.pdf',
          expires_at: '2026-10-21T00:00:00Z',
          page_count: 1,
          units: 2,
          environment: 'test',
          template: { id: 'tpl_4', slug: 'rechnung', version: 1 },
          error: null,
          einvoice: {
            profile: 'en16931',
            flavour: 'factur-x',
            spec_version: '1.09',
            xml_url: null,
            validation: {
              valid: true,
              schematron: 'Factur-X 1.09.2 (Mustang 2.26.0)',
              pdfa: 'PDF/A-3b',
              messages: [],
            },
            display: { checked: ['BT-1', 'BT-112'], missing: [] },
          },
        },
        201,
      );
    // image templates: `card` renders a small picture, `poster` one larger than a result may carry
    const image = (call.body as { template?: string } | undefined)?.template;
    if (
      call.path === '/v1/renders' &&
      call.method === 'POST' &&
      (image === 'card' || image === 'poster')
    )
      return json(
        {
          id: `rnd_${image}`,
          status: 'succeeded',
          output: 'png',
          download_url: `https://cdn.test/o/${image}.png`,
          expires_at: '2026-10-21T00:00:00Z',
          page_count: null,
          units: 0,
          environment: 'test',
          template: { id: 'tpl_5', slug: image, version: 1 },
          error: null,
        },
        201,
      );
    // a picture of a web page (plan 40), served as the card's file
    const page = call.body as { url?: string; output?: string } | undefined;
    if (
      call.path === '/v1/renders' &&
      call.method === 'POST' &&
      page?.url &&
      page.output !== 'pdf'
    )
      return json(
        {
          id: 'rnd_page',
          status: 'succeeded',
          output: page.output,
          download_url: 'https://cdn.test/o/card.png',
          expires_at: '2026-10-21T00:00:00Z',
          page_count: null,
          units: 0,
          environment: 'test',
          template: null,
          error: null,
        },
        201,
      );
    // the files behind those links, as the CDN serves them
    if (url.host === 'cdn.test' && url.pathname === '/o/card.png')
      return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    if (url.host === 'cdn.test' && url.pathname === '/o/poster.png')
      return new Response(new Uint8Array(3 * 1024 * 1024), {
        headers: { 'content-type': 'image/png' },
      });
    if (call.path === '/v1/renders' && call.method === 'POST')
      return json(
        {
          id: 'rnd_1',
          status: 'succeeded',
          download_url: 'https://cdn.test/o/x.pdf',
          expires_at: '2026-10-21T00:00:00Z',
          page_count: 1,
          units: 1,
          environment: 'test',
          template: { id: 'tpl_1', slug: 'invoice', version: 2 },
          error: null,
        },
        201,
      );
    if (call.path === '/v1/renders/rnd_1')
      return json({
        id: 'rnd_1',
        status: 'succeeded',
        download_url: 'https://cdn.test/o/x.pdf',
        expires_at: '2026-10-21T00:00:00Z',
        page_count: 1,
        units: 1,
        environment: 'test',
        template: { id: 'tpl_1', slug: 'invoice', version: 2 },
        error: null,
      });
    return json({ code: 'not_found', status: 404 }, 404);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

async function connectedClient(
  fetchImpl: typeof fetch,
  localFiles = false,
  /** null: a server started without a key */
  apiKey: string | null = 'ff_test_k',
) {
  const server = createFormfeedServer({
    ...(apiKey ? { apiKey } : {}),
    fetch: fetchImpl,
    localFiles,
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

const structured = (r: { structuredContent?: unknown }) =>
  r.structuredContent as Record<string, unknown>;

describe('@formfeed/mcp', () => {
  it('lists the nineteen tools with schemas', async () => {
    const { client, close } = await connectedClient(fakeApi().fetchImpl);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'check_invoice',
      'compress_pdf',
      'convert_to_pdf',
      'fill_pdf_form',
      'get_pdf_info',
      'get_render',
      'get_template_schema',
      'get_template_source',
      'get_workspace',
      'list_templates',
      'markdown_to_pdf',
      'pdf_to_image',
      'redact_pdf',
      'render',
      'save_template',
      'split_pdf',
      'url_to_pdf',
      'validate_einvoice',
      'validate_template',
    ]);
    // the hosted server reads no files, so its validator takes the XML as base64 only
    expect(
      Object.keys(
        (
          tools.find((t) => t.name === 'validate_einvoice')?.inputSchema as {
            properties: object;
          }
        ).properties,
      ),
    ).not.toContain('path');
    expect(tools.find((t) => t.name === 'render')?.inputSchema).toMatchObject({
      type: 'object',
    });
    // the hosted server reads no files, so its convert tool has no path
    expect(
      Object.keys(
        (
          tools.find((t) => t.name === 'convert_to_pdf')?.inputSchema as {
            properties: object;
          }
        ).properties,
      ),
    ).not.toContain('path');
    // nor do the PDF tools of plan 30
    for (const name of [
      'get_pdf_info',
      'split_pdf',
      'compress_pdf',
      'pdf_to_image',
      'redact_pdf',
      'fill_pdf_form',
    ])
      expect(
        Object.keys(
          (
            tools.find((t) => t.name === name)?.inputSchema as {
              properties: object;
            }
          ).properties,
        ),
        name,
      ).not.toContain('path');
    // directories read the hints literally: ChatGPT's wants all three on every tool, Claude's a title too
    for (const tool of tools) {
      // every tool says what it returns, so a client can check structuredContent against it (Smithery
      // scores it); the SDK holds each result to it, so the calls below prove the schemas fit
      expect(tool.outputSchema, tool.name).toMatchObject({
        type: 'object',
        properties: expect.any(Object),
      });
      expect(tool.title, tool.name).toBeTruthy();
      // every tool acts on the workspace and the user's own files, but url_to_pdf, which fetches any
      // public page it is given (plan 40, decision 2)
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: expect.any(Boolean),
        destructiveHint: false,
        openWorldHint: tool.name === 'url_to_pdf',
      });
    }
    expect(
      tools
        .filter((t) => !t.annotations?.readOnlyHint)
        .map((t) => t.name)
        .sort(),
    ).toEqual([
      'compress_pdf',
      'convert_to_pdf',
      'fill_pdf_form',
      'markdown_to_pdf',
      'pdf_to_image',
      'redact_pdf',
      'render',
      'save_template',
      'split_pdf',
      'url_to_pdf',
    ]);
    // one description of settings for the four tools that render (decision 4)
    for (const name of [
      'render',
      'markdown_to_pdf',
      'url_to_pdf',
      'convert_to_pdf',
    ])
      expect(
        (
          tools.find((t) => t.name === name)?.inputSchema as {
            properties: Record<string, { description?: string }>;
          }
        ).properties['settings']?.description,
        name,
      ).toMatch(
        /^Render settings of the API, as https:\/\/docs\.formfeed\.dev\/templates\/settings lists them/,
      );
    await close();
  });

  it('describes every parameter and names a sibling tool in every description', async () => {
    // What agents and the directories' graders read (Glama scores each tool on it): a parameter with a
    // type but no description, or a tool that never says when another one fits better, scored lowest.
    for (const localFiles of [false, true]) {
      const { client, close } = await connectedClient(
        fakeApi().fetchImpl,
        localFiles,
      );
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      for (const tool of tools) {
        expect(
          names.filter((n) => n !== tool.name && tool.description?.includes(n)),
          tool.name,
        ).not.toEqual([]);
        const properties = (
          tool.inputSchema as {
            properties: Record<string, { description?: string }>;
          }
        ).properties;
        for (const [name, property] of Object.entries(properties))
          expect(property.description, `${tool.name}.${name}`).toBeTruthy();
      }
      await close();
    }
  });

  it('validates an e-invoice by render id or as base64, and hands the agent each check with its errors (plan 25 §9)', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const byRender = structured(
      await client.callTool({
        name: 'validate_einvoice',
        arguments: { render_id: 'rnd_1' },
      }),
    );
    expect(byRender).toMatchObject({
      result: 'failed',
      validator: 'KoSIT validator 1.6.3',
      allowance: null,
      checks: [
        {
          kind: 'rules',
          result: 'failed',
          errors: [{ rule: 'BR-DE-15' }],
          warnings: 1,
        },
      ],
    });
    expect(api.calls.at(-1)?.body).toEqual({ render_id: 'rnd_1' });

    const xml = '<rsm:CrossIndustryInvoice/>';
    const uploaded = structured(
      await client.callTool({
        name: 'validate_einvoice',
        arguments: {
          xml_base64: Buffer.from(xml).toString('base64'),
          rules: 'xrechnung',
        },
      }),
    );
    expect(uploaded['allowance']).toMatchObject({ limit: 100, used: 1 });
    const form = api.calls.at(-1)?.body as FormData;
    expect(form.get('rules')).toBe('xrechnung');
    expect(await (form.get('file') as File).text()).toBe(xml);

    // one source, never two or none
    const both = await client.callTool({
      name: 'validate_einvoice',
      arguments: { render_id: 'rnd_1', xml_base64: 'PHgvPg==' },
    });
    expect(both.isError).toBe(true);
    await close();
  });

  it('says which workspace the server works in, from the account (plan 23)', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const result = structured(
      await client.callTool({ name: 'get_workspace', arguments: {} }),
    );
    expect(result).toMatchObject({
      workspace: { slug: 'production', name: 'Production', region: 'eu' },
      organization: { slug: 'fennlor' },
      plan: { id: 'starter' },
      environment: 'live',
      units: { included: 3000, used: 12 },
    });
    // nothing the API did not say: no limits, no ids an agent has no use for beyond the workspace's
    expect(Object.keys(result).sort()).toEqual([
      'environment',
      'organization',
      'period',
      'plan',
      'units',
      'workspace',
    ]);
    expect(api.calls.at(-1)).toMatchObject({
      method: 'GET',
      path: '/v1/account',
    });
    await close();
  });

  it('converts a render, an uploaded document and, on the user machine, a local file', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const fromRender = structured(
      await client.callTool({
        name: 'convert_to_pdf',
        arguments: { render_id: 'rnd_docx', page_ranges: '1-2' },
      }),
    );
    expect(fromRender).toMatchObject({
      id: 'rnd_pdf',
      download_url: 'https://cdn.test/o/report.pdf',
    });
    expect(api.calls.at(-1)?.body).toEqual({
      source: 'rnd_docx',
      page_ranges: '1-2',
      meta: { source: 'mcp' },
    });

    const bytes = Buffer.from('PK document');
    await client.callTool({
      name: 'convert_to_pdf',
      arguments: {
        file_base64: bytes.toString('base64'),
        file_name: 'report.xlsx',
        single_page_sheets: true,
      },
    });
    const form = api.calls.at(-1)?.body as FormData;
    expect((form.get('file') as File).name).toBe('report.xlsx');
    expect(Buffer.from(await (form.get('file') as File).arrayBuffer())).toEqual(
      bytes,
    );
    expect(form.get('single_page_sheets')).toBe('true');
    expect(form.get('filename')).toBe('report.pdf');

    const none = await client.callTool({
      name: 'convert_to_pdf',
      arguments: {},
    });
    expect(none.isError).toBe(true);
    const two = await client.callTool({
      name: 'convert_to_pdf',
      arguments: {
        render_id: 'rnd_docx',
        file_base64: 'eA==',
        file_name: 'x.docx',
      },
    });
    expect(two.isError).toBe(true);
    const unnamed = await client.callTool({
      name: 'convert_to_pdf',
      arguments: { file_base64: 'eA==' },
    });
    expect(JSON.stringify(unnamed.content)).toMatch(/file_name is required/);
    await close();

    const local = await connectedClient(api.fetchImpl, true);
    const dir = mkdtempSync(join(tmpdir(), 'formfeed-mcp-'));
    try {
      writeFileSync(join(dir, 'slides.pptx'), bytes);
      const converted = structured(
        await local.client.callTool({
          name: 'convert_to_pdf',
          arguments: { path: join(dir, 'slides.pptx') },
        }),
      );
      expect(converted['id']).toBe('rnd_pdf');
      expect(
        ((api.calls.at(-1)?.body as FormData).get('file') as File).name,
      ).toBe('slides.pptx');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await local.close();
    }
  });

  it('prints an HTML file with Chromium, on the user machine with the files beside it (plan 40)', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const page = '<!doctype html><title>Offer</title><h1>Offer</h1>';
    const sent = structured(
      await client.callTool({
        name: 'convert_to_pdf',
        arguments: {
          file_base64: Buffer.from(page).toString('base64'),
          file_name: 'offer.html',
          page_ranges: '1-2',
          landscape: true,
          settings: { margin: { top: '10mm' }, paper: { format: 'A5' } },
        },
      }),
    );
    expect(sent).toMatchObject({ id: 'rnd_1' });
    expect(sent).not.toHaveProperty('notes');
    // a render of the html source, not the converter: every plan, Chromium's print
    expect(api.calls.at(-1)).toMatchObject({
      method: 'POST',
      path: '/v1/renders',
    });
    expect(api.calls.at(-1)?.body).toEqual({
      html: page,
      output: 'pdf',
      // the named arguments over settings, key by key
      settings: {
        margin: { top: '10mm' },
        paper: { format: 'A5', landscape: true },
        pageRanges: '1-2',
      },
      filename: 'offer.pdf',
      meta: { source: 'mcp' },
    });

    const calls = api.calls.length;
    const sheets = await client.callTool({
      name: 'convert_to_pdf',
      arguments: {
        file_base64: Buffer.from(page).toString('base64'),
        file_name: 'offer.htm',
        single_page_sheets: true,
      },
    });
    expect(sheets.isError).toBe(true);
    expect(JSON.stringify(sheets.content)).toMatch(
      /single_page_sheets is for spreadsheets/,
    );
    const office = await client.callTool({
      name: 'convert_to_pdf',
      arguments: {
        file_base64: 'eA==',
        file_name: 'report.docx',
        settings: { margin: { top: '1mm' } },
      },
    });
    expect(JSON.stringify(office.content)).toMatch(
      /settings apply to an HTML document/,
    );
    const fromRender = await client.callTool({
      name: 'convert_to_pdf',
      arguments: { render_id: 'rnd_docx', settings: { footer: null } },
    });
    expect(JSON.stringify(fromRender.content)).toMatch(
      /settings apply to an HTML document/,
    );
    // the hosted server runs in a Worker, which reads UTF-8 alone
    const latin1 = Buffer.concat([
      Buffer.from('<p>Gr'),
      Buffer.from([0xfc, 0xdf]),
      Buffer.from('e</p>'),
    ]);
    const greeting = await client.callTool({
      name: 'convert_to_pdf',
      arguments: {
        file_base64: latin1.toString('base64'),
        file_name: 'gruss.html',
      },
    });
    expect(greeting.isError).toBe(true);
    expect(JSON.stringify(greeting.content)).toMatch(
      /gruss\.html is not UTF-8 and names no charset; save it as UTF-8/,
    );
    expect(api.calls.length).toBe(calls);
    await close();

    const local = await connectedClient(api.fetchImpl, true);
    const dir = mkdtempSync(join(tmpdir(), 'formfeed-mcp-html-'));
    try {
      mkdirSync(join(dir, 'site', 'css'), { recursive: true });
      writeFileSync(
        join(dir, 'site', 'css', 'site.css'),
        'h1 { background: url(../logo.png) }',
      );
      writeFileSync(
        join(dir, 'site', 'logo.png'),
        Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      );
      writeFileSync(join(dir, 'secret.png'), Buffer.from([0x89]));
      writeFileSync(
        join(dir, 'site', 'post.html'),
        '<!doctype html><link rel="stylesheet" href="css/site.css"><h1>Post</h1><img src="seal.png" alt="">',
      );
      writeFileSync(
        join(dir, 'site', 'note.html'),
        '<p>Signed</p><img src="stamp.png" alt="">',
      );
      writeFileSync(join(dir, 'site', 'gruss.html'), latin1);
      writeFileSync(
        join(dir, 'site', 'escape.html'),
        '<img src="../secret.png" alt="">',
      );

      const post = structured(
        await local.client.callTool({
          name: 'convert_to_pdf',
          arguments: { path: join(dir, 'site', 'post.html') },
        }),
      );
      const body = api.calls.at(-1)?.body as Record<string, unknown>;
      expect(body).toMatchObject({
        output: 'pdf',
        filename: 'post.pdf',
        meta: { source: 'mcp' },
      });
      expect(body).not.toHaveProperty('settings');
      expect(body['html']).toContain('data:image/png;base64,iVBORw==');
      expect(body['html']).not.toContain('css/site.css');
      // a complete document does not reach the file library: a name with no file is a note
      expect(post['notes']).toEqual([
        expect.stringMatching(
          /^seal\.png has no file beside the document, and a complete document does not reach the file library/,
        ),
      ]);

      const note = structured(
        await local.client.callTool({
          name: 'convert_to_pdf',
          arguments: { path: join(dir, 'site', 'note.html') },
        }),
      );
      expect(note['notes']).toEqual([
        expect.stringMatching(
          /^stamp\.png has no file beside the document, so the render looks for it in the workspace's file library/,
        ),
      ]);

      // the server on the user's machine reads the old charsets, and says that it guessed
      const greeted = structured(
        await local.client.callTool({
          name: 'convert_to_pdf',
          arguments: { path: join(dir, 'site', 'gruss.html') },
        }),
      );
      expect((api.calls.at(-1)?.body as { html: string }).html).toBe(
        '<p>Grüße</p>',
      );
      expect(greeted['notes']).toEqual([
        expect.stringMatching(/was read as windows-1252/),
      ]);

      const before = api.calls.length;
      const escaped = await local.client.callTool({
        name: 'convert_to_pdf',
        arguments: { path: join(dir, 'site', 'escape.html') },
      });
      expect(escaped.isError).toBe(true);
      expect(JSON.stringify(escaped.content)).toMatch(
        /lies outside the document's folder/,
      );
      expect(api.calls.length).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await local.close();
    }
  });

  it('prints a web page by its address after checking it as the API would (plan 40)', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const posted = () =>
      api.calls
        .filter((c) => c.path === '/v1/renders' && c.method === 'POST')
        .at(-1)?.body;

    const printed = structured(
      await client.callTool({
        name: 'url_to_pdf',
        arguments: {
          url: 'https://example.com/pricing',
          paper: 'Letter',
          wait_for_selector: '#plans',
          settings: {
            margin: { top: '12mm' },
            paper: { format: 'A3', landscape: true },
            footer: null,
          },
        },
      }),
    );
    expect(printed).toMatchObject({
      id: 'rnd_1',
      download_url: 'https://cdn.test/o/x.pdf',
    });
    expect(posted()).toEqual({
      url: 'https://example.com/pricing',
      output: 'pdf',
      settings: {
        margin: { top: '12mm' },
        // the named paper goes over settings.paper.format and keeps its landscape
        paper: { format: 'Letter', landscape: true },
        footer: null,
        waitFor: { selector: '#plans' },
      },
      filename: 'pricing.pdf',
      meta: { source: 'mcp' },
    });

    // a picture of the whole page, which comes back for the agent to look at
    const shot = await client.callTool({
      name: 'url_to_pdf',
      arguments: {
        url: 'https://example.com/card',
        output: 'png',
        full_page: true,
      },
    });
    expect(posted()).toEqual({
      url: 'https://example.com/card',
      output: 'png',
      settings: { image: { fullPage: true } },
      filename: 'card.png',
      meta: { source: 'mcp' },
    });
    expect(shot.content).toContainEqual({
      type: 'image',
      data: expect.any(String),
      mimeType: 'image/png',
    });

    const before = api.calls.length;
    for (const [url, words] of [
      ['http://example.com/', /only https pages are rendered/],
      ['https://user:secret@example.com/', /user name or password/],
      ['ftp://example.com/page', /no web page/],
      [
        'https://localhost:3000/invoice',
        /localhost is a local or private host, which the render service cannot reach; pass the page's HTML to render instead/,
      ],
    ] as const) {
      const refused = await client.callTool({
        name: 'url_to_pdf',
        arguments: { url },
      });
      expect(refused.isError, url).toBe(true);
      expect(JSON.stringify(refused.content), url).toMatch(words);
    }
    const sized = await client.callTool({
      name: 'url_to_pdf',
      arguments: { url: 'https://example.com/', output: 'jpg', paper: 'A4' },
    });
    expect(JSON.stringify(sized.content)).toMatch(
      /paper and landscape are for a PDF/,
    );
    const whole = await client.callTool({
      name: 'url_to_pdf',
      arguments: { url: 'https://example.com/', full_page: true },
    });
    expect(JSON.stringify(whole.content)).toMatch(/full_page is for a picture/);
    expect(api.calls.length).toBe(before);
    await close();

    // on the user's machine, the way to a page of its own is the HTML file
    const local = await connectedClient(api.fetchImpl, true);
    const mine = await local.client.callTool({
      name: 'url_to_pdf',
      arguments: { url: 'http://localhost:4321/invoice' },
    });
    expect(JSON.stringify(mine.content)).toMatch(
      /save the page as HTML and pass its path to convert_to_pdf/,
    );
    expect(api.calls.length).toBe(before);
    await local.close();
  });

  it('passes settings to render and markdown_to_pdf, the named arguments over them (plan 40)', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    await client.callTool({
      name: 'render',
      arguments: {
        template: 'invoice',
        data: {},
        locale: 'de-DE',
        settings: { footer: null, locale: 'en-US', margin: { top: '30mm' } },
      },
    });
    expect(api.calls.at(-1)?.body).toEqual({
      template: 'invoice',
      data: {},
      locale: 'de-DE',
      // the API lets settings.locale win, so the named locale is written into it
      settings: { footer: null, locale: 'de-DE', margin: { top: '30mm' } },
      meta: { source: 'mcp' },
    });

    await client.callTool({
      name: 'markdown_to_pdf',
      arguments: {
        markdown: '# Notes',
        theme: 'none',
        settings: {
          markdown: { breaks: true, theme: 'document' },
          pdf: { outline: false, pdfa: '2b' },
          footer: null,
        },
      },
    });
    expect(api.calls.at(-1)?.body).toEqual({
      markdown: '# Notes',
      output: 'pdf',
      settings: {
        markdown: { breaks: true, theme: 'none' },
        // no outline argument, so settings.pdf.outline holds over the tool's default
        pdf: { outline: false, pdfa: '2b' },
        footer: null,
      },
      filename: 'document.pdf',
      meta: { source: 'mcp' },
    });
    await client.callTool({
      name: 'markdown_to_pdf',
      arguments: {
        markdown: '# Notes',
        outline: true,
        settings: { pdf: { outline: false } },
      },
    });
    expect((api.calls.at(-1)?.body as { settings: unknown }).settings).toEqual({
      pdf: { outline: true },
    });
    await close();
  });

  it('reads a form, fills it by its names, and hands a drawn page back as a picture (plan 30)', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const pdf = Buffer.from('%PDF-1.7 form').toString('base64');
    const info = structured(
      await client.callTool({
        name: 'get_pdf_info',
        arguments: { file_base64: pdf, file_name: 'antrag.pdf' },
      }),
    );
    expect(info).toMatchObject({
      page_count: 1,
      form: { type: 'acroform', fields: [{ name: 'customer.name' }] },
    });
    expect(
      ((api.calls.at(-1)?.body as FormData).get('file') as File).name,
    ).toBe('antrag.pdf');

    const filled = structured(
      await client.callTool({
        name: 'fill_pdf_form',
        arguments: {
          source: 'antrag.pdf',
          fields: { 'customer.name': 'Erika Mustermann', newsletter: true },
          flatten: true,
        },
      }),
    );
    expect(filled).toMatchObject({
      id: 'rnd_fill',
      output: 'pdf',
      form: { filled: 1, warnings: [{ field: 'total' }] },
    });
    expect(api.calls.at(-1)?.body).toEqual({
      source: 'antrag.pdf',
      fields: { 'customer.name': 'Erika Mustermann', newsletter: true },
      flatten: true,
      meta: { source: 'mcp' },
    });
    expect(
      (
        await client.callTool({
          name: 'fill_pdf_form',
          arguments: { source: 'antrag.pdf' },
        })
      ).isError,
    ).toBe(true);

    // one page drawn: the agent gets the picture itself beside the link
    const page = await client.callTool({
      name: 'pdf_to_image',
      arguments: { source: 'rnd_contract', pages: '2', dpi: 72 },
    });
    expect(structured(page)).toMatchObject({
      id: 'rnd_toimage',
      output: 'png',
    });
    expect(page.content).toContainEqual({
      type: 'image',
      data: PNG_BASE64,
      mimeType: 'image/png',
    });
    expect(api.calls.find((c) => c.path === '/v1/pdf/to-image')?.body).toEqual({
      source: 'rnd_contract',
      pages: '2',
      dpi: 72,
      meta: { source: 'mcp' },
    });

    const parts = structured(
      await client.callTool({
        name: 'split_pdf',
        arguments: { source: 'rnd_contract', ranges: ['1', '2-'] },
      }),
    );
    expect(parts).toMatchObject({ id: 'rnd_split', output: 'zip' });
    expect(
      (
        await client.callTool({
          name: 'split_pdf',
          arguments: { source: 'rnd_contract', every: 1, ranges: ['1'] },
        })
      ).isError,
    ).toBe(true);
    expect(
      (await client.callTool({ name: 'compress_pdf', arguments: {} })).isError,
    ).toBe(true);
    await close();
  });

  it('redacts by rectangle and text, and names what a redaction left behind by number only (plan 30)', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const done = structured(
      await client.callTool({
        name: 'redact_pdf',
        arguments: {
          source: 'rnd_contract',
          regions: [{ page: 1, x: 52, y: 88, width: 200, height: 16 }],
          text: ['Max Mustermann'],
          fill: null,
        },
      }),
    );
    expect(done).toMatchObject({ id: 'rnd_redact', status: 'succeeded' });
    expect(api.calls.at(-1)?.body).toEqual({
      source: 'rnd_contract',
      regions: [{ page: 1, x: 52, y: 88, width: 200, height: 16 }],
      text: ['Max Mustermann'],
      fill: null,
      meta: { source: 'mcp' },
    });
    const left = await client.callTool({
      name: 'redact_pdf',
      arguments: { source: 'rnd_contract', text: ['Sticky Name'] },
    });
    expect(left.isError).toBe(true);
    const said = JSON.stringify(left.content);
    expect(said).toContain('redaction_incomplete');
    expect(said).toContain('\\"page\\": 2');
    expect(said).not.toContain('Sticky');
    expect(
      (
        await client.callTool({
          name: 'redact_pdf',
          arguments: { source: 'rnd_contract' },
        })
      ).isError,
    ).toBe(true);
    await close();

    // on the user's machine a PDF can come by its path
    const local = await connectedClient(api.fetchImpl, true);
    const dir = mkdtempSync(join(tmpdir(), 'formfeed-mcp-pdf-'));
    try {
      writeFileSync(join(dir, 'contract.pdf'), Buffer.from('%PDF-1.7'));
      const redacted = structured(
        await local.client.callTool({
          name: 'redact_pdf',
          arguments: { path: join(dir, 'contract.pdf'), text: ['Erika'] },
        }),
      );
      expect(redacted['id']).toBe('rnd_redact');
      const form = api.calls.at(-1)?.body as FormData;
      expect((form.get('file') as File).name).toBe('contract.pdf');
      expect(form.get('text')).toBe('["Erika"]');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await local.close();
    }
  });

  it('turns Markdown into a PDF, and on the user machine a file with its pictures (plan 29)', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const { tools } = await client.listTools();
    const hosted = tools.find((t) => t.name === 'markdown_to_pdf')
      ?.inputSchema as { properties: object; required?: string[] };
    // the hosted server reads no files: the text is required and there is no path
    expect(Object.keys(hosted.properties)).not.toContain('path');
    expect(hosted.required).toContain('markdown');

    const made = structured(
      await client.callTool({
        name: 'markdown_to_pdf',
        arguments: {
          markdown: '# Quarterly report\n\nRevenue rose.',
          title: 'Q3 report',
          theme: 'none',
          css: 'h1 { color: teal }',
          paper: 'Letter',
          landscape: true,
          pdf_ua: true,
        },
      }),
    );
    expect(made).toMatchObject({
      id: 'rnd_1',
      download_url: 'https://cdn.test/o/x.pdf',
    });
    expect(api.calls.at(-1)).toMatchObject({
      method: 'POST',
      path: '/v1/renders',
    });
    expect(api.calls.at(-1)?.body).toEqual({
      markdown: '# Quarterly report\n\nRevenue rose.',
      output: 'pdf',
      settings: {
        markdown: { theme: 'none', css: 'h1 { color: teal }' },
        paper: { format: 'Letter', landscape: true },
        pdf: { outline: true, ua: true, metadata: { title: 'Q3 report' } },
      },
      filename: 'document.pdf',
      meta: { source: 'mcp' },
    });

    // the defaults: bookmarks on, nothing else set
    await client.callTool({
      name: 'markdown_to_pdf',
      arguments: { markdown: '# Notes', filename: 'notes.pdf' },
    });
    expect(api.calls.at(-1)?.body).toEqual({
      markdown: '# Notes',
      output: 'pdf',
      settings: { pdf: { outline: true } },
      filename: 'notes.pdf',
      meta: { source: 'mcp' },
    });
    // formulas are typeset where the agent says the text holds them (plan 33)
    await client.callTool({
      name: 'markdown_to_pdf',
      arguments: { markdown: 'Energy $E=mc^2$', math: true },
    });
    expect(api.calls.at(-1)?.body).toMatchObject({
      settings: { markdown: { math: true }, pdf: { outline: true } },
    });
    // and diagrams drawn where it wrote a mermaid fence
    await client.callTool({
      name: 'markdown_to_pdf',
      arguments: { markdown: '```mermaid\npie\n```', diagrams: true },
    });
    expect(api.calls.at(-1)?.body).toMatchObject({
      settings: { markdown: { diagrams: true }, pdf: { outline: true } },
    });
    await close();

    const local = await connectedClient(api.fetchImpl, true);
    const dir = mkdtempSync(join(tmpdir(), 'formfeed-mcp-md-'));
    try {
      mkdirSync(join(dir, 'docs'));
      writeFileSync(
        join(dir, 'docs', 'logo.png'),
        Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      );
      writeFileSync(join(dir, 'secret.png'), Buffer.from([0x89]));
      writeFileSync(
        join(dir, 'docs', 'report.md'),
        '# Report\n\n![Logo](logo.png) ![Seal](seal.png)\n',
      );
      writeFileSync(join(dir, 'docs', 'escape.md'), '![x](../secret.png)');
      await local.client.callTool({
        name: 'markdown_to_pdf',
        arguments: { path: join(dir, 'docs', 'report.md') },
      });
      expect(api.calls.at(-1)?.body).toMatchObject({
        markdown:
          '# Report\n\n![Logo](data:image/png;base64,iVBORw==) ![Seal](seal.png)\n',
        filename: 'report.pdf',
      });
      const calls = api.calls.length;
      const escaped = await local.client.callTool({
        name: 'markdown_to_pdf',
        arguments: { path: join(dir, 'docs', 'escape.md') },
      });
      expect(escaped.isError).toBe(true);
      expect(JSON.stringify(escaped.content)).toMatch(
        /outside the document's folder/,
      );
      const both = await local.client.callTool({
        name: 'markdown_to_pdf',
        arguments: { path: join(dir, 'docs', 'report.md'), markdown: '# A' },
      });
      expect(both.isError).toBe(true);
      expect(api.calls.length).toBe(calls);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await local.close();
    }
  });

  it('lists templates, infers the schema and validates html offline', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const list = structured(
      await client.callTool({
        name: 'list_templates',
        arguments: { kind: 'pdf' },
      }),
    );
    expect(list['templates']).toEqual([
      expect.objectContaining({
        slug: 'invoice',
        engine: 'jinja2',
        published_version: 2,
      }),
    ]);

    const schema = structured(
      await client.callTool({
        name: 'get_template_schema',
        arguments: { template: 'invoice' },
      }),
    );
    expect(schema['schema']).toMatchObject({
      type: 'object',
      properties: { invoice: { type: 'object' } },
    });
    expect(schema['sample_data']).toEqual({ invoice: { number: 5 } });

    const invalid = structured(
      await client.callTool({
        name: 'validate_template',
        arguments: {
          html: '<p>{{ x | nope }}</p>',
          engine: 'liquid',
          data: {},
        },
      }),
    );
    expect(invalid['ok']).toBe(false);
    expect(JSON.stringify(invalid['diagnostics'])).toMatch(/nope/);
    // validation never called the render API
    expect(api.calls.some((c) => c.path === '/v1/renders')).toBe(false);
    await close();
  });

  it('validates a stored template through the API, which checks the data against its schema', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const valid = structured(
      await client.callTool({
        name: 'validate_template',
        arguments: { template: 'invoice', data: { invoice: { vat_rate: 19 } } },
      }),
    );
    expect(valid).toEqual({
      ok: true,
      template: { id: 'tpl_1', slug: 'invoice', version: 2 },
      diagnostics: [],
    });
    expect(
      api.calls.find((c) => c.path === '/v1/templates/invoice/validate')?.body,
    ).toEqual({ version: 'published', data: { invoice: { vat_rate: 19 } } });

    // a rate written the way an invoice prints it passes the name check; the schema knows better
    const typed = structured(
      await client.callTool({
        name: 'validate_template',
        arguments: {
          template: 'invoice',
          data: { invoice: { vat_rate: '19 %' } },
        },
      }),
    );
    expect(typed).toMatchObject({
      ok: false,
      diagnostics: [
        {
          severity: 'error',
          code: 'data-validation',
          path: 'data.invoice.vat_rate',
          message: 'data.invoice.vat_rate: must be number',
        },
      ],
    });

    // nothing published yet: the latest version, as render and get_template_schema do
    const draft = structured(
      await client.callTool({
        name: 'validate_template',
        arguments: { template: 'draft' },
      }),
    );
    expect(draft).toMatchObject({ ok: true, template: { version: 1 } });

    // Word and PowerPoint findings keep their part and paragraph
    const office = structured(
      await client.callTool({
        name: 'validate_template',
        arguments: { template: 'offer' },
      }),
    );
    expect(office['diagnostics']).toEqual([
      {
        severity: 'error',
        code: 'unknown-filter',
        message: 'Unknown filter or helper "nope"',
        part: 'word/document.xml',
        paragraph: 2,
      },
    ]);
    expect(api.calls.some((c) => c.path === '/v1/renders')).toBe(false);
    await close();
  });

  it('reads the source of a template and saves a change as a draft, never published (spec 10 §3.2)', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const posts = (path: string) =>
      api.calls.filter((c) => c.method === 'POST' && c.path === path);

    // the newest version by default, which a change builds on, with its checksum
    const source = structured(
      await client.callTool({
        name: 'get_template_source',
        arguments: { template: 'invoice' },
      }),
    );
    expect(source).toMatchObject({
      template: {
        id: 'tpl_1',
        slug: 'invoice',
        kind: 'pdf',
        engine: 'jinja2',
        published_version: 2,
      },
      version: { number: 2, checksum: 'c' },
      html: version.html,
      css: '',
      settings: {},
      sample_data: version.sample_data,
      data_sets: {},
      partials: {},
    });
    expect(
      api.calls.some((c) => c.path === '/v1/templates/invoice/versions/latest'),
    ).toBe(true);

    // a change keeps the parts it does not name, says what it is, and is not published
    const saved = await client.callTool({
      name: 'save_template',
      arguments: {
        template: 'invoice',
        base_checksum: 'c',
        css: 'tr:nth-child(even) { background: #f4f4f5 }',
        change_note: 'Zebra rows in the line items',
      },
    });
    expect(saved.isError).toBeFalsy();
    expect(posts('/v1/templates/invoice/versions')[0]?.body).toEqual({
      html: version.html,
      css: 'tr:nth-child(even) { background: #f4f4f5 }',
      head: '',
      settings: {},
      sample_data: version.sample_data,
      data_schema: null,
      i18n: null,
      change_note: 'Zebra rows in the line items',
      base_checksum: 'c',
      publish: false,
    });
    expect(structured(saved)).toMatchObject({
      template: { slug: 'invoice', published_version: 2 },
      version: { number: 3, status: 'draft', checksum: 'c3' },
      ok: true,
      diagnostics: [],
      review_url:
        'https://app.formfeed.dev/o/fennlor/w/production/templates/invoice',
    });
    // the check is of the draft just saved, not of what renders use
    expect(posts('/v1/templates/invoice/validate')[0]?.body).toEqual({
      version: '3',
    });

    // a version the agent did not read, or none, saves nothing
    for (const args of [
      { base_checksum: 'stale', change_note: 'x', html: '<p>x</p>' },
      { change_note: 'x', html: '<p>x</p>' },
    ]) {
      const refused = await client.callTool({
        name: 'save_template',
        arguments: { template: 'invoice', ...args },
      });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain('get_template_source');
    }
    expect(posts('/v1/templates/invoice/versions')).toHaveLength(1);

    // a new template's version 1 is a draft too
    const created = await client.callTool({
      name: 'save_template',
      arguments: {
        new_template: {
          slug: 'agent-invoice',
          name: 'Agent invoice',
          kind: 'pdf',
          engine: 'jinja2',
        },
        html: '<p>{{ number }}</p>',
        sample_data: { number: 1 },
        change_note: 'First draft',
      },
    });
    expect(posts('/v1/templates')[0]?.body).toEqual({
      slug: 'agent-invoice',
      name: 'Agent invoice',
      kind: 'pdf',
      engine: 'jinja2',
      html: '<p>{{ number }}</p>',
      sample_data: { number: 1 },
      change_note: 'First draft',
      publish: false,
    });
    expect(structured(created)).toMatchObject({
      template: { slug: 'agent-invoice', published_version: null },
      version: { number: 1, status: 'draft', checksum: 'n1' },
    });

    // a Word template is a document, and the gateway's refusal reaches the agent with its reason
    const word = await client.callTool({
      name: 'save_template',
      arguments: { template: 'offer', base_checksum: 'c', change_note: 'x' },
    });
    expect(word.isError).toBe(true);
    expect(JSON.stringify(word.content)).toContain('Word template');
    const locked = await client.callTool({
      name: 'save_template',
      arguments: { template: 'locked', base_checksum: 'c', change_note: 'x' },
    });
    expect(locked.isError).toBe(true);
    expect(JSON.stringify(locked.content)).toContain('Connected agents');

    // nothing anywhere published or moved a channel
    expect(
      api.calls.some(
        (c) => c.path.endsWith('/publish') || c.path.includes('/channels'),
      ),
    ).toBe(false);

    // and validate_template checks a named version, such as the draft
    const draft = structured(
      await client.callTool({
        name: 'validate_template',
        arguments: { template: 'invoice', version: 'latest' },
      }),
    );
    expect(draft).toMatchObject({ ok: true, template: { version: 1 } });
    expect(posts('/v1/templates/invoice/validate').at(-1)?.body).toEqual({
      version: 'latest',
    });
    await close();
  });

  it('keeps the design of the visual editor when an agent’s settings leave it out (plan 16 §4.5)', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const save = async (args: Record<string, unknown>) => {
      const saved = await client.callTool({
        name: 'save_template',
        arguments: {
          template: 'banner',
          base_checksum: 'b',
          change_note: 'x',
          ...args,
        },
      });
      expect(saved.isError).toBeFalsy();
    };
    const square = { width: 1080, height: 1080 };
    const theirs = { version: 1, layers: [], output: '0e9b47d1' };

    // a new size, the design left out: the design of the version read goes along
    await save({ settings: { image: square } });
    // a design the agent sends is the agent's
    await save({ settings: { image: square, design: theirs } });
    // settings left out are the version's, design and all
    await save({ html: '<h1>{{ title }}</h1>' });
    expect(
      api.calls
        .filter(
          (c) =>
            c.method === 'POST' && c.path === '/v1/templates/banner/versions',
        )
        .map((c) => (c.body as { settings: unknown }).settings),
    ).toEqual([
      { image: square, design: bannerSettings.design },
      { image: square, design: theirs },
      bannerSettings,
    ]);
    await close();
  });

  it('renders and reports API problems as tool errors', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl);
    const render = await client.callTool({
      name: 'render',
      arguments: {
        template: 'invoice',
        data: { invoice: { number: 7 } },
        output: 'pdf',
      },
    });
    expect(structured(render)).toMatchObject({
      id: 'rnd_1',
      status: 'succeeded',
      download_url: 'https://cdn.test/o/x.pdf',
    });
    const request = api.calls.find((c) => c.path === '/v1/renders');
    expect(request?.body).toMatchObject({
      template: 'invoice',
      data: { invoice: { number: 7 } },
      output: 'pdf',
      meta: { source: 'mcp' },
    });

    const missing = await client.callTool({
      name: 'get_template_schema',
      arguments: { template: 'nope' },
    });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing.content)).toMatch(/template_not_found/);
    await close();
  });

  it('hands an image back as a picture the agent can look at, and a large one or a PDF as its link', async () => {
    const { client, close } = await connectedClient(fakeApi().fetchImpl);
    const kinds = (r: { content?: unknown }) =>
      (r.content as Array<{ type: string }>).map((c) => c.type);

    const card = await client.callTool({
      name: 'render',
      arguments: { template: 'card', data: { title: 'Launch' } },
    });
    expect(structured(card)).toMatchObject({
      id: 'rnd_card',
      download_url: 'https://cdn.test/o/card.png',
    });
    expect(card.content).toEqual([
      expect.objectContaining({ type: 'text' }),
      { type: 'image', data: PNG_BASE64, mimeType: 'image/png' },
    ]);

    // past the limit the link is enough; a PDF has no picture to show
    const poster = await client.callTool({
      name: 'render',
      arguments: { template: 'poster', data: {} },
    });
    expect(kinds(poster)).toEqual(['text']);
    expect(structured(poster)).toMatchObject({ id: 'rnd_poster' });
    const invoice = await client.callTool({
      name: 'render',
      arguments: { template: 'invoice', data: { invoice: { number: 7 } } },
    });
    expect(kinds(invoice)).toEqual(['text']);
    await close();
  });

  it('starts without a key: the offline tools work, the others say how to get one', async () => {
    const api = fakeApi();
    const { client, close } = await connectedClient(api.fetchImpl, false, null);
    expect(client.getInstructions()).toMatch(/^No API key is set/);

    const invoice = await client.callTool({
      name: 'check_invoice',
      arguments: { invoice: {} },
    });
    expect(structured(invoice).ok).toBe(false);
    const html = await client.callTool({
      name: 'validate_template',
      arguments: { html: '<p>{{ a }}</p>', engine: 'jinja2', data: { a: 1 } },
    });
    expect(structured(html).ok).toBe(true);

    for (const [name, args] of [
      ['list_templates', {}],
      ['render', { html: '<p>x</p>' }],
      ['validate_template', { template: 'invoice' }],
      ['get_template_source', { template: 'invoice' }],
      [
        'save_template',
        { template: 'invoice', base_checksum: 'c', change_note: 'x' },
      ],
      ['get_workspace', {}],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect([name, result.isError]).toEqual([name, true]);
      expect(JSON.stringify(result.content)).toContain('FORMFEED_API_KEY');
    }
    // nothing was sent anywhere
    expect(api.calls).toHaveLength(0);
    await close();
  });

  it('hands on the verdict of a template that declares PDF/UA-1, and the rules of a strict render that failed', async () => {
    const { client, close } = await connectedClient(fakeApi().fetchImpl);
    // a render that did not ask says nothing about it
    expect(
      structured(
        await client.callTool({
          name: 'render',
          arguments: { template: 'invoice' },
        }),
      ),
    ).not.toHaveProperty('accessibility');
    const reported = structured(
      await client.callTool({
        name: 'render',
        arguments: { template: 'bescheid' },
      }),
    );
    expect(reported).toMatchObject({
      id: 'rnd_2',
      status: 'succeeded',
      accessibility: {
        standard: 'PDF/UA-1',
        conformant: false,
        failures: [{ rule: '7.4.2-1', elements: ['<h3>'] }],
      },
    });

    // strict: no file, and an agent that is to fix the template needs the rule and the element, not only the count
    const failed = await client.callTool({
      name: 'render',
      arguments: { template: 'streng' },
    });
    expect(failed.isError).toBe(true);
    const said = (failed.content as Array<{ text: string }>)[0]!.text;
    expect(said.startsWith('pdfua_validation_failed: ')).toBe(true);
    expect(JSON.parse(said.slice(said.indexOf('\n') + 1))).toMatchObject({
      accessibility: {
        check: 'strict',
        failures: [
          { rule: '7.4.2-1', code: 'heading-order', elements: ['<h3>'] },
        ],
      },
    });
    await close();
  });

  it('hands on the verdict of a template that declares PDF/A, and the rules of a file that failed (plan 26)', async () => {
    const { client, close } = await connectedClient(fakeApi().fetchImpl);
    expect(
      structured(
        await client.callTool({
          name: 'render',
          arguments: { template: 'invoice' },
        }),
      ),
    ).not.toHaveProperty('pdfa');
    expect(
      structured(
        await client.callTool({
          name: 'render',
          arguments: { template: 'archiv' },
        }),
      ),
    ).toMatchObject({
      id: 'rnd_7',
      pdfa: { standard: 'PDF/A-2b', conformant: true },
    });
    const failed = await client.callTool({
      name: 'render',
      arguments: { template: 'archiv-cjk' },
    });
    expect(failed.isError).toBe(true);
    const said = (failed.content as Array<{ text: string }>)[0]!.text;
    expect(said.startsWith('pdfa_validation_failed: ')).toBe(true);
    expect(JSON.parse(said.slice(said.indexOf('\n') + 1))).toMatchObject({
      pdfa: { conformant: false, messages: [{ rule: '6.2.11.5-1' }] },
    });
    await close();
  });

  it('checks an e-invoice offline, renders one, and names the fields of a refused one', async () => {
    const { calls, fetchImpl } = fakeApi();
    const { client, close } = await connectedClient(fetchImpl);
    const invoice = invoiceSkeleton('2026-10-09');

    // offline: the engine's own check, nothing sent
    const before = calls.length;
    expect(
      structured(
        await client.callTool({
          name: 'check_invoice',
          arguments: { invoice },
        }),
      ),
    ).toEqual({ ok: true, problems: [] });
    const wrong = structured(
      await client.callTool({
        name: 'check_invoice',
        arguments: {
          invoice: { ...invoice, totals: { ...invoice.totals, due: '1.00' } },
        },
      }),
    );
    expect(wrong['ok']).toBe(false);
    expect(wrong['problems']).toEqual([
      expect.objectContaining({
        path: '_invoice.totals.due',
        rule: 'BR-CO-16',
      }),
    ]);
    expect(calls.length).toBe(before);

    // true asks for the defaults, and the render hands on the validator's report
    const made = structured(
      await client.callTool({
        name: 'render',
        arguments: {
          template: 'rechnung',
          data: { _invoice: invoice },
          einvoice: true,
        },
      }),
    );
    expect(calls.at(-1)?.body).toMatchObject({
      template: 'rechnung',
      data: { _invoice: { number: invoice.number } },
      post: { einvoice: {} },
    });
    expect(made['einvoice']).toMatchObject({
      validation: { valid: true, pdfa: 'PDF/A-3b' },
    });
    await client.callTool({
      name: 'render',
      arguments: {
        template: 'rechnung',
        data: { _invoice: invoice },
        einvoice: { profile: 'basic', xml: 'both' },
      },
    });
    expect(calls.at(-1)?.body).toMatchObject({
      post: { einvoice: { profile: 'basic', xml: 'both' } },
    });

    // a refusal names the field and the rule, which is what an agent corrects the block with
    const refused = await client.callTool({
      name: 'render',
      arguments: {
        template: 'falsch',
        data: { _invoice: invoice },
        einvoice: true,
      },
    });
    expect(refused.isError).toBe(true);
    const said = (refused.content as Array<{ text: string }>)[0]!.text;
    expect(said).toContain('einvoice_data_invalid');
    expect(said).toContain('data._invoice.totals.due');
    expect(said).toContain('BR-CO-16');

    // rules that stopped carry the report too, which tells the agent there is nothing to correct
    const stopped = await client.callTool({
      name: 'render',
      arguments: {
        template: 'gestoppt',
        data: { _invoice: invoice },
        einvoice: true,
      },
    });
    expect(stopped.isError).toBe(true);
    const told = (stopped.content as Array<{ text: string }>)[0]!.text;
    expect(told.startsWith('einvoice_validator_error: ')).toBe(true);
    expect(told).toContain('its rules stopped before they finished.');
    await close();
  });

  it('serves Streamable HTTP with the key from the bearer header', async () => {
    const keys: string[] = [];
    const api = fakeApi(keys);
    const handle = await startHttp({ port: 0, fetch: api.fetchImpl });
    try {
      const unauthorised = await fetch(handle.url, { method: 'POST' });
      expect(unauthorised.status).toBe(401);
      const client = new Client({ name: 'http-test', version: '0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(handle.url), {
          requestInit: { headers: { authorization: 'Bearer ff_test_http' } },
        }),
      );
      const result = structured(
        await client.callTool({
          name: 'get_render',
          arguments: { id: 'rnd_1' },
        }),
      );
      expect(result['status']).toBe('succeeded');
      expect(keys).toContain('Bearer ff_test_http');
      await client.close();
    } finally {
      await handle.close();
    }
  });
});
