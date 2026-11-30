import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const document = mathjax.document('', { InputJax: new TeX({ packages: AllPackages, maxBuffer: 10000 }), OutputJax: new SVG({ fontCache: 'none' }) });
export function latexSource(text: string): string {
  const value = text.trim();
  if ((value.startsWith('$$') && value.endsWith('$$')) || (value.startsWith('\\[') && value.endsWith('\\]')) || (value.startsWith('\\(') && value.endsWith('\\)'))) return value.slice(2, -2).trim();
  if (value.startsWith('$') && value.endsWith('$') && value.length > 1) return value.slice(1, -1).trim();
  return value;
}
export function isLatex(text: string): boolean {
  const value = text.trim();
  return /^\$\$[\s\S]+\$\$$/.test(value) || /^\$[^$\n]+\$$/.test(value) || /^\\[([][\s\S]+\\[)\]]$/.test(value) || /^\\(?:frac|dfrac|tfrac|sqrt|sum|int|prod|begin|alpha|beta|gamma|delta|theta|pi|sigma|omega|lim|left)\b/.test(value);
}
export function formulaImage(text: string, color: string, scale = 1): { src: string; width: number; height: number } {
  try { return renderFormula(text, color, scale); } catch {
    const width = 180 * scale, height = 30 * scale;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 180 30"><text x="2" y="22" font-family="sans-serif" font-size="16" fill="#b42318">Ошибка LaTeX</text></svg>`;
    return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, width, height };
  }
}
function renderFormula(text: string, color: string, scale: number): { src: string; width: number; height: number } {
  const node = document.convert(latexSource(text), { display: false });
  let svg = adaptor.outerHTML(adaptor.firstChild(node) as Parameters<typeof adaptor.outerHTML>[0]);
  const match = svg.match(/viewBox="[^"]*?([\d.]+)\s+([\d.]+)"/);
  if (!match) throw new Error('Invalid formula');
  const naturalWidth = Number(match[1]) * 28 / 1000 * scale, naturalHeight = Number(match[2]) * 28 / 1000 * scale;
  const fit = Math.min(1, (360 * scale - 8 * scale) / naturalWidth, (140 * scale - 8 * scale) / naturalHeight);
  const width = Math.max(1, naturalWidth * fit), height = Math.max(1, naturalHeight * fit);
  const safeColor = /^#[0-9a-f]{6}$/i.test(color) ? color : '#252936';
  svg = svg.replace('<svg ', `<svg color="${safeColor}" `).replace(/width="[^"]+"/, `width="${width}"`).replace(/height="[^"]+"/, `height="${height}"`);
  return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, width, height };
}
