import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Browser } from '@capacitor/browser';
import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { jsPDF } from 'jspdf';
import { PenLine, Highlighter, Eraser, Undo2, Redo2, Trash2, Download, MousePointer2, Check, CircleHelp, Type, Plus, FileJson, Upload, ImagePlus, Square, Circle, Minus, MousePointer2 as SelectIcon, Maximize2, Minimize2, Lock, Unlock, Sparkles, ChartNoAxesCombined, Scan, Copy, LassoSelect, Sigma, Move, Code2 } from 'lucide-react';
import './style.css';
import { Collaboration, encodeBoard } from './collab';
import { formulaImage, isLatex } from './formula';
import GraphEditor from './GraphEditor';
import PythonCell from './PythonCell';
import { PythonRuntime } from './pythonRuntime';
import { containsPoint, cropSelection, mapSelectionFinding, selectionFromPoints, selectionFromPolygon, type Selection } from './selection';

type Point = { x: number; y: number };
export type Stroke = { id?: string; tool: 'pen' | 'eraser' | 'highlighter'; color: string; width: number; points: Point[] };
export type TextBlock = { id: string; x: number; y: number; text: string; color: string; scale?: number; kind?: 'latex' };
export type BoardObject = { id: string; kind: 'rect' | 'ellipse' | 'line' | 'image' | 'python'; x: number; y: number; width: number; height: number; color: string; strokeWidth: number; rising?: boolean; src?: string; code?: string; output?: string; outputError?: boolean };
export type Ruling = 'blank' | 'grid' | 'dots' | 'lines';
export type Page = { id: string; strokes: Stroke[]; texts: TextBlock[]; objects?: BoardObject[]; ruling?: Ruling };
type DocumentData = { version: 2; format: 'A4'; width: number; height: number; pages: Page[] };
type Snapshot = { pages: Page[]; current: string };
type State = Snapshot & { past: Snapshot[]; future: Snapshot[] };
type Action = { type: 'update-object'; pageId: string; id: string; patch: Partial<BoardObject>; expectedCode?: string } | { type: 'insert-text'; pageId: string; block: TextBlock } | { type: 'finish-text'; pageId: string; blockId: string; text: string; kind?: 'latex' } | { type: 'ruling'; ruling: Ruling } | { type: 'sync'; pages: Page[] } | { type: 'insert-object'; pageId: string; object: BoardObject } | { type: 'change'; page: Page } | { type: 'select'; id: string } | { type: 'add' } | { type: 'delete' } | { type: 'undo' } | { type: 'redo' } | { type: 'import'; pages: Page[] };
const isAndroid = Capacitor.getPlatform() === 'android';
async function shareFile(name: string, blob: Blob) {
  const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(blob); });
  const file = await Filesystem.writeFile({ path: name, data, directory: Directory.Cache, recursive: true });
  await Share.share({ title: name, url: file.uri, dialogTitle: 'Сохранить или отправить файл' });
}
const WIDTH = 1240, HEIGHT = 1754, TEXT_WIDTH = 360, TEXT_HEIGHT = 140, FONT_SIZE = 28;
const STORAGE_KEY = 'onlineboard-demo-v2', OLD_KEY = 'onlineboard-demo-v1';
const colors = ['#252936', '#ec5c57', '#f0ae3d', '#45a985', '#5678e9', '#9b6cdb'];
const highlighterColors = ['#ffe34d', '#ff9ec2', '#ffa457', '#8ee48b', '#8ecbff', '#c1a0ff'];
const id = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const roomId = () => { const bytes = crypto.getRandomValues(new Uint8Array(16)); bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128; const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`; };
const rulings: Ruling[] = ['blank', 'grid', 'dots', 'lines'];
const newPage = (ruling?: Ruling): Page => ({ id: id(), strokes: [], texts: [], ...(ruling ? { ruling } : {}) });
const validStroke = (s: any): s is Stroke => s && (s.tool === 'pen' || s.tool === 'eraser' || s.tool === 'highlighter') && typeof s.color === 'string' && Number.isFinite(s.width) && s.width > 0 && Array.isArray(s.points) && s.points.length > 0 && s.points.every((p: any) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
function parseDocument(value: unknown): Page[] | null {
  const doc = value as DocumentData;
  if (!doc || doc.version !== 2 || doc.format !== 'A4' || doc.width !== WIDTH || doc.height !== HEIGHT || !Array.isArray(doc.pages) || !doc.pages.length) return null;
  const ids = new Set<string>();
  for (const page of doc.pages) {
    if (!page || typeof page.id !== 'string' || !page.id || ids.has(page.id) || !Array.isArray(page.strokes) || !page.strokes.every(validStroke) || !Array.isArray(page.texts) || (page.ruling !== undefined && !rulings.includes(page.ruling)) || ((page as Page & { layout?: unknown }).layout !== undefined && (page as Page & { layout?: unknown }).layout !== 'continuous')) return null;
    if (page.objects !== undefined && (!Array.isArray(page.objects) || !page.objects.every(o => o && typeof o.id === 'string' && !!o.id && ['rect', 'ellipse', 'line', 'image', 'python'].includes(o.kind) && [o.x, o.y, o.width, o.height, o.strokeWidth].every(Number.isFinite) && o.x >= 0 && o.y >= 0 && o.width > 0 && o.height > 0 && o.x + o.width <= WIDTH && o.y + o.height <= HEIGHT && typeof o.color === 'string' && (o.kind !== 'python' || ((o.code === undefined || (typeof o.code === 'string' && o.code.length <= 20000)) && (o.output === undefined || (typeof o.output === 'string' && o.output.length <= 30000)) && (o.outputError === undefined || typeof o.outputError === 'boolean'))) && (o.kind !== 'image' || (typeof o.src === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(o.src)))))) return null;
    if (page.objects && new Set(page.objects.map(o => o.id)).size !== page.objects.length) return null;
    ids.add(page.id); const textIds = new Set<string>();
    for (const t of page.texts) {
      if (!t || typeof t.id !== 'string' || !t.id || textIds.has(t.id) || !Number.isFinite(t.x) || !Number.isFinite(t.y) || t.x < 0 || t.x > WIDTH - TEXT_WIDTH * (t.scale ?? 1) || t.y < 0 || t.y > HEIGHT - TEXT_HEIGHT * (t.scale ?? 1) || (t.scale !== undefined && (!Number.isFinite(t.scale) || t.scale < 0.1 || t.scale > 3)) || (t.kind !== undefined && t.kind !== 'latex') || typeof t.text !== 'string' || typeof t.color !== 'string') return null;
      textIds.add(t.id);
    }
  }
  // Older documents used a continuous layout. Preserve all pages and remove only its obsolete marker.
  return doc.pages.map(page => { const { layout: _legacyLayout, ...rest } = page as Page & { layout?: unknown }; return rest; });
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
    case 'update-object': {
      const target = state.pages.find(p => p.id === action.pageId); const obj = target?.objects?.find(o => o.id === action.id);
      if (!target || !obj || (action.expectedCode !== undefined && (obj.code ?? '') !== action.expectedCode) || Object.entries(action.patch).every(([key, value]) => obj[key as keyof BoardObject] === value)) return state;
      const updated = { ...target, objects: target.objects!.map(o => o.id === action.id ? { ...o, ...action.patch } : o) };
      return commit(state.pages.map(p => p.id === target.id ? updated : p), state.current);
    }
    case 'insert-text': {
      const target = state.pages.find(p => p.id === action.pageId); if (!target) return state;
      const updated = { ...target, texts: [...target.texts, action.block] };
      return commit(state.pages.map(p => p.id === target.id ? updated : p), target.id);
    }
    case 'finish-text': {
      const target = state.pages.find(p => p.id === action.pageId); if (!target || !target.texts.some(t => t.id === action.blockId)) return state;
      const updated = { ...target, texts: target.texts.filter(t => t.id !== action.blockId || action.text.trim()).map(t => t.id === action.blockId ? { ...t, text: action.text, ...(action.kind ? { kind: action.kind } : {}) } : t) };
      return commit(state.pages.map(p => p.id === target.id ? updated : p), target.id);
    }
    case 'change': {
      const target = state.pages.find(p => p.id === action.page.id); if (!target) return state;
      return commit(state.pages.map(p => p.id === target.id ? action.page : p), target.id);
    }
    case 'ruling': { if (state.pages.every(p => (p.ruling ?? 'dots') === action.ruling)) return state; return commit(state.pages.map(p => ({ ...p, ruling: action.ruling })), state.current); }
    case 'select': return state.pages.some(p => p.id === action.id) ? { ...state, current: action.id } : state;
    case 'add': { const next = newPage(page.ruling); return commit([...state.pages, next], next.id); }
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
  ctx.save(); ctx.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over'; ctx.globalAlpha = stroke.tool === 'highlighter' ? 0.3 : 1;
  ctx.strokeStyle = stroke.color; ctx.fillStyle = stroke.color; ctx.lineWidth = stroke.width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
  if (stroke.points.length === 1) { ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.width / 2, 0, Math.PI * 2); ctx.fill(); }
  else { for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y); ctx.stroke(); }
  ctx.restore();
}
function wrappedLines(text: string, ctx: CanvasRenderingContext2D, scale = 1): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const char of paragraph) {
      if (line && ctx.measureText(line + char).width > (TEXT_WIDTH - 8) * scale) { lines.push(line); line = ''; }
      line += char;
    }
    lines.push(line);
  }
  return lines;
}
function textHeight(block: TextBlock): number {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return TEXT_HEIGHT;
  const scale = block.scale ?? 1; ctx.font = `${FONT_SIZE * scale}px Arial, sans-serif`;
  return Math.min(HEIGHT - block.y, Math.max(TEXT_HEIGHT * scale, (wrappedLines(block.text, ctx, scale).length * 36 + 8) * scale));
}
async function paintPage(page: Page): Promise<HTMLCanvasElement> {
  const ink = document.createElement('canvas'); ink.width = WIDTH; ink.height = HEIGHT;
  const inkCtx = ink.getContext('2d'); if (!inkCtx) throw new Error('Canvas unavailable');
  page.strokes.forEach(s => drawStroke(inkCtx, s));
  const output = document.createElement('canvas'); output.width = WIDTH; output.height = HEIGHT;
  const ctx = output.getContext('2d'); if (!ctx) throw new Error('Canvas unavailable');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const ruling = page.ruling ?? 'dots'; const spacing = 35;
  ctx.save(); ctx.strokeStyle = '#dfe3eb'; ctx.fillStyle = '#dfe3eb'; ctx.lineWidth = 1;
  if (ruling === 'dots') { for (let y = spacing / 2; y < HEIGHT; y += spacing) for (let x = spacing / 2; x < WIDTH; x += spacing) { ctx.beginPath(); ctx.arc(x, y, 1.3, 0, Math.PI * 2); ctx.fill(); } }
  if (ruling === 'grid' || ruling === 'lines') { ctx.beginPath(); for (let y = spacing; y < HEIGHT; y += spacing) { ctx.moveTo(0, y); ctx.lineTo(WIDTH, y); } if (ruling === 'grid') for (let x = spacing; x < WIDTH; x += spacing) { ctx.moveTo(x, 0); ctx.lineTo(x, HEIGHT); } ctx.stroke(); } ctx.restore();
  for (const obj of page.objects ?? []) {
    if (obj.kind === 'image' && obj.src) {
      const image = new Image(); image.src = obj.src; await image.decode(); ctx.drawImage(image, obj.x, obj.y, obj.width, obj.height);
    } else if (obj.kind === 'python') {
      ctx.save(); ctx.fillStyle = '#ffffff'; ctx.fillRect(obj.x, obj.y, obj.width, obj.height); ctx.strokeStyle = '#d9deea'; ctx.lineWidth = 2; ctx.strokeRect(obj.x, obj.y, obj.width, obj.height);
      ctx.fillStyle = '#f0f2f8'; ctx.fillRect(obj.x, obj.y, obj.width, 38); ctx.fillStyle = '#4d5570'; ctx.font = 'bold 20px Arial, sans-serif'; ctx.textBaseline = 'top'; ctx.fillText('Python', obj.x + 12, obj.y + 9);
      ctx.beginPath(); ctx.rect(obj.x + 8, obj.y + 43, obj.width - 16, obj.height - 51); ctx.clip(); ctx.font = '18px monospace'; ctx.fillStyle = '#252936';
      let y = obj.y + 48; const lineHeight = 23;
      for (const line of (obj.code ?? '').split('\n')) { ctx.fillText(line, obj.x + 12, y, obj.width - 24); y += lineHeight; if (y > obj.y + obj.height * .56) break; }
      if (obj.output) { y = Math.max(y + 8, obj.y + obj.height * .58); ctx.fillStyle = obj.outputError ? '#b42318' : '#5b6474'; for (const line of obj.output.split('\n')) { if (y > obj.y + obj.height - 20) break; ctx.fillText(line, obj.x + 12, y, obj.width - 24); y += lineHeight; } }
      ctx.restore();
    } else {
      ctx.save(); ctx.strokeStyle = obj.color; ctx.lineWidth = obj.strokeWidth; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath();
      const inset = Math.min(obj.strokeWidth / 2, obj.width / 2, obj.height / 2);
      if (obj.kind === 'rect') ctx.rect(obj.x + inset, obj.y + inset, Math.max(0, obj.width - 2 * inset), Math.max(0, obj.height - 2 * inset));
      if (obj.kind === 'ellipse') ctx.ellipse(obj.x + obj.width / 2, obj.y + obj.height / 2, Math.max(0, obj.width / 2 - inset), Math.max(0, obj.height / 2 - inset), 0, 0, Math.PI * 2);
      if (obj.kind === 'line') { ctx.moveTo(obj.x + inset, obj.y + (obj.rising ? obj.height - inset : inset)); ctx.lineTo(obj.x + obj.width - inset, obj.y + (obj.rising ? inset : obj.height - inset)); }
      ctx.stroke(); ctx.restore();
    }
  }
  // Keep strokes above images and graphs, while eraser strokes remain limited
  // to the transparent ink layer and do not cut holes in those objects.
  ctx.drawImage(ink, 0, 0);
  for (const block of page.texts) {
    if (block.kind === 'latex' && block.text.trim()) { try { const formula = formulaImage(block.text, block.color, block.scale ?? 1); const image = new Image(); image.src = formula.src; await image.decode(); ctx.drawImage(image, block.x + 4 * (block.scale ?? 1), block.y + 4 * (block.scale ?? 1), formula.width, formula.height); } catch { /* Keep exporting the rest of the page. */ } continue; }
    ctx.save(); ctx.beginPath(); ctx.rect(block.x, block.y, TEXT_WIDTH * (block.scale ?? 1), textHeight(block)); ctx.clip();
    ctx.fillStyle = block.color; ctx.font = `${FONT_SIZE * (block.scale ?? 1)}px Arial, sans-serif`; ctx.textBaseline = 'top';
    const scale = block.scale ?? 1; let y = block.y + 4 * scale;
    for (const line of wrappedLines(block.text, ctx, scale)) { ctx.fillText(line, block.x + 4 * scale, y); y += 36 * scale; }
    ctx.restore();
  }
  return output;
}
export type Board = { id: string; name: string; pages: Page[]; folderId?: string };
type Tool = 'pen' | 'eraser' | 'highlighter' | 'text' | 'formula' | 'area' | 'lasso' | 'select' | 'rect' | 'ellipse' | 'line';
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
        if (valid) return data.map((board: Board) => ({ ...board, pages: parseDocument(documentData(board.pages))! }));
      }
    }
  } catch { /* Retain previous formats as a migration fallback. */ }
  return [{ id: id(), name: 'Моя доска', pages: readSaved() }];
}

type ReviewFinding = { x: number; y: number; width: number; height: number; message: string };
type PageReview = { pageId: string; fingerprint: string; scope: Selection | null; modeLabel: string; summary: string; findings: ReviewFinding[] };
type AiMode = { id: string; label: string; description: string; question: boolean };
type ChatMessage = { role: 'user' | 'assistant'; content: string };
function FormulaPreview({ block }: { block: TextBlock }) {
  try { const formula = formulaImage(block.text, block.color, block.scale ?? 1); return <img className="formula-preview" src={formula.src} alt="" draggable={false} style={{left:`${(block.x + 4 * (block.scale ?? 1)) / WIDTH * 100}%`, top:`${(block.y + 4 * (block.scale ?? 1)) / HEIGHT * 100}%`, width:`${formula.width / WIDTH * 100}%`, height:`${formula.height / HEIGHT * 100}%`}}/>; }
  catch { return null; }
}
type PageViewProps = { stylusOnly: boolean; selection: Selection | null; onSelection: (selection: Selection | null) => void; onResizeSelection: (area: Selection, factor: number) => void; runPython: (pageId: string, objectId: string, code: string) => void; stopPython: () => void; pythonRunning: string | null; pythonProgress: string; review?: PageReview; page: Page; index: number; count: number; selected: boolean; tool: Tool; color: string; width: number; dispatch: React.Dispatch<Action> };
function PageView({ page, index, count, selected, tool, color, width, dispatch, review, selection, onSelection, onResizeSelection, stylusOnly, runPython, stopPython, pythonRunning, pythonProgress }: PageViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const active = useRef<Stroke | null>(null);
  const shapeStart = useRef<Point | null>(null);
  const areaStart = useRef<Point | null>(null);
  const areaResize = useRef<{ pointerId: number; x: number; y: number; area: Selection; factor: number } | null>(null);
  const areaMove = useRef<{ start: Point; area: Selection; pointerId: number } | null>(null);
  const lassoPoints = useRef<Point[] | null>(null);
  const [areaPreview, setAreaPreview] = useState<Selection | null>(null);
  const [editingFormula, setEditingFormula] = useState<string | null>(null);
  const [selectedText, setSelectedText] = useState<string | null>(null);
  const [textPreview, setTextPreview] = useState<{ id: string; scale: number; x?: number; y?: number } | null>(null);
  const textMove = useRef<{ pointerId: number; x: number; y: number; block: TextBlock } | null>(null);
  const textResize = useRef<{ pointerId: number; x: number; y: number; block: TextBlock } | null>(null);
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
  function rejectTouch(event: React.PointerEvent<HTMLDivElement>) { if (stylusOnly && event.pointerType === 'touch') { event.preventDefault(); event.stopPropagation(); } }
  function rejectTouchClick(event: React.MouseEvent<HTMLDivElement>) { const native = event.nativeEvent as MouseEvent & { pointerType?: string; sourceCapabilities?: { firesTouchEvents?: boolean } }; if (stylusOnly && (native.pointerType === 'touch' || native.sourceCapabilities?.firesTouchEvents)) { event.preventDefault(); event.stopPropagation(); } }
  function start(event: React.PointerEvent<HTMLCanvasElement>) {
    if (active.current || areaMove.current || areaStart.current || lassoPoints.current || shapeStart.current || (event.pointerType === 'mouse' && event.button !== 0)) return;
    select(); setSelectedObject(null); setSelectedText(null); const p = point(event);
    if (tool === 'select') return;
    if ((tool === 'area' || tool === 'lasso') && selection?.pageId === page.id && containsPoint(selection, p)) { areaMove.current = { start: p, area: selection, pointerId: event.pointerId }; event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (tool === 'area') { areaStart.current = p; setAreaPreview(null); event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (tool === 'lasso') { lassoPoints.current = [p]; setAreaPreview(null); event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (tool === 'rect' || tool === 'ellipse' || tool === 'line') { shapeStart.current = p; event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (tool === 'text' || tool === 'formula') {
      // Keep the browser's pointer default action from taking focus back from
      // the newly mounted, auto-focused editor and immediately deleting it.
      event.preventDefault();
      const block: TextBlock = { id: id(), x: Math.min(p.x, WIDTH - TEXT_WIDTH), y: Math.min(p.y, HEIGHT - TEXT_HEIGHT), text: '', color, ...(tool === 'formula' ? { kind: 'latex' as const } : {}) };
      dispatch({ type: 'insert-text', pageId: page.id, block }); return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const strokeTool = event.pointerType === 'pen' && (event.button === 5 || (event.buttons & 32) !== 0) ? 'eraser' : tool;
    active.current = { id: id(), tool: strokeTool, color, width: strokeTool === 'eraser' || strokeTool === 'highlighter' ? width * 5 : width, points: [p] }; render(page, active.current);
  }
  function movedArea(area: Selection, start: Point, end: Point): Selection {
    const dx = Math.max(-area.x, Math.min(WIDTH - area.x - area.width, end.x - start.x));
    const dy = Math.max(-area.y, Math.min(HEIGHT - area.y - area.height, end.y - start.y));
    return { ...area, x: area.x + dx, y: area.y + dy, polygon: area.polygon?.map(p => ({ x: p.x + dx, y: p.y + dy })) };
  }
  function move(event: React.PointerEvent<HTMLCanvasElement>) {
    if (areaMove.current?.pointerId === event.pointerId && event.currentTarget.hasPointerCapture(event.pointerId)) { setAreaPreview(movedArea(areaMove.current.area, areaMove.current.start, point(event))); return; }
    if (lassoPoints.current && event.currentTarget.hasPointerCapture(event.pointerId)) { const next = point(event); const points = lassoPoints.current; const last = points[points.length - 1]; if (Math.hypot(next.x - last.x, next.y - last.y) >= 2 && points.length < 2000) { points.push(next); setAreaPreview(selectionFromPolygon(page.id, points, WIDTH, HEIGHT)); } return; }
    if (areaStart.current && event.currentTarget.hasPointerCapture(event.pointerId)) { setAreaPreview(selectionFromPoints(page.id, areaStart.current, point(event), WIDTH, HEIGHT)); return; }
    if (shapeStart.current && event.currentTarget.hasPointerCapture(event.pointerId) && (tool === 'rect' || tool === 'ellipse' || tool === 'line')) {
      const end = point(event), start = shapeStart.current;
      setPreviewObject({ id: 'preview', kind: tool, x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.max(1, Math.abs(end.x - start.x)), height: Math.max(1, Math.abs(end.y - start.y)), color, strokeWidth: width, rising: (end.x - start.x) * (end.y - start.y) < 0 }); return;
    }
    if (!active.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return; active.current.points.push(point(event)); render(pageRef.current, active.current); }
  function finish(event: React.PointerEvent<HTMLCanvasElement>) {
    if (areaMove.current?.pointerId === event.pointerId && event.currentTarget.hasPointerCapture(event.pointerId)) {
      const { area, start } = areaMove.current; areaMove.current = null; setAreaPreview(null);
      if (event.type !== 'pointercancel') {
        const moved = movedArea(area, start, point(event)); const dx = moved.x - area.x, dy = moved.y - area.y;
        const boxInside = (x: number, y: number, w: number, h: number) => [ {x, y}, {x: x+w, y}, {x, y: y+h}, {x: x+w, y: y+h} ].every(p => containsPoint(area, p));
        const current = pageRef.current;
        if (dx || dy) {
          const strokes = current.strokes.map(stroke => stroke.points.every(p => containsPoint(area, p)) ? { ...stroke, points: stroke.points.map(p => ({ x: p.x + dx, y: p.y + dy })) } : stroke);
          const objects = (current.objects ?? []).map(obj => boxInside(obj.x, obj.y, obj.width, obj.height) ? { ...obj, x: obj.x + dx, y: obj.y + dy } : obj);
          const texts = current.texts.map(t => boxInside(t.x, t.y, TEXT_WIDTH * (t.scale ?? 1), textHeight(t)) ? { ...t, x: t.x + dx, y: t.y + dy } : t);
          dispatch({ type: 'change', page: { ...current, strokes, objects, texts } }); onSelection(moved);
        }
      }
      event.currentTarget.releasePointerCapture(event.pointerId); return;
    }
    if (lassoPoints.current && event.currentTarget.hasPointerCapture(event.pointerId)) { const points = lassoPoints.current; if (points.length < 2000) points.push(point(event)); const area = event.type === 'pointercancel' ? null : selectionFromPolygon(page.id, points, WIDTH, HEIGHT); lassoPoints.current = null; setAreaPreview(null); if (event.type !== 'pointercancel') onSelection(area); event.currentTarget.releasePointerCapture(event.pointerId); return; }
    if (areaStart.current && event.currentTarget.hasPointerCapture(event.pointerId)) { const area = event.type === 'pointercancel' ? null : selectionFromPoints(page.id, areaStart.current, point(event), WIDTH, HEIGHT); areaStart.current = null; setAreaPreview(null); if (event.type !== 'pointercancel') onSelection(area); event.currentTarget.releasePointerCapture(event.pointerId); return; }
    if (shapeStart.current && event.currentTarget.hasPointerCapture(event.pointerId) && (tool === 'rect' || tool === 'ellipse' || tool === 'line')) {
      const end = point(event), start = shapeStart.current; shapeStart.current = null; setPreviewObject(null);
      const x = Math.min(start.x, end.x), y = Math.min(start.y, end.y), w = Math.max(4, Math.abs(end.x - start.x)), h = Math.max(4, Math.abs(end.y - start.y));
      if (event.type !== 'pointercancel' && Math.abs(end.x - start.x) + Math.abs(end.y - start.y) > 4) dispatch({ type: 'change', page: { ...pageRef.current, objects: [...(pageRef.current.objects ?? []), { id: id(), kind: tool, x: Math.min(x, WIDTH - w), y: Math.min(y, HEIGHT - h), width: w, height: h, color, strokeWidth: width, rising: (end.x - start.x) * (end.y - start.y) < 0 }] } });
      event.currentTarget.releasePointerCapture(event.pointerId); return;
    }
    if (!active.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const completed = active.current; active.current = null;
    if (event.type === 'pointercancel') render(pageRef.current); else dispatch({ type: 'change', page: { ...pageRef.current, strokes: [...pageRef.current.strokes, completed] } }); event.currentTarget.releasePointerCapture(event.pointerId);
  }
  return <section className="page-sheet" data-page-id={page.id} aria-label={`Лист ${index + 1}`}>
    <div className="sheet-heading"><span>ЛИСТ {index + 1} <span className="sheet-count">/ {count}</span></span><button disabled={count === 1} onClick={() => { select(); if (window.confirm('Удалить этот лист со всем содержимым?')) dispatch({ type: 'delete' }); }}><Trash2 size={15}/> Удалить лист</button></div>
    <div onClickCapture={rejectTouchClick} onPointerDownCapture={rejectTouch} onPointerMoveCapture={rejectTouch} onPointerUpCapture={rejectTouch} onPointerCancelCapture={rejectTouch} className={'board ruling-' + (page.ruling ?? 'dots') + ' ' + (selected ? 'board-selected ' : '') + (tool === 'area' || tool === 'lasso' ? 'selection-mode ' : '') + (tool === 'pen' || tool === 'eraser' || tool === 'highlighter' ? 'drawing-over ' : '') + (tool === 'highlighter' ? 'highlight-mode ' : '')}><canvas ref={canvasRef} width={WIDTH} height={HEIGHT} onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} aria-label={`Лист ${index + 1} для рисования`}/>
      {[...(page.objects ?? []), ...(previewObject?.id === 'preview' ? [previewObject] : [])].map(original => {
        const obj = previewObject && previewObject.id === original.id ? previewObject : original;
        const chosen = selectedObject === obj.id && tool === 'select';
        const down = (event: React.PointerEvent<HTMLDivElement>, mode: 'move' | 'resize') => {
          if (tool !== 'select') return; event.stopPropagation(); event.preventDefault(); select(); setSelectedText(null); setSelectedObject(obj.id);
          transform.current = { start: { x: event.clientX, y: event.clientY }, object: obj, mode }; event.currentTarget.setPointerCapture(event.pointerId);
        };
        const drag = (event: React.PointerEvent<HTMLDivElement>) => {
          if (!transform.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return; event.stopPropagation();
          const bounds = canvasRef.current!.getBoundingClientRect(), base = transform.current.object;
          const dx = (event.clientX - transform.current.start.x) * WIDTH / bounds.width, dy = (event.clientY - transform.current.start.y) * HEIGHT / bounds.height;
          const next = transform.current.mode === 'move' ? { ...base, x: Math.max(0, Math.min(WIDTH - base.width, base.x + dx)), y: Math.max(0, Math.min(HEIGHT - base.height, base.y + dy)) } : { ...base, width: Math.max(Math.min(base.kind === 'python' ? 260 : 20, WIDTH - base.x), Math.min(WIDTH - base.x, base.width + dx)), height: Math.max(Math.min(base.kind === 'python' ? 200 : 20, HEIGHT - base.y), Math.min(HEIGHT - base.y, base.height + dy)) };
          setPreviewObject(next);
        };
        const end = (event: React.PointerEvent<HTMLDivElement>) => {
          if (!transform.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return; event.stopPropagation();
          if (previewObject && previewObject.id === obj.id) dispatch({ type: 'change', page: { ...pageRef.current, objects: (pageRef.current.objects ?? []).map(o => o.id === obj.id ? previewObject : o) } });
          transform.current = null; setPreviewObject(null); event.currentTarget.releasePointerCapture(event.pointerId);
        };
        return <div key={obj.id} className={'board-object ' + (chosen ? 'object-selected ' : '') + (tool === 'select' && obj.id !== 'preview' ? 'object-interactive' : '')} style={{ left: `${obj.x / WIDTH * 100}%`, top: `${obj.y / HEIGHT * 100}%`, width: `${obj.width / WIDTH * 100}%`, height: `${obj.height / HEIGHT * 100}%` }} onPointerDown={e => down(e, 'move')} onPointerMove={drag} onPointerUp={end} onPointerCancel={end}>
          {obj.kind === 'python' ? <PythonCell object={obj} running={pythonRunning === obj.id} busy={!!pythonRunning} liveOutput={pythonRunning === obj.id ? pythonProgress : ''} onSave={code => dispatch({type:'update-object', pageId:page.id, id:obj.id, patch:{code}})} onRun={code => runPython(page.id, obj.id, code)} onStop={stopPython}/> : obj.kind === 'image' ? <img src={obj.src} alt="Изображение на листе" draggable={false}/> : <svg viewBox={`0 0 ${obj.width} ${obj.height}`} preserveAspectRatio="none" aria-hidden="true"><g fill="none" stroke={obj.color} strokeWidth={obj.strokeWidth} strokeLinecap="round" strokeLinejoin="round">{obj.kind === 'rect' ? <rect x={obj.strokeWidth / 2} y={obj.strokeWidth / 2} width={Math.max(0, obj.width - obj.strokeWidth)} height={Math.max(0, obj.height - obj.strokeWidth)}/> : obj.kind === 'ellipse' ? <ellipse cx={obj.width / 2} cy={obj.height / 2} rx={Math.max(0, (obj.width - obj.strokeWidth) / 2)} ry={Math.max(0, (obj.height - obj.strokeWidth) / 2)}/> : <line x1={obj.strokeWidth / 2} y1={obj.rising ? obj.height - obj.strokeWidth / 2 : obj.strokeWidth / 2} x2={obj.width - obj.strokeWidth / 2} y2={obj.rising ? obj.strokeWidth / 2 : obj.height - obj.strokeWidth / 2}/>}</g></svg>}
          {chosen && <><button className="object-duplicate" aria-label="Дублировать объект" title="Дублировать объект" onPointerDown={e => e.stopPropagation()} onClick={() => { const dx = Math.min(30, WIDTH - obj.x - obj.width), dy = Math.min(30, HEIGHT - obj.y - obj.height); if (!dx && !dy) return; const copy = {...obj, id:id(), x:obj.x+dx, y:obj.y+dy}; dispatch({type:'change',page:{...pageRef.current,objects:[...(pageRef.current.objects ?? []),copy]}}); setSelectedObject(copy.id); }}>＋</button><button className="object-delete" aria-label="Удалить объект" title="Удалить объект" onPointerDown={e => e.stopPropagation()} onClick={() => { dispatch({ type: 'change', page: { ...pageRef.current, objects: (pageRef.current.objects ?? []).filter(o => o.id !== obj.id) } }); setSelectedObject(null); }}>×</button><div className="resize-handle" title="Изменить размер" onPointerDown={e => down(e, 'resize')} onPointerMove={drag} onPointerUp={end} onPointerCancel={end}/></>}
        </div>;
      })}
      {(areaPreview ?? (selection?.pageId === page.id ? selection : null)) && (() => { const area = areaPreview ?? selection!; return area.polygon ? <svg className="lasso-selection" aria-label="Выделенная область" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none"><polygon points={area.polygon.map(p => `${p.x},${p.y}`).join(" ")} vectorEffect="non-scaling-stroke" fillRule="evenodd"/></svg> : <div className="area-selection" aria-label="Выделенная область" style={{ left: `${area.x / WIDTH * 100}%`, top: `${area.y / HEIGHT * 100}%`, width: `${area.width / WIDTH * 100}%`, height: `${area.height / HEIGHT * 100}%` }}/>; })()}
      {selection?.pageId === page.id && (tool === 'area' || tool === 'lasso') && (() => {
        const area = areaResize.current && areaPreview ? areaPreview : selection;
        const factorAt = (event: React.PointerEvent<HTMLDivElement>) => {
          const start = areaResize.current!; const bounds = canvasRef.current!.getBoundingClientRect();
          const dx = (event.clientX - start.x) * WIDTH / bounds.width, dy = (event.clientY - start.y) * HEIGHT / bounds.height;
          const { width, height, x, y } = start.area;
          const factor = 1 + (dx * width + dy * height) / (width * width + height * height);
          return Math.max(4 / Math.min(width, height), Math.min((WIDTH - x) / width, (HEIGHT - y) / height, factor));
        };
        return <div className="selection-resize-handle" role="button" aria-label="Изменить размер выделенных объектов" title="Перетащите для изменения размера" style={{left:`${(area.x + area.width) / WIDTH * 100}%`,top:`${(area.y + area.height) / HEIGHT * 100}%`}}
          onPointerDown={event => { if (event.pointerType === 'mouse' && event.button !== 0) return; event.preventDefault(); event.stopPropagation(); areaResize.current = {pointerId:event.pointerId,x:event.clientX,y:event.clientY,area:selection,factor:1}; event.currentTarget.setPointerCapture(event.pointerId); }}
          onPointerMove={event => { const resize = areaResize.current; if (!resize || resize.pointerId !== event.pointerId) return; const factor = factorAt(event); resize.factor = factor; const origin = resize.area; setAreaPreview({...origin,width:origin.width*factor,height:origin.height*factor,polygon:origin.polygon?.map(p => ({x:origin.x+(p.x-origin.x)*factor,y:origin.y+(p.y-origin.y)*factor}))}); }}
          onPointerUp={event => { const resize = areaResize.current; if (!resize || resize.pointerId !== event.pointerId) return; const factor = factorAt(event); areaResize.current = null; setAreaPreview(null); event.currentTarget.releasePointerCapture(event.pointerId); if (Math.abs(factor - 1) > 0.001) onResizeSelection(resize.area, factor); }}
          onPointerCancel={event => { if (areaResize.current?.pointerId === event.pointerId) { areaResize.current = null; setAreaPreview(null); } }} />;
      })()}
      {review?.findings.map((finding, i) => <div key={i} className="ai-mark" style={{ left: `${finding.x * 100}%`, top: `${finding.y * 100}%`, width: `${finding.width * 100}%`, height: `${finding.height * 100}%` }} title={finding.message}><span>{i + 1}</span></div>)}
      {page.texts.map(original => { const block = textPreview?.id === original.id ? { ...original, scale: textPreview.scale, x: textPreview.x ?? original.x, y: textPreview.y ?? original.y } : original; return <React.Fragment key={`${block.id}-${block.text}`}>{block.kind === 'latex' && block.text.trim() && editingFormula !== block.id && <FormulaPreview block={block}/>}<textarea className={block.kind === 'latex' ? 'formula-text' : undefined} aria-label={block.kind === 'latex' ? 'Формула LaTeX' : 'Текстовый блок'} defaultValue={block.text} autoFocus={!block.text} placeholder={block.kind === 'latex' ? 'Введите LaTeX, например \\frac{1}{2}' : 'Введите текст…'} style={{ left: `${block.x / WIDTH * 100}%`, top: `${block.y / HEIGHT * 100}%`, height: `${textHeight(block) / HEIGHT * 100}%`, width: `${TEXT_WIDTH * (block.scale ?? 1) / WIDTH * 100}%`, fontSize: `${2.258 * (block.scale ?? 1)}cqw`, padding: `${0.3226 * (block.scale ?? 1)}cqw`, color: block.kind === 'latex' && block.text && editingFormula !== block.id ? 'transparent' : block.color }} onInput={event => { const el = event.currentTarget; const boardHeight = el.parentElement?.clientHeight ?? 0; el.style.height = `${Math.min(boardHeight * (HEIGHT - block.y) / HEIGHT, Math.max(boardHeight * TEXT_HEIGHT * (block.scale ?? 1) / HEIGHT, el.scrollHeight))}px`; }} onFocus={() => { select(); setSelectedText(block.id); setSelectedObject(null); if (block.kind === 'latex') setEditingFormula(block.id); }} onBlur={event => { setEditingFormula(null); const text = event.currentTarget.value; if (text !== block.text || !text.trim()) dispatch({ type: 'finish-text', pageId: page.id, blockId: block.id, text, ...(block.kind === 'latex' || isLatex(text) ? { kind: 'latex' as const } : {}) }); }}/></React.Fragment>; })}
      {selectedText && tool !== 'area' && tool !== 'lasso' && tool !== 'highlighter' && (() => {
        const original = page.texts.find(t => t.id === selectedText); if (!original) return null;
        const block = textPreview?.id === original.id ? { ...original, x: textPreview.x ?? original.x, y: textPreview.y ?? original.y } : original;
        const clamp = (x: number, y: number, item: TextBlock) => ({ x: Math.max(0, Math.min(WIDTH - TEXT_WIDTH * (item.scale ?? 1), x)), y: Math.max(0, Math.min(HEIGHT - textHeight(item), y)) });
        const positionAt = (event: React.PointerEvent<HTMLDivElement>) => { const drag = textMove.current!; const rect = canvasRef.current!.getBoundingClientRect(); return clamp(drag.block.x + (event.clientX - drag.x) * WIDTH / rect.width, drag.block.y + (event.clientY - drag.y) * HEIGHT / rect.height, drag.block); };
        const commit = (position: Point) => { const current = pageRef.current; const actual = current.texts.find(t => t.id === original.id); if (!actual) return; const next = clamp(position.x, position.y, actual); if (Math.abs(actual.x - next.x) < 0.01 && Math.abs(actual.y - next.y) < 0.01) return; dispatch({ type: 'change', page: { ...current, texts: current.texts.map(t => t.id === original.id ? { ...t, ...next } : t) } }); };
        return <div className="text-move-handle" role="button" tabIndex={0} aria-label={block.kind === 'latex' ? 'Переместить формулу' : 'Переместить текст'} title="Перетащите блок" style={{ left: `${block.x / WIDTH * 100}%`, top: `${block.y / HEIGHT * 100}%` }}
          onPointerDown={event => { if (event.pointerType === 'mouse' && event.button !== 0) return; event.preventDefault(); event.stopPropagation(); select(); textMove.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, block: original }; event.currentTarget.setPointerCapture(event.pointerId); }}
          onPointerMove={event => { if (textMove.current?.pointerId !== event.pointerId) return; setTextPreview({ id: original.id, scale: original.scale ?? 1, ...positionAt(event) }); }}
          onPointerUp={event => { if (textMove.current?.pointerId !== event.pointerId) return; const position = positionAt(event); const handle = event.currentTarget; textMove.current = null; setTextPreview(null); handle.releasePointerCapture(event.pointerId); commit(position); requestAnimationFrame(() => { if (handle.isConnected) handle.focus({ preventScroll: true }); }); }}
          onPointerCancel={event => { if (textMove.current?.pointerId === event.pointerId) { textMove.current = null; setTextPreview(null); } }}
          onKeyDown={event => { const step = event.shiftKey ? 1 : 10; const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0; const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0; if (!dx && !dy) return; event.preventDefault(); event.stopPropagation(); commit({ x: original.x + dx, y: original.y + dy }); }}><Move size={15}/></div>;
      })()}
      {selectedText && tool !== 'area' && tool !== 'lasso' && tool !== 'highlighter' && (() => {
        const original = page.texts.find(t => t.id === selectedText); if (!original) return null;
        const block = textPreview?.id === original.id ? { ...original, scale: textPreview.scale, x: textPreview.x ?? original.x, y: textPreview.y ?? original.y } : original;
        const limit = (value: number, base: TextBlock) => Math.max(0.1, Math.min(3, (WIDTH - base.x) / TEXT_WIDTH, (HEIGHT - base.y) / TEXT_HEIGHT, value));
        const scaleAt = (event: React.PointerEvent<HTMLDivElement>) => { const drag = textResize.current!; const rect = canvasRef.current!.getBoundingClientRect(); const dx = (event.clientX - drag.x) * WIDTH / rect.width; const dy = (event.clientY - drag.y) * HEIGHT / rect.height; const scale = drag.block.scale ?? 1; const w = TEXT_WIDTH * scale, h = textHeight(drag.block); return limit(scale * (1 + (dx * w + dy * h) / (w * w + h * h)), drag.block); };
        const commit = (scale: number) => { const current = pageRef.current; const actual = current.texts.find(t => t.id === original.id); if (!actual || Math.abs((actual.scale ?? 1) - scale) < 0.001) return; dispatch({type:'change', page:{...current, texts:current.texts.map(t => t.id === original.id ? {...t, scale:limit(scale, t)} : t)}}); };
        return <div className="text-resize-handle" role="slider" tabIndex={0} aria-label={block.kind === 'latex' ? 'Размер формулы' : 'Размер текста'} aria-valuemin={10} aria-valuemax={300} aria-valuenow={Math.round((block.scale ?? 1) * 100)} aria-valuetext={`${Math.round((block.scale ?? 1) * 100)} процентов`} title="Потяните, чтобы изменить размер" style={{left:`${(block.x + TEXT_WIDTH * (block.scale ?? 1)) / WIDTH * 100}%`,top:`${(block.y + textHeight(block)) / HEIGHT * 100}%`}}
          onPointerDown={event => { if (event.pointerType === 'mouse' && event.button !== 0) return; event.preventDefault(); event.stopPropagation(); select(); textResize.current = {pointerId:event.pointerId,x:event.clientX,y:event.clientY,block:original}; event.currentTarget.setPointerCapture(event.pointerId); }}
          onPointerMove={event => { if (textResize.current?.pointerId !== event.pointerId) return; setTextPreview({id:original.id,scale:scaleAt(event)}); }}
          onPointerUp={event => { if (textResize.current?.pointerId !== event.pointerId) return; const scale = scaleAt(event); const handle = event.currentTarget; textResize.current = null; setTextPreview(null); handle.releasePointerCapture(event.pointerId); commit(scale); requestAnimationFrame(() => { if (handle.isConnected) handle.focus({ preventScroll: true }); }); }}
          onPointerCancel={event => { if (textResize.current?.pointerId === event.pointerId) { textResize.current = null; setTextPreview(null); } }}
          onKeyDown={event => { if (event.key !== 'ArrowUp' && event.key !== 'ArrowRight' && event.key !== 'ArrowDown' && event.key !== 'ArrowLeft') return; event.preventDefault(); event.stopPropagation(); commit(limit((original.scale ?? 1) + (event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 0.1 : -0.1), original)); }} />;
      })()}</div>
    <div className="board-footer"><span><span className="green-dot"/> {selected ? 'Активный лист' : `Лист ${index + 1}`}</span><span>A4 · 210 × 297 мм</span></div>
  </section>;
}

type Pin = { id: string; area: Selection; offset: number };
function PinnedFragment({ pin, page, onClose, onRaise }: { pin: Pin; page: Page; onClose: () => void; onRaise: () => void }) {
  const [image, setImage] = useState('');
  const [error, setError] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null);
  const sizing = useRef<{ pointerId: number; x: number; y: number; width: number; height: number } | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [position, setPosition] = useState(() => ({ x: Math.max(8, (window.innerWidth - Math.min(600, window.innerWidth - 90)) / 2 + pin.offset), y: 8 + pin.offset }));
  function clamp(x: number, y: number) {
    const bounds = panel.current?.getBoundingClientRect();
    return { x: Math.max(0, Math.min(Math.max(0, window.innerWidth - (bounds?.width ?? 0)), x)), y: Math.max(0, Math.min(Math.max(0, window.innerHeight - 40), y)) };
  }
  useEffect(() => {
    let cancelled = false;
    setError(false);
    paintPage(page).then(canvas => { if (!cancelled) setImage(cropSelection(canvas, pin.area).toDataURL('image/png')); }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [page, pin.area]);
  useEffect(() => { const resize = () => setPosition(p => clamp(p.x, p.y)); window.addEventListener('resize', resize); resize(); return () => window.removeEventListener('resize', resize); }, []);
  return <aside ref={panel} className="pinned-area" style={{ left: position.x, top: position.y, ...(size ? { width: size.width, height: size.height, maxHeight: 'none' } : {}) }} aria-label="Закреплённый фрагмент" onPointerDown={onRaise}>
    <div className="pinned-header" title="Перетащите за заголовок" onPointerDown={event => {
      if ((event.target as HTMLElement).closest('button') || (event.pointerType === 'mouse' && event.button !== 0)) return;
      drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: position.x, top: position.y };
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event => { const d = drag.current; if (d?.pointerId === event.pointerId) setPosition(clamp(d.left + event.clientX - d.x, d.top + event.clientY - d.y)); }} onPointerUp={event => { if (drag.current?.pointerId === event.pointerId) { drag.current = null; event.currentTarget.releasePointerCapture(event.pointerId); } }} onPointerCancel={event => { if (drag.current?.pointerId === event.pointerId) drag.current = null; }}>
      <span>⋮⋮ Закреплённый фрагмент</span><button onClick={onClose} aria-label="Открепить фрагмент">Открепить ×</button>
    </div><div className="pinned-content">{error ? <span>Не удалось обновить фрагмент</span> : image ? <img src={image} alt="Закреплённая область листа" draggable={false}/> : <span>Подготовка фрагмента…</span>}</div><div className="pin-resize" role="button" aria-label="Изменить размер закреплённого фрагмента" title="Изменить размер" onPointerDown={e => { const bounds = panel.current?.getBoundingClientRect(); if (!bounds) return; e.stopPropagation(); onRaise(); sizing.current = {pointerId:e.pointerId,x:e.clientX,y:e.clientY,width:bounds.width,height:bounds.height}; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { const d = sizing.current; if (d?.pointerId !== e.pointerId) return; setSize({width:Math.max(120,Math.min(window.innerWidth-position.x,d.width+e.clientX-d.x)),height:Math.max(70,Math.min(window.innerHeight-position.y,d.height+e.clientY-d.y))}); }} onPointerUp={e => { if (sizing.current?.pointerId === e.pointerId) { sizing.current = null; e.currentTarget.releasePointerCapture(e.pointerId); } }} onPointerCancel={() => { sizing.current = null; }}/>
  </aside>;
}
type EditorProps = { board: Board; onPagesChange: (boardId: string, pages: Page[]) => void; shared?: Collaboration; shareLink?: string; importRef?: React.RefObject<HTMLInputElement | null> };
function Editor({ board, onPagesChange, shared, shareLink, importRef }: EditorProps) {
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
  const [stylusOnly, setStylusOnly] = useState(() => { try { return isAndroid && localStorage.getItem('onlineboard-stylus-only') === '1'; } catch { return false; } });
  useEffect(() => { if (isAndroid) { try { localStorage.setItem('onlineboard-stylus-only', stylusOnly ? '1' : '0'); } catch { /* The setting can still be used for this session. */ } } }, [stylusOnly]);
  const [graphOpen, setGraphOpen] = useState(false);
  const pythonRuntime = useRef<PythonRuntime | null>(null); const pythonActive = useRef(false); const pythonProgressRef = useRef(''); const [pythonProgress, setPythonProgress] = useState(''); const pythonMounted = useRef(true); const [pythonRunning, setPythonRunning] = useState<string | null>(null);
  useEffect(() => { pythonMounted.current = true; return () => { pythonMounted.current = false; pythonRuntime.current?.destroy(); pythonRuntime.current = null; }; }, []);
  useEffect(() => {
    if (pythonRunning && !state.pages.some(p => p.objects?.some(object => object.id === pythonRunning && object.kind === 'python'))) pythonRuntime.current?.stop();
  }, [pythonRunning, state.pages]);
  async function runPython(pageId: string, objectId: string, code: string) {
    if (pythonActive.current) return; pythonActive.current = true; dispatch({type:'update-object',pageId,id:objectId,patch:{code}});
    const runtime = pythonRuntime.current ??= new PythonRuntime(); pythonProgressRef.current = ''; setPythonProgress(''); setPythonRunning(objectId);
    try { const result = await runtime.run(code, output => { if (pythonMounted.current) { pythonProgressRef.current = output; setPythonProgress(output); } }); if (pythonMounted.current) { const current = stateRef.current.pages.find(p => p.id === pageId)?.objects?.find(o => o.id === objectId); if (current && (current.code ?? '') !== code) notify('Код ячейки изменился во время выполнения. Запустите её снова.'); else dispatch({type:'update-object',pageId,id:objectId,expectedCode:code,patch:{output:result.output,outputError:result.error}}); } }
    catch (error) { if (pythonMounted.current) { const message = error instanceof Error ? error.message : 'Ошибка запуска Python'; const previous = pythonProgressRef.current.slice(0, Math.max(0, 29999 - message.length)); dispatch({type:'update-object',pageId,id:objectId,expectedCode:code,patch:{output:(previous + (previous && !previous.endsWith('\n') ? '\n' : '') + message).slice(0, 30000),outputError:true}}); } }
    finally { pythonActive.current = false; pythonProgressRef.current = ''; if (pythonMounted.current) { setPythonRunning(null); setPythonProgress(''); } }
  }
  function stopPython() { pythonRuntime.current?.stop(); }
  function addPythonCell() {
    const current = stateRef.current;
    const visible = Array.from(document.querySelectorAll<HTMLElement>('.page-sheet[data-page-id]')).map(sheet => {
      const rect = sheet.querySelector('canvas')?.getBoundingClientRect();
      const width = rect ? Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0)) : 0;
      const height = rect ? Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0)) : 0;
      return { id: sheet.dataset.pageId, rect, area: width * height };
    }).filter(item => item.area > 0 && current.pages.some(p => p.id === item.id)).sort((a, b) => b.area - a.area)[0];
    const target = current.pages.find(p => p.id === visible?.id) ?? current.pages.find(p => p.id === current.current); if (!target) return;
    const offset = (target.objects?.filter(o => o.kind === 'python').length ?? 0) % 5 * 35; let x = 80, y = 80;
    if (visible?.rect && visible.rect.width > 0 && visible.rect.height > 0) {
      const rect = visible.rect; const left = Math.max(0, rect.left), right = Math.min(window.innerWidth, rect.right); const top = Math.max(0, rect.top), bottom = Math.min(window.innerHeight, rect.bottom);
      x = Math.max(0, Math.min(WIDTH - 650, ((left + right) / 2 - rect.left) * WIDTH / rect.width - 325 + offset));
      y = Math.max(0, Math.min(HEIGHT - 440, (top + (bottom - top) * .2 - rect.top) * HEIGHT / rect.height + offset));
    }
    dispatch({ type: 'insert-object', pageId: target.id, object: { id: id(), kind: 'python', x, y, width: 650, height: 440, color: '#252936', strokeWidth: 1, code: 'print("Привет, Python!")' } }); setTool('select');
  }
  const [selection, setSelection] = useState<Selection | null>(null); const selectionRef = useRef(selection); selectionRef.current = selection;
  const [pins, setPins] = useState<Pin[]>([]);
  useEffect(() => { setPins(previous => { const remaining = previous.filter(pin => state.pages.some(p => p.id === pin.area.pageId)); return remaining.length === previous.length ? previous : remaining; }); }, [state.pages]);
  const [aiUseSelection, setAiUseSelection] = useState(true);
  useEffect(() => { if (selection && !state.pages.some(p => p.id === selection.pageId)) setSelection(null); }, [selection, state.pages]);
  const [zoom, setZoom] = useState(100); const [zoomLocked, setZoomLocked] = useState(false);
  const changeZoom = (next: number) => { if (!zoomLocked) setZoom(Math.min(250, Math.max(50, next))); };
  const [aiEnabled, setAiEnabled] = useState(false); const [aiModes, setAiModes] = useState<AiMode[]>([]); const [aiMode, setAiMode] = useState('review'); const [aiQuestion, setAiQuestion] = useState(''); const [aiAvailable, setAiAvailable] = useState(false); const [aiStatus, setAiStatus] = useState(''); const [aiToken, setAiToken] = useState(''); const [aiBusy, setAiBusy] = useState(false); const [aiError, setAiError] = useState(''); const [reviews, setReviews] = useState<PageReview[]>([]); const aiAbort = useRef<AbortController | null>(null);
  const [aiProvider, setAiProvider] = useState<'codex' | 'cursor'>('codex'); const [aiProviders, setAiProviders] = useState({ codex: false, cursor: false }); const aiProviderName = aiProvider === 'cursor' ? 'Cursor' : 'Codex';
  const [chat, setChat] = useState<ChatMessage[]>([]); const [pendingQuestion, setPendingQuestion] = useState(''); const chatRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight; }, [chat, pendingQuestion, aiMode, aiEnabled]);
  useEffect(() => () => aiAbort.current?.abort(), []);
  useEffect(() => {
    if (!aiEnabled) return;
    const controller = new AbortController(); setAiStatus('Проверка доступности ИИ…'); setAiAvailable(false);
    fetch('/api/ai/status', { signal: controller.signal, cache: 'no-store' }).then(response => { if (!response.ok) throw new Error(); return response.json(); }).then(data => {
      if (!Array.isArray(data.modes) || !data.modes.length) throw new Error();
      setAiModes(data.modes); setAiMode(current => data.modes.some((mode: AiMode) => mode.id === current) ? current : data.modes[0].id);
      const available = data.providers ?? { codex: data.enabled === true, cursor: false }; setAiProviders(available); setAiProvider(current => available[current] ? current : available.codex ? 'codex' : available.cursor ? 'cursor' : current);
      setAiAvailable(data.enabled === true); setAiStatus(data.enabled ? '' : 'ИИ отключён на сервере. Настройте агента и токен доступа согласно README.');
    }).catch(() => { if (!controller.signal.aborted) setAiStatus('Сервер ИИ недоступен. Запустите Node.js-сервер доски.'); });
    return () => controller.abort();
  }, [aiEnabled]);
  const [color, setColor] = useState(colors[0]); const [highlighterColor, setHighlighterColor] = useState(highlighterColors[0]); const [width, setWidth] = useState(5); const [notice, setNotice] = useState('');
  const localFileRef = useRef<HTMLInputElement>(null); const fileRef = importRef ?? localFileRef; const imageRef = useRef<HTMLInputElement>(null); const bottomRef = useRef<HTMLDivElement>(null);
  const notify = (message: string) => { setNotice(message); window.setTimeout(() => setNotice(''), 3500); };

  useEffect(() => { if (!shared) onPagesChange(board.id, state.pages); }, [board.id, state.pages, onPagesChange, shared]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.code === 'KeyZ' || event.key.toLowerCase() === 'z')) { event.preventDefault(); dispatch({ type: event.shiftKey ? 'redo' : 'undo' }); }
      else if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.code === 'KeyY' || event.key.toLowerCase() === 'y')) { event.preventDefault(); dispatch({ type: 'redo' }); }
      else if (!event.ctrlKey && !event.metaKey && !event.altKey) { if (event.key.toLowerCase() === 'p') setTool('pen'); if (event.code === 'KeyH') setTool('highlighter'); if (event.key.toLowerCase() === 'e') setTool('eraser'); if (event.key.toLowerCase() === 't') setTool('text'); }
    };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  });
  async function reviewPage() {
    if (!aiToken.trim() || aiBusy) { if (!aiToken.trim()) setAiError('Введите токен проверки, заданный на сервере.'); return; }
    const mode = aiModes.find(item => item.id === aiMode); if (!mode || !aiAvailable) return;
    if (mode.question && !aiQuestion.trim()) { setAiError('Введите вопрос по листу.'); return; }
    const current = stateRef.current.pages.find(p => p.id === stateRef.current.current); if (!current) return;
    const area = aiUseSelection && selection?.pageId === current.id ? selection : null;
    const fingerprint = JSON.stringify(current); const question = aiQuestion.trim(); const history = mode.question ? chat.slice(-10) : []; const controller = new AbortController(); aiAbort.current = controller; setAiBusy(true); setAiError(''); if (mode.question) setPendingQuestion(question);
    try {
      const fullCanvas = await paintPage(current); const canvas = area ? cropSelection(fullCanvas, area) : fullCanvas;
      const response = await fetch('/api/ai/review', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${aiToken.trim()}` }, body: JSON.stringify({ provider: aiProvider, image: canvas.toDataURL('image/png'), mode: mode.id, question: mode.question ? question : undefined, history: mode.question ? history : undefined }), signal: controller.signal });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Не удалось выполнить проверку.');
      const latest = stateRef.current.pages.find(p => p.id === current.id);
      if (!latest || JSON.stringify(latest) !== fingerprint) { setAiError('Лист изменился во время проверки. Запустите её ещё раз.'); return; }
      if (area && JSON.stringify(selectionRef.current) !== JSON.stringify(area)) { setAiError('Выделение изменилось во время проверки. Запустите её ещё раз.'); return; }
      if (typeof result.summary !== 'string' || !result.summary.trim() || !Array.isArray(result.findings)) throw new Error('Получен некорректный ответ сервера.');
      if (mode.question) { setChat(previous => [...previous, { role: 'user', content: question }, { role: 'assistant', content: result.summary }]); setAiQuestion(''); }
      else setReviews(previous => [...previous.filter(r => r.pageId !== current.id), { pageId: current.id, fingerprint, scope: area, modeLabel: `${mode.label} · ${area ? 'выделенная область' : 'весь лист'}`, summary: result.summary, findings: area ? result.findings.map((finding: ReviewFinding) => mapSelectionFinding(finding, area, WIDTH, HEIGHT)) : result.findings }]);
    } catch (error) { if (!controller.signal.aborted) setAiError(error instanceof Error ? error.message : 'Не удалось выполнить проверку.'); }
    finally { if (aiAbort.current === controller) { aiAbort.current = null; setAiBusy(false); setPendingQuestion(''); } }
  }
  function editSelection(operation: 'duplicate' | 'delete' | 'resize', requestedFactor = 1, originalArea?: Selection) {
    const area = selectionRef.current; const current = area && stateRef.current.pages.find(p => p.id === area.pageId); if (!area || !current || (originalArea && JSON.stringify(originalArea) !== JSON.stringify(area))) return;
    const boxInside = (x: number, y: number, w: number, h: number) => [{x,y},{x:x+w,y},{x,y:y+h},{x:x+w,y:y+h}].every(p => containsPoint(area, p));
    const strokes = current.strokes.filter(stroke => stroke.points.every(p => containsPoint(area, p)));
    const objects = (current.objects ?? []).filter(o => boxInside(o.x, o.y, o.width, o.height));
    const texts = current.texts.filter(t => boxInside(t.x, t.y, TEXT_WIDTH * (t.scale ?? 1), textHeight(t)));
    if (!strokes.length && !objects.length && !texts.length) { notify('В выделении нет объектов целиком'); return; }
    const selectedStrokes = new Set(strokes), selectedObjects = new Set(objects), selectedTexts = new Set(texts);
    if (operation === 'delete') { dispatch({type:'change', page:{...current, strokes:current.strokes.filter(s => !selectedStrokes.has(s)), objects:(current.objects ?? []).filter(o => !selectedObjects.has(o)), texts:current.texts.filter(t => !selectedTexts.has(t))}}); setSelection(null); return; }
    if (operation === 'duplicate') {
      const dx = Math.min(30, WIDTH - area.x - area.width), dy = Math.min(30, HEIGHT - area.y - area.height);
      if (dx === 0 && dy === 0) { notify('Нет места для копии у края листа'); return; }
      dispatch({type:'change',page:{...current, strokes:[...current.strokes,...strokes.map(s => ({...s,id:id(),points:s.points.map(p => ({x:p.x+dx,y:p.y+dy}))}))], objects:[...(current.objects ?? []),...objects.map(o => ({...o,id:id(),x:o.x+dx,y:o.y+dy}))], texts:[...current.texts,...texts.map(t => ({...t,id:id(),x:t.x+dx,y:t.y+dy}))]}});
      setSelection({...area,x:area.x+dx,y:area.y+dy,polygon:area.polygon?.map(p=>({x:p.x+dx,y:p.y+dy}))}); return;
    }
    const minFactor = Math.max(4 / Math.min(area.width, area.height), ...texts.map(t => 0.1 / (t.scale ?? 1)));
    const maxFactor = Math.min((WIDTH-area.x)/area.width, (HEIGHT-area.y)/area.height, ...texts.map(t => 3/(t.scale ?? 1)));
    const factor = Math.max(minFactor, Math.min(requestedFactor, maxFactor));
    if (!Number.isFinite(factor) || minFactor > maxFactor || Math.abs(factor - 1) < 0.001) { notify('Достигнут предел размера'); return; }
    const point = (p: Point) => ({x:area.x+(p.x-area.x)*factor,y:area.y+(p.y-area.y)*factor});
    dispatch({type:'change',page:{...current, strokes:current.strokes.map(s => selectedStrokes.has(s) ? {...s,width:s.width*factor,points:s.points.map(point)} : s), objects:(current.objects ?? []).map(o => selectedObjects.has(o) ? {...o,...point(o),width:o.width*factor,height:o.height*factor,strokeWidth:o.strokeWidth*factor} : o), texts:current.texts.map(t => selectedTexts.has(t) ? {...t,...point(t),scale:(t.scale ?? 1)*factor} : t)}});
    setSelection({...area,width:area.width*factor,height:area.height*factor,polygon:area.polygon?.map(point)});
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
  function toggleAi() { if (aiEnabled) { aiAbort.current?.abort(); aiAbort.current = null; setAiBusy(false); setPendingQuestion(''); setAiError(''); } setAiEnabled(!aiEnabled); }
  async function exportPdf() {
    try {
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      for (const [index, p] of state.pages.entries()) { if (index) pdf.addPage('a4', 'portrait'); const image = await paintPage(p); pdf.addImage(image.toDataURL('image/png'), 'PNG', 0, 0, 210, 297); }
      const name = `${board.name.replace(/[\\/:*?"<>|]/g, '_')}.pdf`; if (isAndroid) await shareFile(name, pdf.output('blob')); else pdf.save(name); notify('PDF подготовлен');
    } catch { notify('Не удалось создать PDF'); }
  }
  async function exportJson() {
    const blob = new Blob([JSON.stringify(documentData(state.pages), null, 2)], { type: 'application/json' });
    if (isAndroid) { try { await shareFile('board.json', blob); } catch { notify('Не удалось передать файл'); } return; }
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
  const pasteCount = useRef(0);
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const target = event.target;
      const editing = target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement);
      const clipboard = event.clipboardData; if (!clipboard) return;
      const text = clipboard.getData('text/plain');
      const imageItem = Array.from(clipboard.items).find(item => item.kind === 'file' && item.type.startsWith('image/'));
      // Native text paste must reach an active input even when the clipboard also contains an image.
      if (editing && (text || !(target instanceof HTMLTextAreaElement))) return;
      if (imageItem && (!text || (tool !== 'text' && tool !== 'formula'))) {
        const file = imageItem.getAsFile(); if (file) { event.preventDefault(); void addImage(file, stateRef.current.current); }
        return;
      }
      if (editing || !text) return;
      const current = stateRef.current;
      const candidates = Array.from(document.querySelectorAll<HTMLElement>('.page-sheet[data-page-id]')).map(sheet => {
        const canvas = sheet.querySelector('canvas'); const rect = canvas?.getBoundingClientRect();
        const visibleWidth = rect ? Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0)) : 0;
        const visibleHeight = rect ? Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0)) : 0;
        return { id: sheet.dataset.pageId, rect, area: visibleWidth * visibleHeight };
      }).filter(item => item.area > 0 && current.pages.some(p => p.id === item.id));
      const visible = candidates.sort((a, b) => b.area - a.area)[0];
      const targetPage = current.pages.find(p => p.id === visible?.id) ?? current.pages.find(p => p.id === current.current); if (!targetPage) return;
      let x = 40, y = 40;
      if (visible?.rect) { const r = visible.rect; const offset = (pasteCount.current++ % 8) * 24;
        x = Math.max(0, Math.min(WIDTH - TEXT_WIDTH, ((Math.max(r.left, 0) + Math.min(r.right, window.innerWidth)) / 2 - r.left) * WIDTH / r.width - TEXT_WIDTH / 2 + offset));
        y = Math.max(0, Math.min(HEIGHT - TEXT_HEIGHT, ((Math.max(r.top, 0) + Math.min(r.bottom, window.innerHeight)) / 2 - r.top) * HEIGHT / r.height - TEXT_HEIGHT / 2 + offset));
      }
      event.preventDefault();
      const block: TextBlock = { id: id(), x, y, text: text.replace(/\r\n?/g, '\n'), color, ...(tool === 'formula' || isLatex(text) ? { kind: 'latex' as const } : {}) };
      dispatch({ type: 'insert-text', pageId: targetPage.id, block });
    };
    window.addEventListener('paste', paste); return () => window.removeEventListener('paste', paste);
  }, [page, color, tool]);
  function clear() { if ((page.strokes.length || page.texts.length || page.objects?.length) && window.confirm('Очистить активный лист?')) dispatch({ type: 'change', page: { ...page, strokes: [], texts: [], objects: [] } }); }
  return <>
    <div className="editor-heading"><div><div className="eyebrow">ВАШЕ ПРОСТРАНСТВО</div><h1>{board.name} <span>✳</span></h1><p>Листы расположены друг за другом — прокрутите вниз.</p>{shareLink && <p>Общая доска · <button className="copy-link" onClick={() => { navigator.clipboard?.writeText(shareLink).then(() => notify('Ссылка скопирована')).catch(() => window.prompt('Ссылка для совместной работы:', shareLink)); if (!navigator.clipboard) window.prompt('Ссылка для совместной работы:', shareLink); }}>Скопировать ссылку</button></p>}</div><button className="export" onClick={exportPdf}><Download size={17}/> Экспорт в PDF</button></div>
    <div className="ruling-control"><label htmlFor="sheet-ruling">Линовка всех листов</label><select id="sheet-ruling" value={state.pages.every(p => (p.ruling ?? 'dots') === (state.pages[0].ruling ?? 'dots')) ? (state.pages[0].ruling ?? 'dots') : 'mixed'} onChange={event => dispatch({ type: 'ruling', ruling: event.target.value as Ruling })}><option value="mixed" disabled>Разная</option><option value="blank">Чистый лист</option><option value="grid">В клетку</option><option value="dots">В точку</option><option value="lines">В линейку</option></select></div>
    <div className="editor" style={{ '--zoom-factor': zoom / 100 } as React.CSSProperties}><aside className="toolbar" aria-label="Инструменты рисования">
      <button className={'tool ' + (tool === 'select' ? 'active' : '')} onClick={() => setTool('select')} title="Выбрать и переместить объект" aria-label="Выбрать объект" aria-pressed={tool === 'select'}><SelectIcon size={21}/></button>
      <button className={'tool ' + (tool === 'area' ? 'active' : '')} onClick={() => setTool('area')} title="Выделить область" aria-label="Выделить область" aria-pressed={tool === 'area'}><Scan size={21}/></button>
      <button className={'tool ' + (tool === 'lasso' ? 'active' : '')} onClick={() => setTool('lasso')} title="Выделить произвольную область" aria-label="Выделить произвольную область" aria-pressed={tool === 'lasso'}><LassoSelect size={21}/></button>
      <button className={'tool ' + (tool === 'pen' ? 'active' : '')} onClick={() => setTool('pen')} title="Ручка (P)" aria-label="Ручка" aria-pressed={tool === 'pen'}><PenLine size={21}/></button>
      <button className={'tool ' + (tool === 'highlighter' ? 'active' : '')} onClick={() => setTool('highlighter')} title="Текстовыделитель (H)" aria-label="Текстовыделитель" aria-pressed={tool === 'highlighter'}><Highlighter size={21}/></button>
      <button className={'tool ' + (tool === 'eraser' ? 'active' : '')} onClick={() => setTool('eraser')} title="Ластик (E)" aria-label="Ластик" aria-pressed={tool === 'eraser'}><Eraser size={21}/></button>
      <button className={'tool ' + (tool === 'line' ? 'active' : '')} onClick={() => setTool('line')} title="Линия" aria-label="Линия" aria-pressed={tool === 'line'}><Minus size={21}/></button>
      <button className={'tool ' + (tool === 'rect' ? 'active' : '')} onClick={() => setTool('rect')} title="Прямоугольник" aria-label="Прямоугольник" aria-pressed={tool === 'rect'}><Square size={21}/></button>
      <button className={'tool ' + (tool === 'ellipse' ? 'active' : '')} onClick={() => setTool('ellipse')} title="Эллипс" aria-label="Эллипс" aria-pressed={tool === 'ellipse'}><Circle size={21}/></button>
      <button className="tool" onClick={addPythonCell} title="Добавить ячейку Python" aria-label="Добавить ячейку Python"><Code2 size={21}/></button>
      <button className="tool" onClick={() => setGraphOpen(true)} title="Построить график" aria-label="Построить график"><ChartNoAxesCombined size={21}/></button>
      <button className="tool" onClick={() => imageRef.current?.click()} title="Вставить изображение" aria-label="Вставить изображение"><ImagePlus size={21}/></button><input ref={imageRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={insertImage}/>
      <button className={'tool ' + (tool === 'formula' ? 'active' : '')} onClick={() => setTool('formula')} title="Формула LaTeX" aria-label="Формула LaTeX" aria-pressed={tool === 'formula'}><Sigma size={21}/></button>
      <button className={'tool ' + (tool === 'text' ? 'active' : '')} onClick={() => setTool('text')} title="Текст (T)" aria-label="Текст" aria-pressed={tool === 'text'}><Type size={21}/></button><div className="tool-divider"/>
      <button className="tool" onClick={() => dispatch({ type: 'undo' })} disabled={shared ? !shared.undo.canUndo() : !state.past.length} title="Отменить (Ctrl+Z)" aria-label="Отменить"><Undo2 size={20}/></button><button className="tool" onClick={() => dispatch({ type: 'redo' })} disabled={shared ? !shared.undo.canRedo() : !state.future.length} title="Повторить (Ctrl+Shift+Z)" aria-label="Повторить"><Redo2 size={20}/></button><div className="tool-divider"/>
      {!isAndroid && <button className={"tool " + (aiEnabled ? "active" : "")} onClick={toggleAi} aria-label={aiEnabled ? "Выключить режим ИИ" : "Включить режим ИИ"} title={aiEnabled ? "Выключить режим ИИ" : "Включить режим ИИ"} aria-pressed={aiEnabled}><Sparkles size={20}/></button>}
      <button className="tool fullscreen-pdf" onClick={exportPdf} title="Экспорт в PDF" aria-label="Экспорт в PDF"><Download size={20}/></button>
      <button className="tool delete" onClick={clear} disabled={!page.strokes.length && !page.texts.length && !page.objects?.length} title="Очистить активный лист" aria-label="Очистить активный лист"><Trash2 size={20}/></button></aside>
      <div className="board-wrap">{aiEnabled && <section className="ai-panel" aria-label="Работа с ИИ"><div className="ai-panel-header"><strong>Работа с ИИ</strong><button onClick={toggleAi}>Выключить</button></div><label>Агент <select value={aiProvider} disabled={aiBusy || !aiAvailable} onChange={event => { setAiProvider(event.target.value as 'codex' | 'cursor'); setChat([]); setReviews([]); setAiError(''); }}><option value="codex" disabled={!aiProviders.codex}>Codex{!aiProviders.codex ? ' (отключён)' : ''}</option><option value="cursor" disabled={!aiProviders.cursor}>Cursor{!aiProviders.cursor ? ' (отключён)' : ''}</option></select></label><p>{aiProviderName} получит изображение активного листа или выбранной области. Ответы и замечания могут содержать ошибки.</p>{selection?.pageId === page.id ? <label className="ai-scope"><input type="checkbox" checked={aiUseSelection} onChange={event => setAiUseSelection(event.target.checked)} disabled={aiBusy}/> Анализировать только выделенную область</label> : <p>Будет проанализирован весь активный лист. Чтобы выбрать часть, используйте прямоугольное или свободное выделение.</p>}{aiStatus && <p role="status">{aiStatus}</p>}<div className="ai-tabs" role="group" aria-label="Режим ИИ"><button type="button" className={aiMode !== 'question' ? 'selected' : ''} disabled={aiBusy || !aiModes.length} onClick={() => { setAiMode('review'); setAiError(''); }}>Проверка и действия</button><button type="button" className={aiMode === 'question' ? 'selected' : ''} disabled={aiBusy || !aiModes.some(mode => mode.id === 'question')} onClick={() => { setAiMode('question'); setAiError(''); }}>Чат</button></div><label>Токен проверки <input type="password" value={aiToken} onChange={e => setAiToken(e.target.value)} autoComplete="off" placeholder="Токен сервера"/></label>{aiMode === 'question' ? <div className="ai-chat"><div className="ai-chat-toolbar"><strong>Диалог с {aiProviderName}</strong><button type="button" disabled={aiBusy || !chat.length} onClick={() => { setChat([]); setAiError(''); }}>Очистить чат</button></div><div className="ai-chat-messages" ref={chatRef} role="log" aria-label="История чата" aria-live="polite">{!chat.length && !pendingQuestion && <p className="ai-chat-empty">Задайте вопрос о листе или выделенной области.</p>}{chat.map((message, index) => <div key={index} className={'ai-message ' + message.role}><strong>{message.role === 'user' ? 'Вы' : aiProviderName}</strong><p>{message.content}</p></div>)}{pendingQuestion && <><div className="ai-message user"><strong>Вы</strong><p>{pendingQuestion}</p></div><div className="ai-chat-thinking">{aiProviderName} отвечает…</div></>}</div><form onSubmit={event => { event.preventDefault(); void reviewPage(); }}><label htmlFor="ai-chat-input">Ваш вопрос</label><textarea id="ai-chat-input" value={aiQuestion} onChange={e => setAiQuestion(e.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void reviewPage(); } }} maxLength={1000} rows={3} placeholder="Например: объясни второй шаг решения" disabled={aiBusy}/><div className="ai-chat-send"><small>Enter — отправить · Shift+Enter — новая строка</small><button className="ai-review-button" type="submit" disabled={aiBusy || !aiAvailable || !aiQuestion.trim()}>{aiBusy ? `${aiProviderName} работает…` : 'Отправить'}</button></div></form></div> : <><label>Действие <select value={aiMode} onChange={e => setAiMode(e.target.value)} disabled={!aiModes.length || aiBusy}>{aiModes.filter(mode => !mode.question).map(mode => <option key={mode.id} value={mode.id}>{mode.label}</option>)}</select></label>{aiModes.find(mode => mode.id === aiMode)?.description && <p>{aiModes.find(mode => mode.id === aiMode)?.description}</p>}<button className="ai-review-button" disabled={aiBusy || !aiAvailable} onClick={reviewPage}>{aiBusy ? `${aiProviderName} работает…` : selection?.pageId === page.id && aiUseSelection ? 'Выполнить для выделенной области' : 'Выполнить для активного листа'}</button></>}{aiError && <p role="alert" className="ai-error">{aiError}</p>}{aiMode !== 'question' && reviews.filter(r => reviewMatches(r, page)).map(r => <div key={r.pageId} className="ai-results"><strong>{r.modeLabel}</strong><p>{r.summary}</p>{r.findings.length > 0 && <ol>{r.findings.map((f, i) => <li key={i}>{f.message}</li>)}</ol>}</div>)}{aiMode !== 'question' && reviews.some(r => r.pageId === page.id && !reviewMatches(r, page)) && <p>Лист или выделение изменились после работы ИИ. Запустите действие снова.</p>}</section>}<div className="settings">{isAndroid && <button type="button" className={"stylus-toggle " + (stylusOnly ? "active" : "")} aria-pressed={stylusOnly} onClick={() => setStylusOnly(value => !value)} title="Игнорировать прикосновения к листу"><PenLine size={16}/> Только стилус {stylusOnly ? "вкл." : "выкл."}</button>}<div className="setting"><span className="setting-label">ЦВЕТ</span><div className="swatches">{(tool === 'highlighter' ? highlighterColors : colors).map(c => <button key={c} aria-label={`Цвет ${c}`} aria-pressed={(tool === 'highlighter' ? highlighterColor : color) === c} onClick={() => tool === 'highlighter' ? setHighlighterColor(c) : setColor(c)} className={'swatch ' + ((tool === 'highlighter' ? highlighterColor : color) === c ? 'selected' : '')} style={{ '--swatch': c } as React.CSSProperties}><span/></button>)}</div></div><div className="settings-divider"/><div className="setting size-setting"><label className="setting-label" htmlFor="size">ТОЛЩИНА</label><div className="size-control"><span className="size-dot small"/><input id="size" type="range" min="2" max="20" value={width} onChange={e => setWidth(Number(e.target.value))}/><span className="size-dot large"/><span className="size-value">{tool === 'highlighter' ? width * 5 : width} px</span></div></div></div>
        {state.pages.map((p, index) => <PageView key={p.id} stylusOnly={stylusOnly} page={p} index={index} count={state.pages.length} selected={p.id === page.id} selection={selection} onSelection={setSelection} runPython={runPython} stopPython={stopPython} pythonRunning={pythonRunning} pythonProgress={pythonProgress} onResizeSelection={(area, factor) => editSelection('resize', factor, area)} review={aiEnabled ? reviews.find(r => reviewMatches(r, p)) : undefined} tool={tool} color={tool === 'highlighter' ? highlighterColor : color} width={width} dispatch={dispatch}/>)}
        <div ref={bottomRef}><button className="add-sheet" onClick={() => { dispatch({ type: 'add' }); window.setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 50); }}><Plus size={18}/> Добавить лист A4</button></div>
        <div className="data-actions"><button onClick={exportJson}><FileJson size={16}/> Скачать JSON</button><button onClick={() => fileRef.current?.click()}><Upload size={16}/> Загрузить JSON</button><input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={importJson}/><span>Для сохранения и обработки данных доски</span></div>
      </div></div>{selection && <div className="selection-actions" role="group" aria-label="Выделенная область"><span>{selection.pageId === page.id ? "Область выделена" : "Область на другом листе"}</span><button onClick={() => setPins(items => [...items, { id: id(), area: selection, offset: (items.length % 6) * 30 }])} title="Закрепить выделенную область наверху">Закрепить</button><button onClick={() => editSelection('duplicate')} title="Создать копии объектов на листе">Дублировать</button><button onClick={() => editSelection('delete')} title="Удалить выделенные объекты">Удалить</button><button onClick={copySelection} title="Скопировать как PNG"><Copy size={16}/> Скопировать</button><button onClick={downloadSelection} title="Скачать как PNG"><Download size={16}/> Скачать</button><button onClick={() => setSelection(null)}>Снять</button></div>}{pins.map(pin => { const pinnedPage = state.pages.find(p => p.id === pin.area.pageId); return pinnedPage ? <PinnedFragment key={pin.id} pin={pin} page={pinnedPage} onClose={() => setPins(items => items.filter(item => item.id !== pin.id))} onRaise={() => setPins(items => { const i = items.findIndex(item => item.id === pin.id); return i < 0 || i === items.length - 1 ? items : [...items.slice(0, i), ...items.slice(i + 1), items[i]]; })}/> : null; })}{graphOpen && <GraphEditor onClose={() => setGraphOpen(false)} onInsert={(src, w, h) => { const target = stateRef.current.current; dispatch({ type: 'insert-object', pageId: target, object: { id: id(), kind: 'image', x: (WIDTH - w) / 2, y: (HEIGHT - h) / 2, width: w, height: h, color: '#000000', strokeWidth: 1, src } }); setTool('select'); setGraphOpen(false); }}/>} {!isAndroid && !aiEnabled && <button className="ai-launch" onClick={toggleAi} aria-label="Открыть ИИ"><Sparkles size={17}/> ИИ</button>}<div className="zoom-controls" role="group" aria-label="Масштаб доски"><button onClick={() => changeZoom(zoom - 25)} disabled={zoomLocked || zoom <= 50} title="Уменьшить" aria-label="Уменьшить"><Minus size={17}/></button><button className="zoom-value" onClick={() => changeZoom(100)} disabled={zoomLocked} title="Вернуть масштаб 100%" aria-label={`Масштаб ${zoom} процентов, вернуть 100 процентов`}>{zoom}%</button><button onClick={() => changeZoom(zoom + 25)} disabled={zoomLocked || zoom >= 250} title="Увеличить" aria-label="Увеличить"><Plus size={17}/></button><span className="zoom-separator"/><button className={zoomLocked ? 'zoom-lock active' : 'zoom-lock'} onClick={() => setZoomLocked(!zoomLocked)} aria-pressed={zoomLocked} aria-label={zoomLocked ? 'Разблокировать масштаб' : 'Зафиксировать масштаб'} title={zoomLocked ? 'Разблокировать масштаб' : 'Зафиксировать масштаб'}>{zoomLocked ? <Lock size={16}/> : <Unlock size={16}/>}</button></div><footer>Создавайте свободно. Всё сохраняется в этом браузере.</footer>{notice && <div className="toast" role="status">{notice}</div>}</>;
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
type SharedEntry = { room: string; name: string; folderId?: string; serverUrl?: string };
type BoardFolder = { id: string; name: string };
const FOLDERS_KEY = 'onlineboard-folders-v1';
function readFolders(): BoardFolder[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(FOLDERS_KEY) || '[]'); return Array.isArray(value) ? value.filter(v => v && typeof v.id === 'string' && v.id && typeof v.name === 'string' && v.name.trim()) : []; } catch { return []; }
}
const SHARED_KEY = 'onlineboard-shared-list-v1';
function readShared(): SharedEntry[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(SHARED_KEY) || '[]'); return Array.isArray(value) ? value.filter(v => v && typeof v.name === 'string' && typeof v.room === 'string' && /^[a-f0-9-]{36}$/.test(v.room)) : []; } catch { return []; }
}
function BoardPreview({ board, anchor }: { board: Board; anchor: DOMRect }) {
  const [image, setImage] = useState('');
  const [failed, setFailed] = useState(false);
  const firstPage = board.pages[0];
  useEffect(() => {
    let cancelled = false;
    setImage(''); setFailed(false);
    paintPage(firstPage).then(source => {
      if (cancelled) return;
      const thumbnail = document.createElement('canvas'); thumbnail.width = 220; thumbnail.height = Math.round(220 * HEIGHT / WIDTH);
      const context = thumbnail.getContext('2d'); if (!context) throw new Error('Canvas unavailable');
      context.drawImage(source, 0, 0, thumbnail.width, thumbnail.height);
      setImage(thumbnail.toDataURL('image/png'));
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [firstPage]);
  const width = Math.min(220, window.innerWidth - 16);
  const left = anchor.right + 8 + width <= window.innerWidth ? anchor.right + 8 : Math.max(8, anchor.left - width - 8);
  const top = Math.max(8, Math.min(anchor.top, window.innerHeight - Math.min(360, window.innerHeight - 16) - 8));
  return <div className="board-preview" role="tooltip" style={{ left, top, width }}><strong>{board.name}</strong><span>Первый лист</span>{image ? <img src={image} alt=""/> : <div className="board-preview-loading">{failed ? 'Не удалось загрузить превью' : 'Загрузка…'}</div>}</div>;
}
function App() {
  const [boards, setBoards] = useState<Board[]>(readBoards); const [selected, setSelected] = useState(() => boards[0].id); const [saved, setSaved] = useState(true);
  const [folders, setFolders] = useState<BoardFolder[]>(readFolders); const [folder, setFolder] = useState(''); const [uploading, setUploading] = useState(false);
  useEffect(() => { try { localStorage.setItem(FOLDERS_KEY, JSON.stringify(folders)); } catch { /* The current session remains usable. */ } }, [folders]);
  const boardImportRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ id: string; anchor: DOMRect } | null>(null);
  useEffect(() => { const dismiss = () => setPreview(null); window.addEventListener('scroll', dismiss, true); window.addEventListener('resize', dismiss); return () => { window.removeEventListener('scroll', dismiss, true); window.removeEventListener('resize', dismiss); }; }, []);
  const [sharedBoards, setSharedBoards] = useState<SharedEntry[]>(readShared);
  const [boardForm, setBoardForm] = useState<'create' | 'rename' | null>(null);
  const [boardName, setBoardName] = useState('');
  const [boardSearch, setBoardSearch] = useState('');
  const rememberShared = useCallback((room: string, name: string, folderId?: string) => setSharedBoards(items => items.some(item => item.room === room && !item.serverUrl) ? items : [...items, { room, name, folderId }]), []);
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
  function startCreate() { setBoardName(''); setBoardForm('create'); }
  function saveBoardName(event: React.FormEvent) { event.preventDefault(); const name = boardName.trim(); if (!name) return; if (boardForm === 'create') { const next: Board = { id: id(), name, pages: [newPage()], ...(folder ? { folderId: folder } : {}) }; setBoards(items => [...items, next]); setSelected(next.id); setBoardSearch(''); } else if (boardForm === 'rename') { setBoards(items => items.map(item => item.id === board.id ? { ...item, name } : item)); } setBoardForm(null); setBoardName(''); }
  function createFolder() { const name = window.prompt('Название папки:')?.trim(); if (!name) return; const next = { id: id(), name: name.slice(0, 100) }; setFolders(items => [...items, next]); setFolder(next.id); setBoardForm(null); }
  function renameFolder() { const current = folders.find(item => item.id === folder); if (!current) return; const name = window.prompt('Новое название папки:', current.name)?.trim(); if (name) setFolders(items => items.map(item => item.id === folder ? { ...item, name: name.slice(0, 100) } : item)); }
  function deleteFolder() { const current = folders.find(item => item.id === folder); if (!current || !window.confirm(`Удалить папку «${current.name}»? Доски останутся в разделе «Без папки».`)) return; setBoards(items => items.map(item => item.folderId === folder ? { ...item, folderId: undefined } : item)); setSharedBoards(items => items.map(item => item.folderId === folder ? { ...item, folderId: undefined } : item)); setFolders(items => items.filter(item => item.id !== folder)); setFolder(''); }
  async function connectServer() { const value = window.prompt('Адрес сервера или ссылка на общую доску (http:// или https://):'); if (!value) return; try { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); await Browser.open({ url: url.href }); } catch { window.alert('Введите корректный адрес сервера, например http://192.168.1.10:3000'); } }
  async function uploadBoard() {
    const value = window.prompt('Адрес сервера для передачи выбранной доски (http:// или https://):'); if (!value) return;
    let base: URL; try { base = new URL(value); if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error(); } catch { window.alert('Введите корректный адрес сервера, например http://192.168.1.10:3000'); return; }
    setUploading(true);
    try {
      const bytes = encodeBoard(board); let binary = ''; for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      const response = await CapacitorHttp.post({ url: new URL('/api/boards/upload', base).href, headers: { 'Content-Type': 'application/json' }, data: { update: btoa(binary) }, connectTimeout: 15000, readTimeout: 30000 });
      const result = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
      if (response.status !== 201 || typeof result?.room !== 'string' || !/^[a-f0-9-]{36}$/.test(result.room)) throw new Error();
      const url = new URL('/', base); url.searchParams.set('room', result.room);
      flushSync(() => setSharedBoards(items => [...items, { room: result.room, name: board.name, folderId: board.folderId, serverUrl: url.origin }]));
      try { await Browser.open({ url: url.href }); } catch { window.alert('Доска передана на сервер и добавлена в список совместных досок, но открыть браузер не удалось.'); }
    } catch { window.alert('Не удалось передать доску. Проверьте адрес, подключение и что сервер обновлён и запущен. Локальная доска сохранена.'); }
    finally { setUploading(false); }
  }
  function shareBoard() { const room = roomId(); rememberShared(room, board.name, board.folderId); const url = new URL(location.href); url.search = ''; url.hash = ''; url.searchParams.set('room', room); history.pushState(null, '', url); setSharedSession({ room, seed: board }); }
  function openShared(entry: SharedEntry) { if (entry.serverUrl) { try { const url = new URL(entry.serverUrl); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); url.pathname = '/'; url.search = ''; url.searchParams.set('room', entry.room); void Browser.open({ url: url.href }); } catch { window.alert('Адрес сервера некорректен.'); } return; } const url = new URL(location.href); url.search = ''; url.hash = ''; url.searchParams.set('room', entry.room); history.pushState(null, '', url); setSharedSession({ room: entry.room }); }
  function renameShared(entry: SharedEntry) { const name = window.prompt('Название общей доски в вашем списке:', entry.name)?.trim(); if (name) setSharedBoards(items => items.map(item => item.room === entry.room ? { ...item, name } : item)); }
  function forgetShared(entry: SharedEntry) { if (window.confirm(`Убрать «${entry.name}» из списка? Сама доска на сервере сохранится.`)) setSharedBoards(items => items.filter(item => item.room !== entry.room)); }
  function renameBoard() { setBoardName(board.name); setBoardForm('rename'); }
  function deleteBoard() { if (boards.length <= 1 || !window.confirm(`Удалить доску «${board.name}» со всеми листами?`)) return; const remaining = boards.filter(b => b.id !== board.id); setBoards(remaining); setSelected(remaining[0].id); window.scrollTo({ top: 0 }); }
  const folderOf = (folderId?: string) => folderId && folders.some(item => item.id === folderId) ? folderId : '';
  const inView = (name: string, folderId?: string) => folderOf(folderId) === folder && name.toLocaleLowerCase().includes(boardSearch.trim().toLocaleLowerCase());
  const boardInFolder = folderOf(board.folderId) === folder;
  function chooseFolder(target: string) { setFolder(target); setBoardForm(null); setPreview(null); const first = boards.find(item => folderOf(item.folderId) === target); if (first) setSelected(first.id); }
  return <div className={"app " + (fullscreen ? "focus-mode" : "")}><button className="fullscreen-toggle" onClick={toggleFullscreen} title={fullscreen ? "Выйти из полноэкранного режима (Esc)" : "Полноэкранный режим"} aria-label={fullscreen ? "Выйти из полноэкранного режима" : "Полноэкранный режим"}>{fullscreen ? <Minimize2 size={20}/> : <Maximize2 size={20}/>}<span>{fullscreen ? "Выйти" : "На весь экран"}</span></button><header className="topbar"><div className="brand"><div className="brand-icon"><span></span><span></span><span></span><span></span></div><strong>доска<span>.</span></strong><div className="divider"/><div className="board-title"><b>Мои доски</b><small>Личное пространство</small></div></div><span className={'save-status ' + (saved ? '' : 'error')}><Check size={14}/>{saved ? 'Сохранено локально' : 'Не удалось сохранить'}</span></header>
    <main className="workspace">{sharedSession ? <SharedBoard key={sharedSession.room} room={sharedSession.room} seed={sharedSession.seed} onRemember={rememberShared}/> : <><section className="board-library" aria-label="Мои доски">
      <div className="library-header"><div><span className="library-kicker">ВАШЕ ПРОСТРАНСТВО</span><h2>Мои доски <span>{boards.length}</span></h2><p>Выберите доску или создайте новую</p></div><div className="library-primary-actions"><button className="library-import" disabled={!boardInFolder} onClick={() => boardImportRef.current?.click()} title="Загрузить JSON в выбранную доску"><Upload size={17}/> Загрузить доску</button><button className="library-create" onClick={startCreate}><Plus size={17}/> Новая доска</button></div></div>
      <nav className="folder-nav" aria-label="Папки досок"><div className="folder-list"><button type="button" className={!folder ? 'active' : ''} aria-pressed={!folder} onClick={() => chooseFolder('')}>Без папки</button>{folders.map(item => <button type="button" key={item.id} className={folder === item.id ? 'active' : ''} aria-pressed={folder === item.id} onClick={() => chooseFolder(item.id)}>{item.name}</button>)}</div><div className="folder-actions"><button type="button" onClick={createFolder}>+ Папка</button>{folder && <><button type="button" onClick={renameFolder}>Переименовать папку</button><button type="button" onClick={deleteFolder}>Удалить папку</button></>}</div></nav>
      {boardForm && <form className="board-name-form" onSubmit={saveBoardName} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setBoardForm(null); } }}><label htmlFor="board-name">{boardForm === 'create' ? 'Название новой доски' : 'Название доски'}</label><div><input id="board-name" value={boardName} onChange={event => setBoardName(event.target.value)} placeholder="Например, Математика" maxLength={100} autoFocus required/><button type="submit" disabled={!boardName.trim()}>{boardForm === 'create' ? 'Создать доску' : 'Сохранить'}</button><button type="button" className="form-cancel" onClick={() => setBoardForm(null)}>Отмена</button></div></form>}
      {boards.length > 5 && <label className="board-search"><span>Поиск доски</span><input value={boardSearch} onChange={event => setBoardSearch(event.target.value)} placeholder="Найти по названию"/></label>}
      <div className="board-cards">{boards.filter(item => inView(item.name, item.folderId)).map(item => <button key={item.id} className={'board-card ' + (item.id === board.id ? 'is-active' : '')} aria-pressed={item.id === board.id} onPointerEnter={event => { if (event.pointerType === 'mouse' || (event.pointerType === 'pen' && event.buttons === 0)) setPreview({ id: item.id, anchor: event.currentTarget.getBoundingClientRect() }); }} onPointerLeave={() => setPreview(current => current?.id === item.id ? null : current)} onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setPreview({ id: item.id, anchor: event.currentTarget.getBoundingClientRect() }); }} onBlur={() => setPreview(current => current?.id === item.id ? null : current)} onClick={() => { setSelected(item.id); setBoardForm(null); setPreview(null); }}><span className="board-card-icon" aria-hidden="true"><span/></span><span className="board-card-text"><strong>{item.name}</strong><small>{item.pages.length} {item.pages.length % 10 === 1 && item.pages.length % 100 !== 11 ? 'лист' : item.pages.length % 10 >= 2 && item.pages.length % 10 <= 4 && (item.pages.length % 100 < 12 || item.pages.length % 100 > 14) ? 'листа' : 'листов'}</small></span>{item.id === board.id && <Check size={17} className="board-card-check"/>}</button>)}</div>
      {preview && (() => { const target = boards.find(item => item.id === preview.id); return target ? <BoardPreview key={target.id} board={target} anchor={preview.anchor}/> : null; })()}
      {!boards.some(item => inView(item.name, item.folderId)) && <p className="board-empty">В этой папке нет подходящих локальных досок</p>}
      {boardInFolder && <div className="library-actions"><span>Выбрана: <strong>{board.name}</strong></span><div>{isAndroid ? <><button onClick={connectServer}>Подключиться к серверу</button><button onClick={uploadBoard} disabled={uploading}>{uploading ? 'Передаём доску…' : 'Передать доску на сервер'}</button></> : <button onClick={shareBoard}>Открыть совместный доступ</button>}<label className="folder-move">Папка <select aria-label="Папка выбранной доски" value={folderOf(board.folderId)} onChange={event => { const destination = event.target.value; setBoards(items => items.map(item => item.id === board.id ? { ...item, folderId: destination || undefined } : item)); setFolder(destination); }}><option value="">Без папки</option>{folders.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><button onClick={renameBoard}>Переименовать</button><button className="library-delete" onClick={deleteBoard} disabled={boards.length === 1}>Удалить</button></div></div>}
      </section>{sharedBoards.some(entry => inView(entry.name, entry.folderId)) && <section className="shared-list" aria-label="Совместные доски"><h2>Совместные доски</h2>{sharedBoards.filter(entry => inView(entry.name, entry.folderId)).map(entry => <div className="shared-item" key={entry.room}><button className="shared-open" onClick={() => openShared(entry)}>{entry.name}</button><label className="folder-move">Папка <select aria-label={`Папка общей доски ${entry.name}`} value={folderOf(entry.folderId)} onChange={event => { const destination = event.target.value; setSharedBoards(items => items.map(item => item.room === entry.room && item.serverUrl === entry.serverUrl ? { ...item, folderId: destination || undefined } : item)); }}><option value="">Без папки</option>{folders.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><button onClick={() => renameShared(entry)} aria-label={`Переименовать ${entry.name} в списке`}>Переименовать</button><button onClick={() => forgetShared(entry)} aria-label={`Убрать ${entry.name} из списка`}>Убрать</button></div>)}</section>}{boardInFolder && <Editor key={board.id} board={board} onPagesChange={onPagesChange} importRef={boardImportRef}/>}</>}</main></div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
