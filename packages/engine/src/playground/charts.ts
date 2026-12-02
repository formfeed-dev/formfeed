import { Chart, registerables } from 'chart.js';

Chart.register(...registerables);

/**
 * Charts in the playground (plan 38). The `chart` helper writes a canvas that Chart.js draws once the
 * document runs its script, and the page shows the playground's document without one, so the frame draws
 * every chart here and hands it over as a picture of the same size, at twice its pixels for a sharp
 * screen. What a chart cannot draw stays the empty canvas, as a broken script leaves it in the PDF.
 */
const CANVAS = /<canvas class="ff-chart"[^>]*><\/canvas>/g;

const attribute = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export async function drawCharts(html: string): Promise<string> {
  return html.replace(CANVAS, picture);
}

function picture(tag: string): string {
  let canvas: HTMLCanvasElement | undefined;
  try {
    const written = new DOMParser()
      .parseFromString(`<body>${tag}`, 'text/html')
      .querySelector('canvas');
    if (!written) return tag;
    const width = Number(written.getAttribute('width')) || 480;
    const height = Number(written.getAttribute('height')) || 240;
    const config = JSON.parse(written.getAttribute('data-ff-chart') ?? '{}');
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.style.cssText = `width:${width}px;height:${height}px`;
    document.body.append(canvas);
    const chart = new Chart(canvas, {
      ...config,
      options: {
        ...config.options,
        responsive: false,
        animation: false,
        devicePixelRatio: 2,
      },
    });
    const src = canvas.toDataURL('image/png');
    chart.destroy();
    const id = written.id ? ` id="${attribute(written.id)}"` : '';
    const alt = attribute(written.getAttribute('aria-label') ?? '');
    return `<img class="ff-chart"${id} src="${src}" width="${width}" height="${height}" style="width:${width}px;height:${height}px" alt="${alt}">`;
  } catch {
    return tag;
  } finally {
    canvas?.remove();
  }
}
