import { readFileSync, realpathSync, statSync } from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import {
  HTML_TEXT_LIMIT,
  HtmlCharsetError,
  HtmlFileError,
  checkPageAddress,
  decodeHtml,
  defaultHelpers,
  defaultLimits,
  getEngine,
  inlineHtmlFiles,
  mergeSettings,
  pageFileName,
  type BrandContext,
  type EngineId,
  type HtmlFiles,
  type InlinedHtml,
  type PageAddressCheck,
  type PartialResolver,
  type RenderContext,
  type TemplateSettings,
} from '@formfeed/engine';
import { CliError, exitCodes } from './errors';
import {
  isObject,
  readSettingsFile,
  withPageOptions,
  type PageOptions,
} from './render-settings';

/**
 * HTML files and web pages from the command line (plan 40, decisions 6, 7, 8 and 10):
 * `formfeed pdf convert page.html` and `formfeed render invoice.html` send a file as the API's `html`
 * source with the files beside it inside it, and `formfeed pdf convert https://…` sends an address as
 * the `url` source, checked first by the rules the API holds every address to. The API never reads
 * this machine's disk, and never reaches a page on it.
 */

/** Whether a file is an HTML document the API prints with Chromium. */
export function isHtmlFile(path: string): boolean {
  return /\.html?$/i.test(path);
}

/** Whether a source is written as an address (a scheme and `//`), not as a file's path. */
export function isAddress(source: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(source.trim());
}

/** What to do with a page the API cannot fetch by its address. */
const SAVE_THE_PAGE =
  'save the page as HTML in the browser and convert the file, which sends the files beside it along (formfeed pdf convert page.html)';

/** Why an address is not sent, with what to do instead. */
function addressRefusal(
  check: Extract<PageAddressCheck, { ok: false }>,
  source: string,
): string {
  if (check.problem === 'private' || check.problem === 'credentials')
    return `${check.message}; ${SAVE_THE_PAGE}`;
  if (check.problem === 'scheme' && /^file:/i.test(source.trim()))
    return `${check.message}; give the file's path instead, such as page.html`;
  return check.message;
}

export interface AddressRequest {
  url: string;
  /** The file's name, taken from the address. */
  filename: string;
  settings: Record<string, unknown>;
}

/** The request for a web page by its address (`url`), refused before anything is sent. */
export function addressRequest(
  source: string,
  options: PageOptions & { settings?: string },
  cwd: string,
): AddressRequest {
  const checked = checkPageAddress(source);
  if (!checked.ok)
    throw new CliError(addressRefusal(checked, source), exitCodes.usage);
  return {
    url: checked.url.href,
    filename: pageFileName(checked.url),
    settings: withPageOptions(readSettingsFile(options.settings, cwd), options),
  };
}

/**
 * A source that is no file, no render id and no address. A host written without its scheme
 * (`localhost:3000/invoice`) is said to be one the API cannot reach.
 */
export function unknownSource(source: string, path: string): CliError {
  const checked = checkPageAddress(source);
  if (!checked.ok && checked.problem === 'private')
    return new CliError(
      `${checked.message}; ${SAVE_THE_PAGE}`,
      exitCodes.usage,
    );
  return new CliError(
    `No file ${path}, and ${source} is not a render id (rnd_…) or an https address`,
    exitCodes.usage,
  );
}

/** A size as people read it: megabytes from one, kilobytes below. */
const size = (characters: number) =>
  characters >= 1024 * 1024
    ? `${(characters / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`
    : `${Math.max(1, Math.ceil(characters / 1024))} kB`;

export interface HtmlText {
  text: string;
  /** Read as windows-1252 because it is not UTF-8 and names no charset (decision 8). */
  guessed: boolean;
}

/** An HTML file's text, decoded as a browser that opens it would. */
export function readHtmlFile(path: string): HtmlText {
  const name = basename(path);
  try {
    const decoded = decodeHtml(new Uint8Array(readFileSync(path)), { name });
    if (decoded.text.length > HTML_TEXT_LIMIT)
      throw new CliError(
        `${name} is ${size(decoded.text.length)}, more than the ${size(HTML_TEXT_LIMIT)} the API takes as html`,
        exitCodes.usage,
      );
    return { text: decoded.text, guessed: decoded.from === 'guess' };
  } catch (e) {
    if (e instanceof HtmlCharsetError)
      throw new CliError(e.message, exitCodes.usage);
    throw e;
  }
}

/** Whether `file` lies inside `root` (both real paths), not at it and not above it. */
function inside(root: string, file: string): boolean {
  const rest = relative(root, file);
  return (
    rest !== '' &&
    rest !== '..' &&
    !rest.startsWith(`..${sep}`) &&
    !isAbsolute(rest)
  );
}

/**
 * The files of a folder by their `/`-separated paths inside it. A file is read only when it lies
 * inside the folder after its links are followed, so a link placed in the folder cannot lead out
 * of it; anything else reads as no file.
 */
function folderFiles(root: string): HtmlFiles {
  return {
    async read(path) {
      let real: string;
      try {
        real = realpathSync(join(root, ...path.split('/')));
      } catch {
        return null;
      }
      if (!inside(root, real)) return null;
      return statSync(real, { throwIfNoEntry: false })?.isFile()
        ? new Uint8Array(readFileSync(real))
        : null;
    },
  };
}

export interface SentFiles extends InlinedHtml {
  /** What went along and what the file library is asked for, one line each. */
  notes: string[];
  /** What goes without a file, and a guessed charset. */
  warnings: string[];
}

/**
 * Takes the files beside an HTML document into it (decision 7): from the document's own folder, or
 * from `root` when given, which the document must lie inside, and never from above that folder.
 */
export async function sendAlong(
  html: string,
  path: string,
  options: { root?: string; guessed?: boolean },
  cwd: string,
): Promise<SentFiles> {
  const document = realpathSync(path);
  let root = dirname(document);
  if (options.root !== undefined) {
    const given = resolve(cwd, options.root);
    if (!statSync(given, { throwIfNoEntry: false })?.isDirectory())
      throw new CliError(`--root names no folder: ${given}`, exitCodes.usage);
    root = realpathSync(given);
    if (!inside(root, document))
      throw new CliError(
        `${path} does not lie inside --root ${given}`,
        exitCodes.usage,
      );
  }
  let sent: InlinedHtml;
  try {
    sent = await inlineHtmlFiles(html, folderFiles(root), {
      path: relative(root, document).split(sep).join('/'),
    });
  } catch (e) {
    if (e instanceof HtmlFileError)
      throw new CliError(`${basename(path)}: ${e.message}`, exitCodes.usage);
    throw e;
  }
  const warnings: string[] = [];
  if (options.guessed)
    warnings.push(
      `${basename(path)} names no charset and is not UTF-8, so it was read as windows-1252; check its special characters, or save it as UTF-8`,
    );
  for (const name of sent.missing)
    warnings.push(
      `${name} has no file beside the document, and a complete document does not reach the file library, so it loads nothing`,
    );
  for (const { path: name, reason } of sent.skipped)
    warnings.push(
      reason === 'document'
        ? `${name} is a document of its own (a frame, object, embed or SVG use) and was not sent, so it stays empty`
        : reason === 'imports'
          ? `${name} is a module script that imports other files: it went along, but the files it imports did not, so it will not run; bundle it into one file`
          : `${name} was not sent: only pictures, fonts, stylesheets and scripts go along`,
    );
  return {
    ...sent,
    notes: [
      ...sent.inlined.map((name) => `${name} sent along`),
      ...sent.library.map((name) => `${name} named in the file library`),
    ],
    warnings,
  };
}

/** What a command reports of the files in its JSON output. */
export const filesReport = (sent: SentFiles) => ({
  inlined: sent.inlined,
  library: sent.library,
  missing: sent.missing,
  skipped: sent.skipped,
});

export interface HtmlFileRequest {
  html: string;
  settings: Record<string, unknown>;
  sent: SentFiles;
}

/** The request for an HTML file as it is (`formfeed pdf convert page.html`). */
export async function htmlFileRequest(
  path: string,
  options: PageOptions & { settings?: string; root?: string },
  cwd: string,
): Promise<HtmlFileRequest> {
  const { text, guessed } = readHtmlFile(path);
  const settings = withPageOptions(
    readSettingsFile(options.settings, cwd),
    options,
  );
  const sent = await sendAlong(
    text,
    path,
    { root: options.root, guessed },
    cwd,
  );
  return { html: sent.html, settings, sent };
}

export interface TemplateFill {
  engine: EngineId;
  data: Record<string, unknown>;
  /** The request's settings: their header, footer and PDF metadata are filled with the data too. */
  settings: Record<string, unknown>;
  /** Where `asset()` leads: the workspace library's address, as for a project's template. */
  assetBaseUrl?: string;
  brand: BrandContext;
  partials: PartialResolver;
}

/** One finding of a template that could not be filled, in the form `formfeed validate` prints. */
export type FillFailure = (part: string, error: unknown) => CliError;

/**
 * A template file filled with its data (decision 10), as the render-worker fills a template's parts:
 * the document, then the header, the footer and the PDF metadata its settings hold, which the API
 * takes as they are with an `html` source. The document is not assembled: the worker assembles a
 * fragment with the file library's address and keeps a complete document whole.
 */
export async function fillTemplateFile(
  text: string,
  fill: TemplateFill,
  failure: FillFailure,
): Promise<{ html: string; settings: Record<string, unknown> }> {
  const engine = getEngine(fill.engine);
  const merged = mergeSettings(fill.settings as TemplateSettings);
  const ctx: RenderContext = {
    locale: merged.locale ?? 'en',
    timezone: merged.timezone ?? 'UTC',
    currency: merged.currency ?? 'EUR',
    partials: fill.partials,
    helpers: defaultHelpers(),
    limits: defaultLimits,
    assetBaseUrl: fill.assetBaseUrl,
    brand: fill.brand,
  };
  const render = async (source: string, part: string) => {
    try {
      return await engine.render(
        engine.compile(source, { name: part }),
        fill.data,
        ctx,
      );
    } catch (e) {
      throw failure(part, e);
    }
  };
  const html = await render(text, 'template');
  const settings: Record<string, unknown> = { ...fill.settings };
  for (const part of ['header', 'footer'] as const) {
    const section = settings[part];
    if (
      isObject(section) &&
      typeof section['html'] === 'string' &&
      section['html']
    )
      settings[part] = {
        ...section,
        html: await render(section['html'], `${part}.html`),
      };
  }
  const pdf = settings['pdf'];
  const metadata = isObject(pdf) ? pdf['metadata'] : undefined;
  if (isObject(pdf) && isObject(metadata)) {
    const filled: Record<string, unknown> = { ...metadata };
    for (const key of ['title', 'author', 'subject', 'keywords'])
      if (typeof metadata[key] === 'string' && metadata[key])
        filled[key] = await render(
          metadata[key] as string,
          `pdf.metadata.${key}`,
        );
    settings['pdf'] = { ...pdf, metadata: filled };
  }
  return { html, settings };
}

/** `--data <file>`: a JSON object of the template's data; an empty one without the option. */
export function readDataFile(
  name: string | undefined,
  cwd: string,
): Record<string, unknown> {
  if (!name) return {};
  const file = resolve(cwd, name);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile())
    throw new CliError(`No data file ${file}`, exitCodes.usage);
  let parsed: unknown;
  try {
    const text = readFileSync(file, 'utf8');
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    throw new CliError(
      `${file} is not JSON: ${e instanceof Error ? e.message : String(e)}`,
      exitCodes.usage,
    );
  }
  if (!isObject(parsed))
    throw new CliError(
      `${file} must hold a JSON object of data`,
      exitCodes.usage,
    );
  return parsed;
}
