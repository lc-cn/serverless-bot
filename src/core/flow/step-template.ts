import type { JobContext } from './types';
import { evaluateSafeExpression, readOwnProperty } from './safe-expression';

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
      let end = i + 1;
      while (end < source.length && source[end] !== quote) end += source[end] === '\\' ? 2 : 1;
      const literal = source.slice(i, end + 1);
      // 反引号模板由解释器自己求值；普通引号里的 ${...} 改写成拼接
      out +=
        quote === '`'
          ? literal
          : !literal.includes('${')
            ? literal
            : `(${literal.replace(/\$\{([^}]+)\}/g, (_m, expr: string) => {
                const slot = bind(toTemplateText(resolvePlaceholder(expr.trim(), context)));
                return `${quote}+${slot}+${quote}`;
              })})`;
      i = end + 1;
      continue;
    }
    const m = source[i] === '$' ? /^\$\{([^}]+)\}/.exec(source.slice(i)) : null;
    if (m) {
      out += ` ${bind(literalFromText(resolvePlaceholder(m[1].trim(), context)))} `;
      i += m[0].length;
      continue;
    }
    out += source[i++];
  }
  return evaluateSafeExpression(out, scope);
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

  const result = template.replace(/\$\{([^}]+)\}/g, (match, expr) => {
    const trimmedExpr = expr.trim();

    try {
      return toTemplateText(resolvePlaceholder(trimmedExpr, context));
    } catch (error) {
      console.warn('[Interpolate] Expression evaluation failed', {
        expression: trimmedExpr,
        error: String(error),
      });
      return match;
    }
  });

  return result;
}
