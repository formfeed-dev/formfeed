import { describe, expect, it } from 'vitest';
import { HtmlFileError, inlineHtmlFiles, type HtmlFiles } from './files';

const encoder = new TextEncoder();

/** A folder with the files given, by their paths inside it; `asked` lists every path read. */
function folder(
  files: Record<string, string | Uint8Array>,
): HtmlFiles & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async read(path) {
      asked.push(path);
      const file = files[path];
      if (file === undefined) return null;
      return typeof file === 'string' ? encoder.encode(file) : file;
    },
  };
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const pngUri = 'data:image/png;base64,iVBORw==';
const base64 = (text: string) => btoa(text);

async function refusal(promise: Promise<unknown>): Promise<HtmlFileError> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof HtmlFileError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
}

describe('inlineHtmlFiles', () => {
  it('takes a picture beside the document in as a data address', async () => {
    const files = folder({ 'logo.png': png, 'img/photo one.png': png });
    const result = await inlineHtmlFiles(
      '<p><img src="logo.png" alt="Logo"><img src=img/photo%20one.png></p>',
      files,
    );
    expect(result.html).toBe(
      `<p><img src="${pngUri}" alt="Logo"><img src="${pngUri}"></p>`,
    );
    expect(result.inlined).toEqual(['logo.png', 'img/photo one.png']);
    expect(result.complete).toBe(false);
  });

  it('turns a linked stylesheet into a style element and reads its names from its own folder', async () => {
    const files = folder({
      'css/site.css': 'body{background:url(../img/bg.png) no-repeat}',
      'img/bg.png': png,
    });
    const result = await inlineHtmlFiles(
      '<!doctype html><html><head><link rel="stylesheet" href="css/site.css" media="print"></head><body></body></html>',
      files,
    );
    expect(result.html).toBe(
      `<!doctype html><html><head><style media="print">body{background:url("${pngUri}") no-repeat}</style></head><body></body></html>`,
    );
    expect(result.inlined).toEqual(['css/site.css', 'img/bg.png']);
    expect(result.complete).toBe(true);
  });

  it('takes an import in with its conditions as blocks and keeps imports of the web at the top', async () => {
    const files = folder({
      'base.css':
        '@import "type.css" layer(type) supports(display: grid) print;\nh1{color:red}',
      'type.css': 'h1{font-weight:700}',
    });
    const result = await inlineHtmlFiles(
      '<style>@import "base.css";\n@import url(https://fonts.example/inter.css);\np{margin:0}</style>',
      files,
    );
    expect(result.html).toBe(
      '<style>@import url(https://fonts.example/inter.css);\n' +
        '@media print {\n@supports (display: grid) {\n@layer type {\nh1{font-weight:700}\n}}}\nh1{color:red}\n' +
        '\np{margin:0}</style>',
    );
  });

  it('refuses stylesheets that import each other in a circle', async () => {
    const files = folder({
      'a.css': '@import "b.css";',
      'b.css': '@import url(a.css);',
    });
    const error = await refusal(
      inlineHtmlFiles('<link rel=stylesheet href=a.css>', files),
    );
    expect(error.code).toBe('cycle');
    expect(error.message).toContain('a.css → b.css → a.css');
  });

  it('sends a script along as a data address and keeps its element as written', async () => {
    const files = folder({ 'app.js': 'window.ready = true;' });
    const result = await inlineHtmlFiles(
      '<script defer src="app.js" integrity="sha384-x" crossorigin></script>',
      files,
    );
    expect(result.html).toBe(
      `<script defer src="data:text/javascript;base64,${base64('window.ready = true;')}"  crossorigin></script>`,
    );
  });

  it('sends a script whose text holds markup unread and unchanged', async () => {
    const js =
      "document.body.insertAdjacentHTML('beforeend', '<img src=\"x.png\"></script><!--');";
    const files = folder({ 'app.js': js, 'x.png': png });
    const result = await inlineHtmlFiles(
      '<script src="app.js?v=3"></script>',
      files,
    );
    expect(result.html).toBe(
      `<script src="data:text/javascript;base64,${base64(js)}"></script>`,
    );
    expect(files.asked).toEqual(['app.js']);
  });

  it('says that a module script does not take its imports along', async () => {
    const files = folder({
      'main.mjs': "import { chart } from './chart.mjs';\nchart();",
      'plain.mjs': "import 'https://cdn.example/lib.mjs';",
    });
    const result = await inlineHtmlFiles(
      '<script type="module" src="main.mjs"></script><script type="module" src="plain.mjs"></script>',
      files,
    );
    expect(result.skipped).toEqual([{ path: 'main.mjs', reason: 'imports' }]);
  });

  it('leaves a script of another type and a data block as they are', async () => {
    const files = folder({ 'data.json': '{}', 'tpl.html': '<b></b>' });
    const html =
      '<script type="application/json" src="data.json"></script><script type="text/x-template" src="tpl.html"></script>';
    const result = await inlineHtmlFiles(html, files);
    expect(result.html).toBe(html);
    expect(files.asked).toEqual([]);
  });

  it('leaves a missing name for the file library in a fragment and says it loads nothing in a complete document', async () => {
    const files = folder({});
    const fragment = await inlineHtmlFiles(
      '<img src="logo.png"><img src="/top.png"><img src="./brand/mark.svg">',
      files,
    );
    expect(fragment.library).toEqual(['logo.png', './brand/mark.svg']);
    expect(fragment.missing).toEqual(['/top.png']);
    const complete = await inlineHtmlFiles(
      '<!DOCTYPE html><img src="logo.png">',
      files,
    );
    expect(complete.library).toEqual([]);
    expect(complete.missing).toEqual(['logo.png']);
  });

  it('refuses a name that leaves the folder or names a place on the disk', async () => {
    for (const name of [
      '../secret.png',
      'img/../../secret.png',
      'file:///etc/passwd.png',
      'C:\\Users\\me\\logo.png',
      '\\\\server\\share\\logo.png',
    ]) {
      const error = await refusal(
        inlineHtmlFiles(`<img src="${name}">`, folder({})),
      );
      expect(error.code).toBe('outside');
      expect(error.path).toBe(name);
    }
  });

  it("reads names from the document's place in the folder, and a name with a slash from its top", async () => {
    const files = folder({ 'logo.png': png, 'blog/hero.png': png });
    const result = await inlineHtmlFiles(
      '<img src="../logo.png"><img src="/logo.png"><img src="hero.png">',
      files,
      { path: 'blog/post.html' },
    );
    expect(result.html).toBe(
      `<img src="${pngUri}"><img src="${pngUri}"><img src="${pngUri}">`,
    );
    expect(files.asked).toEqual(['logo.png', 'blog/hero.png']);
  });

  it('leaves names in comments, scripts, text areas and noscript alone', async () => {
    const files = folder({ 'logo.png': png });
    const html =
      '<!-- <img src="logo.png"> --><script>const s = \'<img src="logo.png">\';</script>' +
      '<textarea><img src="logo.png"></textarea><noscript><img src="logo.png"></noscript>';
    const result = await inlineHtmlFiles(html, files);
    expect(result.html).toBe(html);
    expect(files.asked).toEqual([]);
  });

  it('takes the local candidates of a srcset in and keeps the others', async () => {
    const files = folder({ 'small.png': png, 'large.png': png });
    const result = await inlineHtmlFiles(
      '<picture><source srcset="large.png 2x, https://cdn.example/a.png?x=1&amp;y=2 3x"><img srcset="small.png 1x,large.png 2x" src="small.png"></picture>',
      files,
    );
    expect(result.html).toBe(
      `<picture><source srcset="${pngUri} 2x, https://cdn.example/a.png?x=1&amp;y=2 3x"><img srcset="${pngUri} 1x,${pngUri} 2x" src="${pngUri}"></picture>`,
    );
  });

  it('takes the names of a style attribute in without touching its references', async () => {
    const files = folder({ 'bg.png': png });
    const result = await inlineHtmlFiles(
      '<div style="background:url(&quot;bg.png&quot;);content:\'&nbsp;\'"></div>' +
        '<div style=\'background-image:url("bg.png")\'></div>' +
        '<td background=bg.png>',
      files,
    );
    expect(result.html).toBe(
      `<div style="background:url('${pngUri}');content:'&nbsp;'"></div>` +
        `<div style='background-image:url("${pngUri}")'></div>` +
        `<td background="${pngUri}">`,
    );
  });

  it('takes the strings of image-set in and keeps a fragment of an SVG name', async () => {
    const svg = encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const files = folder({ 'a.png': png, 'icons.svg': svg });
    const result = await inlineHtmlFiles(
      '<style>.a{background:image-set("a.png" 1x, url(a.png) 2x)}.b{mask:url(icons.svg#home)}</style>',
      files,
    );
    const svgUri = `data:image/svg+xml;base64,${base64('<svg xmlns="http://www.w3.org/2000/svg"/>')}`;
    expect(result.html).toBe(
      `<style>.a{background:image-set("${pngUri}" 1x, url("${pngUri}") 2x)}.b{mask:url("${svgUri}#home")}</style>`,
    );
  });

  it('reads past escapes in selectors', async () => {
    const files = folder({ 'a.png': png });
    const result = await inlineHtmlFiles(
      '<style>.bg-\\[url\\(\\/a\\.png\\)\\]{background-image:url(/a.png)}</style>',
      files,
    );
    expect(result.html).toBe(
      `<style>.bg-\\[url\\(\\/a\\.png\\)\\]{background-image:url("${pngUri}")}</style>`,
    );
  });

  it('never reads a file of another type and names documents of their own', async () => {
    const files = folder({ 'terms.pdf': png, 'map.html': '' });
    const result = await inlineHtmlFiles(
      '<img src="terms.pdf"><iframe src="map.html"></iframe><object data="chart.svg"></object><svg><use href="sprite.svg#a"/><use href="#b"/></svg>',
      files,
    );
    expect(files.asked).toEqual([]);
    expect(result.skipped).toEqual([
      { path: 'terms.pdf', reason: 'type' },
      { path: 'map.html', reason: 'document' },
      { path: 'chart.svg', reason: 'document' },
      { path: 'sprite.svg#a', reason: 'document' },
    ]);
  });

  it('reads a file once however often the document names it', async () => {
    const files = folder({ 'logo.png': png });
    await inlineHtmlFiles(
      '<img src="logo.png"><img src="./logo.png"><div style="background:url(logo.png)"></div>',
      files,
    );
    expect(files.asked).toEqual(['logo.png']);
  });

  it('follows a base of the folder and leaves every name when the base is on the web', async () => {
    const files = folder({ 'assets/logo.png': png });
    const local = await inlineHtmlFiles(
      '<base href="assets/"><img src="logo.png">',
      files,
    );
    expect(local.html).toBe(`<base href="assets/"><img src="${pngUri}">`);
    const html = '<base href="https://example.com/"><img src="logo.png">';
    const remote = await inlineHtmlFiles(html, files);
    expect(remote.html).toBe(html);
    expect(remote.library).toEqual([]);
  });

  it('reads a stylesheet in the charset its @charset names', async () => {
    const files = folder({
      'latin.css': new Uint8Array([
        ...encoder.encode('@charset "windows-1252";p::before{content:"'),
        0xe9,
        ...encoder.encode('"}'),
      ]),
    });
    const result = await inlineHtmlFiles(
      '<link rel="stylesheet" href="latin.css">',
      files,
    );
    expect(result.html).toBe(
      `<style>p::before{content:"${String.fromCharCode(0xe9)}"}</style>`,
    );
  });

  it('keeps a stylesheet from ending its style element', async () => {
    const files = folder({ 'a.css': 'p::after{content:"</style>"}' });
    const result = await inlineHtmlFiles(
      '<link rel="stylesheet" href="a.css">',
      files,
    );
    expect(result.html).toBe('<style>p::after{content:"<\\/style>"}</style>');
  });

  it('leaves an alternate or disabled stylesheet as it is', async () => {
    const files = folder({ 'a.css': 'p{}' });
    const html =
      '<link rel="alternate stylesheet" href="a.css"><link rel="stylesheet" href="a.css" disabled>';
    expect((await inlineHtmlFiles(html, files)).html).toBe(html);
  });

  it('refuses a document the API would not take and names its largest files', async () => {
    const files = folder({
      'big.png': new Uint8Array(3000),
      'small.png': new Uint8Array(30),
    });
    const error = await refusal(
      inlineHtmlFiles('<img src="small.png"><img src="big.png">', files, {
        limit: 2000,
      }),
    );
    expect(error.code).toBe('too_large');
    expect(error.path).toBe('big.png');
    expect(error.message).toContain(
      'upload the larger files to the file library',
    );
    expect(error.message).toContain(
      'the document is 5 kB, more than the 2 kB the API takes as html',
    );
    expect(error.message).toContain('(big.png is 3 kB, small.png is 1 kB)');
  });
});
