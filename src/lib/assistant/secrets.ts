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
const PASSWORD = /(?:密码|口令|支付密码|passw(?:or)?d|passcode|\bpin\b)\s*(?:是|为|[:：=]|\bis\b)\s*(?!什么|多少|啥|谁|哪|不|忘|what\b|not\b)\S{3,}/i;

/** 会议号后面跟着的入会密码不是他的秘密，通知里很常见 */
const MEETING = /(?:会议|會議|入会|参会|课堂|meeting|zoom|webinar)[^。！？!?\n]{0,40}$|(?:会议|會議|课堂)(?:号|號|ID)[^。！？!?]{0,40}$/i;

/** 密码后面紧跟着的逗号、句号往后是别的话，不能一起去掉 */
const upToBreak = (found: string): number => {
  const start = found.search(/\S{3,}$/);
  const end = found.slice(start + 3).search(/[,。;、!)」”]/);
  return end < 0 ? found.length : start + 3 + end;
};

export type Secret = 'idCard' | 'bankCard' | 'password';
type Hit = { kind: Secret; from: number; to: number };

/** text 要先变成半角 */
function secretsIn(plain: string): Hit[] {
  const hits: Hit[] = [];
  for (const match of plain.matchAll(NUMBERS)) {
    const id = match[0].replace(/[ -]/g, '');
    const at = { from: match.index, to: match.index + match[0].length };
    if (/^\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:[0-2]\d|3[01])\d{3}[\dXx]$/.test(id) && isIdCard(id)) hits.push({ kind: 'idCard', ...at });
    // 银联 62 开头，Visa 4，万事达 5 或 2。订单号碰巧对得上的很多，所以还看开头
    else if (/^(?:62\d{14,17}|4\d{15}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13})$/.test(id) && isBankCard(id)) hits.push({ kind: 'bankCard', ...at });
  }
  for (const match of plain.matchAll(new RegExp(PASSWORD, 'gi'))) if (!MEETING.test(plain.slice(0, match.index))) hits.push({ kind: 'password', from: match.index, to: match.index + upToBreak(match[0]) });
  return hits;
}

export const findSecret = (text: string): Secret | null => secretsIn(text.normalize('NFKC'))[0]?.kind ?? null;

const HIDDEN: Record<Secret, string> = { idCard: '（证件号已去掉）', bankCard: '（卡号已去掉）', password: '（密码已去掉）' };
/** 别人的通知里夹着这些时，去掉以后接着用，不整条拒绝 */
export function hideSecrets(text: string): string {
  const plain = text.normalize('NFKC');
  const hits = secretsIn(plain).sort((a, b) => b.from - a.from);
  return hits.length ? hits.reduce((out, { kind, from, to }) => out.slice(0, from) + HIDDEN[kind] + out.slice(to), plain) : text;
}
