import nunjucks, {
  type NunjucksContext,
  type NunjucksFrame,
  type NunjucksNode,
} from 'nunjucks/browser/nunjucks.js';
import { unavailableHelper } from '../unavailable';
import {
  jinjaTags,
  missingPathDiagnostics,
  rangeAt,
  scanBlocks,
} from '../analysis/tags';
import { EngineSyntaxError, notText, RenderError } from '../errors';
import { defaultHelpers } from '../helpers';
import { enforceLimits, openDeadline, tick } from '../limits';
import { pythonFormat } from './python-format';
import type {
  Analysis,
  AnalyzeOptions,
  CompileOptions,
  CompiledTemplate,
  Diagnostic,
  Engine,
  FilterRef,
  HelperRegistry,
  IncludeRef,
  PartialResolver,
  Range,
  RenderContext,
  VariableRef,
} from '../types';

/** Nunjucks built-in filters that count as known even without a helper of the same name. */
export const nunjucksBuiltinFilters = new Set([
  'abs',
  'batch',
  'capitalize',
  'center',
  'default',
  'd',
  'dictsort',
  'dump',
  'escape',
  'e',
  'first',
  'float',
  'forceescape',
  'groupby',
  'indent',
  'int',
  'join',
  'last',
  'length',
  'list',
  'lower',
  'nl2br',
  'random',
  'reject',
  'rejectattr',
  'replace',
  'reverse',
  'round',
  'safe',
  'select',
  'selectattr',
  'slice',
  'sort',
  'string',
  'striptags',
  'sum',
  'title',
  'trim',
  'truncate',
  'upper',
  'urlencode',
  'urlize',
  'wordcount',
]);
/** Jinja2's capitalised literals; Nunjucks parses them as names. */
const jinjaLiterals = new Map<string, unknown>([
  ['True', true],
  ['False', false],
  ['None', null],
]);
/** Names a template may read although the data does not hold them. */
const builtinRoots = new Set([
  'loop',
  'caller',
  'varargs',
  'kwargs',
  // the organisation's brand kit (spec 18), a global beside the data
  'brand',
  ...jinjaLiterals.keys(),
]);
/** What a template may call beside the helpers. Read without a call, such a name means the data. */
const builtinFunctions = new Set([
  'super',
  'range',
  'cycler',
  'joiner',
  'lipsum',
  'namespace',
]);

// --- Python compatibility (spec 05 §8) -------------------------------------------------------

type StringMethods = Record<string, (s: string, ...args: unknown[]) => unknown>;
const stringMethods: StringMethods = {
  upper: (s) => s.toUpperCase(),
  lower: (s) => s.toLowerCase(),
  strip: (s, chars?) => trimChars(s, chars, 'both'),
  lstrip: (s, chars?) => trimChars(s, chars, 'left'),
  rstrip: (s, chars?) => trimChars(s, chars, 'right'),
  title: (s) =>
    s.replace(
      /\p{L}[\p{L}\p{M}]*/gu,
      (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    ),
  capitalize: (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(),
  startswith: (s, p) => s.startsWith(String(p)),
  endswith: (s, p) => s.endsWith(String(p)),
  replace: (s, a, b, count?) => {
    const n = count === undefined ? Infinity : Number(count);
    let out = s;
    let done = 0;
    while (done < n && out.includes(String(a))) {
      out = out.replace(String(a), String(b));
      done++;
      if (String(a) === '') break;
    }
    return out;
  },
  split: (s, sep?, max?) =>
    sep === undefined || sep === null
      ? s.trim().split(/\s+/)
      : s.split(String(sep), max === undefined ? undefined : Number(max) + 1),
  join: (s, list) => (Array.isArray(list) ? list.join(s) : String(list)),
  format: (s, ...args) => {
    const named = keywordArgs(args);
    return pythonFormat(s, named ? args.slice(0, -1) : args, named ?? {});
  },
  zfill: (s, width) => s.padStart(Number(width), '0'),
  count: (s, sub) => s.split(String(sub)).length - 1,
  find: (s, sub) => s.indexOf(String(sub)),
  isdigit: (s) => /^\d+$/.test(s),
  isalpha: (s) => /^\p{L}+$/u.test(s),
  splitlines: (s) => s.split(/\r?\n/),
  center: (s, width, fill?) => {
    const total = Math.max(0, Number(width) - s.length);
    const left = Math.floor(total / 2);
    const f = String(fill ?? ' ');
    return f.repeat(left) + s + f.repeat(total - left);
  },
};

/** Nunjucks passes `name=value` arguments as a trailing object marked `__keywords`. */
function keywordArgs(args: unknown[]): Record<string, unknown> | undefined {
  const last = args.at(-1);
  if (
    !last ||
    typeof last !== 'object' ||
    !Object.prototype.hasOwnProperty.call(last, '__keywords')
  )
    return undefined;
  const { __keywords: _marker, ...named } = last as Record<string, unknown>;
  return named;
}

/** `namespace(total=0)`: the one object Jinja2 lets a template change with `{% set ns.total = … %}`. */
class JinjaNamespace {
  [key: string]: unknown;
}

function namespace(...args: unknown[]): JinjaNamespace {
  const ns = new JinjaNamespace();
  const named = keywordArgs(args);
  for (const arg of named ? [...args.slice(0, -1), named] : args)
    if (arg && typeof arg === 'object') Object.assign(ns, arg);
  return ns;
}

function setNamespaceAttribute(
  target: unknown,
  key: unknown,
  value: unknown,
): void {
  if (!(target instanceof JinjaNamespace))
    throw new Error('Cannot assign attribute on non-namespace object');
  target[String(key)] = value;
}

/**
 * The value of a name that is read, not called. The helpers and functions such as `range` are globals,
 * so that `{{ money(5) }}` can call them, and Nunjucks answers a name the data does not hold with the
 * global: a missing `date`, `title` or `currency` printed the source code of the helper, and
 * `{% if date %}` was true. Nor is a name the data's if only every JavaScript object has it.
 */
function readName(
  context: NunjucksContext,
  frame: NunjucksFrame,
  name: string,
): unknown {
  const variable = frame.lookup(name);
  if (variable !== undefined) return variable;
  const { ctx, env } = context;
  if (Object.prototype.hasOwnProperty.call(ctx, name)) return ctx[name];
  if (jinjaLiterals.has(name)) return jinjaLiterals.get(name);
  const value = Object.prototype.hasOwnProperty.call(env.globals, name)
    ? env.globals[name]
    : undefined;
  return typeof value === 'function' ? undefined : value;
}

/** A value that prints as nothing: a missing one, null, or a method nobody called. */
const isBlank = (v: unknown): boolean =>
  v === undefined || v === null || typeof v === 'function';

const isText = (v: unknown): boolean =>
  typeof v === 'string' || v instanceof nunjucks.runtime.SafeString;

/** `a ~ b`: what is missing adds nothing, where JavaScript writes "undefined" into the text. */
const joinText = (a: unknown, b: unknown): string =>
  `${isBlank(a) ? '' : a}${isBlank(b) ? '' : b}`;

/**
 * `a + b`: a sum, or text, which stays as it is when the other side is missing. A number that is
 * missing still makes the sum NaN, and that stops the helpers which print numbers.
 */
function addValues(a: unknown, b: unknown): unknown {
  if (isText(a) && isBlank(b)) return String(a);
  if (isText(b) && isBlank(a)) return String(b);
  return (a as number) + (b as number);
}

/**
 * The items of `{% for a, b in list if … %}` that pass the condition. The loop runs over these, so
 * `loop.index`, `loop.length` and `loop.last` count them alone and `{% else %}` runs when none is left.
 */
function filterLoop(
  list: unknown,
  names: number,
  passes: (...values: unknown[]) => unknown,
): unknown[] {
  const keep = (values: unknown[]): boolean => {
    tick();
    return Boolean(passes(...values));
  };
  const items = nunjucks.runtime.fromIterator(list);
  // two names over an object are its keys and values, which the loop reads from pairs just as well
  if (names > 1 && !Array.isArray(items))
    return Object.entries(items ?? {}).filter((pair) => keep(pair));
  if (typeof items !== 'string' && !Array.isArray(items)) return [];
  return [...items].filter((item: unknown) =>
    keep(
      names > 1
        ? Array.from({ length: names }, (_, i) => (item as unknown[])[i])
        : [item],
    ),
  );
}

/**
 * `code[:3]`, `lines[1:4]`, `lines[-5:]` with Python's rules. Nunjucks answers text with a list of its
 * characters, adds an empty item when the end lies past the list (`lines[:5]` of three), gives nothing
 * when the start lies before it (`lines[-5:]` of three) and never ends with a step of zero.
 */
function sliceOf(
  value: unknown,
  start: unknown,
  stop: unknown,
  step: unknown,
): unknown {
  if (!isText(value) && !Array.isArray(value)) return undefined;
  let items: ArrayLike<unknown> = Array.isArray(value) ? value : String(value);
  // an emoji is one character for Python and two for JavaScript, and must not be cut in half
  if (typeof items === 'string' && /[\ud800-\udfff]/.test(items))
    items = [...items];
  const by = Math.trunc(Number(step ?? 1)) || 0;
  if (by === 0) throw new Error('slice step cannot be zero');
  const low = by > 0 ? 0 : -1;
  const high = by > 0 ? items.length : items.length - 1;
  const bound = (given: unknown, open: number): number => {
    const n = isBlank(given) ? Number.NaN : Number(given);
    if (Number.isNaN(n)) return open;
    const from = Math.ceil(n < 0 ? n + items.length : n);
    return Math.min(Math.max(from, low), high);
  };
  const first = bound(start, by > 0 ? low : high);
  const end = bound(stop, by > 0 ? high : low);
  const out: unknown[] = [];
  for (let i = first; by > 0 ? i < end : i > end; i += by) out.push(items[i]);
  return Array.isArray(value)
    ? out
    : nunjucks.runtime.copySafeness(value, out.join(''));
}

const toList = (v: unknown): unknown[] =>
  Array.isArray(v)
    ? v
    : v === undefined || v === null
      ? []
      : typeof v === 'string'
        ? [...v]
        : [v];

const attributeOf = (item: unknown, path: unknown): unknown =>
  String(path ?? '')
    .split('.')
    .reduce<unknown>(
      (acc, key) =>
        acc !== null && typeof acc === 'object'
          ? (acc as Record<string, unknown>)[key]
          : undefined,
      item,
    );

/** Jinja2 test names Nunjucks spells differently or does not have. */
const jinjaTests: Record<string, (value: unknown, arg: unknown) => boolean> = {
  none: (v) => v === null,
  true: (v) => v === true,
  false: (v) => v === false,
  in: (v, container) =>
    typeof container === 'string'
      ? container.includes(String(v))
      : Array.isArray(container)
        ? container.includes(v)
        : !!container &&
          typeof container === 'object' &&
          String(v) in container,
  '==': (v, a) => v === a,
  '!=': (v, a) => v !== a,
  '>': (v, a) => (v as number) > (a as number),
  '>=': (v, a) => (v as number) >= (a as number),
  '<': (v, a) => (v as number) < (a as number),
  '<=': (v, a) => (v as number) <= (a as number),
};

type FilterThis = {
  env: {
    getTest(name: string): (this: unknown, v: unknown, a?: unknown) => boolean;
    getFilter(name: string): (...a: unknown[]) => unknown;
  };
};

function runTest(
  self: FilterThis,
  name: string,
  value: unknown,
  arg: unknown,
): boolean {
  const own = jinjaTests[name];
  if (own) return own(value, arg);
  return self.env.getTest(name).call(self, value, arg) === true;
}

/** `sort(case_sensitive=true)`: capitals before small letters, as Python compares text. */
function sortByCodeUnit(
  items: unknown[],
  path: string | undefined,
  direction: string,
): unknown[] {
  const of = (item: unknown) =>
    (path === undefined ? item : attributeOf(item, path)) as string;
  const sign = direction === 'desc' ? -1 : 1;
  return [...items].sort((a, b) => {
    const x = of(a);
    const y = of(b);
    return x < y ? -sign : x > y ? sign : 0;
  });
}

/**
 * Jinja2's call shapes for filters whose Formfeed helper takes different arguments. Each adapter
 * recognises the Jinja2 form and otherwise hands the call to the helper, so the documented helper
 * signature keeps working in Jinja2 templates too.
 */
function installJinjaFilters(
  env: InstanceType<typeof nunjucks.Environment>,
): void {
  const lookup = env as unknown as FilterThis['env'] & {
    addFilter(name: string, fn: unknown): void;
  };
  const helperTruncate = lookup.getFilter('truncate');
  // truncate(s, length=255, killwords=False, end='...', leeway=5)
  lookup.addFilter(
    'truncate',
    function (this: FilterThis, value: unknown, ...args: unknown[]) {
      const named = keywordArgs(args);
      const p = named ? args.slice(0, -1) : args;
      if (!named && typeof p[1] !== 'boolean' && p.length < 3)
        return helperTruncate.call(this, value, ...args);
      const s = String(value ?? '');
      const length = Number(p[0] ?? named?.['length'] ?? 255);
      const killwords = Boolean(p[1] ?? named?.['killwords'] ?? false);
      const end = String(p[2] ?? named?.['end'] ?? '...');
      const leeway = Number(p[3] ?? named?.['leeway'] ?? 5);
      if (s.length <= length + leeway) return s;
      const cut = s.slice(0, Math.max(0, length - end.length));
      if (killwords) return cut + end;
      const space = cut.lastIndexOf(' ');
      return (space >= 0 ? cut.slice(0, space) : cut) + end;
    },
  );

  const helperSum = lookup.getFilter('sum');
  // sum(attribute='total', start=0); sum('total') stays the helper
  lookup.addFilter(
    'sum',
    function (this: FilterThis, value: unknown, ...args: unknown[]) {
      const named = keywordArgs(args);
      if (!named) return helperSum.call(this, value, ...args);
      const p = args.slice(0, -1);
      const total = helperSum.call(
        this,
        value,
        p[0] ?? named['attribute'],
      ) as number;
      return total + Number(p[1] ?? named['start'] ?? 0);
    },
  );

  const helperMap = lookup.getFilter('map');
  // map(attribute='x', default=…) and map('upper'); map('field') on objects stays the pluck helper
  lookup.addFilter(
    'map',
    function (this: FilterThis, value: unknown, ...args: unknown[]) {
      const named = keywordArgs(args);
      const p = named ? args.slice(0, -1) : args;
      if (named && 'attribute' in named)
        return toList(value).map((item) => {
          const v = attributeOf(item, named['attribute']);
          return v === undefined && 'default' in named ? named['default'] : v;
        });
      const items = toList(value);
      if (
        typeof p[0] === 'string' &&
        !items.some((item) => item !== null && typeof item === 'object')
      ) {
        let filter: ((...a: unknown[]) => unknown) | undefined;
        try {
          filter = lookup.getFilter(p[0]);
        } catch {
          filter = undefined;
        }
        if (filter)
          return items.map((item) => filter.call(this, item, ...p.slice(1)));
      }
      return helperMap.call(this, value, ...args);
    },
  );

  const helperSort = lookup.getFilter('sort');
  // sort(reverse=true), sort(attribute='name'), sort(false, false, 'age,name'); sort('name', 'desc')
  // stays the helper
  lookup.addFilter(
    'sort',
    function (this: FilterThis, value: unknown, ...args: unknown[]) {
      const named = keywordArgs(args);
      const p = named ? args.slice(0, -1) : args;
      if (!named && typeof p[0] !== 'boolean')
        return helperSort.call(this, value, ...args);
      const byPath = p.length > 0 && typeof p[0] !== 'boolean';
      const [reverse, caseSensitive, attribute] = byPath
        ? [
            named?.['reverse'] ?? String(p[1]).toLowerCase() === 'desc',
            named?.['case_sensitive'],
            p[0],
          ]
        : [
            p[0] ?? named?.['reverse'],
            p[1] ?? named?.['case_sensitive'],
            p[2] ?? named?.['attribute'],
          ];
      const direction = reverse ? 'desc' : 'asc';
      const paths = isBlank(attribute)
        ? [undefined]
        : String(attribute)
            .split(',')
            .map((path) => path.trim());
      // the last attribute first: sorting keeps the order of equal items, so the first one decides
      return paths.reduceRight<unknown>(
        (items, path) =>
          caseSensitive
            ? sortByCodeUnit(toList(items), path, direction)
            : helperSort.call(this, items, path, direction),
        value,
      );
    },
  );

  // selectattr('category', 'equalto', 'ROOF'); Nunjucks only knows the one-argument form
  const byAttribute = (keep: boolean) =>
    function (
      this: FilterThis,
      value: unknown,
      attribute: unknown,
      test?: unknown,
      arg?: unknown,
    ) {
      return toList(value).filter((item) => {
        const v = attributeOf(item, attribute);
        return (
          (test === undefined
            ? Boolean(v)
            : runTest(this, String(test), v, arg)) === keep
        );
      });
    };
  lookup.addFilter('selectattr', byAttribute(true));
  lookup.addFilter('rejectattr', byAttribute(false));
}

function trimChars(
  s: string,
  chars: unknown,
  side: 'both' | 'left' | 'right',
): string {
  if (chars === undefined || chars === null)
    return side === 'both'
      ? s.trim()
      : side === 'left'
        ? s.trimStart()
        : s.trimEnd();
  const set = new Set(String(chars));
  let start = 0;
  let end = s.length;
  if (side !== 'right') while (start < end && set.has(s[start] ?? '')) start++;
  if (side !== 'left') while (end > start && set.has(s[end - 1] ?? '')) end--;
  return s.slice(start, end);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Python's `repr` for JSON-shaped values: what `str()` of a list or dict shows for its items. */
function pythonRepr(v: unknown): string {
  if (v === null || v === undefined) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'number')
    return Number.isNaN(v)
      ? 'nan'
      : Number.isFinite(v)
        ? String(v)
        : v > 0
          ? 'inf'
          : '-inf';
  if (typeof v === 'string') {
    const quote = v.includes("'") && !v.includes('"') ? '"' : "'";
    const escaped = v
      .replace(/\\/g, '\\\\')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
    return (
      quote + (quote === "'" ? escaped.replace(/'/g, "\\'") : escaped) + quote
    );
  }
  if (Array.isArray(v)) return `[${v.map(pythonRepr).join(', ')}]`;
  if (isPlainObject(v))
    return `{${Object.entries(v)
      .map(([k, item]) => `${pythonRepr(k)}: ${pythonRepr(item)}`)
      .join(', ')}}`;
  return String(v);
}

/** The names a loop binds: `x`, or `k` and `v`. */
const loopNames = (name: NunjucksNode): NunjucksNode[] =>
  name.typename === 'Array' ? (name.children ?? []) : [name];

/**
 * `{% for line in lines if line.qty > 1 %}`: Jinja2 loops over the items that pass. Nunjucks reads
 * `lines if line.qty > 1` as an inline `if` and asks it once, before there is a `line`: the loop printed
 * nothing, or, with a condition such as `not line.hidden`, every item. In parentheses it is an inline
 * `if` in Jinja2 too. Jinja2 refuses one with an `else`, which Nunjucks reads and which stays as it is.
 */
function installLoopFilter(): void {
  const { compiler, nodes, parser } = nunjucks;
  // a kind of inline `if`, so that the code generator takes it where an expression stands
  const LoopFilter = nodes.InlineIf.extend('LoopFilter', {
    fields: ['arr', 'name', 'cond'],
  });
  nodes.LoopFilter = LoopFilter;
  const parseFor = parser.Parser.prototype.parseFor;
  parser.Parser.prototype.parseFor = function () {
    const loop = parseFor.call(this);
    const list = loop['arr'] as NunjucksNode;
    if (list.typename === 'InlineIf' && !list['else_'])
      loop['arr'] = new LoopFilter(
        list.lineno,
        list.colno,
        list['body'],
        loop['name'],
        list['cond'],
      );
    return loop;
  };
  Object.assign(nunjucks.runtime, { formfeedFilterLoop: filterLoop });
  compiler.Compiler.prototype.compileLoopFilter = function (node, frame) {
    // the condition sees the item under the loop's own names, and `loop` as the loop around has it
    const inner = frame.push();
    const ids = loopNames(node['name'] as NunjucksNode).map((name) => {
      const id = this._tmpid();
      inner.set(String(name.value), id);
      return id;
    });
    this._emit('runtime.formfeedFilterLoop(');
    this._compileExpression(node['arr'], frame);
    this._emit(`, ${ids.length}, function(${ids.join(', ')}) { return `);
    this._compileExpression(node['cond'], inner);
    this._emit('; })');
  };
}

/** Tells a name that is read from one that is called: see `readName`. */
function installNames(): void {
  const prototype = nunjucks.compiler.Compiler.prototype;
  Object.assign(nunjucks.runtime, { formfeedReadName: readName });
  const compileFunCall = prototype.compileFunCall;
  prototype.compileFunCall = function (node, frame) {
    (node['name'] as NunjucksNode)['called'] = true;
    compileFunCall.call(this, node, frame);
  };
  const compileSymbol = prototype.compileSymbol;
  prototype.compileSymbol = function (node, frame) {
    if (node['called'] || frame.lookup(String(node.value)))
      compileSymbol.call(this, node, frame);
    else
      this._emit(`runtime.formfeedReadName(context, frame, "${node.value}")`);
  };
}

/**
 * `a ~ b` and `a + b` through functions of ours, so that a missing value adds nothing to a text. The
 * parser nests `a + b - c` as `a + (b - c)`, which the JavaScript written without parentheses read from
 * left to right, as Python does; `leftToRight` keeps that order now that the operands are arguments.
 */
function installJoins(): void {
  const prototype = nunjucks.compiler.Compiler.prototype;
  const { nodes } = nunjucks;
  Object.assign(nunjucks.runtime, {
    formfeedAdd: addValues,
    formfeedJoin: joinText,
  });
  const leftToRight = (
    type: 'Add' | 'Concat',
    fn: string,
  ): typeof prototype.compileAdd =>
    function (node, frame) {
      const left = node['left'] as NunjucksNode;
      const right = node['right'] as NunjucksNode;
      if (right.typename === 'Add' || right.typename === 'Sub') {
        const { lineno, colno } = node;
        const first = new nodes[type](lineno, colno, left, right['left']);
        this.compile(
          new nodes[right.typename](lineno, colno, first, right['right']),
          frame,
        );
        return;
      }
      this._emit(`runtime.${fn}(`);
      this.compile(left, frame);
      this._emit(', ');
      this.compile(right, frame);
      this._emit(')');
    };
  prototype.compileAdd = leftToRight('Add', 'formfeedAdd');
  prototype.compileConcat = leftToRight('Concat', 'formfeedJoin');
}

let compatInstalled = false;
function installCompat(): void {
  if (compatInstalled) return;
  compatInstalled = true;
  nunjucks.installJinjaCompat();
  // `not a == b` means `not (a == b)` in Jinja2, and nunjucks' parser builds exactly that tree, but
  // its code generator writes `!` in front of the operand's JavaScript without parentheses, so it
  // runs as `(!a) == b`: `{% if not status == 'paid' %}` never fired. Wrapping the operand keeps a
  // simple `not x` identical and gives the compound case the Jinja2 meaning.
  nunjucks.compiler.Compiler.prototype.compileNot = function (node, frame) {
    this._emit('!(');
    this.compile(node.target, frame);
    this._emit(')');
  };
  // `{% set ns.total = ns.total + 1 %}` (Jinja2 namespaces): nunjucks' parser accepts an attribute as
  // the target, but its code generator only handles names and crashed reading the target's name.
  const compileSet = nunjucks.compiler.Compiler.prototype.compileSet;
  (nunjucks.runtime as unknown as Record<string, unknown>)[
    'formfeedSetAttribute'
  ] = setNamespaceAttribute;
  nunjucks.compiler.Compiler.prototype.compileSet = function (node, frame) {
    const [target, ...more] = node.targets;
    if (!target || more.length || target.typename !== 'LookupVal')
      return compileSet.call(this, node, frame);
    this._emit('runtime.formfeedSetAttribute(');
    this._compileExpression(target['target'], frame);
    this._emit(', ');
    this._compileExpression(target['val'], frame);
    this._emit(', ');
    if (node.value) this._compileExpression(node.value, frame);
    else this.compile(node.body, frame);
    this._emitLine(');');
  };
  installLoopFilter();
  installNames();
  installJoins();
  // `{{ values }}` prints a list or dict the way Python does (`[1, 2]`, `{'a': 1}`), which is what
  // templates such as chart scripts (`"data": {{ values }}`) rely on; JavaScript would print `1,2`.
  // A method that is not called (`{{ name.upper }}`, or `{{ order.items }}` of an order without items)
  // prints nothing instead of its source code.
  const suppressValue = nunjucks.runtime.suppressValue;
  nunjucks.runtime.suppressValue = (val: unknown, autoescape: boolean) =>
    suppressValue(
      isBlank(val)
        ? ''
        : Array.isArray(val) || isPlainObject(val)
          ? pythonRepr(val)
          : val,
      autoescape,
    );
  const original = nunjucks.runtime.memberLookup;
  nunjucks.runtime.memberLookup = (
    obj: unknown,
    val: unknown,
    ...rest: unknown[]
  ) => {
    // three bounds instead of a key: `values[0:2]`
    if (rest.length === 2) return sliceOf(obj, val, rest[0], rest[1]);
    // Sandbox: a template must not walk the prototype chain to the `Function` constructor and run
    // arbitrary JavaScript in the render process (server-side template injection, CWE-1336). Nunjucks
    // has no sandbox of its own — unlike LiquidJS's `ownPropertyOnly` and Handlebars with prototype
    // access off — so `{{ range.constructor("…")() }}`, `{{ "".constructor.constructor("…")() }}`
    // and `{{ data.constructor.constructor("…")() }}` all reached `Function`. Refuse the three keys
    // that start such a chain, and refuse every property of a function value (a global like `range`
    // or `cycler`, or a method pulled off an object), so neither the first nor a later step connects.
    // Spec 11's threat table promises exactly this. Legitimate access is to fields of data and to
    // object methods, which the branches below still serve.
    if (val === 'constructor' || val === '__proto__' || val === 'prototype') {
      return undefined;
    }
    if (typeof obj === 'function') {
      return undefined;
    }
    if (
      typeof obj === 'string' &&
      typeof val === 'string' &&
      Object.prototype.hasOwnProperty.call(stringMethods, val)
    ) {
      const method = stringMethods[val];
      if (method) return (...args: unknown[]) => method(obj, ...args);
    }
    // A field of the data wins over the Python dict method of the same name. The Jinja compat layer
    // answers `items`, `keys`, `values`, `get`, `pop`, `update`... with dict methods on every object,
    // ahead of real properties, so `invoice.items` was a function and `{% for line in
    // invoice.items %}` rendered nothing. `meta.items()` still works where there is no such field.
    if (
      obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      typeof val === 'string' &&
      Object.prototype.hasOwnProperty.call(obj, val)
    ) {
      const own = (obj as Record<string, unknown>)[val];
      return typeof own === 'function'
        ? (...args: unknown[]) =>
            (own as (...a: unknown[]) => unknown).apply(obj, args)
        : own;
    }
    if (
      obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      val === 'get' &&
      !('get' in obj)
    ) {
      return (key: unknown, fallback?: unknown) =>
        String(key) in obj
          ? (obj as Record<string, unknown>)[String(key)]
          : fallback;
    }
    return original(obj, val, ...rest);
  };
  // The time limit is checked from inside the render (`tick` in limits.ts), because nothing outside
  // can stop a synchronous one: at the top of every loop step (all four loop forms of the code
  // generator write their `loop.*` bindings through `_emitLoopBindings`) and at every call a template
  // makes (helpers, macros, `caller()`), so neither a loop nor a recursion outlives the limit.
  (nunjucks.runtime as unknown as Record<string, unknown>)['formfeedTick'] =
    tick;
  const emitLoopBindings =
    nunjucks.compiler.Compiler.prototype._emitLoopBindings;
  nunjucks.compiler.Compiler.prototype._emitLoopBindings = function (
    node,
    arr,
    i,
    len,
  ) {
    this._emitLine('runtime.formfeedTick();');
    emitLoopBindings.call(this, node, arr, i, len);
  };
  const callWrap = nunjucks.runtime.callWrap;
  nunjucks.runtime.callWrap = (obj, name, context, args) => {
    tick();
    return callWrap(obj, name, context, args);
  };
  // A regular expression literal (`r/…/`, which Nunjucks has and Jinja2 does not) is the one way a
  // template could make a regular expression, and its match is a single step no time check reaches:
  // `r/(a+)+$/.test("aaa…!")` backtracks exponentially, for hours at forty characters. Templates get
  // none; the string helpers cover search and replace.
  const compileLiteral = nunjucks.compiler.Compiler.prototype.compileLiteral;
  nunjucks.compiler.Compiler.prototype.compileLiteral = function (node) {
    if (node.value instanceof RegExp)
      this.fail(
        'Regular expressions (r/…/) are not supported in templates',
        node.lineno,
        node.colno,
      );
    compileLiteral.call(this, node);
  };
}

// --- environment -----------------------------------------------------------------------------

class PartialLoader extends nunjucks.Loader {
  async = false;
  constructor(private readonly lookup: PartialResolver) {
    super();
  }
  getSource(
    name: string,
  ): { src: string; path: string; noCache: boolean } | null {
    const src = this.lookup(name);
    return src === undefined ? null : { src, path: name, noCache: true };
  }
}

function createEnvironment(
  ctx: RenderContext,
): InstanceType<typeof nunjucks.Environment> {
  installCompat();
  const env = new nunjucks.Environment(
    new PartialLoader(ctx.partials) as never,
    {
      // office text is escaped when its markup is restored, so escaping here would double it
      autoescape: ctx.mode !== 'office',
      throwOnUndefined: false,
      trimBlocks: false,
      lstripBlocks: false,
    },
  );
  for (const [name, { fn, html }] of ctx.helpers.bind(ctx)) {
    const wrapped = (...args: unknown[]) => {
      const result = fn(...args);
      return html
        ? new nunjucks.runtime.SafeString(String(result ?? ''))
        : result;
    };
    env.addFilter(name, wrapped as never);
    env.addGlobal(name, wrapped);
  }
  env.addGlobal('namespace', namespace);
  // a global, so `data.brand` still wins: Nunjucks looks up the context before the globals
  if (ctx.brand) env.addGlobal('brand', ctx.brand);
  installJinjaFilters(env);
  return env;
}

const validationContext: RenderContext = {
  locale: 'en',
  timezone: 'UTC',
  currency: 'EUR',
  partials: () => undefined,
  helpers: defaultHelpers(),
  limits: { ms: 2000, outputBytes: 20 * 1024 * 1024, includeDepth: 8 },
  i18n: {},
};

function toSyntaxError(e: unknown, fallbackLine = 1): EngineSyntaxError {
  const err = e as { message?: string; lineno?: number; colno?: number };
  const message = String(err.message ?? e)
    .replace(/^\(.*?\)\s*/, '')
    .replace(/^\[Line \d+, Column \d+\]\s*/, '')
    .trim();
  const fromMessage = /\[Line (\d+), Column (\d+)\]/.exec(
    String(err.message ?? ''),
  );
  const line =
    typeof err.lineno === 'number'
      ? err.lineno + 1
      : fromMessage
        ? Number(fromMessage[1])
        : fallbackLine;
  const column =
    typeof err.colno === 'number'
      ? err.colno + 1
      : fromMessage
        ? Number(fromMessage[2])
        : 1;
  return new EngineSyntaxError('jinja2', message, line, column);
}

// --- analysis --------------------------------------------------------------------------------

function nodeRange(node: NunjucksNode, length = 1): Range {
  return rangeAt(node.lineno + 1, node.colno + 1, length);
}

/** Flattens `a.b.c` / `a['b']` lookups into a path; undefined when dynamic. */
function pathOf(
  node: NunjucksNode,
): { path: string[]; root: NunjucksNode } | undefined {
  if (node.typename === 'Symbol')
    return { path: [String(node.value)], root: node };
  if (node.typename === 'LookupVal') {
    const target = pathOf(node['target'] as NunjucksNode);
    const val = node['val'] as NunjucksNode;
    if (!target) return undefined;
    if (val.typename === 'Literal')
      return { path: [...target.path, String(val.value)], root: target.root };
    return target; // dynamic index: keep the known prefix
  }
  return undefined;
}

interface Walk {
  variables: VariableRef[];
  filters: FilterRef[];
  includes: IncludeRef[];
  /** Names bound by the template, innermost last: name → the data path it stands for, or null. */
  scopes: Array<Map<string, string[] | null>>;
  helpers: HelperRegistry;
}

function inScope(w: Walk, name: string): boolean {
  return w.scopes.some((s) => s.has(name));
}

/** The data path a bound name stands for in the innermost scope that binds it. */
function sourceOf(w: Walk, name: string): string[] | null {
  for (let i = w.scopes.length - 1; i >= 0; i--) {
    const scope = w.scopes[i];
    if (scope?.has(name)) return scope.get(name) ?? null;
  }
  return null;
}

function walk(node: NunjucksNode | undefined, w: Walk): void {
  if (!node || typeof node !== 'object') return;
  switch (node.typename) {
    case 'Symbol':
    case 'LookupVal': {
      const p = pathOf(node);
      // `True`, `False` and `None` parse as names but are literals: never a read of the data
      if (node.typename === 'Symbol' && jinjaLiterals.has(String(node.value)))
        return;
      if (p) {
        const root = p.path[0] ?? '';
        const bound = inScope(w, root);
        w.variables.push({
          path: p.path,
          range: nodeRange(p.root, p.path.join('.').length),
          kind: bound ? 'loop-var' : 'read',
          ...(bound ? { source: sourceOf(w, root) } : {}),
        });
      }
      if (node.typename === 'LookupVal' && !p) {
        walk(node['target'] as NunjucksNode, w);
        walk(node['val'] as NunjucksNode, w);
      } else if (node.typename === 'LookupVal') {
        // dynamic parts still contain reads, e.g. items[key]
        const val = node['val'] as NunjucksNode;
        if (val.typename !== 'Literal') walk(val, w);
      }
      return;
    }
    case 'Filter': {
      const nameNode = node['name'] as NunjucksNode;
      const name = String(nameNode.value);
      w.filters.push({
        name,
        range: nodeRange(nameNode, name.length),
        known: w.helpers.has(name) || nunjucksBuiltinFilters.has(name),
      });
      const args = node['args'] as NunjucksNode;
      for (const child of args.children ?? []) walk(child, w);
      return;
    }
    case 'FunCall': {
      const nameNode = node['name'] as NunjucksNode;
      if (
        nameNode.typename === 'Symbol' &&
        (w.helpers.has(String(nameNode.value)) ||
          builtinFunctions.has(String(nameNode.value)) ||
          builtinRoots.has(String(nameNode.value)))
      ) {
        const name = String(nameNode.value);
        w.filters.push({
          name,
          range: nodeRange(nameNode, name.length),
          known: true,
        });
      } else {
        walk(nameNode, w);
      }
      const args = node['args'] as NunjucksNode;
      for (const child of args.children ?? []) walk(child, w);
      return;
    }
    case 'For': {
      const list = node['arr'] as NunjucksNode;
      const filtered = list.typename === 'LoopFilter';
      const arr = filtered ? (list['arr'] as NunjucksNode) : list;
      walk(arr, w);
      const source = pathOf(arr);
      const names = loopNames(node['name'] as NunjucksNode);
      // `for line in group.items` inside `for group in groups` → groups.items
      const root = source?.path[0] ?? '';
      const items = !source
        ? null
        : inScope(w, root)
          ? ((s) => (s ? [...s, ...source.path.slice(1)] : null))(
              sourceOf(w, root),
            )
          : source.path;
      const scope = new Map<string, string[] | null>();
      for (const n of names) {
        const name = String(n.value);
        // `for k, v in dict` unpacks; only a single loop variable maps onto the array items
        const bound = names.length === 1 ? items : null;
        scope.set(name, bound);
        w.variables.push({
          path: [name],
          range: nodeRange(n, name.length),
          kind: 'loop-var',
          source: bound,
        });
      }
      w.scopes.push(scope);
      if (filtered) walk(list['cond'] as NunjucksNode, w);
      walk(node['body'] as NunjucksNode, w);
      w.scopes.pop();
      walk(node['else_'] as NunjucksNode, w);
      return;
    }
    case 'Set': {
      for (const target of (node['targets'] as NunjucksNode[]) ?? []) {
        const p = pathOf(target);
        if (p) {
          w.variables.push({
            path: p.path,
            range: nodeRange(p.root, p.path.join('.').length),
            kind: 'assigned',
          });
          // `{% set ns.total = … %}` changes a namespace that is already bound; do not rebind it
          if (p.path.length === 1 || !inScope(w, p.path[0] ?? ''))
            w.scopes[0]?.set(p.path[0] ?? '', null);
        }
      }
      walk(node['value'] as NunjucksNode, w);
      walk(node['body'] as NunjucksNode, w);
      return;
    }
    case 'Macro': {
      const args = node['args'] as NunjucksNode;
      const scope = new Map<string, string[] | null>();
      for (const child of args.children ?? []) {
        if (child.typename === 'Symbol') scope.set(String(child.value), null);
        // `macro f(a, b=1)`: the defaulted arguments sit in a KeywordArgs node of key/value pairs
        if (child.typename === 'KeywordArgs')
          for (const pair of child.children ?? []) {
            const key = pair['key'] as NunjucksNode | undefined;
            if (key) scope.set(String(key.value), null);
            walk(pair['value'] as NunjucksNode, w);
          }
      }
      const nameNode = node['name'] as NunjucksNode;
      w.scopes[0]?.set(String(nameNode.value), null);
      w.scopes.push(scope);
      walk(node['body'] as NunjucksNode, w);
      w.scopes.pop();
      return;
    }
    case 'Pair': {
      // `{ size: 120 }` and `qrcode(x, size=120)`: the compiler turns a Symbol key into a string
      // literal, so only the value is a read
      walk(node['value'] as NunjucksNode, w);
      return;
    }
    case 'Include':
    case 'Extends':
    case 'Import':
    case 'FromImport': {
      const tpl = node['template'] as NunjucksNode;
      if (tpl.typename === 'Literal')
        w.includes.push({
          name: String(tpl.value),
          range: nodeRange(tpl, String(tpl.value).length + 2),
        });
      else walk(tpl, w);
      if (node.typename === 'Import')
        w.scopes[0]?.set(
          String((node['target'] as NunjucksNode | undefined)?.value ?? ''),
          null,
        );
      if (node.typename === 'FromImport')
        for (const n of (node['names'] as NunjucksNode).children ?? [])
          w.scopes[0]?.set(
            String(
              n.typename === 'Pair'
                ? (n['value'] as NunjucksNode).value
                : n.value,
            ),
            null,
          );
      return;
    }
    default:
      break;
  }
  if (node.children) {
    for (const child of node.children) walk(child, w);
    return;
  }
  for (const field of node.fields ?? []) {
    const value = node[field];
    if (Array.isArray(value)) for (const v of value) walk(v as NunjucksNode, w);
    else if (
      value &&
      typeof value === 'object' &&
      'typename' in (value as object)
    )
      walk(value as NunjucksNode, w);
  }
}

export function analyzeJinja2(
  source: string,
  opts: AnalyzeOptions = {},
): Analysis {
  const helpers = opts.helpers ?? defaultHelpers();
  const { blocks, diagnostics } = scanBlocks(source, jinjaTags);
  const w: Walk = {
    variables: [],
    filters: [],
    includes: [],
    scopes: [new Map()],
    helpers,
  };
  try {
    installCompat();
    const root = nunjucks.parser.parse(source, [], {});
    walk(root, w);
  } catch (e) {
    const err = toSyntaxError(e);
    if (!diagnostics.some((d) => d.severity === 'error')) {
      diagnostics.push({
        severity: 'error',
        code: 'syntax-error',
        message: err.message,
        range: rangeAt(err.line, err.column, 1),
      });
    }
  }
  const registry = helpers as HelperRegistry & {
    deprecationOf?: (name: string) => string | undefined;
  };
  for (const f of w.filters) {
    const preferred = registry.deprecationOf?.(f.name);
    if (preferred) {
      diagnostics.push({
        severity: 'warning',
        code: 'deprecated-filter',
        message: `"${f.name}" is an apitemplate.io compatibility alias; use "${preferred}"`,
        args: { name: f.name, preferred },
        range: f.range,
        fix: { title: `Rename to ${preferred}`, replacement: preferred },
      });
    } else if (unavailableHelper(f.name)) {
      diagnostics.push({
        severity: 'warning',
        code: 'unavailable-helper',
        message: unavailableHelper(f.name) as string,
        range: f.range,
      });
    } else if (!f.known) {
      diagnostics.push({
        severity: 'error',
        code: 'unknown-filter',
        message: `Unknown filter or helper "${f.name}"`,
        args: { name: f.name, kind: 'filter-or-helper' },
        range: f.range,
      });
    }
  }
  const dataDiagnostics: Diagnostic[] = missingPathDiagnostics(
    w.variables,
    opts.sampleData,
    new Map(),
    builtinRoots,
  );
  return {
    variables: w.variables,
    filters: w.filters,
    includes: w.includes,
    blocks,
    diagnostics: [...diagnostics, ...dataDiagnostics],
  };
}

// --- engine ----------------------------------------------------------------------------------

class Jinja2Template implements CompiledTemplate {
  readonly engine = 'jinja2' as const;
  private readonly runtimes = new WeakMap<
    RenderContext,
    InstanceType<typeof nunjucks.Template>
  >();

  constructor(
    readonly name: string,
    readonly source: string,
  ) {}

  private runtime(ctx: RenderContext): InstanceType<typeof nunjucks.Template> {
    let tpl = this.runtimes.get(ctx);
    if (!tpl) {
      const env = createEnvironment(ctx);
      tpl = new nunjucks.Template(this.source, env, this.name, true);
      this.runtimes.set(ctx, tpl);
    }
    return tpl;
  }

  render(data: unknown, ctx: RenderContext): Promise<string> {
    const started = Date.now();
    const tpl = this.runtime(ctx);
    return new Promise<string>((resolve, reject) => {
      const deadline = openDeadline(ctx.limits, started);
      try {
        tpl.render(
          (data ?? {}) as object,
          (err: unknown, res: string | null) => {
            // stopped at its time limit: Nunjucks has wrapped the error into one of its own
            if (err && deadline.hit) {
              reject(deadline.hit);
              return;
            }
            if (err) {
              const e = err as {
                message?: string;
                lineno?: number;
                colno?: number;
              };
              reject(
                new RenderError(
                  'jinja2',
                  String(e.message ?? err).replace(/^\(.*?\)\s*/, ''),
                  e.lineno === undefined ? undefined : e.lineno + 1,
                  e.colno === undefined ? undefined : e.colno + 1,
                ),
              );
              return;
            }
            try {
              resolve(enforceLimits(res ?? '', started, ctx.limits));
            } catch (limit) {
              reject(limit);
            }
          },
        );
      } catch (e) {
        reject(
          deadline.hit ??
            (e instanceof Error ? e : new RenderError('jinja2', String(e))),
        );
      } finally {
        deadline.close();
      }
    });
  }
}

export const jinja2Engine: Engine = {
  id: 'jinja2',
  compile(source: string, opts: CompileOptions = {}): CompiledTemplate {
    if (typeof source !== 'string') throw notText('jinja2', source);
    const name = opts.name ?? 'template';
    try {
      installCompat();
      // eager compile against a throw-away environment surfaces syntax errors now
      new nunjucks.Template(
        source,
        createEnvironment(validationContext),
        name,
        true,
      );
    } catch (e) {
      throw toSyntaxError(e);
    }
    return new Jinja2Template(name, source);
  },
  analyze: analyzeJinja2,
  render: (tpl, data, ctx) => tpl.render(data, ctx),
};
