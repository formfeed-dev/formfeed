// Builds the playground's engine frames (plan 38) from `src/playground/entry.ts`: one HTML document per
// frame of `PLAYGROUND_FRAMES` with the runtime inline, which the site serves under a policy of its own.
// It is built where it is used (`landing:playground`, which the site's build and dev server depend on) and
// never committed.
//
//   node packages/engine/scripts/build-playground.mjs [<output folder>]
//
// Without an argument it writes `dist/packages/engine/playground/engine-<frame>.html`.
//
// One engine a frame, and barcodes, charts or Tailwind only where its examples use them: of the three
// engines' 1.5 MB, bwip-js is 59 %, and the invoice needs neither it nor Liquid nor Handlebars. A barcode in a
// frame without it says so instead of drawing.
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const workspace = join(root, '..', '..');
export const defaultFolder = join(workspace, 'dist/packages/engine/playground');

/** What a barcode's render says here; the helper puts its own name before it. */
export const NO_BARCODES =
  'barcodes are not part of this playground; the editor and the API draw them';

/** The engines a frame leaves out, as the modules that register them name their exports. */
const leftOut = {
  './jinja2': `export const jinja2Engine = undefined;
export const analyzeJinja2 = undefined;
export const nunjucksBuiltinFilters = new Set();`,
  './liquid': `export const liquidEngine = undefined;
export const analyzeLiquid = undefined;
export const liquidBuiltinFilters = new Set();`,
  './handlebars': `export const handlebarsEngine = undefined;
export const analyzeHandlebars = undefined;`,
};

/** What a frame holds: its engine, and barcodes, charts and Tailwind where it says so. */
const leaveOut = (frame) => ({
  name: 'leave-out',
  setup(b) {
    b.onResolve({ filter: /^\.\/(jinja2|liquid|handlebars)$/ }, (args) =>
      /[\\/]engines[\\/]index\.ts$/.test(args.importer) &&
      args.path !== `./${frame.engine}`
        ? { path: args.path, namespace: 'left-out' }
        : undefined,
    );
    b.onLoad({ filter: /.*/, namespace: 'left-out' }, (args) => ({
      contents: leftOut[args.path],
      loader: 'js',
    }));
    if (!frame.barcodes) {
      b.onResolve({ filter: /^bwip-js$/ }, (args) => ({
        path: args.path,
        namespace: 'no-barcodes',
      }));
      b.onLoad({ filter: /.*/, namespace: 'no-barcodes' }, () => ({
        contents: `export function toSVG() { throw new Error(${JSON.stringify(NO_BARCODES)}); }`,
        loader: 'js',
      }));
    }
    // the entry's features: Tailwind's compiler and Chart.js only in the frames that draw them
    b.onResolve({ filter: /^\.\/features$/ }, (args) =>
      /[\\/]playground[\\/]entry\.ts$/.test(args.importer)
        ? { path: 'features', namespace: 'features' }
        : undefined,
    );
    b.onLoad({ filter: /.*/, namespace: 'features' }, () => ({
      contents: [
        frame.tailwind && "import { compileTailwind } from './tailwind';",
        frame.charts && "import { drawCharts } from './charts';",
        `export const features = { ${[
          frame.tailwind && 'tailwind: compileTailwind',
          frame.charts && 'charts: drawCharts',
        ]
          .filter(Boolean)
          .join(', ')} };`,
      ]
        .filter(Boolean)
        .join('\n'),
      resolveDir: join(root, 'src/playground'),
      loader: 'ts',
    }));
  },
});

/**
 * Paged.js's polyfill as text, for the pages frame. `pages.ts` imports it by its path in the package, which
 * the package's exports leave out, so this plugin resolves it before anything else does.
 */
const pagedSource = {
  name: 'pagedjs-source',
  setup(b) {
    b.onResolve(
      { filter: /^pagedjs\/dist\/paged\.polyfill\.min\.js$/ },
      () => ({
        path: join(
          workspace,
          'node_modules/pagedjs/dist/paged.polyfill.min.js',
        ),
        namespace: 'pagedjs-source',
      }),
    );
    b.onLoad({ filter: /.*/, namespace: 'pagedjs-source' }, async (args) => ({
      contents: await readFile(args.path, 'utf8'),
      loader: 'text',
    }));
  },
};

/**
 * Every module of the pages frame counts as free of side effects, so that only what the paged document
 * uses stays: `preview.ts` takes one constant from `assemble.ts`, whose imports would bring every engine,
 * the helpers and bwip-js along (1.9 MB where Paged.js is 0.5).
 */
const pure = {
  name: 'pure',
  setup(b) {
    b.onResolve({ filter: /.*/ }, async (args) => {
      if (args.pluginData?.pure || args.kind === 'entry-point')
        return undefined;
      const result = await b.resolve(args.path, {
        resolveDir: args.resolveDir,
        kind: args.kind,
        importer: args.importer,
        pluginData: { pure: true },
      });
      if (result.errors.length > 0) return { errors: result.errors };
      return { ...result, sideEffects: false };
    });
  },
};

/**
 * The pages frame (`src/playground/pages.ts`): Paged.js and the editor's paged document, which lay out a
 * document longer than its paper in pages. It holds no engine.
 */
export async function buildPagesRuntime({ minify = true } = {}) {
  const result = await build({
    entryPoints: [join(root, 'src/playground/pages.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify,
    legalComments: 'none',
    logLevel: 'silent',
    tsconfig: join(root, 'tsconfig.lib.json'),
    plugins: [pagedSource, noNodeBuiltins, pure],
  });
  return result.outputFiles[0].text;
}

/** The frames of `src/playground/protocol.ts`, read from the module itself. */
export async function playgroundFrames() {
  const result = await build({
    entryPoints: [join(root, 'src/playground/protocol.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    logLevel: 'silent',
  });
  const module = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
  );
  return module.PLAYGROUND_FRAMES;
}

/** The same rule as the template sandbox's: the engine stays free of Node's own modules. */
const noNodeBuiltins = {
  name: 'no-node-builtins',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (args) => ({
      errors: [
        {
          text: `${args.path} is a Node built-in, which a browser does not have (imported by ${args.importer})`,
        },
      ],
    }));
  },
};

export async function buildPlaygroundRuntime({
  minify = true,
  frame = { engine: 'jinja2' },
} = {}) {
  const result = await build({
    entryPoints: [join(root, 'src/playground/entry.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify,
    legalComments: 'none',
    logLevel: 'silent',
    tsconfig: join(root, 'tsconfig.lib.json'),
    loader: { '.css': 'text' },
    plugins: [leaveOut(frame), noNodeBuiltins],
  });
  return result.outputFiles[0].text;
}

/**
 * The frame's document. The runtime stands inline, so the frame's policy names no host at all
 * (`script-src 'unsafe-inline' 'unsafe-eval'`, `apps/landing/public/_headers`).
 *
 * Two sequences would end or swallow an inline script whatever JavaScript makes of them: `</script`,
 * and `<!--`, after which the parser no longer takes a `</script>` for the end where a `<script` came
 * between (markdown-it reads comments, and the engine writes script tags). Both occur in strings and
 * regular expressions only, where the escapes mean the same characters.
 */
export function playgroundDocument(runtime) {
  const script = runtime
    .replace(/<\/script/gi, '<\\/script')
    .replaceAll('<!--', '\\x3c!--');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<title>Formfeed's template engine</title>
</head>
<body>
<script>${script}</script>
</body>
</html>
`;
}

// run directly (drive letters may differ in case on Windows), not imported by a spec
if (
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() ===
    fileURLToPath(import.meta.url).toLowerCase()
) {
  const folder = resolve(process.argv[2] ?? defaultFolder);
  mkdirSync(folder, { recursive: true });
  for (const [name, frame] of Object.entries(await playgroundFrames())) {
    const file = join(folder, `engine-${name}.html`);
    const text = playgroundDocument(await buildPlaygroundRuntime({ frame }));
    writeFileSync(file, text);
    console.log(
      `wrote ${file} (${Math.round(Buffer.byteLength(text) / 1024)} kB)`,
    );
  }
  const pages = join(folder, 'engine-pages.html');
  const text = playgroundDocument(await buildPagesRuntime());
  writeFileSync(pages, text);
  console.log(
    `wrote ${pages} (${Math.round(Buffer.byteLength(text) / 1024)} kB)`,
  );
}
