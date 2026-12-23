import { parseExpressionAt, tokenizer, tokTypes, type Expression, type Node, type Pattern } from 'acorn';

/**
 * 流程模板里的 JS 表达式求值器。
 *
 * 不使用 eval / new Function：流程内容由用户编辑，动态执行等于让用户在服务器上运行任意代码，
 * 而且 Cloudflare Workers 不允许从字符串生成代码。这里只解释表达式语法的一个子集：
 * 读属性、运算、三元、数组 / 对象 / 模板 / 正则字面量、箭头函数，以及下面列出的内置函数和方法。
 */

type Scope = Map<string, unknown>;
type State = { steps: number };

const MAX_SOURCE_LENGTH = 4_000;
const MAX_STEPS = 50_000;
const MAX_STRING_LENGTH = 1_000_000;

const STRING_METHODS = new Set([
  'at', 'charAt', 'charCodeAt', 'codePointAt', 'concat', 'endsWith', 'includes', 'indexOf',
  'lastIndexOf', 'localeCompare', 'match', 'normalize', 'padEnd', 'padStart', 'repeat', 'replace',
  'replaceAll', 'search', 'slice', 'split', 'startsWith', 'substring', 'toLowerCase', 'toString',
  'toUpperCase', 'trim', 'trimEnd', 'trimStart', 'valueOf',
]);
const NUMBER_METHODS = new Set(['toFixed', 'toLocaleString', 'toPrecision', 'toString', 'valueOf']);
const ARRAY_METHODS = new Set([
  'at', 'concat', 'every', 'filter', 'find', 'findIndex', 'findLast', 'flat', 'flatMap', 'includes',
  'indexOf', 'join', 'lastIndexOf', 'map', 'reduce', 'slice', 'some', 'toReversed', 'toSorted',
]);
const DATE_METHODS = new Set([
  'getDate', 'getDay', 'getFullYear', 'getHours', 'getMilliseconds', 'getMinutes', 'getMonth',
  'getSeconds', 'getTime', 'getTimezoneOffset', 'getUTCDate', 'getUTCDay', 'getUTCFullYear',
  'getUTCHours', 'getUTCMinutes', 'getUTCMonth', 'getUTCSeconds', 'toDateString', 'toISOString',
  'toJSON', 'toLocaleDateString', 'toLocaleString', 'toLocaleTimeString', 'toString',
  'toTimeString', 'valueOf',
]);

const REGEXP_METHODS = new Set(['exec', 'test', 'toString']);

type Fn = (...args: unknown[]) => unknown;

/** 命名空间与可调用的全局函数。只能按名字调用，不能取出函数本身再读它的属性 */
const NAMESPACES: Record<string, Record<string, unknown>> = {
  Math: Object.fromEntries(
    Object.getOwnPropertyNames(Math).map((k) => [k, (Math as unknown as Record<string, unknown>)[k]]),
  ),
  JSON: { stringify: (v: unknown) => JSON.stringify(v), parse: (v: unknown) => JSON.parse(String(v)) },
  Date: { now: Date.now, parse: Date.parse, UTC: Date.UTC },
  Number: {
    isFinite: Number.isFinite, isInteger: Number.isInteger, isNaN: Number.isNaN,
    parseFloat: Number.parseFloat, parseInt: Number.parseInt,
    MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER, MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER,
  },
  String: { fromCharCode: String.fromCharCode },
  Array: { isArray: Array.isArray, of: Array.of },
  Object: {
    keys: (v: object) => Object.keys(v),
    values: (v: object) => Object.values(v),
    entries: (v: object) => Object.entries(v),
  },
};
const FUNCTIONS: Record<string, Fn> = {
  Number: (v = 0) => Number(v),
  String: (v = '') => String(v),
  Boolean: (v) => Boolean(v),
  Date: () => new Date().toString(),
  parseInt: (v, radix) => parseInt(String(v), radix as number | undefined),
  parseFloat: (v) => parseFloat(String(v)),
  isNaN: (v) => isNaN(v as number),
  isFinite: (v) => isFinite(v as number),
  encodeURIComponent: (v) => encodeURIComponent(String(v)),
  decodeURIComponent: (v) => decodeURIComponent(String(v)),
  encodeURI: (v) => encodeURI(String(v)),
  decodeURI: (v) => decodeURI(String(v)),
};

/** 由表达式里的箭头函数产生；只用于传给数组方法或直接调用 */
const userFunctions = new WeakSet<object>();

function fail(message: string): never {
  throw new Error(`表达式不支持：${message}`);
}

function checked<T>(value: T): T {
  if (typeof value === 'string' && value.length > MAX_STRING_LENGTH) fail('结果过长');
  return value;
}

/** 字符串与对象字面量会触发 toString / valueOf；函数值不参与运算 */
function primitive(value: unknown): unknown {
  if (typeof value === 'function') fail('对函数做运算');
  return value;
}

function readProperty(target: unknown, key: string): unknown {
  if (target === null || target === undefined) {
    throw new TypeError(`无法读取 ${String(target)} 的属性 ${key}`);
  }
  if (typeof target === 'string' || Array.isArray(target)) {
    if (key === 'length') return target.length;
    return Object.hasOwn(Object(target), key) ? (target as unknown as Record<string, unknown>)[key] : undefined;
  }
  if (typeof target !== 'object') return undefined;
  // 只读自有属性，原型链上的 constructor、__proto__ 等一律读不到
  return Object.hasOwn(target, key) ? (target as Record<string, unknown>)[key] : undefined;
}

function callMethod(target: unknown, name: string, args: unknown[]): unknown {
  if (target === null || target === undefined) {
    throw new TypeError(`无法调用 ${String(target)} 的方法 ${name}`);
  }
  let allowed = false;
  if (typeof target === 'string') {
    allowed = STRING_METHODS.has(name);
    if (allowed && (name === 'repeat' || name === 'padStart' || name === 'padEnd')) {
      const size = name === 'repeat' ? target.length * Number(args[0]) : Number(args[0]);
      if (size > MAX_STRING_LENGTH) fail('结果过长');
    }
  } else if (typeof target === 'number') allowed = NUMBER_METHODS.has(name);
  else if (typeof target === 'boolean') allowed = name === 'toString';
  else if (Array.isArray(target)) allowed = ARRAY_METHODS.has(name);
  else if (target instanceof RegExp) allowed = REGEXP_METHODS.has(name);
  else if (target instanceof Date) allowed = DATE_METHODS.has(name);
  if (!allowed) fail(`方法 ${name}`);

  if (args.some((a) => typeof a === 'function' && !userFunctions.has(a))) fail('把内置函数当作参数');
  const proto = Object.getPrototypeOf(Object(target)) as Record<string, Fn>;
  return checked(proto[name].apply(target, args));
}

function binary(op: string, l: unknown, r: unknown): unknown {
  const a = primitive(l) as never;
  const b = primitive(r) as never;
  switch (op) {
    case '+': return checked((a as unknown as string) + (b as unknown as string));
    case '-': return a - b;
    case '*': return a * b;
    case '/': return a / b;
    case '%': return a % b;
    case '**': return a ** b;
    case '==': return a == b;
    case '!=': return a != b;
    case '===': return a === b;
    case '!==': return a !== b;
    case '<': return a < b;
    case '<=': return a <= b;
    case '>': return a > b;
    case '>=': return a >= b;
    case '&': return a & b;
    case '|': return a | b;
    case '^': return a ^ b;
    case '<<': return a << b;
    case '>>': return a >> b;
    case '>>>': return a >>> b;
    case 'in': return typeof r === 'object' && r !== null && Object.hasOwn(r, String(l));
    default: return fail(`运算符 ${op}`);
  }
}

/** `a?.b.c` 中 a 为空时让整条链返回 undefined */
const SHORT_CIRCUIT = Symbol('short-circuit');

function isGlobal(name: string, scope: Scope): boolean {
  return !scope.has(name);
}

function evaluate(node: Expression, scope: Scope, state: State): unknown {
  if (++state.steps > MAX_STEPS) fail('计算量过大');
  const run = (n: Node) => evaluate(n as Expression, scope, state);

  const list = (nodes: readonly (Node | null)[]): unknown[] => {
    const out: unknown[] = [];
    for (const n of nodes) {
      if (!n) out.push(undefined);
      else if (n.type === 'SpreadElement') {
        const v = run((n as unknown as { argument: Expression }).argument);
        if (!Array.isArray(v) && typeof v !== 'string') fail('展开非数组');
        for (const item of v as Iterable<unknown>) out.push(item);
      } else out.push(run(n));
      if (out.length > MAX_STEPS) fail('计算量过大');
    }
    return out;
  };

  const key = (member: { computed: boolean; property: Node }): string => {
    if (!member.computed) {
      if (member.property.type !== 'Identifier') return fail('私有属性');
      return (member.property as unknown as { name: string }).name;
    }
    const k = run(member.property);
    if (typeof k !== 'string' && typeof k !== 'number') fail('属性名类型');
    return String(k);
  };

  switch (node.type) {
    case 'Literal':
      return node.regex ? new RegExp(node.regex.pattern, node.regex.flags) : node.value;

    case 'TemplateLiteral': {
      let out = '';
      node.quasis.forEach((q, i) => {
        out += q.value.cooked ?? '';
        if (i < node.expressions.length) out += String(primitive(run(node.expressions[i])));
      });
      return checked(out);
    }

    case 'Identifier':
      if (scope.has(node.name)) return scope.get(node.name);
      if (node.name === 'undefined') return undefined;
      if (node.name === 'NaN') return NaN;
      if (node.name === 'Infinity') return Infinity;
      if (Object.hasOwn(NAMESPACES, node.name) || Object.hasOwn(FUNCTIONS, node.name)) {
        return fail(`把 ${node.name} 当作值使用`);
      }
      throw new ReferenceError(`${node.name} 未定义`);

    case 'ChainExpression': {
      const v = run(node.expression);
      return v === SHORT_CIRCUIT ? undefined : v;
    }

    case 'MemberExpression': {
      const obj = node.object;
      if (obj.type === 'Super') return fail('super');
      if (obj.type === 'Identifier' && isGlobal(obj.name, scope) && Object.hasOwn(NAMESPACES, obj.name)) {
        const v = readProperty(NAMESPACES[obj.name], key(node));
        return typeof v === 'function' ? fail(`把 ${obj.name} 的方法当作值使用`) : v;
      }
      const target = run(obj);
      if (target === SHORT_CIRCUIT) return SHORT_CIRCUIT;
      if (node.optional && (target === null || target === undefined)) return SHORT_CIRCUIT;
      return readProperty(target, key(node));
    }

    case 'CallExpression': {
      const callee = node.callee;
      if (callee.type === 'Super') return fail('super');
      if (callee.type === 'Identifier' && isGlobal(callee.name, scope) && Object.hasOwn(FUNCTIONS, callee.name)) {
        return checked(FUNCTIONS[callee.name](...list(node.arguments)));
      }
      if (callee.type === 'MemberExpression') {
        const obj = callee.object;
        if (obj.type === 'Identifier' && isGlobal(obj.name, scope) && Object.hasOwn(NAMESPACES, obj.name)) {
          const name = key(callee);
          const fn = readProperty(NAMESPACES[obj.name], name);
          if (typeof fn !== 'function') return fail(`${obj.name}.${name}`);
          return checked((fn as Fn)(...list(node.arguments).map(primitive)));
        }
        if (obj.type === 'Super') return fail('super');
        const target = run(obj);
        if (target === SHORT_CIRCUIT) return SHORT_CIRCUIT;
        if (callee.optional && (target === null || target === undefined)) return SHORT_CIRCUIT;
        return callMethod(target, key(callee), list(node.arguments));
      }
      const fn = run(callee);
      if (fn === SHORT_CIRCUIT) return SHORT_CIRCUIT;
      if (typeof fn !== 'function' || !userFunctions.has(fn)) return fail('调用该函数');
      return (fn as Fn)(...list(node.arguments));
    }

    case 'NewExpression':
      if (node.callee.type === 'Identifier' && node.callee.name === 'Date' && isGlobal('Date', scope)) {
        const args = list(node.arguments).map(primitive) as [];
        return new Date(...args);
      }
      return fail('new');

    case 'ArrowFunctionExpression': {
      if (node.async || node.body.type === 'BlockStatement') return fail('带语句块的函数');
      const body = node.body;
      const names = node.params.map((p: Pattern) => (p.type === 'Identifier' ? p.name : fail('参数解构')));
      const fn: Fn = (...args) => {
        const inner = new Map(scope);
        names.forEach((name, i) => inner.set(name, args[i]));
        return evaluate(body, inner, state);
      };
      userFunctions.add(fn);
      return fn;
    }

    case 'UnaryExpression': {
      if (node.operator === 'typeof' && node.argument.type === 'Identifier' && !scope.has(node.argument.name)) {
        return 'undefined';
      }
      const v = run(node.argument);
      switch (node.operator) {
        case '!': return !v;
        case '-': return -(primitive(v) as number);
        case '+': return +(primitive(v) as number);
        case '~': return ~(primitive(v) as number);
        case 'typeof': return typeof v;
        case 'void': return undefined;
        default: return fail(`运算符 ${node.operator}`);
      }
    }

    case 'BinaryExpression':
      if (node.left.type === 'PrivateIdentifier') return fail('私有属性');
      return binary(node.operator, run(node.left), run(node.right));

    case 'LogicalExpression': {
      const l = run(node.left);
      if (node.operator === '&&') return l ? run(node.right) : l;
      if (node.operator === '||') return l ? l : run(node.right);
      return l ?? run(node.right);
    }

    case 'ConditionalExpression':
      return run(node.test) ? run(node.consequent) : run(node.alternate);

    case 'ArrayExpression':
      return list(node.elements);

    case 'ObjectExpression': {
      const entries: [string, unknown][] = [];
      for (const p of node.properties) {
        if (p.type === 'SpreadElement') {
          const v = run(p.argument);
          if (v && typeof v === 'object') entries.push(...Object.entries(v));
          continue;
        }
        if (p.kind !== 'init' || p.method) return fail('对象方法');
        const name = p.computed
          ? String(primitive(run(p.key)))
          : p.key.type === 'Identifier' ? p.key.name : String((p.key as { value?: unknown }).value);
        entries.push([name, run(p.value)]);
      }
      // fromEntries 定义自有属性，键名为 __proto__ 时也不会改原型
      return Object.fromEntries(entries);
    }

    case 'ParenthesizedExpression':
      return run(node.expression);

    default:
      return fail(node.type);
  }
}

export function evaluateSafeExpression(source: string, variables: Record<string, unknown>): unknown {
  if (source.length > MAX_SOURCE_LENGTH) fail('表达式过长');
  const node = parseExpressionAt(source, 0, { ecmaVersion: 2022 });
  const rest = tokenizer(source.slice(node.end), { ecmaVersion: 2022 }).getToken();
  if (rest.type !== tokTypes.eof) throw new SyntaxError('表达式后有多余内容');

  const value = evaluate(node, new Map(Object.entries(variables)), { steps: 0 });
  if (typeof value === 'function') fail('返回函数');
  return value;
}
