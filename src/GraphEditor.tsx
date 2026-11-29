import { useEffect, useRef, useState } from 'react';
import functionPlot from 'function-plot';
import { Plus, Trash2, X } from 'lucide-react';

type GraphEditorProps = { onInsert: (dataUrl: string, width: number, height: number) => void; onClose: () => void };
type Curve = { id: number; expression: string; color: string };
const GRAPH_WIDTH = 640, GRAPH_HEIGHT = 420;
const COLORS = ['#6268e6', '#df5955', '#2c9c7c', '#d79a30', '#9867c5', '#167ba7'];

export default function GraphEditor({ onInsert, onClose }: GraphEditorProps) {
  const [curves, setCurves] = useState<Curve[]>([{ id: 1, expression: 'x^2', color: COLORS[0] }]);
  const [bounds, setBounds] = useState({ xMin: '-10', xMax: '10', yMin: '-7', yMax: '7' });
  const [error, setError] = useState(''); const [valid, setValid] = useState(false); const [busy, setBusy] = useState(false);
  const target = useRef<HTMLDivElement>(null); const counter = useRef(1);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true); return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  useEffect(() => {
    const element = target.current; if (!element) return;
    setValid(false);
    const timer = window.setTimeout(() => {
      const values = [bounds.xMin, bounds.xMax, bounds.yMin, bounds.yMax].map(v => v.trim() === '' ? NaN : Number(v));
      const [xMin, xMax, yMin, yMax] = values;
      if (values.some(n => !Number.isFinite(n) || Math.abs(n) > 1000000) || xMin >= xMax || yMin >= yMax || xMax - xMin < 0.000001 || yMax - yMin < 0.000001) {
        element.replaceChildren(); setError('Укажите конечные границы: минимум должен быть меньше максимума.'); return;
      }
      const expressions = curves.map(c => ({ ...c, expression: c.expression.trim().replace(/^(?:y|f\(x\))\s*=\s*/i, '') })).filter(c => c.expression);
      if (!expressions.length) { element.replaceChildren(); setError('Введите хотя бы одну функцию.'); return; }
      try {
        element.replaceChildren();
        const plot = typeof functionPlot === 'function' ? functionPlot : (functionPlot as unknown as { default: typeof functionPlot }).default;
        plot({ target: element, width: GRAPH_WIDTH, height: GRAPH_HEIGHT, grid: true, xAxis: { domain: [xMin, xMax], label: 'x' }, yAxis: { domain: [yMin, yMax], label: 'y' }, data: expressions.map(c => ({ fn: c.expression, color: c.color, graphType: 'interval', nSamples: 500 })) });
        setError(''); setValid(true);
      } catch {
        element.replaceChildren(); setError('Не удалось построить график. Проверьте формулы: например, x^2 или sin(x).');
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [curves, bounds]);
  async function insert() {
    const svg = target.current?.querySelector('svg'); if (!svg || !valid || busy) return;
    setBusy(true); setError('');
    try {
      const copy = svg.cloneNode(true) as SVGSVGElement;
      copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      copy.setAttribute('width', String(GRAPH_WIDTH)); copy.setAttribute('height', String(GRAPH_HEIGHT));
      const originals = [svg, ...Array.from(svg.querySelectorAll('*'))];
      const copies = [copy, ...Array.from(copy.querySelectorAll('*'))];
      const properties = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'opacity', 'font-family', 'font-size', 'font-weight', 'display'];
      originals.forEach((node, index) => {
        const style = window.getComputedStyle(node);
        for (const property of properties) (copies[index] as SVGElement).style.setProperty(property, style.getPropertyValue(property));
      });
      const blob = new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      try {
        const image = new Image(); image.src = url; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = GRAPH_WIDTH * 2; canvas.height = GRAPH_HEIGHT * 2;
        const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('Canvas unavailable');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        onInsert(canvas.toDataURL('image/png'), GRAPH_WIDTH, GRAPH_HEIGHT);
      } finally { URL.revokeObjectURL(url); }
    } catch { setError('Не удалось вставить график. Попробуйте ещё раз.'); setBusy(false); }
  }
  const updateCurve = (id: number, expression: string) => setCurves(items => items.map(c => c.id === id ? { ...c, expression } : c));
  return <div className="graph-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><section className="graph-dialog" role="dialog" aria-modal="true" aria-labelledby="graph-title">
    <div className="graph-header"><div><h2 id="graph-title">Построить график</h2><p>Несколько функций на одной координатной плоскости</p></div><button onClick={onClose} aria-label="Закрыть редактор графиков"><X size={20}/></button></div>
    <div className="graph-content"><div className="graph-config"><div className="graph-section-title">Функции</div>{curves.map((curve, index) => <div className="graph-curve" key={curve.id}><span className="graph-color" style={{ background: curve.color }}/><label htmlFor={`graph-fn-${curve.id}`}>y =</label><input id={`graph-fn-${curve.id}`} value={curve.expression} maxLength={120} onChange={e => updateCurve(curve.id, e.target.value)} placeholder={index ? 'sin(x)' : 'x^2'} autoFocus={index === 0}/><button aria-label={`Удалить функцию ${index + 1}`} disabled={curves.length === 1} onClick={() => setCurves(items => items.filter(c => c.id !== curve.id))}><Trash2 size={16}/></button></div>)}<button className="graph-add" disabled={curves.length >= COLORS.length} onClick={() => { const next = ++counter.current; setCurves(items => [...items, { id: next, expression: '', color: COLORS[items.length] }]); }}><Plus size={16}/> Добавить функцию</button><p className="graph-help">Примеры: x^2, sin(x), cos(x), sqrt(x). Для умножения используйте *.</p>
      <div className="graph-section-title">Границы осей</div><div className="graph-bounds">{([['xMin','x от'],['xMax','x до'],['yMin','y от'],['yMax','y до']] as const).map(([key, label]) => <label key={key}>{label}<input type="number" value={bounds[key]} onChange={e => setBounds(old => ({ ...old, [key]: e.target.value }))}/></label>)}</div><p className="graph-help">График можно перемещать мышью и приближать колёсиком. Изменение формул или границ сбрасывает вид.</p></div>
      <div className="graph-preview-wrap"><div className="graph-preview" ref={target} aria-label="Предварительный просмотр графика"/>{error && <p className="graph-error" role="alert">{error}</p>}</div></div>
    <div className="graph-footer"><span>На доску будет вставлено изображение графика.</span><div><button className="graph-cancel" onClick={onClose}>Отмена</button><button className="graph-insert" onClick={insert} disabled={!valid || busy}>{busy ? 'Подготовка…' : 'Вставить на лист'}</button></div></div>
  </section></div>;
}
