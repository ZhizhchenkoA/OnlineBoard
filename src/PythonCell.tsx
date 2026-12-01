import React, { useEffect, useState } from 'react';
import type { BoardObject } from './main';
type Props = { object: BoardObject; running: boolean; busy: boolean; liveOutput: string; onSave: (code: string) => void; onRun: (code: string) => void; onStop: () => void };
export default function PythonCell({ object, running, busy, liveOutput, onSave, onRun, onStop }: Props) {
  const [code, setCode] = useState(object.code ?? '');
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setCode(object.code ?? ''); }, [object.code, focused]);
  useEffect(() => {
    if (!focused || code === (object.code ?? '')) return;
    const timer = window.setTimeout(() => onSave(code), 600);
    return () => window.clearTimeout(timer);
  }, [code, focused, object.code, onSave]);
  return <div className="python-cell">
    <div className="python-cell-header" title="Перетащите ячейку"><span>🐍 Python</span><span className="python-cell-hint">{running ? 'Выполняется…' : 'Shift+Enter — запуск'}</span></div>
    <div className="python-cell-body" onPointerDown={event => event.stopPropagation()}>
      <textarea aria-label="Код Python" spellCheck={false} disabled={running} value={code} maxLength={20000} onChange={event => setCode(event.target.value)} onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); onSave(code); }} onKeyDown={event => { if ((event.ctrlKey || event.metaKey || event.shiftKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); onRun(code); } else if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); const input = event.currentTarget, start = input.selectionStart, end = input.selectionEnd; const next = code.slice(0, start) + '    ' + code.slice(end); setCode(next); requestAnimationFrame(() => { input.selectionStart = input.selectionEnd = start + 4; }); } }}/>
      <div className="python-cell-actions"><button type="button" disabled={busy && !running} onClick={() => running ? onStop() : onRun(code)}>{running ? 'Остановить' : '▶ Выполнить'}</button>{object.outputError && <span>Ошибка</span>}</div>
      <pre className={'python-cell-output ' + (object.outputError ? 'error' : '')} aria-label="Результат Python">{running ? (liveOutput || 'Выполнение…') : object.output !== undefined ? (object.output || 'Выполнено без вывода') : 'Результат появится здесь'}</pre>
    </div>
  </div>;
}
