import { describe, expect, it } from 'vitest';
import { defaultHelpers } from '../helpers';
import type { RenderContext } from '../types';
import { jinja2Engine } from './jinja2';

/**
 * Jinja2 templates that used to render without an error and print the wrong thing. Each expected text
 * is what Python's Jinja2 3.1.6 prints for the same template and data, except where a case says so.
 */
const ctx = (over: Partial<RenderContext> = {}): RenderContext => ({
  locale: 'en-GB',
  timezone: 'Europe/Berlin',
  currency: 'EUR',
  partials: () => undefined,
  helpers: defaultHelpers(),
  limits: { ms: 5000, outputBytes: 20 * 1024 * 1024, includeDepth: 8 },
  // plain text, so that the cases can be read: a quote stays a quote
  mode: 'office',
  ...over,
});

const render = (source: string, data: unknown = {}, context = ctx()) =>
  jinja2Engine.render(jinja2Engine.compile(source), data, context);

const lines = [
  { n: 1, name: 'a', hidden: true },
  { n: 3, name: 'c' },
  { n: 2, name: 'b' },
];

describe('a loop with a condition', () => {
  it.each([
    // the loop's own numbers count the items that pass
    [
      '{% for x in lines if x.n > 1 %}{{ loop.index }}/{{ loop.length }}:{{ x.name }}{% if not loop.last %}, {% endif %}{% endfor %}',
      '1/2:c, 2/2:b',
    ],
    // these two used to print every item, the hidden one included
    ['{% for x in lines if not x.hidden %}{{ x.name }}{% endfor %}', 'cb'],
    ["{% for x in lines if x.name != 'c' %}{{ x.name }}{% endfor %}", 'ab'],
    [
      "{% for x in lines if x.n > 1 and x.name | upper == 'B' %}{{ x.name }}{% endfor %}",
      'b',
    ],
    ["{% for ch in 'abc' if ch != 'b' %}{{ ch }}{% endfor %}", 'ac'],
    [
      '{% for x in missing if x.n > 1 %}{{ x.name }}{% else %}none{% endfor %}',
      'none',
    ],
    [
      '{% for x in lines if x.n > 9 %}{{ x.name }}{% else %}none{% endfor %}',
      'none',
    ],
    [
      '{% for x in lines if x.n > 1 %}{{ x.name }}{% else %}none{% endfor %}',
      'cb',
    ],
    [
      '{% for k, v in prices.items() if v > 1 %}{{ k }}{{ v }} {% endfor %}',
      'b2 c3 ',
    ],
    // the condition sees the loop around it, `loop` included, and not the numbers of its own loop
    [
      '{% for r in rows %}{% for x in lines if x.n > r.min %}{{ r.id }}{{ x.name }}{{ loop.index }} {% endfor %}{% endfor %}',
      '1c1 1b2 2c1 ',
    ],
    [
      '{% for r in rows %}{% for x in lines if x.n > loop.index %}{{ x.name }}{% endfor %};{% endfor %}',
      'cb;c;',
    ],
  ])('%s', async (source, expected) => {
    const data = {
      lines,
      prices: { a: 1, b: 2, c: 3 },
      rows: [
        { id: 1, min: 1 },
        { id: 2, min: 2 },
      ],
    };
    expect(await render(source, data)).toBe(expected);
  });

  it('works on the keys and values of an object, which Nunjucks loops over without items()', async () => {
    expect(
      await render(
        '{% for k, v in prices if v > 1 %}{{ loop.index }}{{ k }}{{ v }} {% endfor %}',
        { prices: { a: 1, b: 2, c: 3 } },
      ),
    ).toBe('1b2 2c3 ');
  });

  it('leaves an inline if alone: in parentheses, or with an else', async () => {
    const data = { lines, on: true, other: [{ name: 'z' }] };
    for (const [source, expected] of [
      ['{% for x in (lines if on) %}{{ x.name }}{% endfor %}', 'acb'],
      ['{% for x in (lines if not on) %}{{ x.name }}{% endfor %}', ''],
      // Python refuses this one; Nunjucks reads it, and templates may use it
      [
        '{% for x in lines if not on else other %}{{ x.name }}{% endfor %}',
        'z',
      ],
    ] as const)
      expect(await render(source, data), source).toBe(expected);
  });

  it('is checked against the sample data item by item', () => {
    const analysis = jinja2Engine.analyze(
      '{% for x in lines if x.n > least and x.nope %}{{ x.name }}{% endfor %}',
      { sampleData: { lines, least: 1 } },
    );
    expect(analysis.diagnostics.map((d) => d.message)).toEqual([
      '"x.nope" is not present in the sample data',
    ]);
    expect(
      analysis.variables.map((v) => `${v.path.join('.')} ${v.kind}`),
    ).toEqual([
      'lines read',
      'x loop-var',
      'x.n loop-var',
      'least read',
      'x.nope loop-var',
      'x.name loop-var',
    ]);
  });
});

describe('a name that is read and not called', () => {
  it('is a field of the data, never the helper of that name', async () => {
    expect(
      await render(
        "[{{ date }}][{{ title | upper }}][{{ currency | default('none') }}][{% if number %}yes{% else %}no{% endif %}][{{ first is defined }}]",
      ),
    ).toBe('[][][none][no][false]');
    // a macro and a partial look names up the same way
    expect(
      await render('{% macro row() %}[{{ date }}]{% endmacro %}{{ row() }}'),
    ).toBe('[]');
    expect(
      await render(
        '{% include "head" %}',
        {},
        ctx({ mode: 'html', partials: () => '[{{ title }}]' }),
      ),
    ).toBe('[]');
  });

  it('is not a global function or something every JavaScript object has', async () => {
    for (const name of [
      'range',
      'cycler',
      'joiner',
      'namespace',
      'constructor',
      'toString',
      '__proto__',
    ])
      expect(await render(`[{{ ${name} }}]`), name).toBe('[]');
  });

  it('still finds the data, the variables of the template, the brand kit and the literals', async () => {
    expect(
      await render(
        '{{ date }}|{% set title = "T" %}{{ title }}|{{ brand.name }}|{{ True }}|{{ None is none }}',
        { date: '2024-03-12' },
        ctx({ brand: { name: 'Fennlor' } as never }),
      ),
    ).toBe('2024-03-12|T|Fennlor|true|true');
  });

  it('still calls helpers, global functions and macros by their names', async () => {
    expect(
      await render(
        [
          '{{ upper("x") }}',
          '{{ range(3) | join(",") }}',
          '{% set c = cycler("odd", "even") %}{{ c.next() }}{{ c.next() }}',
          '{% set ns = namespace(n=1) %}{{ ns.n }}',
          '{% macro title(x) %}<{{ x }}>{% endmacro %}{{ title("own") }}',
          '{% set again = title %}{{ again("value") }}',
          '{% call title("body") %}{% endcall %}',
        ].join('|'),
      ),
    ).toBe('X|0,1,2|oddeven|1|<own>|<value>|<body>');
  });

  it('prints nothing for a method that is not called', async () => {
    // Python prints `<built-in method …>`; Formfeed printed the JavaScript of the method
    expect(
      await render('[{{ name.upper }}][{{ order.items }}][{{ m }}]', {
        name: 'x',
        order: {},
      }),
    ).toBe('[][][]');
    expect(
      await render(
        '{% macro m() %}x{% endmacro %}[{{ m }}][{{ "a" ~ name.upper }}]',
        { name: 'x' },
      ),
    ).toBe('[][a]');
  });

  it('is reported when the sample data does not have it', () => {
    const messages = (source: string) =>
      jinja2Engine
        .analyze(source, { sampleData: { invoice: { date: 'x' } } })
        .diagnostics.map((d) => d.message);
    expect(messages('{{ title }}{{ range }}')).toEqual([
      '"title" is not present in the sample data',
      '"range" is not present in the sample data',
    ]);
    expect(
      messages(
        '{{ date(invoice.date) }}{% for i in range(3) %}{{ loop.index }}{% endfor %}{{ brand.name }}{{ None }}',
      ),
    ).toEqual([]);
  });
});

describe('text joined with a missing value', () => {
  it.each([
    [
      "{{ 'a' ~ missing }}|{{ missing ~ 'a' }}|{{ 'a' ~ missing ~ 'b' }}|{{ 1 ~ 2 }}",
      'a|a|ab|12',
    ],
    ["{% set a = 'x' ~ missing %}{{ a }}", 'x'],
  ])('%s', async (source, expected) => {
    expect(await render(source)).toBe(expected);
  });

  it('has nothing in its place with +, and null counts as missing', async () => {
    // Python stops at `'a' + missing` and prints `aNone` for null
    const data = { customer: { first: 'Max' }, nothing: null };
    expect(
      await render(
        "{{ customer.first + ' ' + customer.last }}|{{ customer.last + ', ' + customer.first }}|{{ 'a' ~ nothing }}|{{ 'a' + nothing }}",
        data,
      ),
    ).toBe('Max |, Max|a|a');
    expect(
      await render("{{ ('<b>' | safe) + missing }}", {}, ctx({ mode: 'html' })),
    ).toBe('&lt;b&gt;');
  });

  it('is no reason to calculate with it: a missing number still stops the helpers', async () => {
    expect(await render('{{ 1 + missing }}')).toBe('NaN');
    await expect(render('{{ (1 + missing) | money }}')).rejects.toThrow(
      'a value that is missing or not a number',
    );
  });

  it('leaves the order of a calculation as it is, from left to right', async () => {
    expect(
      await render(
        "{{ 7 + 5 - 2 }}|{{ 7 - 5 + 2 }}|{{ 0.7 + 0.1 - 0.3 }}|{{ 1 + 2 * 3 - 4 }}|{{ 10 - 3 - 2 + 1 }}|{{ 'a' + 'b' }}",
      ),
    ).toBe('10|4|0.49999999999999994|3|6|ab');
    // Python stops here; this is what these always printed
    expect(await render("{{ 'x' ~ 1 + 2 }}|{{ 'x' + 1 + 2 }}")).toBe('x12|x12');
  });
});

describe('a slice', () => {
  it.each([
    [
      '{{ s[0:3] }}|{{ s[2:] }}|{{ s[-2:] }}|{{ s[:-1] }}|{{ s[-9:] }}|{{ s[0:99] }}|{{ s[::2] }}|{{ s[::-1] }}|{{ s[4:1] }}',
      'abc|cdef|ef|abcde|abcdef|abcdef|ace|fedcba|',
    ],
    [
      "{{ s[0:3] | upper }}|{{ s[:3] ~ '…' }}|{{ s[:3] | length }}",
      'ABC|abc…|3',
    ],
    // past the end there used to be an empty item, before the start nothing at all
    [
      '{% for x in l[0:5] %}[{{ x }}]{% endfor %}|{% for x in l[-5:] %}[{{ x }}]{% endfor %}|{% for x in l[-2:] %}[{{ x }}]{% endfor %}|{% for x in l[1:2] %}[{{ x }}]{% endfor %}',
      '[1][2][3]|[1][2][3]|[2][3]|[2]',
    ],
    [
      '{{ l[::-1] }}|{{ l[5:] }}|{{ l[3:] }}|{{ l[None:2] }}|{{ l[2::-1] }}',
      '[3, 2, 1]|[]|[]|[1, 2]|[3, 2, 1]',
    ],
  ])('%s', async (source, expected) => {
    expect(await render(source, { s: 'abcdef', l: [1, 2, 3] })).toBe(expected);
  });

  it('of something that is missing or has no parts is missing too', async () => {
    expect(
      await render(
        "[{{ missing[0:3] }}][{{ a.b.c[0:3] | default('none') }}][{{ n[0:3] }}]{% for x in missing[:2] %}x{% endfor %}",
        { n: 12345 },
      ),
    ).toBe('[][none][]');
  });

  it('never cuts a character in half', async () => {
    expect(await render('{{ s[0:2] }}|{{ s[-2:] }}', { s: '😀a😀' })).toBe(
      '😀a|a😀',
    );
  });

  it('of markup stays markup, and of text is escaped', async () => {
    expect(
      await render(
        '{{ (html | safe)[0:3] }}|{{ html[0:3] }}',
        { html: '<b>x</b>' },
        ctx({ mode: 'html' }),
      ),
    ).toBe('<b>|&lt;b&gt;');
  });

  it('with a step of zero is an error, not a loop without an end', async () => {
    await expect(render('{{ l[::0] }}', { l: [1, 2] })).rejects.toThrow(
      'slice step cannot be zero',
    );
  });
});

describe('sort with the arguments of Jinja2', () => {
  const people = [
    { name: 'Max', age: 30 },
    { name: 'erika', age: 25 },
    { name: 'Jane', age: 30 },
  ];
  it.each([
    ['sort(reverse=true)', '3,2,1'],
    ['sort(true)', '3,2,1'],
  ])('numbers | %s', async (filter, expected) => {
    expect(
      await render(`{{ numbers | ${filter} | join(',') }}`, {
        numbers: [2, 1, 3],
      }),
    ).toBe(expected);
  });

  it.each([
    ["sort(attribute='age')", 'erika,Max,Jane'],
    ["sort(attribute='age', reverse=true)", 'Max,Jane,erika'],
    ["sort(false, false, 'age')", 'erika,Max,Jane'],
    ["sort(attribute='name')", 'erika,Jane,Max'],
    ["sort(attribute='name', case_sensitive=true)", 'Jane,Max,erika'],
    ["sort(false, true, 'name')", 'Jane,Max,erika'],
    ["sort(attribute='age,name')", 'erika,Jane,Max'],
    ["sort(true, false, 'age,name')", 'Max,Jane,erika'],
  ])('people | %s', async (filter, expected) => {
    expect(
      await render(
        `{{ people | ${filter} | map(attribute='name') | join(',') }}`,
        { people },
      ),
    ).toBe(expected);
  });

  it('sorts the pairs of items() by their value', async () => {
    expect(
      await render(
        "{% for k, v in prices.items() | sort(attribute='1', reverse=true) %}{{ k }}{{ v }}{% endfor %}{% for k, v in prices.items() | sort(attribute=1) %}{{ k }}{% endfor %}",
        { prices: { a: 1, c: 3, b: 2 } },
      ),
    ).toBe('c3b2a1abc');
  });

  it("keeps the helper's own arguments, alone and beside those of Jinja2", async () => {
    const names = (filter: string) =>
      render(`{{ people | ${filter} | map(attribute='name') | join(',') }}`, {
        people,
      });
    expect(await names("sort('name')")).toBe('erika,Jane,Max');
    expect(await names("sort('name', 'desc')")).toBe('Max,Jane,erika');
    expect(await names("sort('name', reverse=true)")).toBe('Max,Jane,erika');
    expect(await names("sort('name', 'desc', case_sensitive=true)")).toBe(
      'erika,Max,Jane',
    );
    expect(await names("sortBy('age', 'desc')")).toBe('Max,Jane,erika');
  });
});
