import { createHash, randomBytes } from 'node:crypto';
import { wechatMpEncrypt } from './crypto';

function cdataEscape(s: string): string {
  return s.replace(/]]>/g, ']]]]><![CDATA[>');
}

/** 被动回复内层 XML（明文）。ToUserName / FromUserName 与入站对调。 */
function buildPassiveXml(inbound: Record<string, string>, type: string, content: string): string {
  const userOpenId = inbound.FromUserName || '';
  const officialId = inbound.ToUserName || '';
  const t = Math.floor(Date.now() / 1000);
  return `<xml>
<ToUserName><![CDATA[${cdataEscape(userOpenId)}]]></ToUserName>
<FromUserName><![CDATA[${cdataEscape(officialId)}]]></FromUserName>
<CreateTime>${t}</CreateTime>
<MsgType><![CDATA[${type}]]></MsgType>
${content}
</xml>`;
}

const tag = (name: string, value: string) => `<${name}><![CDATA[${cdataEscape(value)}]]></${name}>`;

export const buildWechatMpPassiveTextXml = (inbound: Record<string, string>, text: string) =>
  buildPassiveXml(inbound, 'text', tag('Content', text.trim()));

export const buildWechatMpPassiveImageXml = (inbound: Record<string, string>, mediaId: string) =>
  buildPassiveXml(inbound, 'image', `<Image>${tag('MediaId', mediaId)}</Image>`);

/** 一张图片加标题，点开看大图或打开网页 */
export const buildWechatMpPassiveCardXml = (
  inbound: Record<string, string>,
  { title, description, image, url }: { title: string; description: string; image: string; url: string },
) =>
  buildPassiveXml(
    inbound,
    'news',
    `<ArticleCount>1</ArticleCount>
<Articles><item>${tag('Title', title)}${tag('Description', description)}${tag('PicUrl', image)}${tag('Url', url)}</item></Articles>`,
  );

/** 被动回复外层：Encrypt + MsgSignature + TimeStamp + Nonce */
export function buildWechatMpEncryptedPassiveXml(
  plainInnerXml: string,
  token: string,
  encodingAESKey: string,
  appId: string
): string {
  const encrypt = wechatMpEncrypt(plainInnerXml.trim(), encodingAESKey, appId);
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(8).toString('hex');
  const msgSig = createHash('sha1')
    .update([token, String(timestamp), nonce, encrypt].sort().join(''))
    .digest('hex');
  return `<xml>
<Encrypt><![CDATA[${encrypt}]]></Encrypt>
<MsgSignature><![CDATA[${msgSig}]]></MsgSignature>
<TimeStamp>${timestamp}</TimeStamp>
<Nonce><![CDATA[${nonce}]]></Nonce>
</xml>`;
}
