import { RE2JS } from 're2js';

const MAX_PATTERN_LENGTH = 1_000;
const MAX_INPUT_LENGTH = 100_000;
/** 编译后的指令数上限；`(a{100}){100}` 这类写法很短，展开后却很大 */
const MAX_PROGRAM_SIZE = 10_000;
/** 1 点约等于一条指令处理一个字符，用完大约需要 1 秒以内 */
const MAX_WORK = 20_000_000;

/**
 * 正则的执行量。按工作量而不是时间限制，因为 Workers 里的时钟在计算期间不走。
 * 同一个表达式里的所有正则共用一份，编译结果也只算一次。
 */
export class RegexBudget {
  readonly compiled = new Map<string, RE2JS>();
  #left = MAX_WORK;

  spend(work: number): void {
    this.#left -= work;
    if (this.#left < 0) throw new Error('正则匹配的执行量超出上限，请简化写法或缩短文本');
  }

  refund(work: number): void {
    this.#left += work;
  }
}

const FLAGS: Record<string, number> = {
  i: RE2JS.CASE_INSENSITIVE,
  m: RE2JS.MULTILINE,
  s: RE2JS.DOTALL,
  // g 由调用方式决定；RE2 总是按 Unicode 码点匹配
  g: 0,
  u: 0,
};

/** 没有 `*`、`+`、`{n,}` 时，找到一处匹配后最多再往后看固定的长度 */
const UNBOUNDED = /[*+]|\{\d+,\}/;
/** `\s+`、`[^,]+` 这类单个字符的重复，扫描到匹配末尾就停 */
const SINGLE_REPEAT = /^(?:\\[dwsDWS]|\[(?:\\.|[^\]\\])+\]|[^\\()[\]{}|.*+?^$])[*+]$/;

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
  readonly #programSize: number;

  constructor(
    readonly source: string,
    readonly flags = '',
    private readonly budget = new RegexBudget(),
  ) {
    if (source.length > MAX_PATTERN_LENGTH) throw new Error('正则表达式过长');
    let bits = 0;
    for (const flag of flags) {
      if (!Object.hasOwn(FLAGS, flag)) throw new Error(`不支持的正则标志: ${flag}`);
      bits |= FLAGS[flag];
    }
    const key = `${bits}:${source}`;
    let compiled = budget.compiled.get(key);
    if (!compiled) {
      budget.spend(20_000 + source.length * 2_000);
      compiled = RE2JS.compile(RE2JS.translateRegExp(source), bits);
      if (compiled.programSize() > MAX_PROGRAM_SIZE) throw new Error('正则表达式展开后过大');
      budget.compiled.set(key, compiled);
    }
    this.#compiled = compiled;
    this.#programSize = compiled.programSize();
  }

  get global(): boolean {
    return this.flags.includes('g');
  }

  *matchAll(input: string): Generator<RegExpExecArray> {
    if (input.length > MAX_INPUT_LENGTH) throw new Error('要匹配的文本过长');
    const matcher = this.#compiled.matcher(input);
    const names = Object.entries(this.#compiled.namedGroups()) as [string, number][];
    const perChar = this.#programSize + 10;
    const stopsEarly = !UNBOUNDED.test(this.source) || SINGLE_REPEAT.test(this.source);
    let end = 0;
    while (true) {
      // 每找一处都可能扫到文本末尾，先按最坏情况扣除，能确定提前停下的再退回
      const worst = perChar * (input.length - end + 1);
      this.budget.spend(worst);
      if (!matcher.find()) return;
      if (stopsEarly) {
        const scanned = matcher.end() - end + this.#programSize;
        this.budget.refund(Math.max(0, worst - perChar * scanned));
      }
      end = matcher.end();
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
