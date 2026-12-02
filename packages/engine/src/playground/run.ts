import {
  assembleVersion,
  renderVersionParts,
  type VersionSource,
} from '../lib/assemble';
import { layeredPartials } from '../lib/brand';
import {
  EngineSyntaxError,
  RenderError,
  RenderLimitError,
} from '../lib/errors';
import { defaultHelpers } from '../lib/helpers';
import { defaultLimits } from '../lib/limits';
import { stillDocument } from '../lib/preview';
import type { RenderContext } from '../lib/types';
import type { PlaygroundFeatures } from './features';
import type {
  PlaygroundAnswer,
  PlaygroundError,
  PlaygroundRequest,
} from './protocol';

/**
 * Renders one request of the playground (plan 38): the version's parts with its engine, then the
 * document and the sheet around it. It never throws: a failure is data too. It does not go through
 * the template sandbox's `runSandbox`, which brings the Word and PowerPoint renderer and the Markdown
 * source along, a third of the bundle for nothing this page shows. A frame that holds Tailwind's compiler
 * or Chart.js (`features`) adds the stylesheet and draws the charts as pictures; without them a template
 * renders as before.
 */
export async function runPlayground(
  request: PlaygroundRequest,
  features: PlaygroundFeatures = {},
): Promise<PlaygroundAnswer> {
  const started = performance.now();
  const { id, version, data, context } = request;
  const ctx: RenderContext = {
    locale: context.locale,
    timezone: context.timezone,
    currency: context.currency,
    i18n: context.i18n,
    partials: layeredPartials(undefined, undefined),
    helpers: defaultHelpers(),
    limits: { ...defaultLimits, ...context.limits },
  };
  try {
    const parts = await renderVersionParts(version, data, ctx);
    const extraCss =
      version.settings?.tailwind === true && features.tailwind
        ? await features.tailwind([
            parts.html,
            parts.headerHtml ?? '',
            parts.footerHtml ?? '',
          ])
        : undefined;
    const doc = assembleVersion(
      version,
      parts,
      {},
      'preview',
      extraCss ? { extraCss } : {},
    );
    if (request.paged) {
      // the pages frame lays it out; a chart has to be a picture before Paged.js clones it
      const assembled =
        features.charts && doc.document.includes('data-ff-chart')
          ? await features.charts(doc.document)
          : doc.document;
      return {
        id,
        ok: true,
        document: assembled,
        ms: performance.now() - started,
        draft: {
          document: assembled,
          headerHtml: doc.headerHtml,
          footerHtml: doc.footerHtml,
          settings: doc.settings as unknown as Record<string, unknown>,
        },
      };
    }
    const still = stillDocument({
      document: doc.document,
      headerHtml: doc.headerHtml,
      footerHtml: doc.footerHtml,
      settings: doc.settings,
      kind: version.kind ?? 'pdf',
    });
    const document =
      features.charts && still.includes('data-ff-chart')
        ? await features.charts(still)
        : still;
    return { id, ok: true, document, ms: performance.now() - started };
  } catch (e) {
    const error: PlaygroundError = {
      ...failure(e),
      part: await partOf(version, data, ctx),
    };
    return { id, ok: false, error, ms: performance.now() - started };
  }
}

function failure(e: unknown): Omit<PlaygroundError, 'part'> {
  if (e instanceof EngineSyntaxError)
    return {
      kind: 'syntax',
      message: e.message,
      line: e.line,
      column: e.column,
    };
  if (e instanceof RenderError)
    return {
      kind: 'runtime',
      message: e.message,
      line: e.line,
      column: e.column,
    };
  if (e instanceof RenderLimitError)
    return { kind: 'limit', message: e.message };
  return {
    kind: 'error',
    message: e instanceof Error ? e.message : String(e),
  };
}

/**
 * Whether the template itself fails, or its footer or title: the engine's errors name a line and not
 * a source, and a visitor edits the template only. Asked after a failure, never for a render that
 * worked.
 */
async function partOf(
  version: VersionSource,
  data: unknown,
  ctx: RenderContext,
): Promise<PlaygroundError['part']> {
  try {
    await renderVersionParts(
      { ...version, settings: { locale: version.settings?.locale } },
      data,
      ctx,
    );
    return 'other';
  } catch {
    return 'template';
  }
}
