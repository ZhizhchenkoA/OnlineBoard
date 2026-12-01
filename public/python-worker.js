/* Run Python away from the interface thread. The worker owns one notebook session. */
let runtime;
self.onmessage = async event => {
  const { id, code, base } = event.data;
  let output = '', lastUpdate = 0, lastLength = 0, reports = 0;
  const append = line => {
    if (output.length >= 30000) return;
    output = (output + String(line) + '\n').slice(0, 30000);
    const now = Date.now();
    if (reports < 20 || now - lastUpdate >= 100 || output.length - lastLength >= 512 || output.length === 30000) { lastUpdate = now; lastLength = output.length; reports++; self.postMessage({ id, type: 'progress', output }); }
  };
  try {
    if (!runtime) {
      importScripts(new URL('pyodide/pyodide.js', base).href);
      const instance = await loadPyodide({ indexURL: new URL('pyodide/', base).href });
      await instance.loadPackage(['numpy', 'scipy']);
      runtime = instance;
    }
    runtime.setStdout({ batched: append }); runtime.setStderr({ batched: append });
    runtime.globals.set('__onlineboard_code__', code);
    const result = await runtime.runPythonAsync("from pyodide.code import eval_code_async as __onlineboard_eval__\n__onlineboard_result__ = await __onlineboard_eval__(__onlineboard_code__, globals())\nrepr(__onlineboard_result__) if __onlineboard_result__ is not None else ''");
    if (result) append(result);
    self.postMessage({ id, type: 'done', output: output.trimEnd(), error: false });
  } catch (error) { self.postMessage({ id, type: 'done', output: (output + String(error)).slice(0, 30000), error: true }); }
};
