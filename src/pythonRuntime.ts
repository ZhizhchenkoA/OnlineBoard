type Result = { output: string; error: boolean };
export class PythonRuntime {
  private worker: Worker | null = null;
  private pending: { id: number; resolve: (value: Result) => void; reject: (error: Error) => void; onProgress?: (output: string) => void } | null = null;
  private next = 0;
  run(code: string, onProgress?: (output: string) => void): Promise<Result> {
    if (this.pending) return Promise.reject(new Error('Дождитесь завершения текущей ячейки.'));
    if (!this.worker) {
      const base = new URL(import.meta.env.BASE_URL, window.location.href).href;
      const worker = new Worker(new URL('python-worker.js', base)); this.worker = worker;
      worker.onmessage = event => { const pending = this.pending; if (this.worker !== worker || !pending || event.data?.id !== pending.id) return; if (event.data.type === 'progress') { pending.onProgress?.(event.data.output); return; } this.pending = null; pending.resolve({ output: event.data.output, error: event.data.error }); };
      worker.onerror = () => { if (this.worker !== worker) return; const pending = this.pending; this.pending = null; worker.terminate(); this.worker = null; pending?.reject(new Error('Не удалось запустить Python.')); };
    }
    const worker = this.worker; const id = ++this.next;
    return new Promise((resolve, reject) => { this.pending = { id, resolve, reject, onProgress }; worker.postMessage({ id, code, base: new URL(import.meta.env.BASE_URL, window.location.href).href }); });
  }
  stop() { this.worker?.terminate(); this.worker = null; const pending = this.pending; this.pending = null; pending?.reject(new Error('Выполнение остановлено. Переменные сеанса сброшены.')); }
  destroy() { this.stop(); }
}
