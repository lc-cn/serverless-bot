import { RE2JS } from 're2js';

const MAX_PATTERN_LENGTH = 1_000;
const MAX_INPUT_LENGTH = 200_000;

const FLAGS: Record<string, number> = {
  i: RE2JS.CASE_INSENSITIVE,
  m: RE2JS.MULTILINE,
  s: RE2JS.DOTALL,
  // g 由调用方式决定；RE2 总是按 Unicode 码点匹配
  g: 0,
  u: 0,
};

type Replacer = (...args: unknown[]) => unknown;

/**
 * 用户填写的正则。JS 自带引擎遇到恶意写法会耗尽 CPU 且无法中断，这里改用线性时间的 RE2。
 * 不支持先行断言 `(?=…)` 和反向引用 `\1`，遇到时抛出语法错误。
 *
 * 实现了 `Symbol.match` 等方法，可以直接传给字符串的 match / replace / search / split。
 * 每次都从头匹配，没有 `lastIndex`。
 */
export class SafeRegex {
  readonly #compiled: RE2JS;

  constructor(
    readonly source: string,
    readonly flags = '',
  ) {
    if (source.length > MAX_PATTERN_LENGTH) throw new Error('正则表达式过长');
    let bits = 0;
    for (const flag of flags) {
      if (!Object.hasOwn(FLAGS, flag)) throw new Error(`不支持的正则标志: ${flag}`);
      bits |= FLAGS[flag];
    }
    this.#compiled = RE2JS.compile(RE2JS.translateRegExp(source), bits);
  }

  get global(): boolean {
    return this.flags.includes('g');
  }

  *matchAll(input: string): Generator<RegExpExecArray> {
    if (input.length > MAX_INPUT_LENGTH) throw new Error('要匹配的文本过长');
    const matcher = this.#compiled.matcher(input);
    const names = Object.entries(this.#compiled.namedGroups()) as [string, number][];
    while (matcher.find()) {
      const values = Array.from(
        { length: matcher.groupCount() + 1 },
        (_, i) => matcher.group(i) ?? undefined,
      );
      yield Object.assign(values, {
        index: matcher.start(),
        input,
        groups: names.length
          ? Object.fromEntries(names.map(([name, i]) => [name, values[i]]))
          : undefined,
      }) as unknown as RegExpExecArray;
    }
  }

  exec(input: string): RegExpExecArray | null {
    for (const match of this.matchAll(input)) return match;
    return null;
  }

  test(input: string): boolean {
    return this.exec(input) !== null;
  }

  toString(): string {
    return `/${this.source}/${this.flags}`;
  }

  [Symbol.match](input: string): string[] | null {
    if (!this.global) return this.exec(input);
    const all = Array.from(this.matchAll(input), (m) => m[0]);
    return all.length ? all : null;
  }

  [Symbol.search](input: string): number {
    return this.exec(input)?.index ?? -1;
  }

  [Symbol.replace](input: string, replacement: string | Replacer): string {
    let out = '';
    let end = 0;
    for (const match of this.matchAll(input)) {
      out += input.slice(end, match.index);
      out +=
        typeof replacement === 'function'
          ? String(replacement(...match, match.index, input, ...(match.groups ? [match.groups] : [])))
          : expand(String(replacement), match);
      end = match.index + match[0].length;
      if (!this.global) break;
    }
    return out + input.slice(end);
  }

  [Symbol.split](input: string, limit = Infinity): (string | undefined)[] {
    if (input === '') return this.test('') ? [] : [''];
    const out: (string | undefined)[] = [];
    let start = 0;
    for (const match of this.matchAll(input)) {
      const end = match.index + match[0].length;
      if (match.index >= input.length || end === start) continue;
      out.push(input.slice(start, match.index), ...match.slice(1));
      start = end;
    }
    out.push(input.slice(start));
    return out.slice(0, limit);
  }
}

/** 替换文本里的 `$1`、`$&`、`$<name>` 等，规则与 JS 一致 */
function expand(template: string, match: RegExpExecArray): string {
  return template.replace(/\$(?:([$&`'])|(\d{1,2})|<([^>]*)>)/g, (raw, mark, digits, name) => {
    if (mark === '$') return '$';
    if (mark === '&') return match[0];
    if (mark === '`') return match.input.slice(0, match.index);
    if (mark === "'") return match.input.slice(match.index + match[0].length);
    if (name !== undefined) return match.groups ? (match.groups[name] ?? '') : raw;
    const groups = match.length - 1;
    if (Number(digits) >= 1 && Number(digits) <= groups) return match[Number(digits)] ?? '';
    const first = Number(digits[0]);
    return digits.length === 2 && first >= 1 && first <= groups
      ? (match[first] ?? '') + digits[1]
      : raw;
  });
}
