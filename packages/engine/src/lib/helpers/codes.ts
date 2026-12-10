import { toSVG } from 'bwip-js';
import {
  epcPayload,
  qrSvg,
  svgDataUri,
  type EpcInput,
  type QrOptions,
} from '../codes';
import type { HelperDefinition } from '../types';

type BarcodeOptions = {
  type?: string;
  height?: number;
  width?: number;
  text?: boolean;
  scale?: number;
  color?: string;
  background?: string;
};

interface BarcodeColour {
  hex: string;
  alpha: number;
}

/**
 * A barcode's colour as bwip-js takes it, with its opacity apart: bwip-js reads `#RGB` and
 * `#RRGGBB`, refuses an alpha channel and reads eight digits without `#` as CMYK, while the design
 * canvas's colour picker writes `#RRGGBBAA` once its transparency slider has moved. So the helper
 * takes the forms the `qrcode` helper takes (with or without `#`, 3, 4, 6 or 8 digits) and the SVG
 * draws the opacity (`barcodeOpacity`).
 */
function barcodeColour(
  option: string,
  value: unknown,
): BarcodeColour | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const digits = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(
    String(value).trim(),
  )?.[1];
  if (!digits)
    throw new Error(
      `barcode: ${option} must be a hex colour such as #1f2937, not ${JSON.stringify(String(value))}`,
    );
  const full =
    digits.length <= 4
      ? [...digits].map((digit) => digit + digit).join('')
      : digits;
  return {
    hex: `#${full.slice(0, 6).toLowerCase()}`,
    alpha: full.length === 8 ? parseInt(full.slice(6), 16) / 255 : 1,
  };
}

const opacityValue = (alpha: number): string =>
  String(Number(alpha.toFixed(3)));

/**
 * The opacities bwip-js cannot write, added to its SVG: the background's on the rectangle it draws
 * first, the code's on a group around the bars and the digits, which never overlap, so the group
 * looks as each of them would with its own.
 */
function barcodeOpacity(
  svg: string,
  colour: BarcodeColour | undefined,
  background: BarcodeColour | undefined,
): string {
  const start = svg.indexOf('>') + 1;
  let head = svg.slice(0, start);
  let rest = svg.slice(start);
  const rect =
    /^\s*<rect width="100%" height="100%" fill="#[0-9a-f]{6}" \/>/i.exec(
      rest,
    )?.[0];
  if (rect) {
    head +=
      background && background.alpha < 1
        ? rect.replace(
            ' />',
            ` fill-opacity="${opacityValue(background.alpha)}" />`,
          )
        : rect;
    rest = rest.slice(rect.length);
  }
  if (colour && colour.alpha < 1) {
    const end = rest.lastIndexOf('</svg>');
    rest = `<g opacity="${opacityValue(colour.alpha)}">${rest.slice(0, end)}</g>${rest.slice(end)}`;
  }
  return head + rest;
}

/** Aligns spec names with bwip-js symbology ids. */
const barcodeTypes: Record<string, string> = {
  code128: 'code128',
  ean13: 'ean13',
  ean8: 'ean8',
  upc: 'upca',
  upca: 'upca',
  itf14: 'itf14',
  code39: 'code39',
  qrcode: 'qrcode',
  datamatrix: 'datamatrix',
  pdf417: 'pdf417',
};

/**
 * EAN and UPC print their digits in groups beside the long guard bars, and bwip-js does that by
 * itself; centring the whole number under the symbol drew the guard bars through the digits.
 */
const ownTextLayout = new Set(['ean13', 'ean8', 'upca']);

/**
 * A code of nothing stops the render with a sentence that names the helper: the libraries' own
 * "No input text" and "bar code text not specified" reached API callers without saying which tag
 * or what was missing (a Make scenario that left the field for a QR code's URL empty).
 */
function codeText(helper: string, value: unknown): string {
  const text = value === undefined || value === null ? '' : String(value);
  if (text === '')
    throw new Error(
      `${helper}: nothing to encode, the value is empty or missing from the data`,
    );
  return text;
}

export const codeHelpers: HelperDefinition[] = [
  {
    name: 'qrcode',
    aliases: ['qr'],
    doc: {
      signature:
        "qrcode(value, { size = 160, ecc = 'M', margin = 1, color, background })",
      description:
        'QR code as an SVG data URI for an <img> src. Give the image an `alt` that says where the code leads: a screen reader cannot scan it.',
      examples: {
        jinja2:
          '<img src="{{ qrcode(order.url, { size: 120 }) }}" alt="QR code: {{ order.url }}">',
        liquid:
          '<img src="{{ order.url | qrcode: size: 120 }}" alt="QR code: {{ order.url }}">',
        handlebars:
          '<img src="{{qrcode order.url size=120}}" alt="QR code: {{order.url}}">',
      },
      category: 'code',
    },
    fn: (ctx, value, options?) => {
      const o = (options ?? {}) as QrOptions;
      const svg = qrSvg(codeText('qrcode', value), o);
      // office templates get a picture of the code's size, not a data URI as text (spec 22 §4.4)
      // the SVG carries the default size; only a size the template asks for is fixed (slides fit the rest)
      if (ctx.drawing)
        return ctx.drawing({
          kind: 'svg',
          svg,
          width: o.size,
          height: o.size,
          alt: 'QR code',
        });
      return svgDataUri(svg);
    },
  },
  {
    name: 'barcode',
    doc: {
      signature:
        "barcode(value, { type = 'code128', height = 12, width, text = true, scale = 2, color = '#000000', background })",
      description:
        'Barcode (code128, ean13, ean8, upc, itf14, code39, datamatrix, pdf417) as an SVG data URI. `color` colours the bars and the digits, `background` fills the space behind them, which is transparent without it; both take a hex colour. Give the image an `alt` with the value it encodes.',
      examples: {
        jinja2: `<img src="{{ barcode(item.sku, { type: 'code128' }) }}" alt="Barcode {{ item.sku }}">`,
        liquid: `<img src="{{ item.sku | barcode: type: 'code128' }}" alt="Barcode {{ item.sku }}">`,
        handlebars: `<img src="{{barcode item.sku type='code128'}}" alt="Barcode {{item.sku}}">`,
      },
      category: 'code',
    },
    fn: (ctx, value, options?) => {
      const o = (options ?? {}) as BarcodeOptions;
      const bcid =
        barcodeTypes[String(o.type ?? 'code128').toLowerCase()] ?? 'code128';
      const text = codeText('barcode', value);
      const colour = barcodeColour('color', o.color);
      // a background with no opacity at all is none, which is what bwip-js draws without one
      const background = barcodeColour('background', o.background);
      const backdrop =
        background && background.alpha > 0 ? background : undefined;
      const svg = barcodeOpacity(
        toSVG({
          bcid,
          text,
          height: o.height ?? 12,
          ...(o.width === undefined ? {} : { width: o.width }),
          scale: o.scale ?? 2,
          includetext: o.text !== false,
          ...(ownTextLayout.has(bcid) ? {} : { textxalign: 'center' }),
          ...(colour ? { barcolor: colour.hex, textcolor: colour.hex } : {}),
          ...(backdrop ? { backgroundcolor: backdrop.hex } : {}),
        }),
        colour,
        backdrop,
      );
      if (ctx.drawing)
        return ctx.drawing({ kind: 'svg', svg, alt: `Barcode ${text}` });
      return svgDataUri(svg);
    },
  },
  {
    name: 'epcQr',
    aliases: ['epc_qr', 'girocode'],
    doc: {
      signature:
        'epcQr({ name, iban, bic?, amount?, reference?, text? }, { size })',
      description:
        'SEPA credit transfer QR code (EPC069-12 / GiroCode) that banking apps scan to prefill a payment. Put an invoice number into `text` (the remittance line); `reference` is only for a structured creditor reference (RF…). Give the image an `alt`, and print the bank details as text as well: the code is a picture.',
      examples: {
        jinja2:
          '<img src="{{ epcQr({ name: company.name, iban: company.iban, amount: invoice.total, text: invoice.number }) }}" alt="QR code to pay invoice {{ invoice.number }}">',
        liquid:
          '<img src="{{ company.iban | epcQr: name: company.name, amount: invoice.total, text: invoice.number }}" alt="QR code to pay invoice {{ invoice.number }}">',
        handlebars:
          '<img src="{{epcQr name=company.name iban=company.iban amount=invoice.total text=invoice.number}}" alt="QR code to pay invoice {{invoice.number}}">',
      },
      category: 'code',
    },
    // Payment fields and QR options may arrive together: Jinja2 passes two objects, Handlebars one
    // hash (`{{epcQr name=… iban=… size=200}}`), and Liquid, which cannot build an object literal,
    // keyword arguments (`{{ company.iban | epcQr: name: company.name, amount: invoice.total }}`,
    // where a string input is the IBAN). They are merged and split by field name.
    fn: (ctx, input, options?) => {
      const fields: Record<string, unknown> = {
        ...(input && typeof input === 'object'
          ? (input as Record<string, unknown>)
          : typeof input === 'string' && input
            ? { iban: input }
            : {}),
        ...((options ?? {}) as Record<string, unknown>),
      };
      const payment: Record<string, unknown> = {};
      const qr: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(fields))
        (EPC_FIELDS.has(key) ? payment : qr)[key] = value;
      const o = { ecc: 'M', ...(qr as QrOptions) } as QrOptions;
      const svg = qrSvg(epcPayload(payment as EpcInput), o);
      if (ctx.drawing)
        return ctx.drawing({
          kind: 'svg',
          svg,
          width: o.size,
          height: o.size,
          alt: 'GiroCode',
        });
      return svgDataUri(svg);
    },
  },
];

const EPC_FIELDS = new Set([
  'name',
  'iban',
  'bic',
  'amount',
  'reference',
  'text',
  'purpose',
]);
