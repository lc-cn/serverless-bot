import type { NoticeConfigs, NoticeKind } from '@/lib/notices/settings';

/** 每种来源自己的表单。value 是它那份设置，改了就整个交出来 */
export type SourceFormProps<K extends NoticeKind> = {
  value: NoticeConfigs[K];
  onChange: (value: NoticeConfigs[K]) => void;
  /** 已经保存过的才有，例如用来取接收地址 */
  noticeId?: string;
  /** 帮主人起名字：还没填名字时用它 */
  onName?: (name: string) => void;
  /** 保存过的那份设置 */
  saved?: NoticeConfigs[K];
  /** 收件人里有群 */
  toGroup?: boolean;
};
