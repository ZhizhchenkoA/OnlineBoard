import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BoardObject } from './main';
type Props = { object: BoardObject; running: boolean; busy: boolean; liveOutput: string; onSave: (code: string) => void; onRun: (code: string) => void; onStop: () => void };
export default function PythonCell({ object, running, busy, liveOutput, onSave, onRun, onStop }: Props) {
  const [code, setCode] = useState(object.code ?? '');
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nextCaret = useRef<number | null>(null);
  useLayoutEffect(() => { if (nextCaret.current !== null && inputRef.current) { inputRef.current.selectionStart = inputRef.current.selectionEnd = nextCaret.current; nextCaret.current = null; } }, [code]);
  useEffect(() => { if (!focused) setCode(object.code ?? ''); }, [object.code, focused]);
  useEffect(() => {
    if (!focused || code === (object.code ?? '')) return;
    const timer = window.setTimeout(() => onSave(code), 600);
    return () => window.clearTimeout(timer);
  }, [code, focused, object.code, onSave]);
  return <div className="python-cell">
    <div className="python-cell-header" title="Перетащите ячейку"><span>🐍 Python</span><span className="python-cell-hint">{running ? 'Выполняется…' : 'Shift+Enter — запуск'}</span></div>
    <div className="python-cell-body" onPointerDown={event => event.stopPropagation()}>
      <textarea ref={inputRef} aria-label="Код Python" spellCheck={false} disabled={running} value={code} maxLength={20000} onChange={event => setCode(event.target.value)} onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); onSave(code); }} onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if ((event.ctrlKey || event.metaKey || event.shiftKey) && event.key === 'Enter') { event.preventDefault(); onRun(code); return; }
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        const input = event.currentTarget, start = input.selectionStart, end = input.selectionEnd;
        let insertion: string;
        if (event.key === 'Tab') insertion = '    ';
        else if (event.key === 'Enter') {
          const line = code.slice(code.lastIndexOf('\n', start - 1) + 1, start);
          const indentation = line.match(/^[ \t]*/)?.[0] ?? '';
          insertion = '\n' + indentation + (/:\s*(?:#.*)?$/.test(line) ? '    ' : '');
        } else return;
        event.preventDefault();
        if (code.length - (end - start) + insertion.length > 20000) return;
        const next = code.slice(0, start) + insertion + code.slice(end);
        if (next === code) { input.selectionStart = input.selectionEnd = start + insertion.length; return; }
        nextCaret.current = start + insertion.length;
        setCode(next);
      }}/>
      <div className="python-cell-actions"><button type="button" disabled={busy && !running} onClick={() => running ? onStop() : onRun(code)}>{running ? 'Остановить' : '▶ Выполнить'}</button>{object.outputError && <span>Ошибка</span>}</div>
      <pre className={'python-cell-output ' + (object.outputError ? 'error' : '')} aria-label="Результат Python">{running ? (liveOutput || 'Выполнение…') : object.output !== undefined ? (object.output || 'Выполнено без вывода') : 'Результат появится здесь'}</pre>
    </div>
  </div>;
}
