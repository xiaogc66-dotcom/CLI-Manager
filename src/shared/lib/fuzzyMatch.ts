/** 大小写不敏感的子序列匹配（按字符顺序出现在文本中即视为匹配）。 */
export function fuzzyMatch(text: string, queryLower: string): boolean {
  const lower = text.toLowerCase();
  let qi = 0;
  for (let i = 0; i < lower.length && qi < queryLower.length; i++) {
    if (lower[i] === queryLower[qi]) qi++;
  }
  return qi === queryLower.length;
}
