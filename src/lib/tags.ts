/**
 * 标签名规范化。
 *
 * Obsidian 里习惯写 `#概念` 这种带井号的标签，直接拿去拼 URL 会变成
 * `/tags/#概念/`——浏览器把 `#` 当锚点，永远跳不到标签页。
 * 这里统一去掉前导 `#`，让展示、路由、统计三处口径一致。
 */
export function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#+/, '').trim();
}
