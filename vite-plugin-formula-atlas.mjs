/**
 * Vite 插件：把构建期生成的公式图集 SVG 暴露成虚拟模块。
 *
 * 用虚拟模块而不是 `?raw` 导入，是因为图集在构建期由 MathJax 现算，
 * 磁盘上并不存在这个文件。
 */

import { buildFormulaAtlas } from './src/lib/formula-atlas.mjs';

const VIRTUAL_ID = 'virtual:formula-atlas';
const RESOLVED_ID = '\0' + VIRTUAL_ID;

export function formulaAtlasPlugin() {
  return {
    name: 'dsh-formula-atlas',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID;
      return null;
    },
    load(id) {
      if (id !== RESOLVED_ID) return null;

      const svg = buildFormulaAtlas();
      // 直接导出成 JS 字符串字面量，避免再走一次文件系统
      return `export default ${JSON.stringify(svg)};`;
    },
  };
}
