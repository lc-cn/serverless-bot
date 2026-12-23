import { parse as parseProgram } from 'acorn';
import { RegexBudget, SafeRegex } from '@/lib/shared/safe-regex';

/**
 * 流程表达式解释器：解析成 AST 后只执行白名单内的语法和方法。
 *
 * - 不使用 eval / Function，表达式拿不到宿主对象、进程或模块；
 * - 只能读取数据自身的属性，读不到原型链（constructor、__proto__ 等）；
 * - 只能调用下方列出的函数和方法，数据里自带的函数不可调用；
 * - 执行量、字符串和数组大小都有上限；正则用线性时间的引擎执行。
 */

export const MAX_SOURCE_LENGTH = 8_000;
const MAX_STRING_LENGTH = 1_000_000;
/** 一个值展开成文本后的大致上限，防止反复嵌套同一个数组撑爆内存 */
const MAX_WEIGHT = 2_000_000;
const MAX_ARRAY_LENGTH = 100_000;
const MAX_SPREAD_ARGS = 1_000;
const MAX_CALL_DEPTH = 100;
const MAX_BUDGET = 100_000;
/** 每处理这么多字符 / 元素消耗 1 点执行量 */
const SIZE_PER_UNIT = 100;

const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export class ExpressionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExpressionError';
  }
}

type AnyFn = (...args: unknown[]) => unknown;

/** 表达式里可见的全局对象（Math、JSON 等）；不是数据，不会作为结果返回 */
class Builtin {
  constructor(
    readonly name: string,
    readonly members: Map<string, unknown>,
    readonly call?: AnyFn,
    readonly construct?: AnyFn
  ) {}
}

/** 表达式里写的箭头函数；用类包一层，避免和数据里的函数混淆 */
class Closure {
  constructor(readonly invoke: AnyFn) {}
}

function pick(source: object, names: string[]): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const name of names) {
    const value = (source as Record<string, unknown>)[name];
    map.set(name, typeof value === 'function' ? (value as AnyFn).bind(source) : value);
  }
  return map;
}

function fnBuiltin(name: string, fn: unknown): Builtin {
  return new Builtin(name, new Map(), fn as AnyFn);
}

const GLOBALS = new Map<string, unknown>([
  ['undefined', undefined],
  ['NaN', NaN],
  ['Infinity', Infinity],
  ['JSON', new Builtin('JSON', pick(JSON, ['parse', 'stringify']))],
  [
    'Math',
    new Builtin(
      'Math',
      pick(Math, [
        'PI', 'E', 'abs', 'ceil', 'floor', 'round', 'trunc', 'sign', 'min', 'max',
        'pow', 'sqrt', 'cbrt', 'hypot', 'exp', 'log', 'log2', 'log10', 'random',
        'sin', 'cos', 'tan', 'atan', 'atan2',
      ])
    ),
  ],
  [
    'Date',
    new Builtin(
      'Date',
      pick(Date, ['now', 'parse', 'UTC']),
      () => new Date().toString(),
      (...args) => new Date(...(args as [number]))
    ),
  ],
  [
    'Number',
    new Builtin(
      'Number',
      pick(Number, [
        'isFinite', 'isInteger', 'isNaN', 'isSafeInteger', 'parseFloat', 'parseInt',
        'MAX_SAFE_INTEGER', 'MIN_SAFE_INTEGER',
      ]),
      Number
    ),
  ],
  ['String', new Builtin('String', new Map(), (...a) => (a.length ? String(a[0]) : ''))],
  ['Boolean', fnBuiltin('Boolean', Boolean)],
  ['Array', new Builtin('Array', pick(Array, ['isArray', 'of']))],
  [
    'Object',
    new Builtin('Object', pick(Object, ['keys', 'values', 'entries', 'fromEntries'])),
  ],
  ['parseInt', fnBuiltin('parseInt', parseInt)],
  ['parseFloat', fnBuiltin('parseFloat', parseFloat)],
  ['isNaN', fnBuiltin('isNaN', isNaN)],
  ['isFinite', fnBuiltin('isFinite', isFinite)],
  ['encodeURIComponent', fnBuiltin('encodeURIComponent', encodeURIComponent)],
  ['decodeURIComponent', fnBuiltin('decodeURIComponent', decodeURIComponent)],
  ['encodeURI', fnBuiltin('encodeURI', encodeURI)],
  ['decodeURI', fnBuiltin('decodeURI', decodeURI)],
]);

const STRING_METHODS = new Set([
  'at', 'charAt', 'charCodeAt', 'codePointAt', 'concat', 'endsWith', 'includes', 'indexOf',
  'lastIndexOf', 'localeCompare', 'match', 'normalize', 'padEnd', 'padStart', 'repeat',
  'replace', 'replaceAll', 'search', 'slice', 'split', 'startsWith', 'substr', 'substring',
  'toLowerCase', 'toUpperCase', 'toString', 'trim', 'trimEnd', 'trimStart', 'valueOf',
]);
const NUMBER_METHODS = new Set(['toFixed', 'toPrecision', 'toString', 'toLocaleString', 'valueOf']);
const ARRAY_METHODS = new Set([
  'at', 'concat', 'every', 'filter', 'find', 'findIndex', 'findLast', 'flat', 'flatMap',
  'includes', 'indexOf', 'join', 'lastIndexOf', 'map', 'reduce', 'slice', 'some', 'toString',
]);
const DATE_METHOD = /^(get[A-Z]\w*|toISOString|toJSON|toString|toDateString|toTimeString|toUTCString|toLocale(Date|Time)?String|valueOf)$/;
/** 会展开或转换回调返回值的方法 */
const EXPANDING_METHODS = new Set(['flatMap', 'replace', 'replaceAll', 'sort']);
const REGEXP_METHODS = new Set(['test', 'exec']);

/** 只读取数据自身的属性；原型链上的内容和函数一律视为不存在 */
export function readOwnProperty(target: unknown, key: unknown): unknown {
  if (target === null || target === undefined) return undefined;
  const name = String(key);
  if (BLOCKED_KEYS.has(name)) return undefined;
  if (typeof target === 'function') return undefined;
  if (!Object.prototype.hasOwnProperty.call(target, name)) return undefined;
  const value = (target as Record<string, unknown>)[name];
  return typeof value === 'function' ? undefined : value;
}

interface Node {
  type: string;
  [key: string]: any;
}

type Scope = { vars: Map<string, unknown>; parent?: Scope };

/** 可选链短路标记 */
const SHORT = Symbol('short-circuit');

class Interpreter {
  private budget = MAX_BUDGET;
  private depth = 0;
  private readonly regexBudget = new RegexBudget();
  private readonly weights = new WeakMap<object, number>();

  constructor(private readonly variables: Record<string, unknown>) {}

  run(node: Node): unknown {
    const value = this.eval(node, undefined);
    if (value instanceof Builtin || value instanceof Closure) {
      throw new ExpressionError('表达式的结果不能是函数');
    }
    return value;
  }

  private charge(units: number): void {
    this.budget -= units;
    if (this.budget < 0) throw new ExpressionError('表达式执行量超出上限');
  }

  private checkSize<T>(value: T): T {
    if (typeof value === 'string') {
      if (value.length > MAX_STRING_LENGTH) throw new ExpressionError('字符串过长');
      this.charge(value.length / SIZE_PER_UNIT);
    } else if (value !== null && typeof value === 'object') {
      if (Array.isArray(value) && value.length > MAX_ARRAY_LENGTH) {
        throw new ExpressionError('数组过长');
      }
      // 原生方法可能把整个值展开成文本，按展开后的大小计费
      this.charge(this.weigh(value) / SIZE_PER_UNIT);
    }
    return value;
  }

  /** 值展开后的大致字符数；共享的子对象每出现一次都计入，但只遍历一次 */
  private weigh(value: unknown): number {
    if (typeof value === 'string') return value.length + 1;
    if (value === null || typeof value !== 'object') return 1;
    if (value instanceof Builtin || value instanceof Closure) return 1;
    const known = this.weights.get(value);
    if (known !== undefined) {
      this.charge(1 / SIZE_PER_UNIT);
      return known;
    }
    this.weights.set(value, 1);
    let total = 1;
    for (const key of Object.keys(value)) {
      this.charge(1 / SIZE_PER_UNIT);
      total += key.length + this.weigh((value as Record<string, unknown>)[key]);
      if (total > MAX_WEIGHT) throw new ExpressionError('数据过大');
    }
    this.weights.set(value, total);
    return total;
  }

  private lookup(name: string, scope?: Scope): { found: boolean; value?: unknown } {
    for (let s = scope; s; s = s.parent) {
      if (s.vars.has(name)) return { found: true, value: s.vars.get(name) };
    }
    if (Object.prototype.hasOwnProperty.call(this.variables, name)) {
      const value = this.variables[name];
      return { found: true, value: typeof value === 'function' ? undefined : value };
    }
    if (GLOBALS.has(name)) return { found: true, value: GLOBALS.get(name) };
    return { found: false };
  }

  private eval(node: Node, scope?: Scope): unknown {
    this.charge(1);
    switch (node.type) {
      case 'Literal':
        if (node.regex) return new SafeRegex(node.regex.pattern, node.regex.flags, this.regexBudget);
        if (node.bigint) throw new ExpressionError('不支持 BigInt');
        return node.value;
      case 'Identifier': {
        const hit = this.lookup(node.name, scope);
        if (!hit.found) throw new ExpressionError(`未定义的变量: ${node.name}`);
        return hit.value;
      }
      case 'TemplateLiteral': {
        let out = '';
        node.quasis.forEach((q: Node, i: number) => {
          out += q.value.cooked ?? '';
          if (i < node.expressions.length) {
            out += this.toText(this.eval(node.expressions[i], scope));
          }
        });
        return this.checkSize(out);
      }
      case 'ArrayExpression': {
        const out: unknown[] = [];
        for (const el of node.elements as (Node | null)[]) {
          if (!el) out.push(undefined);
          else if (el.type === 'SpreadElement') {
            for (const item of this.spread(el, scope)) out.push(item);
          } else out.push(this.eval(el, scope));
        }
        return this.checkSize(out);
      }
      case 'ObjectExpression':
        return this.evalObject(node, scope);
      case 'UnaryExpression':
        return this.evalUnary(node, scope);
      case 'BinaryExpression':
        return this.evalBinary(node, scope);
      case 'LogicalExpression': {
        const left = this.eval(node.left, scope);
        if (node.operator === '&&') return left ? this.eval(node.right, scope) : left;
        if (node.operator === '||') return left ? left : this.eval(node.right, scope);
        return left ?? this.eval(node.right, scope);
      }
      case 'ConditionalExpression':
        return this.eval(node.test, scope)
          ? this.eval(node.consequent, scope)
          : this.eval(node.alternate, scope);
      case 'ChainExpression': {
        const value = this.evalChain(node.expression, scope);
        return value === SHORT ? undefined : value;
      }
      case 'MemberExpression':
      case 'CallExpression':
        return this.evalChain(node, scope);
      case 'NewExpression': {
        const ctor = this.eval(node.callee, scope);
        if (!(ctor instanceof Builtin) || !ctor.construct) {
          throw new ExpressionError('new 只支持 Date');
        }
        return ctor.construct(...this.evalArgs(node.arguments, scope));
      }
      case 'ArrowFunctionExpression':
        return this.makeClosure(node, scope);
      default:
        throw new ExpressionError(`不支持的语法: ${node.type}`);
    }
  }

  private toText(value: unknown): string {
    if (value instanceof Builtin || value instanceof Closure) {
      throw new ExpressionError('函数不能转换为文本');
    }
    return String(this.checkSize(value));
  }

  private spread(node: Node, scope?: Scope): unknown[] {
    const value = this.eval(node.argument, scope);
    if (typeof value !== 'string' && !Array.isArray(value)) {
      throw new ExpressionError('只能展开数组或字符串');
    }
    return this.checkSize([...value]);
  }

  private propertyKey(node: Node, computed: boolean, scope?: Scope): string {
    if (computed) return this.toText(this.eval(node, scope));
    return node.type === 'Identifier' ? node.name : String(node.value);
  }

  private evalObject(node: Node, scope?: Scope): unknown {
    const out: Record<string, unknown> = {};
    const set = (key: string, value: unknown) => {
      if (BLOCKED_KEYS.has(key)) throw new ExpressionError(`不允许的属性名: ${key}`);
      if (value instanceof Closure || value instanceof Builtin) {
        throw new ExpressionError('对象的值不能是函数');
      }
      out[key] = value;
    };
    for (const prop of node.properties as Node[]) {
      if (prop.type === 'SpreadElement') {
        const source = this.eval(prop.argument, scope);
        if (source && typeof source === 'object') {
          const keys = Object.keys(source);
          this.charge(keys.length / SIZE_PER_UNIT);
          for (const key of keys) {
            if (!BLOCKED_KEYS.has(key)) set(key, readOwnProperty(source, key));
          }
        }
        continue;
      }
      if (prop.kind !== 'init' || prop.method) throw new ExpressionError('不支持对象方法');
      set(this.propertyKey(prop.key, prop.computed, scope), this.eval(prop.value, scope));
    }
    return this.checkSize(out);
  }

  private evalUnary(node: Node, scope?: Scope): unknown {
    if (node.operator === 'typeof') {
      if (node.argument.type === 'Identifier' && !this.lookup(node.argument.name, scope).found) {
        return 'undefined';
      }
      const value = this.eval(node.argument, scope);
      if (value instanceof Closure) return 'function';
      if (value instanceof Builtin) return value.call ? 'function' : 'object';
      return typeof value;
    }
    const value = this.checkSize(this.eval(node.argument, scope)) as any;
    switch (node.operator) {
      case '!':
        return !value;
      case '-':
        return -value;
      case '+':
        return +value;
      case '~':
        return ~value;
      case 'void':
        return undefined;
      default:
        throw new ExpressionError(`不支持的运算符: ${node.operator}`);
    }
  }

  private evalBinary(node: Node, scope?: Scope): unknown {
    const l = this.checkSize(this.eval(node.left, scope)) as any;
    const r = this.checkSize(this.eval(node.right, scope)) as any;
    switch (node.operator) {
      case '+':
        return this.checkSize(l + r);
      case '-':
        return l - r;
      case '*':
        return l * r;
      case '/':
        return l / r;
      case '%':
        return l % r;
      case '**':
        return l ** r;
      case '==':
        return l == r;
      case '!=':
        return l != r;
      case '===':
        return l === r;
      case '!==':
        return l !== r;
      case '<':
        return l < r;
      case '<=':
        return l <= r;
      case '>':
        return l > r;
      case '>=':
        return l >= r;
      case '&':
        return l & r;
      case '|':
        return l | r;
      case '^':
        return l ^ r;
      case '<<':
        return l << r;
      case '>>':
        return l >> r;
      case '>>>':
        return l >>> r;
      case 'in':
        if (r === null || typeof r !== 'object' || r instanceof Builtin || r instanceof Closure) {
          throw new ExpressionError('in 的右侧必须是对象');
        }
        return Object.prototype.hasOwnProperty.call(r, String(l));
      default:
        throw new ExpressionError(`不支持的运算符: ${node.operator}`);
    }
  }

  private evalChain(node: Node, scope?: Scope): unknown {
    if (node.type === 'MemberExpression') {
      const target = this.evalChain(node.object, scope);
      if (target === SHORT) return SHORT;
      if (target === null || target === undefined) {
        if (node.optional) return SHORT;
        throw new ExpressionError('无法读取空值的属性');
      }
      return this.member(target, this.propertyKey(node.property, node.computed, scope));
    }
    if (node.type === 'CallExpression') return this.evalCall(node, scope);
    return this.eval(node, scope);
  }

  private member(target: unknown, key: string): unknown {
    this.charge(1);
    if (target instanceof Builtin) {
      const value = target.members.get(key);
      return typeof value === 'function' ? fnBuiltin(`${target.name}.${key}`, value) : value;
    }
    if (target instanceof Closure) return undefined;
    return readOwnProperty(target, key);
  }

  private evalCall(node: Node, scope?: Scope): unknown {
    const callee = node.callee as Node;
    if (callee.type === 'MemberExpression') {
      const target = this.evalChain(callee.object, scope);
      if (target === SHORT) return SHORT;
      if (target === null || target === undefined) {
        if (callee.optional) return SHORT;
        throw new ExpressionError('无法调用空值的方法');
      }
      const key = this.propertyKey(callee.property, callee.computed, scope);
      if (!(target instanceof Builtin) && !(target instanceof Closure)) {
        return this.callMethod(target, key, this.evalArgs(node.arguments, scope));
      }
      return this.invoke(this.member(target, key), this.evalArgs(node.arguments, scope));
    }
    const fn = this.evalChain(callee, scope);
    if (fn === SHORT) return SHORT;
    if ((fn === null || fn === undefined) && node.optional) return SHORT;
    return this.invoke(fn, this.evalArgs(node.arguments, scope));
  }

  private evalArgs(nodes: Node[], scope?: Scope): unknown[] {
    const args: unknown[] = [];
    for (const n of nodes) {
      if (n.type === 'SpreadElement') {
        for (const item of this.spread(n, scope)) args.push(item);
      } else args.push(this.eval(n, scope));
      if (args.length > MAX_SPREAD_ARGS) throw new ExpressionError('参数过多');
    }
    return args;
  }

  private callable(value: unknown): AnyFn | undefined {
    if (value instanceof Closure) return value.invoke;
    if (value instanceof Builtin) return value.call;
    return undefined;
  }

  private invoke(value: unknown, args: unknown[]): unknown {
    const fn = this.callable(value);
    if (!fn) throw new ExpressionError('只能调用表达式支持的函数');
    for (const a of args) this.checkSize(a);
    if (value instanceof Builtin) {
      if (args.some((a) => a instanceof Closure || a instanceof Builtin)) {
        throw new ExpressionError(`${value.name} 不接受函数参数`);
      }
    }
    return this.checkSize(fn(...args));
  }

  private callMethod(target: unknown, method: string, rawArgs: unknown[]): unknown {
    this.checkSize(target);
    for (const a of rawArgs) this.checkSize(a);
    // 传给原生方法的回调只能是表达式里的函数
    const args = rawArgs.map((a) =>
      a instanceof Closure || a instanceof Builtin ? this.countedCallback(a, method) : a
    );
    const deny = () => new ExpressionError(`不支持的方法: ${method}`);

    if (typeof target === 'string') {
      if (!STRING_METHODS.has(method)) throw deny();
      if ((method === 'match' || method === 'search') && typeof args[0] === 'string') {
        // 原生方法会把文本当成正则编译
        args[0] = new SafeRegex(args[0], '', this.regexBudget);
      }
      this.guardStringGrowth(target, method, args);
      return this.checkSize((target as any)[method](...args));
    }
    if (typeof target === 'number') {
      if (!NUMBER_METHODS.has(method)) throw deny();
      return (target as any)[method](...args);
    }
    if (typeof target === 'boolean') {
      if (method !== 'toString') throw deny();
      return String(target);
    }
    if (Array.isArray(target)) {
      if (method === 'sort' || method === 'reverse') {
        // 在副本上操作，不改动流程变量
        return this.checkSize(([...target] as any)[method](...args));
      }
      if (!ARRAY_METHODS.has(method)) throw deny();
      if (method === 'join' && target.length * String(args[0] ?? ',').length > MAX_STRING_LENGTH) {
        throw new ExpressionError('字符串过长');
      }
      return this.checkSize((Array.prototype as any)[method].apply(target, args));
    }
    if (target instanceof Date) {
      if (!DATE_METHOD.test(method)) throw deny();
      return (Date.prototype as any)[method].apply(target, args);
    }
    if (target instanceof SafeRegex) {
      if (!REGEXP_METHODS.has(method)) throw deny();
      return target[method as 'test' | 'exec'](String(args[0]));
    }
    if (typeof target === 'object' && method === 'hasOwnProperty') {
      return Object.prototype.hasOwnProperty.call(target, String(args[0]));
    }
    throw deny();
  }

  private countedCallback(value: Closure | Builtin, method: string): AnyFn {
    const fn = this.callable(value);
    if (!fn) throw new ExpressionError('参数不是函数');
    // 这些方法会在内部展开或转换每次的返回值，等方法返回后再计费就晚了
    const expands = EXPANDING_METHODS.has(method);
    let total = 0;
    return (...args) => {
      this.charge(1);
      const result = fn(...args);
      if (!expands) return result;
      this.checkSize(result);
      if (method !== 'sort') {
        total += typeof result === 'string' || Array.isArray(result) ? result.length : 1;
        if (total > (method === 'flatMap' ? MAX_ARRAY_LENGTH : MAX_STRING_LENGTH)) {
          throw new ExpressionError('回调返回的内容过多');
        }
      }
      return result;
    };
  }

  private guardStringGrowth(target: string, method: string, args: unknown[]): void {
    let size = 0;
    if (method === 'repeat') size = target.length * Number(args[0]);
    else if (method === 'padStart' || method === 'padEnd') size = Number(args[0]);
    else if ((method === 'replace' || method === 'replaceAll') && typeof args[1] !== 'function') {
      const replacement = String(args[1]);
      const global = method === 'replaceAll' || (args[0] instanceof SafeRegex && args[0].global);
      // $&、$`、$' 会把原文带进结果，按最坏情况估算
      const refs = (replacement.match(/\$/g) ?? []).length;
      size = (global ? target.length + 1 : 1) * (replacement.length + refs * target.length);
      // 小文本不可能撑爆内存，放宽到实际结果检查
      if (size <= MAX_STRING_LENGTH * 20) size = 0;
    }
    if (size > MAX_STRING_LENGTH) throw new ExpressionError('字符串过长');
  }

  private makeClosure(node: Node, scope?: Scope): Closure {
    if (node.async || node.body.type === 'BlockStatement') {
      throw new ExpressionError('箭头函数只支持单个表达式');
    }
    for (const p of node.params as Node[]) {
      if (p.type !== 'Identifier') throw new ExpressionError('箭头函数参数只支持变量名');
    }
    return new Closure((...args) => {
      if (this.depth >= MAX_CALL_DEPTH) throw new ExpressionError('函数调用过深');
      this.depth++;
      try {
        const vars = new Map<string, unknown>();
        (node.params as Node[]).forEach((p, i) => vars.set(p.name, args[i]));
        return this.eval(node.body, { vars, parent: scope });
      } finally {
        this.depth--;
      }
    });
  }
}

function parse(source: string): Node {
  if (source.length > MAX_SOURCE_LENGTH) throw new ExpressionError('表达式过长');
  // 加括号，让 {a: 1} 按对象解析
  const program = parseProgram(`(${source}\n)`, { ecmaVersion: 2022 }) as unknown as Node;
  if (program.body.length !== 1 || program.body[0].type !== 'ExpressionStatement') {
    throw new ExpressionError('只能写一个表达式');
  }
  return program.body[0].expression;
}

/** 计算表达式；variables 是表达式可见的全部数据 */
export function evaluateSafeExpression(source: string, variables: Record<string, unknown>): unknown {
  return new Interpreter(variables).run(parse(source));
}
