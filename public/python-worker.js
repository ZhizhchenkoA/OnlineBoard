/* Run Python away from the interface thread. The worker owns one notebook session. */
let runtime;
self.onmessage = async event => {
  const { id, code, base } = event.data;
  let output = '';
  const append = line => { if (output.length < 30000) output += String(line).slice(0, 30000 - output.length) + '\n'; };
  try {
    if (!runtime) {
      importScripts(new URL('pyodide/pyodide.js', base).href);
      runtime = await loadPyodide({ indexURL: new URL('pyodide/', base).href });
    }
    runtime.setStdout({ batched: append }); runtime.setStderr({ batched: append });
    runtime.globals.set('__onlineboard_code__', code);
    const result = await runtime.runPythonAsync("from pyodide.code import eval_code_async as __onlineboard_eval__\n__onlineboard_result__ = await __onlineboard_eval__(__onlineboard_code__, globals())\nrepr(__onlineboard_result__) if __onlineboard_result__ is not None else ''");
    if (result) append(result);
    self.postMessage({ id, output: output.slice(0, 30000).trimEnd(), error: false });
  } catch (error) { self.postMessage({ id, output: (output + String(error)).slice(0, 30000), error: true }); }
};
