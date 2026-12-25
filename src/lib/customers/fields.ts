/** 客户资料里有固定名称的几项；自己加的写成 custom:名称。浏览器和服务端共用 */
export const FIELD_KEYS = ['callName', 'phone', 'email', 'address', 'birthday'] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];
