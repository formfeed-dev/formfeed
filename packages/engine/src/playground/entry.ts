/**
 * The document of the playground's engine frame as one script (plan 38), bundled by
 * `nx run engine:playground` (`scripts/build-playground.mjs`) and never committed. It says once that it
 * is ready, takes the first port its parent hands it and no other, and answers requests on it.
 */
import { features } from './features';
import { PLAYGROUND_PROTOCOL, type PlaygroundRequest } from './protocol';
import { runPlayground } from './run';

/** Nunjucks and Handlebars compile a template with `new Function`, which a policy can forbid. */
function compiles(): boolean {
  try {
    return new Function('return 1')() === 1;
  } catch {
    return false;
  }
}

let port: MessagePort | null = null;

addEventListener('message', (event: MessageEvent) => {
  if (port || event.source !== parent) return;
  if (event.data?.type !== 'formfeed:playground-port' || !event.ports[0])
    return;
  port = event.ports[0];
  port.onmessage = ({ data }: MessageEvent) =>
    void runPlayground(data as PlaygroundRequest, features).then((answer) =>
      port?.postMessage(answer),
    );
});

// the page's origin is not known here, and the message says nothing that another page may not read
parent.postMessage(
  {
    type: 'formfeed:playground-ready',
    protocol: PLAYGROUND_PROTOCOL,
    compiles: compiles(),
  },
  '*',
);
