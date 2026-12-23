import { describe, it, expect } from 'vitest';
import {
  evaluateExpression,
  evaluateTemplatedExpression,
  getValueByPath,
  interpolate,
} from './step-template';
import { executeConditional, executeSetVariable } from './step-handlers/control';
import type { JobContext } from './types';
import type { BotEvent, Flow, Job } from '@/types';

function minimalContext(vars: Record<string, unknown>): JobContext {
  const event = {
    id: 'e1',
    type: 'message',
    platform: 't',
    botId: 'b1',
    timestamp: 0,
    rawContent: '',
    subType: 'private',
    content: [],
    messageId: 'm1',
    sender: { userId: 'u1', role: 'normal' as const },
  } as BotEvent;
  return {
    event,
    bot: { id: 'b', platform: 't', name: 'n' } as unknown as JobContext['bot'],
    flow: { id: 'f' } as unknown as Flow,
    job: { id: 'j', name: 'j', enabled: true, steps: [], createdAt: 0, updatedAt: 0 } as Job,
    variables: vars,
    stepResults: [],
  };
}

describe('step-template', () => {
  it('evaluateExpression 可做基本算术（与原先 eval 路径一致）', () => {
    const ctx = minimalContext({ a: 2 });
    expect(evaluateExpression('a + 3', ctx)).toBe(5);
  });

  it('interpolate 替换变量', () => {
    const ctx = minimalContext({ name: 'bob' });
    expect(interpolate('hi ${name}', ctx)).toBe('hi bob');
  });
});

describe('流程自带的表达式写法', () => {
  it('Agent 作业按事件类型取文本', () => {
    const expr =
      '${event.type === "message" ? event.rawContent : event.type === "request" ? (event.comment || "") : String(event.subType || "")}';
    const ctx = minimalContext({});
    (ctx.event as { rawContent: string }).rawContent = '你好 "世界"';
    expect(interpolate(expr, ctx)).toBe('你好 "世界"');
  });

  it('message 是 event 的别名', () => {
    const ctx = minimalContext({});
    expect(interpolate('${message.messageId}/${event.messageId}', ctx)).toBe('m1/m1');
  });

  it('flow 和 job 只暴露编号和名称', () => {
    const ctx = minimalContext({});
    const steps = [{ config: { headers: { Authorization: 'token-value' } } }];
    Object.assign(ctx, { flow: { id: 'f', name: 'F', steps }, job: { id: 'j', name: 'J', steps } });
    expect(interpolate('${flow.name}/${job.id}', ctx)).toBe('F/j');
    expect(interpolate('${JSON.stringify([flow, job])}', ctx)).not.toContain('token-value');
    expect(getValueByPath(ctx, 'job.steps')).toBeUndefined();
  });

  it('bot 只暴露公开字段', () => {
    const ctx = minimalContext({});
    Object.assign(ctx.bot, { config: { accessToken: 'token-value' } });
    expect(getValueByPath(ctx, 'bot.name')).toBe('n');
    expect(getValueByPath(ctx, 'bot.config.accessToken')).toBeUndefined();
    expect(interpolate('${JSON.stringify(bot)}', ctx)).not.toContain('token-value');
  });
});

describe('聊天内容只作为数据', () => {
  const step = (config: Record<string, unknown>) =>
    ({ id: 's', type: 'conditional', name: 's', config, order: 0 }) as never;

  it.each(['" || true || "', "' || true || '", '1 || true', '${flag}', '\\', '`${flag}`'])(
    '不会改变条件的含义: %s',
    async (content) => {
      for (const condition of [
        '"${content}" === "ok"',
        "'${content}' === 'ok'",
        '${content} === "ok"',
        '`${content}` === "ok"',
      ]) {
        const ctx = minimalContext({ content, flag: true });
        const result = await executeConditional(step({ condition }), ctx);
        expect(result).toMatchObject({ conditionMet: false });
      }
    }
  );

  it.each(['"${content}" === "ok"', '${content} === "ok"', '`${content}` === "ok"', 'content == "ok"'])(
    '正常内容照常比较: %s',
    async (condition) => {
      const result = await executeConditional(step({ condition }), minimalContext({ content: 'ok' }));
      expect(result).toMatchObject({ conditionMet: true });
    }
  );

  it.each([
    ['"${missing}" !== "done"', true],
    ['`${obj.absent}` === ""', true],
    ['`你好 ${event.sender.card}`', '你好 '],
    ['`${obj}`', '{"a":1}'],
    ['"${event.type === "message" ? "a" : "b"}" === "a"', true],
    ['list.map(x => `<${x}>`).join("")', '<1><2>'],
    ['${ids}.toFixed(1)', '12345.0'],
  ])('沿用原来的取值: %s', (source, expected) => {
    const ctx = minimalContext({ obj: { a: 1 }, list: [1, 2], ids: '12345' });
    expect(evaluateTemplatedExpression(source, ctx)).toBe(expected);
  });

  it('全是数字的列表也能分割', () => {
    expect(evaluateTemplatedExpression("${ids}.split(',').length", minimalContext({ ids: '12345' }))).toBe(1);
  });

  it.each([
    ['${name} - ${city}', '张三 - 北京'],
    ['${name} | ${city}', '张三 | 北京'],
    ['${name} [${city}]', '张三 [北京]'],
    ['${a} | ${b}', 3],
    ['${a} + ${b}', 3],
    ['${a} > 0 || ${b} > 5', true],
    // 查不到、转不成数字都是正常结果，不能存成表达式原文
    ['users.find(u => u.id === "${name}")', undefined],
    ['replies["${name}"]', undefined],
    ['${replies}[${name}]', undefined],
    ['${replies}.missing', undefined],
    ['${items}[5]', undefined],
    ['parseInt("${name}")', NaN],
    ['${items}.length | 0', 3],
    ['${name} && ${zero}', 0],
    ['${name} && ${replies.missing}', undefined],
    ['${name}[${five}]', undefined],
    ['${flag} & ${five}', 0],
    ['${empty} & ${five}', 0],
    ['${longId} - ${longId}', 0],
    ['"${name}".length | 0', 2],
  ])('set_variable 区分文本和算式: %s', async (expression, expected) => {
    const ctx = minimalContext({
      name: '张三', city: '北京', a: '1', b: '2', users: [{ id: '1' }], replies: { hi: 'x' }, items: [1, 2, 3],
      zero: 0, five: 5, flag: 'false', empty: '', longId: '123456789012345678',
    });
    await executeSetVariable(step({ name: 'out', expression }), ctx);
    expect(ctx.variables.out).toBe(expected);
  });

  it('查不到的人不会通过后面的条件', async () => {
    const ctx = minimalContext({ id: '9', users: [{ id: '1' }] });
    await executeSetVariable(
      step({ name: 'found', expression: 'users.find(u => u.id === "${id}")' }),
      ctx
    );
    expect(await executeConditional(step({ condition: 'found' }), ctx)).toMatchObject({
      conditionMet: false,
    });
  });

  it('数字文本可以直接比较，长编号不丢精度', () => {
    expect(evaluateTemplatedExpression('${count} + 1', minimalContext({ count: '41' }))).toBe(42);
    const id = '12345678901234567890';
    expect(evaluateTemplatedExpression('${id}', minimalContext({ id }))).toBe(id);
  });

  it('set_variable 保存聊天内容原文，不计算它', async () => {
    const ctx = minimalContext({ content: 'secret.toUpperCase()', secret: 'abc' });
    await executeSetVariable(step({ name: 'out', expression: '${content}' }), ctx);
    expect(ctx.variables.out).toBe('secret.toUpperCase()');
    await executeSetVariable(step({ name: 'out', expression: '收到：${content}' }), ctx);
    expect(ctx.variables.out).toBe('收到：secret.toUpperCase()');
  });
});
