/**
 * 控制台下拉展示的厂商清单；支持原生 Anthropic Messages、原生 Google Gemini 及 OpenAI 兼容协议。
 * 用户仍须在「模型连接」填写各平台文档中的 Base URL（此处不硬编码，避免域名变更）。
 */

export const LLM_VENDOR_OPTIONS: {
  id: string;
  label: string;
  protocol?: 'anthropic' | 'gemini' | 'openai_compatible';
  hint?: string;
  /** 在哪里创建 API 密钥 */
  keyUrl?: string;
}[] = [
  {
    id: 'anthropic',
    label: 'Anthropic Claude（原生 Messages API）',
    protocol: 'anthropic',
    hint: 'https://api.anthropic.com/v1',
    keyUrl: 'https://platform.claude.com/settings/keys',
  },
  {
    id: 'google_gemini',
    label: 'Google Gemini（原生 API）',
    protocol: 'gemini',
    hint: 'https://generativelanguage.googleapis.com/v1beta',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'openai_compatible',
    label: 'OpenAI 兼容（通用 · 自填 Base URL）',
    protocol: 'openai_compatible',
    hint: '自建网关、小厂商；连接页「高级 JSON」可写 http 块定制鉴权/路径/请求体',
  },
  { id: 'openai', label: 'OpenAI', protocol: 'openai_compatible', hint: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys' },
  {
    id: 'azure_openai',
    label: 'Azure OpenAI（兼容端点）',
    protocol: 'openai_compatible',
    hint: 'Azure 资源上开通的 OpenAI 兼容地址',
  },
  { id: 'deepseek', label: 'DeepSeek', protocol: 'openai_compatible', hint: 'https://api.deepseek.com/v1', keyUrl: 'https://platform.deepseek.com/api_keys' },
  { id: 'moonshot', label: 'Moonshot (Kimi)', protocol: 'openai_compatible', hint: 'https://api.moonshot.cn/v1', keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
  { id: 'zhipu', label: '智谱 GLM', protocol: 'openai_compatible', hint: 'https://open.bigmodel.cn/api/paas/v4', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
  { id: 'groq', label: 'Groq', protocol: 'openai_compatible', hint: 'https://api.groq.com/openai/v1' },
  { id: 'siliconflow', label: '硅基流动 SiliconFlow', protocol: 'openai_compatible', hint: 'https://api.siliconflow.cn/v1', keyUrl: 'https://cloud.siliconflow.cn/account/ak' },
  { id: 'openrouter', label: 'OpenRouter', protocol: 'openai_compatible', hint: 'https://openrouter.ai/api/v1' },
  { id: 'together', label: 'Together AI', protocol: 'openai_compatible', hint: 'https://api.together.xyz/v1' },
  { id: 'fireworks', label: 'Fireworks AI', protocol: 'openai_compatible', hint: 'https://api.fireworks.ai/inference/v1' },
  { id: 'mistral', label: 'Mistral AI', protocol: 'openai_compatible', hint: 'https://api.mistral.ai/v1' },
  { id: 'xai', label: 'xAI (Grok)', protocol: 'openai_compatible', hint: 'https://api.x.ai/v1' },
  {
    id: 'perplexity',
    label: 'Perplexity',
    protocol: 'openai_compatible',
    hint: 'https://api.perplexity.ai（以官方文档为准）',
  },
  {
    id: 'dashscope',
    label: '阿里云百炼（通义千问）',
    protocol: 'openai_compatible',
    hint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  },
  {
    id: 'volcengine_ark',
    label: '火山引擎方舟（OpenAI 兼容）',
    protocol: 'openai_compatible',
    hint: '方舟推理兼容 OpenAI 的 Endpoint',
  },
  {
    id: 'baidu_qianfan',
    label: '百度千帆（OpenAI 兼容）',
    protocol: 'openai_compatible',
    hint: '千帆 OpenAI 兼容接口地址',
  },
  {
    id: 'tencent_hunyuan',
    label: '腾讯混元（OpenAI 兼容）',
    protocol: 'openai_compatible',
    hint: '混元 OpenAI 兼容模式 Endpoint',
  },
];
