import { notFound } from 'next/navigation';

/** 不存在的地址也用当前语言的“找不到页面” */
export default function UnknownPage() {
  notFound();
}
