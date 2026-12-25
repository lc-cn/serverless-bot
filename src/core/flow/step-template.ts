import { errorForLog } from '@/lib/shared/log-privacy';
import type { JobContext } from './types';
import {
  evaluateSafeExpression,
  ExpressionError,
  MAX_SOURCE_LENGTH,
  readOwnProperty,
} from './safe-expression';

/**
 * 表达式能看到的数据：流程变量，加上 event / message / flow / job / bot。
 * flow / job / bot 只给出编号和名称，不包含 token、步骤里的请求头等配置。
 */
function expressionScope(context: JobContext): Record<string, unknown> {
  const scope: Record<string, unknown> = { ...context.variables };
  if (context.event) {
    scope.event = context.event;
    scope.message = context.event;
  }
  if (context.flow) scope.flow = { id: context.flow.id, name: context.flow.name };
  if (context.job) scope.job = { id: context.job.id, name: context.job.name };
  if (context.bot) {
    scope.bot = {
      id: context.bot.id,
      name: context.bot.name,
      platform: context.bot.platform,
    };
  }
  return scope;
}

function isJobContext(obj: unknown): obj is JobContext {
  return !!obj && typeof obj === 'object' && 'variables' in obj && 'stepResults' in obj;
}

/**
 * 通过路径获取值，只读取数据自身的属性。
 * 传入 JobContext 时，流程变量优先，其次是 event / message / flow / job / bot。
 */
export function getValueByPath(obj: unknown, path: string): unknown {
  const keys = path.split('.');
  let current: unknown = obj;
  if (isJobContext(obj)) {
    current = Object.prototype.hasOwnProperty.call(obj.variables, keys[0])
      ? obj.variables
      : { ...expressionScope(obj), variables: obj.variables, stepResults: obj.stepResults };
  }
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = readOwnProperty(current, key);
  }
  return current;
}

/**
 * 计算表达式。由解释器执行，只支持白名单内的语法和方法，不会运行任意 JavaScript。
 */
export function evaluateExpression(expr: string, context: JobContext): unknown {
  return evaluateSafeExpression(expr, expressionScope(context));
}

/** 取 `${...}` 里的值：先按路径，再按表达式 */
function resolvePlaceholder(expr: string, context: JobContext): unknown {
  const byPath = getValueByPath(context, expr);
  return byPath !== undefined ? byPath : evaluateExpression(expr, context);
}

/** 直接写在表达式里的数字、布尔值按字面量理解，如 `${count} > 3` */
function literalFromText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(text)) {
    const n = Number(text);
    // 超出安全范围的长数字多半是 ID，保留原文以免丢精度
    return Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : value;
  }
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null') return null;
  return value;
}

/**
 * 计算允许内嵌 `${...}` 的表达式（条件、set_variable）。
 *
 * `${...}` 的值作为数据绑定进表达式，不会拼进表达式源码，
 * 因此聊天内容里的引号、运算符或代码都只是普通文本。
 */
export function evaluateTemplatedExpression(source: string, context: JobContext): unknown {
  if (!source.includes('${')) return evaluateExpression(source, context);

  if (source.length > MAX_SOURCE_LENGTH) throw new ExpressionError('表达式过长');

  const scope = expressionScope(context);
  let prefix = '__slot';
  while (source.includes(prefix) || Object.keys(scope).some((k) => k.startsWith(prefix))) {
    prefix += '_';
  }
  let count = 0;
  const bind = (value: unknown): string => {
    const name = `${prefix}${count++}`;
    scope[name] = value;
    return name;
  };

  let out = '';
  let i = 0;
  while (i < source.length) {
    const quote = source[i];
    if (quote === '"' || quote === "'" || quote === '`') {
      out += quote;
      i++;
      let slotted = false;
      const start = out.length - 1;
      while (i < source.length && source[i] !== quote) {
        const end = source.startsWith('${', i) ? placeholderEnd(source, i) : -1;
        if (end < 0) {
          const step = source[i] === '\\' ? 2 : 1;
          out += source.slice(i, i + step);
          i += step;
          continue;
        }
        const raw = source.slice(i, end + 1);
        i = end + 1;
        let text: string | undefined;
        try {
          text = toTemplateText(resolvePlaceholder(raw.slice(2, -1).trim(), context));
        } catch {
          // 取不到值：普通引号里保留原文；反引号里可能用到箭头函数的参数，交给解释器
          if (quote !== '`') text = raw;
        }
        if (text === undefined) out += raw;
        else if (quote === '`') out += `\${${bind(text)}}`;
        else {
          out += `${quote}+${bind(text)}+${quote}`;
          slotted = true;
        }
      }
      out += source[i] ?? '';
      i++;
      if (slotted) out = `${out.slice(0, start)}(${out.slice(start)})`;
      continue;
    }
    const end = source.startsWith('${', i) ? placeholderEnd(source, i) : -1;
    if (end >= 0) {
      const value = resolvePlaceholder(source.slice(i + 2, end).trim(), context);
      i = end + 1;
      // 后面紧跟着取属性或调用方法时保留文本，如 ${ids}.split(',')；数字方法除外，如 ${price}.toFixed(2)
      const rest = source.slice(i);
      const asText = /^\s*(\?\.|\.|\[)/.test(rest) && !/^\s*\??\.\s*(toFixed|toPrecision)\b/.test(rest);
      out += ` ${bind(asText ? value : literalFromText(value))} `;
      continue;
    }
    out += source[i++];
  }
  return evaluateSafeExpression(out, scope);
}

/** `${` 对应的 `}` 的位置，跳过其中的引号和成对的大括号；引号不成对时取第一个 `}` */
function placeholderEnd(source: string, start: number): number {
  let depth = 0;
  let quote = '';
  for (let i = start + 2; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && depth-- === 0) return i;
  }
  return source.indexOf('}', start);
}

/**
 * `${日期} - ${城市}`、`${标题} | ${作者}` 这类用符号隔开的文字会被当成运算符计算。
 * 只有整段都是占位符和符号、并且其中有文字时才算；其他表达式算出空值或 NaN 是正常结果。
 */
export function isJoinedText(source: string, result: unknown, context: JobContext): boolean {
  if (result !== undefined && typeof result !== 'number') return false;
  // 逻辑判断和取下标不是拼接
  if (/&&|\|\||\}\[/.test(source)) return false;
  const placeholders = source.match(/\$\{[^}]+\}/g) ?? [];
  if (placeholders.length < 2) return false;
  if (!/^[\s\-|/&^*%~.,:()[\]]*$/.test(source.replace(/\$\{[^}]+\}/g, ''))) return false;
  const values = placeholders.map((p) => resolvePlaceholder(p.slice(2, -1).trim(), context));
  return (
    values.every((v) => v === null || typeof v !== 'object') &&
    values.some(
      (v) =>
        typeof v === 'string' && typeof literalFromText(v) === 'string' && Number.isNaN(Number(v))
    )
  );
}

function toTemplateText(value: unknown): string {
  if (value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * 字符串插值：${variable} / ${expression}
 */
export function interpolate(template: string, context: JobContext): string {
  if (!template.includes('${')) {
    return template;
  }

  let out = '';
  let i = 0;
  while (i < template.length) {
    const start = template.indexOf('${', i);
    const end = start < 0 ? -1 : template.indexOf('}', start);
    if (end < 0) break;
    out += template.slice(i, start);
    const raw = template.slice(start, end + 1);
    const expr = raw.slice(2, -1).trim();
    i = end + 1;
    try {
      out += expr ? toTemplateText(resolvePlaceholder(expr, context)) : raw;
    } catch (error) {
      console.warn('[Interpolate] Expression evaluation failed', {
        expression: expr,
        error: errorForLog(error),
      });
      out += raw;
    }
  }
  return out + template.slice(i);
}
