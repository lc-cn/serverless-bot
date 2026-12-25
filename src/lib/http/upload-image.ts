import { MAX_IMAGE_BYTES } from '@/lib/bots/reply-extras';
import { errorText } from '@/lib/http/api-wire-error';

/** 长边缩到这么大，手机上看菜单、二维码也清楚 */
const MAX_SIDE = 1600;

/** 缩小并转成 JPEG，顺便去掉照片里的拍摄地点等信息。打不开时返回 null */
export async function toJpeg(file: File, maxBytes = MAX_IMAGE_BYTES): Promise<Blob | null> {
  const picture = await createImageBitmap(file).catch(() => null);
  if (!picture) return null;
  try {
    for (const [side, quality] of [[MAX_SIDE, 0.88], [MAX_SIDE, 0.75], [1200, 0.75], [900, 0.7], [600, 0.6]]) {
      const scale = Math.min(1, side / Math.max(picture.width, picture.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(picture.width * scale));
      canvas.height = Math.max(1, Math.round(picture.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= maxBytes) return blob;
    }
    return null;
  } finally {
    picture.close();
  }
}

/** 传一张回复里用的图片，返回编号；失败时抛出可以直接显示的原因 */
export async function uploadReplyImage(botId: string, file: File, texts: { unreadable: string; failed: string }): Promise<string> {
  const body = await toJpeg(file);
  if (!body) throw new Error(texts.unreadable);
  const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/reply-images`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body }).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok) throw new Error(errorText(data, texts.failed));
  return data.id;
}
