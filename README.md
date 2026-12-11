# Formfeed packages

Client libraries, command line tools and integrations for [Formfeed](https://formfeed.dev/?utm_source=github), the API

[![Formfeed on StartupScores](https://startupscores.com/badge/formfeed.svg?style=shield&v=combo&theme=dark)](https://startupscores.com/open-source/formfeed)
for generating PDFs and images from templates. Documentation lives at
[docs.formfeed.dev](https://docs.formfeed.dev).

| Package                                                  | Registry                                                                     | What it is                                                                                                                                                                                                                             |
| -------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@formfeed/sdk`](packages/sdk-ts)                       | [npm](https://www.npmjs.com/package/@formfeed/sdk)                           | TypeScript client: renders, batches, templates, webhooks. No dependencies, Web APIs only                                                                                                                                               |
| [`formfeed`](packages/sdk-python)                        | [PyPI](https://pypi.org/project/formfeed/)                                   | Python client, sync and async                                                                                                                                                                                                          |
| [`formfeed/sdk`](packages/sdk-php)                       | [Packagist](https://packagist.org/packages/formfeed/sdk)                     | PHP client over any PSR-18 HTTP client                                                                                                                                                                                                 |
| [`formfeed/laravel`](packages/sdk-laravel)               | [Packagist](https://packagist.org/packages/formfeed/laravel)                 | Laravel package: settings from `.env`, the `Formfeed` facade, a webhook middleware and `Formfeed::fake()` for tests                                                                                                                    |
| [`github.com/formfeed-dev/formfeed-go`](packages/sdk-go) | [pkg.go.dev](https://pkg.go.dev/github.com/formfeed-dev/formfeed-go)         | Go client on the standard library alone, `context.Context` first, a `net/http` webhook handler                                                                                                                                         |
| [`formfeed`](packages/sdk-ruby)                          | [RubyGems](https://rubygems.org/gems/formfeed)                               | Ruby client on the standard library alone, Ruby 3.3 and newer                                                                                                                                                                          |
| [`dev.formfeed:formfeed`](packages/sdk-java)             | [Maven Central](https://central.sonatype.com/artifact/dev.formfeed/formfeed) | Java client for Java 11 and newer, over the JDK's HTTP client with Jackson                                                                                                                                                             |
| [`Formfeed`](packages/sdk-dotnet)                        | [NuGet](https://www.nuget.org/packages/Formfeed)                             | .NET client for .NET 10, .NET 8 and 9 and .NET Framework, async over an `HttpClient` of its own or yours                                                                                                                               |
| [`formfeed`](packages/cli)                               | [npm](https://www.npmjs.com/package/formfeed)                                | CLI: templates as files, offline preview and validation, renders through the API                                                                                                                                                       |
| [`@formfeed/engine`](packages/engine)                    | [npm](https://www.npmjs.com/package/@formfeed/engine)                        | The template engine (Jinja2, Liquid, Handlebars) the API and the editor use                                                                                                                                                            |
| [`@formfeed/devkit`](packages/devkit)                    | [npm](https://www.npmjs.com/package/@formfeed/devkit)                        | Template folders, project config and local rendering                                                                                                                                                                                   |
| [`@formfeed/testing`](packages/testing)                  | [npm](https://www.npmjs.com/package/@formfeed/testing)                       | Vitest and Jest matchers for templates                                                                                                                                                                                                 |
| [`@formfeed/mcp`](packages/mcp)                          | [npm](https://www.npmjs.com/package/@formfeed/mcp)                           | Model Context Protocol server for AI agents [![formfeed MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/formfeed-dev/formfeed/badges/score.svg)](https://glama.ai/mcp/servers/formfeed-dev/formfeed) |
| [`n8n-nodes-formfeed`](packages/n8n-nodes-formfeed)      | [npm](https://www.npmjs.com/package/n8n-nodes-formfeed)                      | n8n community node                                                                                                                                                                                                                     |

Every npm package is built and published from this repository by
[GitHub Actions](.github/workflows/release.yml) with
[provenance](https://docs.npmjs.com/generating-provenance-statements), the Python package with
[trusted publishing](https://docs.pypi.org/trusted-publishers/) and the Ruby gem with RubyGems'
[trusted publishing](https://guides.rubygems.org/trusted-publishing/), so each release can be traced
to the commit and workflow run it came from. The Java package goes to Maven Central from the same
workflow, signed with the project's GPG key and uploaded to the Central Portal, which has no trusted
publishing. The .NET package goes to NuGet by
[trusted publishing](https://learn.microsoft.com/en-us/nuget/nuget-org/trusted-publishing) without a
stored key, with Source Link to the commit it was built from. Packagist reads the PHP packages from
repositories of their
own, [formfeed-php](https://github.com/formfeed-dev/formfeed-php) and
[formfeed-laravel](https://github.com/formfeed-dev/formfeed-laravel), which are tagged with every
release. The Go module lives in a repository of its own as well,
[formfeed-go](https://github.com/formfeed-dev/formfeed-go), which is tagged with every release and
which Go's module proxy reads.

## Development

Node 22 or newer and pnpm (the version in `package.json`, `corepack enable` picks it up):

```bash
pnpm install
pnpm nx run-many -t lint test --exclude sdk-python,sdk-php,sdk-laravel,sdk-dotnet,sdk-java,sdk-go,sdk-ruby   # TypeScript packages
pnpm nx run-many -t bundle smoke                     # build, pack and try every npm package
pnpm nx run-many -t lint test -p sdk-php sdk-laravel   # PHP packages, in Docker
pnpm nx run-many -t lint test -p sdk-dotnet sdk-java sdk-go sdk-ruby   # .NET, Java, Go and Ruby, in Docker
cd packages/sdk-python && pip install pytest httpx pydantic && python -m pytest -q
```

This repository is generated from Formfeed's main repository, where the packages are developed
together with the API they talk to. See [CONTRIBUTING.md](CONTRIBUTING.md) for how issues and pull
requests are handled.

## Licence

MIT, see [LICENSE](LICENSE). Bundled third-party code keeps its own licence; the CLI and MCP packages
list it in `THIRD_PARTY_LICENSES.md`.
