export type Selection = { pageId: string; x: number; y: number; width: number; height: number; polygon?: Point[] };
type Point = { x: number; y: number };
export function selectionFromPoints(pageId: string, first: Point, last: Point, pageWidth: number, pageHeight: number): Selection | null {
  const left = Math.max(0, Math.floor(Math.min(first.x, last.x)));
  const top = Math.max(0, Math.floor(Math.min(first.y, last.y)));
  const right = Math.min(pageWidth, Math.ceil(Math.max(first.x, last.x)));
  const bottom = Math.min(pageHeight, Math.ceil(Math.max(first.y, last.y)));
  if (right - left < 4 || bottom - top < 4) return null;
  return { pageId, x: left, y: top, width: right - left, height: bottom - top };
}
export function selectionFromPolygon(pageId: string, points: Point[], pageWidth: number, pageHeight: number): Selection | null {
  if (points.length < 3) return null;
  const polygon = points.map(point => ({ x: Math.max(0, Math.min(pageWidth, point.x)), y: Math.max(0, Math.min(pageHeight, point.y)) }));
  let minX = pageWidth, minY = pageHeight, maxX = 0, maxY = 0;
  for (const point of polygon) { minX = Math.min(minX, point.x); minY = Math.min(minY, point.y); maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y); }
  const x = Math.floor(minX), y = Math.floor(minY), width = Math.ceil(maxX) - x, height = Math.ceil(maxY) - y;
  if (width < 4 || height < 4) return null;
  const origin = polygon[0]; const second = polygon.find(point => Math.hypot(point.x - origin.x, point.y - origin.y) > 1);
  if (!second || !polygon.some(point => Math.abs((second.x - origin.x) * (point.y - origin.y) - (second.y - origin.y) * (point.x - origin.x)) > 2)) return null;
  return { pageId, x, y, width, height, polygon };
}
export function mapSelectionFinding<T extends { x: number; y: number; width: number; height: number }>(finding: T, area: Selection, pageWidth: number, pageHeight: number): T {
  return { ...finding, x: (area.x + finding.x * area.width) / pageWidth, y: (area.y + finding.y * area.height) / pageHeight, width: finding.width * area.width / pageWidth, height: finding.height * area.height / pageHeight };
}
export function cropSelection(canvas: HTMLCanvasElement, area: Selection): HTMLCanvasElement {
  const cropped = document.createElement('canvas'); cropped.width = area.width; cropped.height = area.height;
  const ctx = cropped.getContext('2d'); if (!ctx) throw new Error('Canvas unavailable');
  if (area.polygon) {
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, area.width, area.height);
    ctx.beginPath();
    area.polygon.forEach((point, index) => { if (index === 0) ctx.moveTo(point.x - area.x, point.y - area.y); else ctx.lineTo(point.x - area.x, point.y - area.y); });
    ctx.closePath(); ctx.clip('evenodd');
  }
  ctx.drawImage(canvas, area.x, area.y, area.width, area.height, 0, 0, area.width, area.height);
  return cropped;
}

export function containsPoint(area: Selection, point: Point): boolean {
  if (point.x < area.x || point.y < area.y || point.x > area.x + area.width || point.y > area.y + area.height) return false;
  if (!area.polygon) return true;
  let inside = false; const points = area.polygon;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j];
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
