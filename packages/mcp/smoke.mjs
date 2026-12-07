// Smoke test of the bundle: spawns dist/packages/mcp/bin/formfeed-mcp.mjs over stdio, completes the
// MCP handshake, lists the tools and runs the offline validator. No API is contacted (the base URL
// points at a closed port), so this runs in CI without a key.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/packages/mcp/bin/formfeed-mcp.mjs'],
  env: {
    ...process.env,
    FORMFEED_API_KEY: 'ff_test_smoke',
    FORMFEED_BASE_URL: 'http://127.0.0.1:9/v1',
  },
});
const client = new Client({ name: 'smoke', version: '0' });
await client.connect(transport);
const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
const expected = [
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
];
if (JSON.stringify(names) !== JSON.stringify(expected))
  throw new Error(`unexpected tools: ${names.join(', ')}`);
// the stdio server runs on the user's machine, so its convert tool reads local files
const convert = tools.find((t) => t.name === 'convert_to_pdf');
if (!convert?.inputSchema?.properties?.path)
  throw new Error('convert_to_pdf over stdio has no path parameter');
// and so does its e-invoice validator (plan 25 §9)
if (
  !tools.find((t) => t.name === 'validate_einvoice')?.inputSchema?.properties
    ?.path
)
  throw new Error('validate_einvoice over stdio has no path parameter');
// and so do the PDF tools of plan 30
for (const name of [
  'get_pdf_info',
  'split_pdf',
  'compress_pdf',
  'pdf_to_image',
  'redact_pdf',
  'fill_pdf_form',
])
  if (!tools.find((t) => t.name === name)?.inputSchema?.properties?.path)
    throw new Error(`${name} over stdio has no path parameter`);
// and its Markdown tool, with the pictures beside the file (plan 29)
if (
  !tools.find((t) => t.name === 'markdown_to_pdf')?.inputSchema?.properties
    ?.path
)
  throw new Error('markdown_to_pdf over stdio has no path parameter');
// the address check is bundled too (plan 40): a page on this machine is refused before anything is sent
const local = await client.callTool({
  name: 'url_to_pdf',
  arguments: { url: 'http://localhost:3000/invoice' },
});
if (!local.isError || !JSON.stringify(local.content).includes('convert_to_pdf'))
  throw new Error(`url_to_pdf took a local address: ${JSON.stringify(local)}`);
const result = await client.callTool({
  name: 'validate_template',
  arguments: {
    html: '<p>{{ a | money }}</p>',
    engine: 'jinja2',
    data: { a: 1 },
  },
});
if (result.structuredContent?.ok !== true)
  throw new Error(`validate_template failed: ${JSON.stringify(result)}`);
// the e-invoice check is bundled too: an empty block is refused with what is missing
const invoice = await client.callTool({
  name: 'check_invoice',
  arguments: { invoice: {} },
});
if (
  invoice.structuredContent?.ok !== false ||
  !invoice.structuredContent?.problems?.length
)
  throw new Error(`check_invoice failed: ${JSON.stringify(invoice)}`);
await client.close();

// without a key the server starts anyway: the offline tools work, the others say how to get a key
const keyless = new Client({ name: 'smoke', version: '0' });
await keyless.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: ['dist/packages/mcp/bin/formfeed-mcp.mjs'],
    env: {
      ...process.env,
      FORMFEED_API_KEY: '',
      FORMFEED_BASE_URL: 'http://127.0.0.1:9/v1',
    },
    stderr: 'ignore',
  }),
);
const offline = await keyless.callTool({
  name: 'check_invoice',
  arguments: { invoice: {} },
});
if (offline.structuredContent?.ok !== false)
  throw new Error(`check_invoice without a key: ${JSON.stringify(offline)}`);
const online = await keyless.callTool({
  name: 'list_templates',
  arguments: {},
});
if (
  !online.isError ||
  !JSON.stringify(online.content).includes('FORMFEED_API_KEY')
)
  throw new Error(`list_templates without a key: ${JSON.stringify(online)}`);
await keyless.close();
console.log(
  `formfeed-mcp smoke ok: ${names.length} tools, offline validation and invoice check work, also without a key`,
);
