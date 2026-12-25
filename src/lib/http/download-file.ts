import { toast } from 'sonner';
import { errorText } from '@/lib/http/api-wire-error';

/** 浏览器里下载接口返回的文件；中途断开或出错时弹出原因，不留下半个文件 */
export async function downloadFile(url: string, name: string, fallback: string): Promise<boolean> {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      toast.error(errorText(await res.json().catch(() => null), fallback));
      return false;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await res.blob());
    // 这些字符不能用在文件名里
    link.download = name.replaceAll(/[\\/:*?"<>|]/g, '_');
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    return true;
  } catch {
    toast.error(fallback);
    return false;
  }
}
