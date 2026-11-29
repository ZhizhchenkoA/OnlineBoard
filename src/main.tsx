import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { jsPDF } from 'jspdf';
import { PenLine, Eraser, Undo2, Redo2, Trash2, Download, MousePointer2, Check, CircleHelp, Type, Plus, FileJson, Upload, ImagePlus, Square, Circle, Minus, MousePointer2 as SelectIcon, Maximize2, Minimize2, Lock, Unlock, Sparkles, ChartNoAxesCombined, Scan, Copy, LassoSelect } from 'lucide-react';
import './style.css';
import { Collaboration } from './collab';
import GraphEditor from './GraphEditor';
import { cropSelection, mapSelectionFinding, selectionFromPoints, selectionFromPolygon, type Selection } from './selection';

type Point = { x: number; y: number };
export type Stroke = { id?: string; tool: 'pen' | 'eraser'; color: string; width: number; points: Point[] };
export type TextBlock = { id: string; x: number; y: number; text: string; color: string };
export type BoardObject = { id: string; kind: 'rect' | 'ellipse' | 'line' | 'image'; x: number; y: number; width: number; height: number; color: string; strokeWidth: number; rising?: boolean; src?: string };
export type Page = { id: string; strokes: Stroke[]; texts: TextBlock[]; objects?: BoardObject[] };
type DocumentData = { version: 2; format: 'A4'; width: number; height: number; pages: Page[] };
type Snapshot = { pages: Page[]; current: string };
type State = Snapshot & { past: Snapshot[]; future: Snapshot[] };
type Action = { type: 'sync'; pages: Page[] } | { type: 'insert-object'; pageId: string; object: BoardObject } | { type: 'change'; page: Page } | { type: 'select'; id: string } | { type: 'add' } | { type: 'delete' } | { type: 'undo' } | { type: 'redo' } | { type: 'import'; pages: Page[] };
const WIDTH = 1240, HEIGHT = 1754, TEXT_WIDTH = 360, TEXT_HEIGHT = 140, FONT_SIZE = 28;
const STORAGE_KEY = 'onlineboard-demo-v2', OLD_KEY = 'onlineboard-demo-v1';
const colors = ['#252936', '#ec5c57', '#f0ae3d', '#45a985', '#5678e9', '#9b6cdb'];
const id = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const roomId = () => { const bytes = crypto.getRandomValues(new Uint8Array(16)); bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128; const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`; };
const newPage = (): Page => ({ id: id(), strokes: [], texts: [] });
const validStroke = (s: any): s is Stroke => s && (s.tool === 'pen' || s.tool === 'eraser') && typeof s.color === 'string' && Number.isFinite(s.width) && s.width > 0 && Array.isArray(s.points) && s.points.length > 0 && s.points.every((p: any) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
function parseDocument(value: unknown): Page[] | null {
  const doc = value as DocumentData;
  if (!doc || doc.version !== 2 || doc.format !== 'A4' || doc.width !== WIDTH || doc.height !== HEIGHT || !Array.isArray(doc.pages) || !doc.pages.length) return null;
  const ids = new Set<string>();
  for (const page of doc.pages) {
    if (!page || typeof page.id !== 'string' || !page.id || ids.has(page.id) || !Array.isArray(page.strokes) || !page.strokes.every(validStroke) || !Array.isArray(page.texts)) return null;
    if (page.objects !== undefined && (!Array.isArray(page.objects) || !page.objects.every(o => o && typeof o.id === 'string' && !!o.id && ['rect', 'ellipse', 'line', 'image'].includes(o.kind) && [o.x, o.y, o.width, o.height, o.strokeWidth].every(Number.isFinite) && o.x >= 0 && o.y >= 0 && o.width > 0 && o.height > 0 && o.x + o.width <= WIDTH && o.y + o.height <= HEIGHT && typeof o.color === 'string' && (o.kind !== 'image' || (typeof o.src === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(o.src)))))) return null;
    if (page.objects && new Set(page.objects.map(o => o.id)).size !== page.objects.length) return null;
    ids.add(page.id); const textIds = new Set<string>();
    for (const t of page.texts) {
      if (!t || typeof t.id !== 'string' || !t.id || textIds.has(t.id) || !Number.isFinite(t.x) || !Number.isFinite(t.y) || t.x < 0 || t.x > WIDTH - TEXT_WIDTH || t.y < 0 || t.y > HEIGHT - TEXT_HEIGHT || typeof t.text !== 'string' || typeof t.color !== 'string') return null;
      textIds.add(t.id);
    }
  }
  return doc.pages;
}
function readSaved(): Page[] {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) { const pages = parseDocument(JSON.parse(saved)); if (pages) return pages; }
    const old: unknown = JSON.parse(localStorage.getItem(OLD_KEY) || '[]');
    if (Array.isArray(old) && old.every(validStroke) && old.length) {
      const scale = WIDTH / 1600;
      return [{ ...newPage(), strokes: old.map(s => ({ ...s, width: s.width * scale, points: s.points.map((p: Point) => ({ x: p.x * scale, y: p.y * scale })) })) }];
    }
  } catch { /* Start with an empty page if local data is unavailable. */ }
  return [newPage()];
}
function documentData(pages: Page[]): DocumentData { return { version: 2, format: 'A4', width: WIDTH, height: HEIGHT, pages }; }
function reducer(state: State, action: Action): State {
  const page = state.pages.find(p => p.id === state.current)!;
  const snapshot = (): Snapshot => ({ pages: state.pages, current: state.current });
  const commit = (pages: Page[], current: string): State => ({ pages, current, past: [...state.past, snapshot()].slice(-100), future: [] });
  switch (action.type) {
    case 'sync': return { ...state, pages: action.pages, current: action.pages.some(p => p.id === state.current) ? state.current : action.pages[0].id };
    case 'insert-object': {
      const target = state.pages.find(p => p.id === action.pageId); if (!target) return state;
      const updated = { ...target, objects: [...(target.objects ?? []), action.object] };
      return commit(state.pages.map(p => p.id === target.id ? updated : p), target.id);
    }
    case 'change': {
      const target = state.pages.find(p => p.id === action.page.id); if (!target) return state;
      return commit(state.pages.map(p => p.id === target.id ? action.page : p), target.id);
    }
    case 'select': return state.pages.some(p => p.id === action.id) ? { ...state, current: action.id } : state;
    case 'add': { const next = newPage(); return commit([...state.pages, next], next.id); }
    case 'delete': {
      if (state.pages.length === 1) return state;
      const pages = state.pages.filter(p => p.id !== page.id);
      return commit(pages, pages[Math.min(state.pages.findIndex(p => p.id === page.id), pages.length - 1)].id);
    }
    case 'undo': {
      const previous = state.past.at(-1); return previous ? { ...previous, past: state.past.slice(0, -1), future: [...state.future, snapshot()] } : state;
    }
    case 'redo': {
      const next = state.future.at(-1); return next ? { ...next, past: [...state.past, snapshot()].slice(-100), future: state.future.slice(0, -1) } : state;
    }
    case 'import': return commit(action.pages, action.pages[0].id);
  }
}
function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  ctx.save(); ctx.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over';
  ctx.strokeStyle = stroke.color; ctx.fillStyle = stroke.color; ctx.lineWidth = stroke.width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
  if (stroke.points.length === 1) { ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.width / 2, 0, Math.PI * 2); ctx.fill(); }
  else { for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y); ctx.stroke(); }
  ctx.restore();
}
function wrappedLines(text: string, ctx: CanvasRenderingContext2D): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const char of paragraph) {
      if (line && ctx.measureText(line + char).width > TEXT_WIDTH - 8) { lines.push(line); line = ''; }
      line += char;
    }
    lines.push(line);
  }
  return lines;
}
function textHeight(block: TextBlock): number {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return TEXT_HEIGHT;
  ctx.font = `${FONT_SIZE}px Arial, sans-serif`;
  return Math.min(HEIGHT - block.y, Math.max(TEXT_HEIGHT, wrappedLines(block.text, ctx).length * 36 + 8));
}
async function paintPage(page: Page): Promise<HTMLCanvasElement> {
  const ink = document.createElement('canvas'); ink.width = WIDTH; ink.height = HEIGHT;
  const inkCtx = ink.getContext('2d'); if (!inkCtx) throw new Error('Canvas unavailable');
  page.strokes.forEach(s => drawStroke(inkCtx, s));
  const output = document.createElement('canvas'); output.width = WIDTH; output.height = HEIGHT;
  const ctx = output.getContext('2d'); if (!ctx) throw new Error('Canvas unavailable');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, WIDTH, HEIGHT); ctx.drawImage(ink, 0, 0);
  for (const obj of page.objects ?? []) {
    if (obj.kind === 'image' && obj.src) {
      const image = new Image(); image.src = obj.src; await image.decode(); ctx.drawImage(image, obj.x, obj.y, obj.width, obj.height);
    } else {
      ctx.save(); ctx.strokeStyle = obj.color; ctx.lineWidth = obj.strokeWidth; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath();
      const inset = Math.min(obj.strokeWidth / 2, obj.width / 2, obj.height / 2);
      if (obj.kind === 'rect') ctx.rect(obj.x + inset, obj.y + inset, Math.max(0, obj.width - 2 * inset), Math.max(0, obj.height - 2 * inset));
      if (obj.kind === 'ellipse') ctx.ellipse(obj.x + obj.width / 2, obj.y + obj.height / 2, Math.max(0, obj.width / 2 - inset), Math.max(0, obj.height / 2 - inset), 0, 0, Math.PI * 2);
      if (obj.kind === 'line') { ctx.moveTo(obj.x + inset, obj.y + (obj.rising ? obj.height - inset : inset)); ctx.lineTo(obj.x + obj.width - inset, obj.y + (obj.rising ? inset : obj.height - inset)); }
      ctx.stroke(); ctx.restore();
    }
  }
  for (const block of page.texts) {
    ctx.save(); ctx.beginPath(); ctx.rect(block.x, block.y, TEXT_WIDTH, textHeight(block)); ctx.clip();
    ctx.fillStyle = block.color; ctx.font = `${FONT_SIZE}px Arial, sans-serif`; ctx.textBaseline = 'top';
    let y = block.y + 4;
    for (const line of wrappedLines(block.text, ctx)) { ctx.fillText(line, block.x + 4, y); y += 36; }
    ctx.restore();
  }
  return output;
}
export type Board = { id: string; name: string; pages: Page[] };
type Tool = 'pen' | 'eraser' | 'text' | 'area' | 'lasso' | 'select' | 'rect' | 'ellipse' | 'line';
const BOARDS_KEY = 'onlineboard-boards-v3';
function readBoards(): Board[] {
  try {
    const raw = localStorage.getItem(BOARDS_KEY);
    if (raw) {
      const data: unknown = JSON.parse(raw);
      if (Array.isArray(data) && data.length) {
        const ids = new Set<string>();
        const valid = data.every((b: Board) => {
          if (!b || typeof b.id !== 'string' || !b.id || ids.has(b.id) || typeof b.name !== 'string' || !b.name.trim() || !parseDocument(documentData(b.pages))) return false;
          ids.add(b.id); return true;
        });
        if (valid) return data;
      }
    }
  } catch { /* Retain previous formats as a migration fallback. */ }
  return [{ id: id(), name: 'Моя доска', pages: readSaved() }];
}

type ReviewFinding = { x: number; y: number; width: number; height: number; message: string };
type PageReview = { pageId: string; fingerprint: string; scope: Selection | null; modeLabel: string; summary: string; findings: ReviewFinding[] };
type AiMode = { id: string; label: string; description: string; question: boolean };
type PageViewProps = { selection: Selection | null; onSelection: (selection: Selection | null) => void; review?: PageReview; page: Page; index: number; count: number; selected: boolean; tool: Tool; color: string; width: number; dispatch: React.Dispatch<Action> };
function PageView({ page, index, count, selected, tool, color, width, dispatch, review, selection, onSelection }: PageViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const active = useRef<Stroke | null>(null);
  const shapeStart = useRef<Point | null>(null);
  const areaStart = useRef<Point | null>(null);
  const lassoPoints = useRef<Point[] | null>(null);
  const [areaPreview, setAreaPreview] = useState<Selection | null>(null);
  const [selectedObject, setSelectedObject] = useState<string | null>(null);
  const [previewObject, setPreviewObject] = useState<BoardObject | null>(null);
  const transform = useRef<{ start: Point; object: BoardObject; mode: 'move' | 'resize' } | null>(null);
  const pageRef = useRef(page); pageRef.current = page;
  const render = useCallback((current: Page, stroke?: Stroke | null) => {
    const ctx = canvasRef.current?.getContext('2d'); if (!ctx) return;
    ctx.clearRect(0, 0, WIDTH, HEIGHT); current.strokes.forEach(s => drawStroke(ctx, s)); if (stroke) drawStroke(ctx, stroke);
  }, []);
  useEffect(() => { render(page, active.current); }, [page, render]);
  function point(event: React.PointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(WIDTH, (event.clientX - rect.left) * WIDTH / rect.width)), y: Math.max(0, Math.min(HEIGHT, (event.clientY - rect.top) * HEIGHT / rect.height)) };
  }
  function select() { if (!selected) dispatch({ type: 'select', id: page.id }); }
  function start(event: React.PointerEvent<HTMLCanvasElement>) {
    if (active.current || (event.pointerType === 'mouse' && event.button !== 0)) return;
    select(); setSelectedObject(null); const p = point(event);
    if (tool === 'select') return;
    if (tool === 'area') { areaStart.current = p; setAreaPreview(null); event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (tool === 'lasso') { lassoPoints.current = [p]; setAreaPreview(null); event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (tool === 'rect' || tool === 'ellipse' || tool === 'line') { shapeStart.current = p; event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (tool === 'text') {
      const block = { id: id(), x: Math.min(p.x, WIDTH - TEXT_WIDTH), y: Math.min(p.y, HEIGHT - TEXT_HEIGHT), text: '', color };
      dispatch({ type: 'change', page: { ...page, texts: [...page.texts, block] } }); return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    active.current = { id: id(), tool, color, width: tool === 'eraser' ? width * 5 : width, points: [p] }; render(page, active.current);
  }
  function move(event: React.PointerEvent<HTMLCanvasElement>) {
    if (lassoPoints.current && event.currentTarget.hasPointerCapture(event.pointerId)) { const next = point(event); const points = lassoPoints.current; const last = points[points.length - 1]; if (Math.hypot(next.x - last.x, next.y - last.y) >= 2 && points.length < 2000) { points.push(next); setAreaPreview(selectionFromPolygon(page.id, points, WIDTH, HEIGHT)); } return; }
    if (areaStart.current && event.currentTarget.hasPointerCapture(event.pointerId)) { setAreaPreview(selectionFromPoints(page.id, areaStart.current, point(event), WIDTH, HEIGHT)); return; }
    if (shapeStart.current && event.currentTarget.hasPointerCapture(event.pointerId) && (tool === 'rect' || tool === 'ellipse' || tool === 'line')) {
      const end = point(event), start = shapeStart.current;
      setPreviewObject({ id: 'preview', kind: tool, x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.max(1, Math.abs(end.x - start.x)), height: Math.max(1, Math.abs(end.y - start.y)), color, strokeWidth: width, rising: (end.x - start.x) * (end.y - start.y) < 0 }); return;
    }
    if (!active.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return; active.current.points.push(point(event)); render(pageRef.current, active.current); }
  function finish(event: React.PointerEvent<HTMLCanvasElement>) {
    if (lassoPoints.current && event.currentTarget.hasPointerCapture(event.pointerId)) { const points = lassoPoints.current; if (points.length < 2000) points.push(point(event)); const area = event.type === 'pointercancel' ? null : selectionFromPolygon(page.id, points, WIDTH, HEIGHT); lassoPoints.current = null; setAreaPreview(null); if (event.type !== 'pointercancel') onSelection(area); event.currentTarget.releasePointerCapture(event.pointerId); return; }
    if (areaStart.current && event.currentTarget.hasPointerCapture(event.pointerId)) { const area = event.type === 'pointercancel' ? null : selectionFromPoints(page.id, areaStart.current, point(event), WIDTH, HEIGHT); areaStart.current = null; setAreaPreview(null); if (event.type !== 'pointercancel') onSelection(area); event.currentTarget.releasePointerCapture(event.pointerId); return; }
    if (shapeStart.current && event.currentTarget.hasPointerCapture(event.pointerId) && (tool === 'rect' || tool === 'ellipse' || tool === 'line')) {
      const end = point(event), start = shapeStart.current; shapeStart.current = null; setPreviewObject(null);
      const x = Math.min(start.x, end.x), y = Math.min(start.y, end.y), w = Math.max(4, Math.abs(end.x - start.x)), h = Math.max(4, Math.abs(end.y - start.y));
      if (Math.abs(end.x - start.x) + Math.abs(end.y - start.y) > 4) dispatch({ type: 'change', page: { ...pageRef.current, objects: [...(pageRef.current.objects ?? []), { id: id(), kind: tool, x: Math.min(x, WIDTH - w), y: Math.min(y, HEIGHT - h), width: w, height: h, color, strokeWidth: width, rising: (end.x - start.x) * (end.y - start.y) < 0 }] } });
      event.currentTarget.releasePointerCapture(event.pointerId); return;
    }
    if (!active.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const completed = active.current; active.current = null;
    dispatch({ type: 'change', page: { ...pageRef.current, strokes: [...pageRef.current.strokes, completed] } }); event.currentTarget.releasePointerCapture(event.pointerId);
  }
  return <section className="page-sheet" aria-label={`Лист ${index + 1}`}>
    <div className="sheet-heading"><span>ЛИСТ {index + 1} <span className="sheet-count">/ {count}</span></span><button disabled={count === 1} onClick={() => { select(); if (window.confirm('Удалить этот лист со всем содержимым?')) dispatch({ type: 'delete' }); }}><Trash2 size={15}/> Удалить лист</button></div>
    <div className={'board ' + (selected ? 'board-selected ' : '') + (tool === 'area' || tool === 'lasso' ? 'selection-mode' : '')}><canvas ref={canvasRef} width={WIDTH} height={HEIGHT} onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} aria-label={`Лист ${index + 1} для рисования`}/>
      {[...(page.objects ?? []), ...(previewObject?.id === 'preview' ? [previewObject] : [])].map(original => {
        const obj = previewObject && previewObject.id === original.id ? previewObject : original;
        const chosen = selectedObject === obj.id && tool === 'select';
        const down = (event: React.PointerEvent<HTMLDivElement>, mode: 'move' | 'resize') => {
          if (tool !== 'select') return; event.stopPropagation(); event.preventDefault(); select(); setSelectedObject(obj.id);
          transform.current = { start: { x: event.clientX, y: event.clientY }, object: obj, mode }; event.currentTarget.setPointerCapture(event.pointerId);
        };
        const drag = (event: React.PointerEvent<HTMLDivElement>) => {
          if (!transform.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return; event.stopPropagation();
          const bounds = canvasRef.current!.getBoundingClientRect(), base = transform.current.object;
          const dx = (event.clientX - transform.current.start.x) * WIDTH / bounds.width, dy = (event.clientY - transform.current.start.y) * HEIGHT / bounds.height;
          const next = transform.current.mode === 'move' ? { ...base, x: Math.max(0, Math.min(WIDTH - base.width, base.x + dx)), y: Math.max(0, Math.min(HEIGHT - base.height, base.y + dy)) } : { ...base, width: Math.max(20, Math.min(WIDTH - base.x, base.width + dx)), height: Math.max(20, Math.min(HEIGHT - base.y, base.height + dy)) };
          setPreviewObject(next);
        };
        const end = (event: React.PointerEvent<HTMLDivElement>) => {
          if (!transform.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return; event.stopPropagation();
          if (previewObject && previewObject.id === obj.id) dispatch({ type: 'change', page: { ...pageRef.current, objects: (pageRef.current.objects ?? []).map(o => o.id === obj.id ? previewObject : o) } });
          transform.current = null; setPreviewObject(null); event.currentTarget.releasePointerCapture(event.pointerId);
        };
        return <div key={obj.id} className={'board-object ' + (chosen ? 'object-selected ' : '') + (tool === 'select' && obj.id !== 'preview' ? 'object-interactive' : '')} style={{ left: `${obj.x / WIDTH * 100}%`, top: `${obj.y / HEIGHT * 100}%`, width: `${obj.width / WIDTH * 100}%`, height: `${obj.height / HEIGHT * 100}%` }} onPointerDown={e => down(e, 'move')} onPointerMove={drag} onPointerUp={end} onPointerCancel={end}>
          {obj.kind === 'image' ? <img src={obj.src} alt="Изображение на листе" draggable={false}/> : <svg viewBox={`0 0 ${obj.width} ${obj.height}`} preserveAspectRatio="none" aria-hidden="true"><g fill="none" stroke={obj.color} strokeWidth={obj.strokeWidth} strokeLinecap="round" strokeLinejoin="round">{obj.kind === 'rect' ? <rect x={obj.strokeWidth / 2} y={obj.strokeWidth / 2} width={Math.max(0, obj.width - obj.strokeWidth)} height={Math.max(0, obj.height - obj.strokeWidth)}/> : obj.kind === 'ellipse' ? <ellipse cx={obj.width / 2} cy={obj.height / 2} rx={Math.max(0, (obj.width - obj.strokeWidth) / 2)} ry={Math.max(0, (obj.height - obj.strokeWidth) / 2)}/> : <line x1={obj.strokeWidth / 2} y1={obj.rising ? obj.height - obj.strokeWidth / 2 : obj.strokeWidth / 2} x2={obj.width - obj.strokeWidth / 2} y2={obj.rising ? obj.strokeWidth / 2 : obj.height - obj.strokeWidth / 2}/>}</g></svg>}
          {chosen && <><button className="object-delete" aria-label="Удалить объект" title="Удалить объект" onPointerDown={e => e.stopPropagation()} onClick={() => { dispatch({ type: 'change', page: { ...pageRef.current, objects: (pageRef.current.objects ?? []).filter(o => o.id !== obj.id) } }); setSelectedObject(null); }}>×</button><div className="resize-handle" title="Изменить размер" onPointerDown={e => down(e, 'resize')} onPointerMove={drag} onPointerUp={end} onPointerCancel={end}/></>}
        </div>;
      })}
      {(areaPreview ?? (selection?.pageId === page.id ? selection : null)) && (() => { const area = areaPreview ?? selection!; return area.polygon ? <svg className="lasso-selection" aria-label="Выделенная область" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none"><polygon points={area.polygon.map(p => `${p.x},${p.y}`).join(" ")} vectorEffect="non-scaling-stroke" fillRule="evenodd"/></svg> : <div className="area-selection" aria-label="Выделенная область" style={{ left: `${area.x / WIDTH * 100}%`, top: `${area.y / HEIGHT * 100}%`, width: `${area.width / WIDTH * 100}%`, height: `${area.height / HEIGHT * 100}%` }}/>; })()}
      {review?.findings.map((finding, i) => <div key={i} className="ai-mark" style={{ left: `${finding.x * 100}%`, top: `${finding.y * 100}%`, width: `${finding.width * 100}%`, height: `${finding.height * 100}%` }} title={finding.message}><span>{i + 1}</span></div>)}
      {page.texts.map(block => <textarea key={`${block.id}-${block.text}`} aria-label="Текстовый блок" defaultValue={block.text} autoFocus={!block.text} placeholder="Введите текст…" style={{ left: `${block.x / WIDTH * 100}%`, top: `${block.y / HEIGHT * 100}%`, height: `${textHeight(block) / HEIGHT * 100}%`, color: block.color }} onInput={event => { const el = event.currentTarget; const boardHeight = el.parentElement?.clientHeight ?? 0; el.style.height = `${Math.min(boardHeight * (HEIGHT - block.y) / HEIGHT, Math.max(boardHeight * TEXT_HEIGHT / HEIGHT, el.scrollHeight))}px`; }} onFocus={select} onBlur={event => { const text = event.currentTarget.value; if (text !== block.text || !text.trim()) dispatch({ type: 'change', page: { ...pageRef.current, texts: pageRef.current.texts.map(t => t.id === block.id ? { ...t, text } : t).filter(t => t.text.trim()) } }); }}/>)}</div>
    <div className="board-footer"><span><span className="green-dot"/> {selected ? 'Активный лист' : `Лист ${index + 1}`}</span><span>A4 · 210 × 297 мм</span></div>
  </section>;
}

type EditorProps = { board: Board; onPagesChange: (boardId: string, pages: Page[]) => void; shared?: Collaboration; shareLink?: string };
function Editor({ board, onPagesChange, shared, shareLink }: EditorProps) {
  const [state, dispatchRaw] = useReducer(reducer, board.pages, pages => ({ pages, current: pages[0].id, past: [], future: [] }));
  const stateRef = useRef(state); stateRef.current = state;
  const [, refreshHistory] = useState(0);
  const dispatch = (action: Action) => {
    if (!shared) { dispatchRaw(action); return; }
    if (action.type === 'undo') { shared.undo.undo(); return; }
    if (action.type === 'redo') { shared.undo.redo(); return; }
    if (action.type === 'import') action = { ...action, pages: action.pages.map(p => ({ ...p, strokes: p.strokes.map(s => ({ ...s, id: s.id || id() })) })) };
    const before = stateRef.current; const after = reducer(before, action); stateRef.current = after;
    dispatchRaw(action);
    if (before.pages !== after.pages) shared.apply(before.pages, after.pages);
  };
  useEffect(() => {
    if (!shared) return;
    const update = () => { const board = shared.snapshot(); if (!board) return; const action: Action = { type: 'sync', pages: board.pages }; stateRef.current = reducer(stateRef.current, action); dispatchRaw(action); };
    const historyChanged = () => refreshHistory(n => n + 1);
    shared.doc.on('update', update);
    shared.undo.on('stack-item-added', historyChanged); shared.undo.on('stack-item-popped', historyChanged); shared.undo.on('stack-cleared', historyChanged);
    update();
    return () => { shared.doc.off('update', update); shared.undo.off('stack-item-added', historyChanged); shared.undo.off('stack-item-popped', historyChanged); shared.undo.off('stack-cleared', historyChanged); };
  }, [shared]);
  const page = state.pages.find(p => p.id === state.current)!;
  const [tool, setTool] = useState<Tool>('pen');
  const [graphOpen, setGraphOpen] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null); const selectionRef = useRef(selection); selectionRef.current = selection;
  const [aiUseSelection, setAiUseSelection] = useState(true);
  useEffect(() => { if (selection && !state.pages.some(p => p.id === selection.pageId)) setSelection(null); }, [selection, state.pages]);
  const [zoom, setZoom] = useState(100); const [zoomLocked, setZoomLocked] = useState(false);
  const changeZoom = (next: number) => { if (!zoomLocked) setZoom(Math.min(250, Math.max(50, next))); };
  const [aiEnabled, setAiEnabled] = useState(false); const [aiModes, setAiModes] = useState<AiMode[]>([]); const [aiMode, setAiMode] = useState('review'); const [aiQuestion, setAiQuestion] = useState(''); const [aiAvailable, setAiAvailable] = useState(false); const [aiStatus, setAiStatus] = useState(''); const [aiToken, setAiToken] = useState(''); const [aiBusy, setAiBusy] = useState(false); const [aiError, setAiError] = useState(''); const [reviews, setReviews] = useState<PageReview[]>([]); const aiAbort = useRef<AbortController | null>(null);
  useEffect(() => () => aiAbort.current?.abort(), []);
  useEffect(() => {
    if (!aiEnabled) return;
    const controller = new AbortController(); setAiStatus('Проверка доступности Codex…'); setAiAvailable(false);
    fetch('/api/ai/status', { signal: controller.signal, cache: 'no-store' }).then(response => { if (!response.ok) throw new Error(); return response.json(); }).then(data => {
      if (!Array.isArray(data.modes) || !data.modes.length) throw new Error();
      setAiModes(data.modes); setAiMode(current => data.modes.some((mode: AiMode) => mode.id === current) ? current : data.modes[0].id);
      setAiAvailable(data.enabled === true); setAiStatus(data.enabled ? '' : 'Codex отключён на сервере. Инструкция по включению — в README.');
    }).catch(() => { if (!controller.signal.aborted) setAiStatus('Сервер ИИ недоступен. Запустите Node.js-сервер доски.'); });
    return () => controller.abort();
  }, [aiEnabled]);
  const [color, setColor] = useState(colors[0]); const [width, setWidth] = useState(5); const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement>(null); const imageRef = useRef<HTMLInputElement>(null); const bottomRef = useRef<HTMLDivElement>(null);
  const notify = (message: string) => { setNotice(message); window.setTimeout(() => setNotice(''), 3500); };
  useEffect(() => { if (!shared) onPagesChange(board.id, state.pages); }, [board.id, state.pages, onPagesChange, shared]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.code === 'KeyZ' || event.key.toLowerCase() === 'z')) { event.preventDefault(); dispatch({ type: event.shiftKey ? 'redo' : 'undo' }); }
      else if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.code === 'KeyY' || event.key.toLowerCase() === 'y')) { event.preventDefault(); dispatch({ type: 'redo' }); }
      else if (!event.ctrlKey && !event.metaKey && !event.altKey) { if (event.key.toLowerCase() === 'p') setTool('pen'); if (event.key.toLowerCase() === 'e') setTool('eraser'); if (event.key.toLowerCase() === 't') setTool('text'); }
    };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  });
  async function reviewPage() {
    if (!aiToken.trim() || aiBusy) { if (!aiToken.trim()) setAiError('Введите токен проверки, заданный на сервере.'); return; }
    const mode = aiModes.find(item => item.id === aiMode); if (!mode || !aiAvailable) return;
    if (mode.question && !aiQuestion.trim()) { setAiError('Введите вопрос по листу.'); return; }
    const current = stateRef.current.pages.find(p => p.id === stateRef.current.current); if (!current) return;
    const area = aiUseSelection && selection?.pageId === current.id ? selection : null;
    const fingerprint = JSON.stringify(current); const controller = new AbortController(); aiAbort.current = controller; setAiBusy(true); setAiError('');
    try {
      const fullCanvas = await paintPage(current); const canvas = area ? cropSelection(fullCanvas, area) : fullCanvas;
      const response = await fetch('/api/ai/review', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${aiToken.trim()}` }, body: JSON.stringify({ image: canvas.toDataURL('image/png'), mode: mode.id, question: mode.question ? aiQuestion.trim() : undefined }), signal: controller.signal });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Не удалось выполнить проверку.');
      const latest = stateRef.current.pages.find(p => p.id === current.id);
      if (!latest || JSON.stringify(latest) !== fingerprint) { setAiError('Лист изменился во время проверки. Запустите её ещё раз.'); return; }
      if (area && JSON.stringify(selectionRef.current) !== JSON.stringify(area)) { setAiError('Выделение изменилось во время проверки. Запустите её ещё раз.'); return; }
      if (typeof result.summary !== 'string' || !Array.isArray(result.findings)) throw new Error('Получен некорректный ответ сервера.');
      setReviews(previous => [...previous.filter(r => r.pageId !== current.id), { pageId: current.id, fingerprint, scope: area, modeLabel: `${mode.label} · ${area ? 'выделенная область' : 'весь лист'}`, summary: result.summary, findings: area ? result.findings.map((finding: ReviewFinding) => mapSelectionFinding(finding, area, WIDTH, HEIGHT)) : result.findings }]);
    } catch (error) { if (!controller.signal.aborted) setAiError(error instanceof Error ? error.message : 'Не удалось выполнить проверку.'); }
    finally { if (aiAbort.current === controller) { aiAbort.current = null; setAiBusy(false); } }
  }
  async function selectionImage(): Promise<Blob> {
    const area = selectionRef.current; const selectedPage = area && stateRef.current.pages.find(p => p.id === area.pageId);
    if (!area || !selectedPage) throw new Error('Выделенный лист недоступен');
    const canvas = cropSelection(await paintPage(selectedPage), area);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Не удалось создать изображение')), 'image/png')); 
  }
  async function copySelection() {
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('Копирование изображений требует поддержки браузера и HTTPS или localhost.');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': selectionImage() })]); notify('Выделенная область скопирована');
    } catch (error) { notify(error instanceof Error ? error.message : 'Не удалось скопировать область'); }
  }
  async function downloadSelection() {
    try { const blob = await selectionImage(); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = 'выделение.png'; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
    catch { notify('Не удалось сохранить область'); }
  }
  function reviewMatches(r: PageReview, p: Page) { return r.pageId === p.id && r.fingerprint === JSON.stringify(p) && (!r.scope || JSON.stringify(r.scope) === JSON.stringify(selection)); }
  function toggleAi() { if (aiEnabled) { aiAbort.current?.abort(); aiAbort.current = null; setAiBusy(false); setAiError(''); } setAiEnabled(!aiEnabled); }
  async function exportPdf() {
    try {
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      for (const [index, p] of state.pages.entries()) { if (index) pdf.addPage('a4', 'portrait'); const image = await paintPage(p); pdf.addImage(image.toDataURL('image/png'), 'PNG', 0, 0, 210, 297); }
      pdf.save(`${board.name.replace(/[\\/:*?"<>|]/g, '_')}.pdf`); notify('PDF скачан');
    } catch { notify('Не удалось создать PDF'); }
  }
  function exportJson() {
    const blob = new Blob([JSON.stringify(documentData(state.pages), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = 'доска.json'; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function importJson(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
    try { const pages = parseDocument(JSON.parse(await file.text())); if (!pages) throw new Error('Invalid format'); if (window.confirm('Заменить текущую доску содержимым файла?')) { dispatch({ type: 'import', pages }); notify('Доска загружена'); } }
    catch { notify('Не удалось загрузить: неверный формат файла'); }
  }
  async function addImage(file: File, pageId: string) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) { notify('Выберите PNG, JPEG или WebP размером до 5 МБ'); return; }
    try {
      const src = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); });
      const image = new Image(); image.src = src; await image.decode();
      const scale = Math.min(500 / image.naturalWidth, 500 / image.naturalHeight, 1), w = Math.max(20, image.naturalWidth * scale), h = Math.max(20, image.naturalHeight * scale);
      dispatch({ type: 'insert-object', pageId, object: { id: id(), kind: 'image', x: (WIDTH - w) / 2, y: (HEIGHT - h) / 2, width: w, height: h, color: '#000000', strokeWidth: 1, src } }); setTool('select');
    } catch { notify('Не удалось открыть изображение'); }
  }
  function insertImage(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = ''; if (file) void addImage(file, page.id);
  }
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const target = event.target;
      const editing = target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement);
      const clipboard = event.clipboardData; if (!clipboard) return;
      const imageItem = Array.from(clipboard.items).find(item => item.kind === 'file' && item.type.startsWith('image/'));
      if (imageItem && !(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) {
        const file = imageItem.getAsFile(); if (file) { event.preventDefault(); void addImage(file, page.id); }
        return;
      }
      if (editing) return;
      const text = clipboard.getData('text/plain');
      if (text) {
        event.preventDefault();
        const block: TextBlock = { id: id(), x: 40, y: 40, text: text.replace(/\r\n?/g, '\n'), color };
        dispatch({ type: 'change', page: { ...page, texts: [...page.texts, block] } });
      }
    };
    window.addEventListener('paste', paste); return () => window.removeEventListener('paste', paste);
  }, [page, color]);
  function clear() { if ((page.strokes.length || page.texts.length || page.objects?.length) && window.confirm('Очистить активный лист?')) dispatch({ type: 'change', page: { ...page, strokes: [], texts: [], objects: [] } }); }
  return <>
    <div className="editor-heading"><div><div className="eyebrow">ВАШЕ ПРОСТРАНСТВО</div><h1>{board.name} <span>✳</span></h1><p>Листы расположены друг за другом — прокрутите вниз.</p>{shareLink && <p>Общая доска · <button className="copy-link" onClick={() => { navigator.clipboard?.writeText(shareLink).then(() => notify('Ссылка скопирована')).catch(() => window.prompt('Ссылка для совместной работы:', shareLink)); if (!navigator.clipboard) window.prompt('Ссылка для совместной работы:', shareLink); }}>Скопировать ссылку</button></p>}</div><button className="export" onClick={exportPdf}><Download size={17}/> Экспорт в PDF</button></div>
    <div className="editor" style={{ '--zoom-factor': zoom / 100 } as React.CSSProperties}><aside className="toolbar" aria-label="Инструменты рисования">
      <button className={'tool ' + (tool === 'select' ? 'active' : '')} onClick={() => setTool('select')} title="Выбрать и переместить объект" aria-label="Выбрать объект" aria-pressed={tool === 'select'}><SelectIcon size={21}/></button>
      <button className={'tool ' + (tool === 'area' ? 'active' : '')} onClick={() => setTool('area')} title="Выделить область" aria-label="Выделить область" aria-pressed={tool === 'area'}><Scan size={21}/></button>
      <button className={'tool ' + (tool === 'lasso' ? 'active' : '')} onClick={() => setTool('lasso')} title="Выделить произвольную область" aria-label="Выделить произвольную область" aria-pressed={tool === 'lasso'}><LassoSelect size={21}/></button>
      <button className={'tool ' + (tool === 'pen' ? 'active' : '')} onClick={() => setTool('pen')} title="Ручка (P)" aria-label="Ручка" aria-pressed={tool === 'pen'}><PenLine size={21}/></button>
      <button className={'tool ' + (tool === 'eraser' ? 'active' : '')} onClick={() => setTool('eraser')} title="Ластик (E)" aria-label="Ластик" aria-pressed={tool === 'eraser'}><Eraser size={21}/></button>
      <button className={'tool ' + (tool === 'line' ? 'active' : '')} onClick={() => setTool('line')} title="Линия" aria-label="Линия" aria-pressed={tool === 'line'}><Minus size={21}/></button>
      <button className={'tool ' + (tool === 'rect' ? 'active' : '')} onClick={() => setTool('rect')} title="Прямоугольник" aria-label="Прямоугольник" aria-pressed={tool === 'rect'}><Square size={21}/></button>
      <button className={'tool ' + (tool === 'ellipse' ? 'active' : '')} onClick={() => setTool('ellipse')} title="Эллипс" aria-label="Эллипс" aria-pressed={tool === 'ellipse'}><Circle size={21}/></button>
      <button className="tool" onClick={() => setGraphOpen(true)} title="Построить график" aria-label="Построить график"><ChartNoAxesCombined size={21}/></button>
      <button className="tool" onClick={() => imageRef.current?.click()} title="Вставить изображение" aria-label="Вставить изображение"><ImagePlus size={21}/></button><input ref={imageRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={insertImage}/>
      <button className={'tool ' + (tool === 'text' ? 'active' : '')} onClick={() => setTool('text')} title="Текст (T)" aria-label="Текст" aria-pressed={tool === 'text'}><Type size={21}/></button><div className="tool-divider"/>
      <button className="tool" onClick={() => dispatch({ type: 'undo' })} disabled={shared ? !shared.undo.canUndo() : !state.past.length} title="Отменить (Ctrl+Z)" aria-label="Отменить"><Undo2 size={20}/></button><button className="tool" onClick={() => dispatch({ type: 'redo' })} disabled={shared ? !shared.undo.canRedo() : !state.future.length} title="Повторить (Ctrl+Shift+Z)" aria-label="Повторить"><Redo2 size={20}/></button><div className="tool-divider"/>
      <button className={"tool " + (aiEnabled ? "active" : "")} onClick={toggleAi} aria-label={aiEnabled ? "Выключить режим ИИ" : "Включить режим ИИ"} title={aiEnabled ? "Выключить режим ИИ" : "Включить режим ИИ"} aria-pressed={aiEnabled}><Sparkles size={20}/></button>
      <button className="tool fullscreen-pdf" onClick={exportPdf} title="Экспорт в PDF" aria-label="Экспорт в PDF"><Download size={20}/></button>
      <button className="tool delete" onClick={clear} disabled={!page.strokes.length && !page.texts.length && !page.objects?.length} title="Очистить активный лист" aria-label="Очистить активный лист"><Trash2 size={20}/></button></aside>
      <div className="board-wrap">{aiEnabled && <section className="ai-panel" aria-label="Работа с Codex"><div className="ai-panel-header"><strong>Работа с Codex</strong><button onClick={toggleAi}>Выключить</button></div><p>Codex получит изображение активного листа или выбранной области. Ответы и замечания могут содержать ошибки.</p>{selection?.pageId === page.id ? <label className="ai-scope"><input type="checkbox" checked={aiUseSelection} onChange={event => setAiUseSelection(event.target.checked)} disabled={aiBusy}/> Анализировать только выделенную область</label> : <p>Будет проанализирован весь активный лист. Чтобы выбрать часть, используйте прямоугольное или свободное выделение.</p>}{aiStatus && <p role="status">{aiStatus}</p>}<label>Действие <select value={aiMode} onChange={e => setAiMode(e.target.value)} disabled={!aiModes.length || aiBusy}>{aiModes.map(mode => <option key={mode.id} value={mode.id}>{mode.label}</option>)}</select></label>{aiModes.find(mode => mode.id === aiMode)?.description && <p>{aiModes.find(mode => mode.id === aiMode)?.description}</p>}{aiModes.find(mode => mode.id === aiMode)?.question && <label>Вопрос по листу <textarea value={aiQuestion} onChange={e => setAiQuestion(e.target.value)} maxLength={1000} rows={3} placeholder="Например: объясни второй шаг решения" disabled={aiBusy}/></label>}<label>Токен проверки <input type="password" value={aiToken} onChange={e => setAiToken(e.target.value)} autoComplete="off" placeholder="Токен сервера"/></label><button className="ai-review-button" disabled={aiBusy || !aiAvailable} onClick={reviewPage}>{aiBusy ? 'Codex работает…' : selection?.pageId === page.id && aiUseSelection ? 'Выполнить для выделенной области' : 'Выполнить для активного листа'}</button>{aiError && <p role="alert" className="ai-error">{aiError}</p>}{reviews.filter(r => reviewMatches(r, page)).map(r => <div key={r.pageId} className="ai-results"><strong>{r.modeLabel}</strong><p>{r.summary}</p>{r.findings.length > 0 && <ol>{r.findings.map((f, i) => <li key={i}>{f.message}</li>)}</ol>}</div>)}{reviews.some(r => r.pageId === page.id && !reviewMatches(r, page)) && <p>Лист или выделение изменились после работы Codex. Запустите действие снова.</p>}</section>}<div className="settings"><div className="setting"><span className="setting-label">ЦВЕТ</span><div className="swatches">{colors.map(c => <button key={c} aria-label={`Цвет ${c}`} aria-pressed={color === c} onClick={() => setColor(c)} className={'swatch ' + (color === c ? 'selected' : '')} style={{ '--swatch': c } as React.CSSProperties}><span/></button>)}</div></div><div className="settings-divider"/><div className="setting size-setting"><label className="setting-label" htmlFor="size">ТОЛЩИНА</label><div className="size-control"><span className="size-dot small"/><input id="size" type="range" min="2" max="20" value={width} onChange={e => setWidth(Number(e.target.value))}/><span className="size-dot large"/><span className="size-value">{width} px</span></div></div></div>
        {state.pages.map((p, index) => <PageView key={p.id} page={p} index={index} count={state.pages.length} selected={p.id === page.id} selection={selection} onSelection={setSelection} review={aiEnabled ? reviews.find(r => reviewMatches(r, p)) : undefined} tool={tool} color={color} width={width} dispatch={dispatch}/>)}
        <div ref={bottomRef}><button className="add-sheet" onClick={() => { dispatch({ type: 'add' }); window.setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 50); }}><Plus size={18}/> Добавить лист A4</button></div>
        <div className="data-actions"><button onClick={exportJson}><FileJson size={16}/> Скачать JSON</button><button onClick={() => fileRef.current?.click()}><Upload size={16}/> Загрузить JSON</button><input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={importJson}/><span>Для сохранения и обработки данных доски</span></div>
      </div></div>{selection && <div className="selection-actions" role="group" aria-label="Выделенная область"><span>{selection.pageId === page.id ? "Область выделена" : "Область на другом листе"}</span><button onClick={copySelection} title="Скопировать как PNG"><Copy size={16}/> Скопировать</button><button onClick={downloadSelection} title="Скачать как PNG"><Download size={16}/> Скачать</button><button onClick={() => setSelection(null)}>Снять</button></div>}{graphOpen && <GraphEditor onClose={() => setGraphOpen(false)} onInsert={(src, w, h) => { const target = stateRef.current.current; dispatch({ type: 'insert-object', pageId: target, object: { id: id(), kind: 'image', x: (WIDTH - w) / 2, y: (HEIGHT - h) / 2, width: w, height: h, color: '#000000', strokeWidth: 1, src } }); setTool('select'); setGraphOpen(false); }}/>} {!aiEnabled && <button className="ai-launch" onClick={toggleAi} aria-label="Открыть Codex"><Sparkles size={17}/> Codex</button>}<div className="zoom-controls" role="group" aria-label="Масштаб доски"><button onClick={() => changeZoom(zoom - 25)} disabled={zoomLocked || zoom <= 50} title="Уменьшить" aria-label="Уменьшить"><Minus size={17}/></button><button className="zoom-value" onClick={() => changeZoom(100)} disabled={zoomLocked} title="Вернуть масштаб 100%" aria-label={`Масштаб ${zoom} процентов, вернуть 100 процентов`}>{zoom}%</button><button onClick={() => changeZoom(zoom + 25)} disabled={zoomLocked || zoom >= 250} title="Увеличить" aria-label="Увеличить"><Plus size={17}/></button><span className="zoom-separator"/><button className={zoomLocked ? 'zoom-lock active' : 'zoom-lock'} onClick={() => setZoomLocked(!zoomLocked)} aria-pressed={zoomLocked} aria-label={zoomLocked ? 'Разблокировать масштаб' : 'Зафиксировать масштаб'} title={zoomLocked ? 'Разблокировать масштаб' : 'Зафиксировать масштаб'}>{zoomLocked ? <Lock size={16}/> : <Unlock size={16}/>}</button></div><footer>Создавайте свободно. Всё сохраняется в этом браузере.</footer>{notice && <div className="toast" role="status">{notice}</div>}</>;
}
function SharedBoard({ room, seed, onRemember }: { room: string; seed?: Board; onRemember: (room: string, name: string) => void }) {
  const [collaboration] = useState(() => new Collaboration(room, seed));
  const [ready, setReady] = useState(false); const [connected, setConnected] = useState(false); const [board, setBoard] = useState<Board | null>(null);
  useEffect(() => { if (ready && board) onRemember(room, board.name); }, [ready, board?.name, room, onRemember]);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [addressFailed, setAddressFailed] = useState(false);
  useEffect(() => {
    const url = new URL(location.href); url.search = ''; url.hash = ''; url.searchParams.set('room', room);
    const isLoopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\./.test(url.hostname) || url.hostname === '0.0.0.0';
    if (!isLoopback) { setShareLink(url.href); return; }
    const controller = new AbortController();
    fetch('/api/network', { signal: controller.signal, cache: 'no-store' }).then(response => { if (!response.ok) throw new Error('Network address unavailable'); return response.json(); }).then((data: { address?: unknown }) => {
      if (typeof data.address !== 'string' || !data.address || /[\/:?#@\s]/.test(data.address)) throw new Error('Network address unavailable');
      url.hostname = data.address; setShareLink(url.href);
    }).catch(() => { if (!controller.signal.aborted) setAddressFailed(true); });
    return () => controller.abort();
  }, [room]);
  useEffect(() => {
    const sync = (synced: boolean) => { if (synced) { setBoard(collaboration.snapshot()); setReady(true); } };
    const status = ({ status }: { status: string }) => setConnected(status === 'connected');
    const update = () => { const current = collaboration.snapshot(); if (current) setBoard(current); };
    collaboration.provider.on('sync', sync); collaboration.provider.on('status', status); collaboration.doc.on('update', update);
    if (collaboration.provider.synced) sync(true); if (collaboration.provider.wsconnected) setConnected(true);
    return () => { collaboration.provider.off('sync', sync); collaboration.provider.off('status', status); collaboration.doc.off('update', update); collaboration.destroy(); };
  }, [collaboration]);
  return <>{addressFailed && <div className="collab-status" role="alert">Не удалось определить сетевой адрес. Откройте доску по сетевому адресу компьютера или задайте SHARE_HOST при запуске сервера.</div>}<div className="collab-status" role="status">{connected ? 'Подключено к общей доске' : 'Нет соединения с сервером: изменения синхронизируются после переподключения, пока вкладка открыта'} <a href={location.pathname}>Локальные доски</a></div>
    {!ready ? <p className="collab-loading">Подключение к общей доске… Проверьте, что сервер совместной работы запущен.</p> : board ? <Editor board={board} onPagesChange={() => {}} shared={collaboration} shareLink={shareLink ?? undefined}/> : <p className="collab-loading">Доска не найдена или пока не создана. Проверьте ссылку.</p>}</>;
}
type SharedEntry = { room: string; name: string };
const SHARED_KEY = 'onlineboard-shared-list-v1';
function readShared(): SharedEntry[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(SHARED_KEY) || '[]'); return Array.isArray(value) ? value.filter(v => v && typeof v.name === 'string' && typeof v.room === 'string' && /^[a-f0-9-]{36}$/.test(v.room)) : []; } catch { return []; }
}
function App() {
  const [boards, setBoards] = useState<Board[]>(readBoards); const [selected, setSelected] = useState(() => boards[0].id); const [saved, setSaved] = useState(true);
  const [sharedBoards, setSharedBoards] = useState<SharedEntry[]>(readShared);
  const rememberShared = useCallback((room: string, name: string) => setSharedBoards(items => items.some(item => item.room === room) ? items : [...items, { room, name }]), []);
  useEffect(() => { try { localStorage.setItem(SHARED_KEY, JSON.stringify(sharedBoards)); } catch { /* Local board list may be unavailable. */ } }, [sharedBoards]);
  const [fullscreen, setFullscreen] = useState(false);
  const [sharedSession, setSharedSession] = useState<{ room: string; seed?: Board } | null>(() => { const room = new URLSearchParams(location.search).get('room'); return room && /^[a-f0-9-]{36}$/.test(room) ? { room } : null; });
  useEffect(() => {
    const changed = () => { if (!document.fullscreenElement) setFullscreen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.fullscreenElement) setFullscreen(false); };
    document.addEventListener('fullscreenchange', changed); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('fullscreenchange', changed); document.removeEventListener('keydown', escape); };
  }, []);
  async function toggleFullscreen() {
    if (fullscreen) {
      setFullscreen(false);
      if (document.fullscreenElement === document.documentElement) await document.exitFullscreen().catch(() => {});
      return;
    }
    try { if (document.documentElement.requestFullscreen && !document.fullscreenElement) await document.documentElement.requestFullscreen(); } catch { /* Use the distraction-free layout if fullscreen is unavailable. */ }
    setFullscreen(true);
  }
  useEffect(() => {
    const onPop = () => { const room = new URLSearchParams(location.search).get('room'); setSharedSession(room && /^[a-f0-9-]{36}$/.test(room) ? { room } : null); };
    window.addEventListener('popstate', onPop); return () => window.removeEventListener('popstate', onPop);
  }, []);
  const board = boards.find(b => b.id === selected) ?? boards[0];
  useEffect(() => { try { localStorage.setItem(BOARDS_KEY, JSON.stringify(boards)); setSaved(true); } catch { setSaved(false); } }, [boards]);
  const onPagesChange = useCallback((boardId: string, pages: Page[]) => { setBoards(items => items.map(b => b.id === boardId && b.pages !== pages ? { ...b, pages } : b)); }, []);
  function addBoard() { const name = window.prompt('Название новой доски:', `Доска ${boards.length + 1}`)?.trim(); if (!name) return; const next = { id: id(), name, pages: [newPage()] }; setBoards(b => [...b, next]); setSelected(next.id); window.scrollTo({ top: 0 }); }
  function shareBoard() { const room = roomId(); rememberShared(room, board.name); const url = new URL(location.href); url.search = ''; url.hash = ''; url.searchParams.set('room', room); history.pushState(null, '', url); setSharedSession({ room, seed: board }); }
  function openShared(room: string) { const url = new URL(location.href); url.search = ''; url.hash = ''; url.searchParams.set('room', room); history.pushState(null, '', url); setSharedSession({ room }); }
  function renameShared(entry: SharedEntry) { const name = window.prompt('Название общей доски в вашем списке:', entry.name)?.trim(); if (name) setSharedBoards(items => items.map(item => item.room === entry.room ? { ...item, name } : item)); }
  function forgetShared(entry: SharedEntry) { if (window.confirm(`Убрать «${entry.name}» из списка? Сама доска на сервере сохранится.`)) setSharedBoards(items => items.filter(item => item.room !== entry.room)); }
  function renameBoard() { const name = window.prompt('Новое название доски:', board.name)?.trim(); if (name) setBoards(items => items.map(b => b.id === board.id ? { ...b, name } : b)); }
  function deleteBoard() { if (boards.length <= 1 || !window.confirm(`Удалить доску «${board.name}» со всеми листами?`)) return; const remaining = boards.filter(b => b.id !== board.id); setBoards(remaining); setSelected(remaining[0].id); window.scrollTo({ top: 0 }); }
  return <div className={"app " + (fullscreen ? "focus-mode" : "")}><button className="fullscreen-toggle" onClick={toggleFullscreen} title={fullscreen ? "Выйти из полноэкранного режима (Esc)" : "Полноэкранный режим"} aria-label={fullscreen ? "Выйти из полноэкранного режима" : "Полноэкранный режим"}>{fullscreen ? <Minimize2 size={20}/> : <Maximize2 size={20}/>}<span>{fullscreen ? "Выйти" : "На весь экран"}</span></button><header className="topbar"><div className="brand"><div className="brand-icon"><span></span><span></span><span></span><span></span></div><strong>доска<span>.</span></strong><div className="divider"/><div className="board-title"><b>Мои доски</b><small>Личное пространство</small></div></div><span className={'save-status ' + (saved ? '' : 'error')}><Check size={14}/>{saved ? 'Сохранено локально' : 'Не удалось сохранить'}</span></header>
    <main className="workspace">{sharedSession ? <SharedBoard key={sharedSession.room} room={sharedSession.room} seed={sharedSession.seed} onRemember={rememberShared}/> : <><div className="boards-panel"><label htmlFor="board-select">ДОСКА</label><select id="board-select" value={board.id} onChange={event => { setSelected(event.target.value); window.scrollTo({ top: 0 }); }}>{boards.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select><button onClick={addBoard}><Plus size={16}/> Новая доска</button><button onClick={shareBoard}>Открыть совместный доступ</button><button onClick={renameBoard}>Переименовать</button><button onClick={deleteBoard} disabled={boards.length === 1}>Удалить</button></div>{sharedBoards.length > 0 && <section className="shared-list" aria-label="Совместные доски"><h2>Совместные доски</h2>{sharedBoards.map(entry => <div className="shared-item" key={entry.room}><button className="shared-open" onClick={() => openShared(entry.room)}>{entry.name}</button><button onClick={() => renameShared(entry)} aria-label={`Переименовать ${entry.name} в списке`}>Переименовать</button><button onClick={() => forgetShared(entry)} aria-label={`Убрать ${entry.name} из списка`}>Убрать</button></div>)}</section>}<Editor key={board.id} board={board} onPagesChange={onPagesChange}/></>}</main></div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
