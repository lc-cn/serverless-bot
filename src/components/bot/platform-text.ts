import { useTranslations } from 'next-intl';

/** 平台和凭据的名字按界面语言显示；没有翻译的用适配器自带的 */
export function usePlatformText() {
  const t = useTranslations('PlatformText');
  const text = (key: string, fallback: string) => (t.has(key) ? t(key) : fallback);
  return {
    name: (platform: string, fallback: string) => text(`name.${platform}`, fallback),
    label: (platform: string, field: { name: string; label: string }) => text(`field.${platform}.${field.name}.label`, field.label),
    placeholder: (platform: string, field: { name: string; placeholder?: string }) =>
      text(`field.${platform}.${field.name}.placeholder`, field.placeholder ?? ''),
  };
}
