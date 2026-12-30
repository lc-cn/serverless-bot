/** 不登录也能看的条款页面，文字在 docs/legal/<语言>/ */
export const LEGAL = ['terms', 'privacy', 'refunds'] as const;
export type LegalPage = (typeof LEGAL)[number];
