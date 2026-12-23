import type { JobContext } from './types';
import { evaluateSafeExpression } from './expression';

/**
 * 通过路径获取值
 * 支持从 context.variables 中获取变量
 */
export function getValueByPath(obj: unknown, path: string): unknown {
  if (obj && typeof obj === 'object' && 'variables' in obj) {
    const context = obj as JobContext;
    const keys = path.split('.');

    if (keys[0] in context.variables) {
      let current = context.variables[keys[0]];
      for (let i = 1; i < keys.length; i++) {
        if (current === null || current === undefined) {
          return undefined;
        }
        current = (current as Record<string, unknown>)[keys[i]];
      }
      return current;
    }
  }

  const keys = path.split('.');
  let current: unknown = obj;

  for (const key of keys) {
    if (current === null || current === undefined) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }

  return current;
}

/**
 * 计算 JS 表达式（支持的语法见 `expression.ts`）
 */
export function evaluateExpression(expr: string, context: JobContext): unknown {
  const variables: Record<string, unknown> = { ...context.variables };

  if (context.event) {
    variables.event = context.event;
    variables.message = context.event;
  }
  if (context.flow) {
    variables.flow = context.flow;
  }
  if (context.job) {
    variables.job = context.job;
  }
  if (context.bot) {
    variables.bot = {
      id: context.bot.id,
      name: context.bot.name,
      platform: context.bot.platform,
    };
  }

  return evaluateSafeExpression(expr, variables);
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

    const simpleValue = getValueByPath(context, trimmedExpr);
    if (simpleValue !== undefined) {
      const replacement =
        typeof simpleValue === 'object' ? JSON.stringify(simpleValue) : String(simpleValue);
      console.debug('[Interpolate] Variable replacement', {
        variable: trimmedExpr,
        found: true,
      });
      return replacement;
    }

    try {
      const ev = evaluateExpression(trimmedExpr, context);
      const replacement =
        ev !== undefined ? (typeof ev === 'object' ? JSON.stringify(ev) : String(ev)) : '';
      console.debug('[Interpolate] Expression evaluated', {
        expression: trimmedExpr.substring(0, 50),
      });
      return replacement;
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
