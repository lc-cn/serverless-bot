/** 证件号、银行卡号和密码：不存，也不发给 AI */

const WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const isIdCard = (id: string) => '10X98765432'[[...id.slice(0, 17)].reduce((sum, d, i) => sum + Number(d) * WEIGHTS[i], 0) % 11] === id[17].toUpperCase();

function isBankCard(digits: string): boolean {
  if (/^(\d)\1+$/.test(digits)) return false;
  const sum = [...digits].reverse().reduce((n, d, i) => {
    const x = Number(d) * (i % 2 ? 2 : 1);
    return n + (x > 9 ? x - 9 : x);
  }, 0);
  return sum % 10 === 0;
}

/** 卡号常常四位一组写；前后紧挨着数字的是更长的编号 */
const NUMBERS = /(?<!\d)\d(?:[ -]?\d){14,18}(?:[ -]?[\dXx])?(?![\dA-Za-z])/g;
/** 说出了密码是什么的。“密码忘了”“改一下密码”不算，取件码、验证码也不算 */
const PASSWORD = /(?:密码|口令|支付密码|passw(?:or)?d|passcode|\bpin\b)\s*(?:是|为|[:：=]|\bis\b)\s*(?!什么|多少|啥|谁|哪|不|忘|what\b|not\b)(\S{3,})/i;

/** 通知里的入会密码不是他的秘密：只认“会议密码”，和紧跟在会议号后面的，而且只是几位数字 */
const MEETING = /(?:会议|會議|入会|参会|meeting )$|(?:会议|會議|meeting)\s?(?:号|號|id)?\s*[::]?\s*\d[\d -]{5,16}\s*[,，;；]?\s*(?:会议|會議|入会)?$/i;
const SHORT_CODE = /^\d{4,8}(?!\w)/;

export type Secret = 'idCard' | 'bankCard' | 'password';
type Hit = { kind: Secret; from: number; to: number };

/** 全角的数字、字母和冒号变半角，一个字还是一个字，位置不变 */
const half = (text: string) => text.replace(/[０-９Ａ-Ｚａ-ｚ：－＝]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, ' ');
/** 密码到哪里为止：空白、汉字和中文标点。英文标点可能是密码的一部分 */
const VALUE = /^(?:[^\s\p{Script=Han}，。；！？、（）【】《》“”]+|[^\s，。；！？、（）【】《》“”,;]+)/u;

function firstSecret(plain: string): Hit | null {
  for (const match of plain.matchAll(NUMBERS)) {
    const id = match[0].replace(/[ -]/g, '');
    const at = { from: match.index, to: match.index + match[0].length };
    if (/^\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:[0-2]\d|3[01])\d{3}[\dXx]$/.test(id) && isIdCard(id)) return { kind: 'idCard', ...at };
    // 银联 62 开头，Visa 4，万事达 5 或 2。订单号碰巧对得上的很多，所以还看开头
    if (/^(?:62\d{14,17}|4\d{15}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13})$/.test(id) && isBankCard(id)) return { kind: 'bankCard', ...at };
  }
  for (const match of plain.matchAll(new RegExp(PASSWORD, 'gi'))) {
    const start = match.index + match[0].length - match[1].length;
    if (SHORT_CODE.test(plain.slice(start)) && MEETING.test(plain.slice(Math.max(0, match.index - 60), match.index))) continue;
    return { kind: 'password', from: match.index, to: start + (VALUE.exec(plain.slice(start))?.[0].length ?? 3) };
  }
  return null;
}

export const findSecret = (text: string): Secret | null => (firstSecret(half(text)) ?? firstSecret(text.normalize('NFKC')))?.kind ?? null;

const HIDDEN: Record<Secret, string> = { idCard: '（证件号已去掉）', bankCard: '（卡号已去掉）', password: '（密码已去掉）' };
/** 别人的通知里夹着这些时，去掉以后接着用，不整条拒绝。返回的文字里 findSecret 一定找不到 */
export function hideSecrets(text: string): string {
  let plain = half(text);
  let found = false;
  for (let n = 0; n < 50; n++) {
    const hit = firstSecret(plain);
    if (!hit) break;
    found = true;
    plain = plain.slice(0, hit.from) + HIDDEN[hit.kind] + plain.slice(hit.to);
  }
  const kind = findSecret(plain);
  // 写法太怪、去不干净的，这段都不要
  return kind ? HIDDEN[kind] : found ? plain : text;
}
