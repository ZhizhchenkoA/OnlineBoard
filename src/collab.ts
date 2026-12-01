import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import type { Board, Page, Stroke, TextBlock, BoardObject } from './main';

const LOCAL = Symbol('board-edit');
const makeId = () => { const bytes = crypto.getRandomValues(new Uint8Array(16)); return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); };
type SharedPage = Y.Map<unknown>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function maps(page: SharedPage) {
  return { strokes: page.get('strokes') as Y.Array<Stroke>, texts: page.get('texts') as Y.Map<TextBlock>, objects: page.get('objects') as Y.Map<BoardObject> };
}
function makePage(page: Page): SharedPage {
  const result = new Y.Map<unknown>();
  const strokes = new Y.Array<Stroke>(); const texts = new Y.Map<TextBlock>(); const objects = new Y.Map<BoardObject>();
  if (page.ruling) result.set('ruling', page.ruling);
  result.set('strokes', strokes); result.set('texts', texts); result.set('objects', objects);
  strokes.push(page.strokes.map(s => ({ ...s, id: s.id || makeId() })));
  page.texts.forEach(t => texts.set(t.id, t)); (page.objects ?? []).forEach(o => objects.set(o.id, o));
  return result;
}
export function encodeBoard(board: Board): Uint8Array {
  const doc = new Y.Doc();
  try {
    doc.transact(() => {
      doc.getMap<string>('meta').set('name', board.name);
      const pages = doc.getMap<SharedPage>('pages'), order = doc.getArray<string>('page-order');
      for (const page of board.pages) { pages.set(page.id, makePage(page)); order.push([page.id]); }
    });
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}
export class Collaboration {
  readonly doc = new Y.Doc();
  readonly order = this.doc.getArray<string>('page-order');
  readonly pages = this.doc.getMap<SharedPage>('pages');
  readonly meta = this.doc.getMap<string>('meta');
  readonly undo = new Y.UndoManager([this.order, this.pages], { trackedOrigins: new Set([LOCAL]), captureTimeout: 0 });
  readonly provider: WebsocketProvider;
  constructor(room: string, seed?: Board) {
    if (seed) this.doc.transact(() => {
      this.meta.set('name', seed.name);
      for (const page of seed.pages) { this.pages.set(page.id, makePage(page)); this.order.push([page.id]); }
    }, 'seed');
    const override = import.meta.env?.VITE_COLLAB_WS_URL as string | undefined;
    const server = override || `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/collab`;
    this.provider = new WebsocketProvider(server.replace(/\/$/, ''), room, this.doc);
  }
  snapshot(): Board | null {
    const pages = this.order.toArray().map(id => {
      const page = this.pages.get(id); if (!page) return null;
      const data = maps(page); if (!data.strokes || !data.texts || !data.objects) return null;
      return { id, ...(page.get('ruling') ? { ruling: page.get('ruling') as Page['ruling'] } : {}), strokes: data.strokes.toArray(), texts: Array.from(data.texts.values()), objects: Array.from(data.objects.values()) };
    }).filter((p): p is NonNullable<typeof p> => p !== null);
    return pages.length ? { id: 'shared', name: this.meta.get('name') || 'Общая доска', pages } : null;
  }
  apply(before: Page[], after: Page[]) {
    this.doc.transact(() => {
      const oldPages = new Map(before.map(p => [p.id, p])); const newPages = new Map(after.map(p => [p.id, p]));
      for (let i = this.order.length - 1; i >= 0; i--) { const id = this.order.get(i); if (oldPages.has(id) && !newPages.has(id)) { this.order.delete(i, 1); this.pages.delete(id); } }
      for (const page of after) {
        const prev = oldPages.get(page.id);
        if (!prev) { if (!this.pages.has(page.id)) { this.pages.set(page.id, makePage(page)); this.order.push([page.id]); } continue; }
        const shared = this.pages.get(page.id); if (!shared) continue;
        const { strokes, texts, objects } = maps(shared);
        if (prev.ruling !== page.ruling) { if (page.ruling) shared.set('ruling', page.ruling); else shared.delete('ruling'); }
        const oldIds = new Set(prev.strokes.map(s => s.id)); const newIds = new Set(page.strokes.map(s => s.id));
        for (let i = strokes.length - 1; i >= 0; i--) { const stroke = strokes.get(i); if (oldIds.has(stroke.id) && !newIds.has(stroke.id)) strokes.delete(i, 1); }
        for (const stroke of page.strokes) if (!oldIds.has(stroke.id)) strokes.push([stroke]);
        const updateMap = <T extends { id: string }>(map: Y.Map<T>, old: T[], next: T[]) => {
          const previous = new Map(old.map(item => [item.id, item])); const current = new Map(next.map(item => [item.id, item]));
          for (const id of previous.keys()) if (!current.has(id)) map.delete(id);
          for (const item of next) if (!same(previous.get(item.id), item)) map.set(item.id, item);
        };
        updateMap(texts, prev.texts, page.texts); updateMap(objects, prev.objects ?? [], page.objects ?? []);
      }
    }, LOCAL);
    this.undo.stopCapturing();
  }
  destroy() { this.provider.destroy(); this.undo.destroy(); this.doc.destroy(); }
}
