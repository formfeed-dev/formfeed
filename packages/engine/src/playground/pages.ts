import PAGED from 'pagedjs/dist/paged.polyfill.min.js';
import { pagedDocument, type RenderedDraft } from '../lib/preview';
import {
  PAGED_SCRIPT,
  PLAYGROUND_PROTOCOL,
  type PagesRequest,
  type PlaygroundAnswer,
  type PlaygroundFont,
} from './protocol';

/**
 * The playground's pages frame (plan 38), `/playground/engine-pages`: a document longer than its paper
 * is laid out here in pages, as the editor's paged preview lays it out (`pagedDocument`, Paged.js and
 * `frame/paged-print.ts`), and handed back as a document of static pages, which the page shows without a
 * script. It loads only when a document runs past its first page, because Paged.js is 500 kB.
 *
 * The pages are laid out in a frame of this one, in the typefaces the page sends as data, since this frame
 * loads nothing. That frame reports the finished pages itself (`formfeedEditReady`, the last thing
 * Paged.js's `after` calls), because it has an origin of its own. A hidden frame gets no animation frames
 * in Chromium, which Paged.js waits for, so it gets timers in their place.
 *
 * Only the scripts written here run in that frame: a policy that names a nonce made for each layout stands
 * before anything of the template, so a script someone types into the template runs no more than in the
 * playground's other views, where nothing runs, and cannot stop the page with a loop.
 */

/** How long a layout may take before the frame says it failed. */
const PAGES_MS = 15_000;

const shims = (nonce: string) =>
  `<script nonce="${nonce}">(function(){var t=function(f){return setTimeout(function(){f(performance.now());},0);};window.requestAnimationFrame=t;window.cancelAnimationFrame=function(i){clearTimeout(i);};window.requestIdleCallback=function(f){return setTimeout(function(){f({didTimeout:false,timeRemaining:function(){return 50;}});},0);};window.cancelIdleCallback=function(i){clearTimeout(i);};})();</script>`;

/**
 * The finished pages, without a script, the policy and the typefaces sent as data; and word that the
 * document was replaced before they came, which a template's `<meta http-equiv="refresh">` does: the policy
 * refuses the address, and the page that says so takes the document's place, so its pages never come.
 *
 * Every stylesheet goes along as the browser holds it, not as its text: Paged.js writes the rules it counts
 * with (CSS counters, `target-counter`, footnotes) into its sheet through the CSSOM, which a copy of the
 * document leaves behind, and the annual report's chapters were all numbered 0. A `</style` in a string of
 * the CSS is written `<\/style`, the same string, so that it cannot end its element.
 *
 * Pages of which one holds nothing are no pages of the PDF but a layout gone wrong, and they do not go: in
 * Firefox, Paged.js left a page of the annual report empty and the next with a heading alone, whose table it
 * put on the page after.
 */
const report = (nonce: string) =>
  `<script nonce="${nonce}">window.formfeedEditReady=function(){var p=document.querySelectorAll('.pagedjs_page_content');for(var e=0;e<p.length;e++)if(!p[e].textContent.trim()&&!p[e].querySelector('img,svg,canvas,video,object,embed,hr,input,textarea,select,button'))return parent.postMessage({type:'formfeed:paged-empty'},'*');var l=document.querySelectorAll('style');var c=document.documentElement.cloneNode(true);var s=c.querySelectorAll('style');for(var i=0;i<l.length;i++){var h=l[i].sheet;if(!h||!s[i]||/^playground-/.test(l[i].getAttribute('data-formfeed')||''))continue;var t=[];for(var j=0;j<h.cssRules.length;j++)t.push(h.cssRules[j].cssText);s[i].textContent=t.join('\\n').replace(/<\\/(style)/gi,'<\\\\/$1');}var n=c.querySelectorAll('script,[data-formfeed^="playground-"]');for(var k=0;k<n.length;k++)n[k].remove();parent.postMessage({type:'formfeed:paged',html:'<!doctype html>'+c.outerHTML},'*');};addEventListener('pagehide',function(){parent.postMessage({type:'formfeed:paged-gone'},'*');});</script>`;

/** Paged.js, where neither `</script` nor `<!--` may end or swallow its script. */
const PAGED_TEXT = PAGED.replace(/<\/script/gi, '<\\/script').replaceAll(
  '<!--',
  '\\x3c!--',
);

/**
 * The start of a document, before a document of the template's: the parser takes what follows as the rest
 * of this head (a second doctype and `<head>` are ignored, the attributes of a second `<html>` added to the
 * first), so what is written here comes first, however that document begins.
 */
const before = (text: string) => `<!doctype html><html><head>${text}`;

function nonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

const faces = new Map<string, string>();

function face(font: PlaygroundFont): string {
  const opsz =
    typeof font.opsz === 'number' && Number.isFinite(font.opsz)
      ? `font-variation-settings:'opsz' ${font.opsz};`
      : '';
  const key = `${font.family}|${font.weight}|${font.range}|${opsz}|${font.data.byteLength}`;
  let rule = faces.get(key);
  if (!rule) {
    const bytes = new Uint8Array(font.data);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    rule = `@font-face{font-family:'${font.family.replace(/'/g, '')}';font-style:normal;font-weight:${font.weight};font-display:block;${opsz}src:url(data:font/woff2;base64,${btoa(binary)}) format('woff2');unicode-range:${font.range}}`;
    faces.set(key, rule);
  }
  return rule;
}

export async function layOut(request: PagesRequest): Promise<PlaygroundAnswer> {
  const started = performance.now();
  const { id, draft, head, fonts, sheet } = request;
  let frame: HTMLIFrameElement | undefined;
  let listen: ((event: MessageEvent) => void) | undefined;
  try {
    const own = nonce();
    const paged = pagedDocument(
      {
        document: draft.document,
        headerHtml: draft.headerHtml,
        footerHtml: draft.footerHtml,
        settings: draft.settings as unknown as RenderedDraft['settings'],
        kind: 'pdf',
      },
      { pagedScriptUrl: PAGED_SCRIPT, bare: true, nonce: own },
    );
    const mark = `<script nonce="${own}" src="${PAGED_SCRIPT}"></script>`;
    if (!paged.includes(mark))
      throw new Error('The paged document names no Paged.js');
    // Paged.js takes every stylesheet out of the document and puts its own copy in, but one it is told to
    // leave: so the typefaces stay where the report takes them out again, and the pages carry none
    const source =
      before(
        `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${own}'" data-formfeed="playground-policy">${shims(own)}<style data-formfeed="playground-fonts" data-pagedjs-ignore>${fonts.map(face).join('')}</style>${report(own)}`,
      ) +
      paged.replace(
        mark,
        () => `<script nonce="${own}">${PAGED_TEXT}</script>`,
      );
    const child = document.createElement('iframe');
    frame = child;
    child.style.cssText = `position:fixed;left:0;top:0;width:${Math.ceil(sheet.width)}px;height:${Math.ceil(sheet.height)}px;border:0;visibility:hidden;pointer-events:none`;
    const html = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(new Error(`The pages took longer than ${PAGES_MS / 1000} s`)),
        PAGES_MS,
      );
      listen = (event: MessageEvent) => {
        const said = event.data as { type?: unknown; html?: unknown } | null;
        // the document that says it is gone is gone by the time it is heard, and Chromium names no window
        // then; a word from anywhere else could do no more than this, which is the one sheet instead of pages
        if (
          said?.type === 'formfeed:paged-gone' &&
          (event.source === null || event.source === child.contentWindow)
        ) {
          clearTimeout(timer);
          return reject(new Error('The document left its pages'));
        }
        if (event.source !== child.contentWindow) return;
        if (said?.type === 'formfeed:paged-empty') {
          clearTimeout(timer);
          return reject(new Error('The layout left a page empty'));
        }
        if (said?.type !== 'formfeed:paged' || typeof said.html !== 'string')
          return;
        clearTimeout(timer);
        resolve(said.html);
      };
      addEventListener('message', listen);
      child.srcdoc = source;
      document.body.append(child);
    });
    return {
      id,
      ok: true,
      // the page's head first, its policy included, and the pages on the playground's own grey (`:root`
      // outweighs the editor's `html` rule)
      document:
        before(`${head}<style>:root{background:transparent}</style>`) + html,
      ms: performance.now() - started,
    };
  } catch (e) {
    return {
      id,
      ok: false,
      ms: performance.now() - started,
      error: {
        kind: 'error',
        message: e instanceof Error ? e.message : String(e),
        part: 'other',
      },
    };
  } finally {
    if (listen) removeEventListener('message', listen);
    frame?.remove();
  }
}

let port: MessagePort | null = null;

addEventListener('message', (event: MessageEvent) => {
  if (port || event.source !== parent) return;
  if (event.data?.type !== 'formfeed:playground-port' || !event.ports[0])
    return;
  port = event.ports[0];
  port.onmessage = ({ data }: MessageEvent) =>
    void layOut(data as PagesRequest).then((answer) =>
      port?.postMessage(answer),
    );
});

parent.postMessage(
  {
    type: 'formfeed:playground-ready',
    protocol: PLAYGROUND_PROTOCOL,
    // it compiles no template; the page asks every frame the same
    compiles: true,
  },
  '*',
);
