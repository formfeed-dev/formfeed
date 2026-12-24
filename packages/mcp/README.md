# @formfeed/mcp

[![formfeed MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/formfeed-dev/formfeed/badges/score.svg)](https://glama.ai/mcp/servers/formfeed-dev/formfeed)

The Model Context Protocol server for
[Formfeed](https://formfeed.dev/?utm_source=npm&utm_content=mcp). It lets Claude, Cursor and other
AI agents create documents from your templates, check e-invoices and work on PDFs, with nineteen
tools:

- **Templates:** `list_templates`, `get_template_schema`, `get_template_source`, `validate_template`
  (free: the data against the template's schema, ad-hoc HTML offline) and `save_template` (a new
  template or a change as a draft, which a person publishes in Formfeed; needs `template:write` on the
  key, or the person's permission for a signed-in agent).
- **Rendering:** `render` (with `einvoice`, the PDF becomes a ZUGFeRD / Factur-X e-invoice; an image
  comes back as a picture the agent can look at) and `get_render`.
- **E-invoices:** `check_invoice` (free and offline: the `_invoice` block of a ZUGFeRD / Factur-X
  e-invoice against EN 16931) and `validate_einvoice` (which rules an e-invoice XML passed, by which
  validator: a render's stored report for free, or an XML Formfeed did not make, counted per day).
- **To PDF, on every plan:** `markdown_to_pdf` (a Markdown document; over stdio a file with the
  pictures beside it), `url_to_pdf` (a public web page by its `https` address, as a PDF or a picture;
  the one tool that reaches outside the workspace) and `convert_to_pdf` (an HTML file printed by
  Chromium, over stdio with the stylesheets, pictures and fonts beside it; Word, Excel, PowerPoint and
  OpenDocument from the Starter plan).
- **PDFs you already have** (a render, a library file or a PDF the agent hands over; over stdio a
  local file): `get_pdf_info` (pages, properties and the form's fields, free on every plan) and, from
  the Starter plan on, `fill_pdf_form` (by those field names), `redact_pdf` (text and areas removed
  from the file and checked), `split_pdf`, `compress_pdf` and `pdf_to_image` (a page comes back as a
  picture the agent can look at).
- **Workspace:** `get_workspace` (which workspace the server works in, and the units left).

## stdio (Claude Desktop, Cursor, Claude Code)

```json
{
  "mcpServers": {
    "formfeed": {
      "command": "npx",
      "args": ["-y", "@formfeed/mcp"],
      "env": { "FORMFEED_API_KEY": "ff_test_…" }
    }
  }
}
```

A test key renders for free (on the Free plan with a test mark); a live key consumes units.
Without `FORMFEED_API_KEY` the server starts too, with the offline checks only: `validate_template`
with `html` and `engine`, and `check_invoice`. `FORMFEED_REGION=us` or `FORMFEED_BASE_URL` select
another API host.

## Hosted (Streamable HTTP)

`https://mcp.formfeed.dev/mcp` takes `Authorization: Bearer ff_…`, or signs in with your Formfeed
account when no key is sent (OAuth; the client opens the browser, and you choose the workspace the
agent works in). `https://mcp.formfeed.dev/mcp/<workspace id>` pins another workspace for a signed-in
client. Self-host the same endpoint with `formfeed-mcp --http --port 8790`, plus `--auth-server <issuer>`
for OAuth sign-in against your own Supabase Auth.

Claude Code installs the hosted server together with two skills for writing and checking templates
as Formfeed's plugin, from [formfeed-dev/skills](https://github.com/formfeed-dev/skills):
<https://docs.formfeed.dev/devkit/coding-agents>

Documentation: <https://docs.formfeed.dev/integrations/mcp>
