import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PAPER_FORMATS, type PaperFormat } from '@formfeed/engine';
import { CliError } from './errors';

/**
 * Render settings from the command line (plans 29 and 40): a `--settings` file holds any of the API's
 * render settings, and the options that name one go over it, so the request says once what the
 * command asked for and the API refuses nothing the CLI could have refused first.
 */

export const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** A file's text, without the byte order mark an editor on Windows may write. */
export function readText(path: string): string {
  const text = readFileSync(path, 'utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** The JSON object a `--settings <file>` names; an empty one without the option. */
export function readSettingsFile(
  name: string | undefined,
  cwd: string,
): Record<string, unknown> {
  if (!name) return {};
  const file = resolve(cwd, name);
  if (!existsSync(file)) throw new CliError(`No settings file ${file}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readText(file));
  } catch (e) {
    throw new CliError(
      `${file} is not JSON: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (!isObject(parsed))
    throw new CliError(`${file} must hold a JSON object of render settings`);
  return parsed;
}

/** `--paper`: a paper size the API takes by name, written in any case. */
export function paperFormat(value: string): PaperFormat {
  const wanted = value.trim().toLowerCase();
  const found = PAPER_FORMATS.find((format) => format.toLowerCase() === wanted);
  if (!found)
    throw new CliError(
      `--paper is one of ${PAPER_FORMATS.join(', ')}, not ${value}; another size goes in --settings as paper.width and paper.height`,
    );
  return found;
}

/** The options that name a render setting of the page. */
export interface PageOptions {
  /** `--paper <format>`: `paper.format`. */
  paper?: string;
  /** `--landscape`: `paper.landscape`. */
  landscape?: boolean;
  /** `--page-ranges <ranges>`: `pageRanges`. */
  pageRanges?: string;
  /** `--wait-for <selector>`: `waitFor.selector`, for an HTML file and a web address. */
  waitFor?: string;
}

/** The page options over the settings; each replaces its own key, so the rest of its section stays. */
export function withPageOptions(
  settings: Record<string, unknown>,
  options: PageOptions,
): Record<string, unknown> {
  const out = { ...settings };
  if (options.paper !== undefined || options.landscape) {
    const paper = isObject(out['paper']) ? { ...out['paper'] } : {};
    if (options.paper !== undefined)
      paper['format'] = paperFormat(options.paper);
    if (options.landscape) paper['landscape'] = true;
    out['paper'] = paper;
  }
  if (options.pageRanges) out['pageRanges'] = options.pageRanges;
  if (options.waitFor !== undefined) {
    if (!options.waitFor.trim())
      throw new CliError(
        '--wait-for takes a CSS selector, such as "#chart canvas"',
      );
    const waitFor = isObject(out['waitFor']) ? { ...out['waitFor'] } : {};
    waitFor['selector'] = options.waitFor;
    out['waitFor'] = waitFor;
  }
  return out;
}
