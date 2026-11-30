const pendingLogs = [];

export function captureNativeLogs(invoke) {
  return (command, args) => {
    if (/^c:[\\/]build[\\/](?:[^\\/]+\.log|build-id\.txt)$/i.test(args?.path || '')) {
      if (command === 'read_text_file') return Promise.resolve('');
      if (command === 'write_text_file' || command === 'append_text_file') {
        const entry = ['debug', String(args.contents).slice(-16000), { source: args.path.split(/[\\/]/).pop() }];
        if (globalThis.tr3d) globalThis.tr3d.log(...entry);
        else { pendingLogs.push(entry); if (pendingLogs.length > 200) pendingLogs.shift(); }
        return Promise.resolve();
      }
    }
    return invoke(command, args);
  };
}

export function createTr3dApi(runtime) {
  const entries = [];
  let operation = null;
  let progress = 0;
  const log = (level, message, data) => {
    entries.push({ time: new Date().toISOString(), level, message: String(message), ...(data === undefined ? {} : { data }) });
    if (entries.length > 200) entries.shift();
  };
  const run = async (name, fn) => {
    if (operation) throw new Error(`Cannot ${name}: ${operation} is already in progress`);
    operation = name;
    progress = 0;
    try {
      const result = await fn(value => { progress = Math.max(0, Math.min(100, Number(value) || 0)); });
      progress = 100;
      log('info', `${name} completed`, result);
      return result;
    } catch (error) {
      log('error', `${name} failed`, error?.message || String(error));
      throw error;
    } finally {
      operation = null;
      progress = 0;
    }
  };
  const mutate = (name, fn) => {
    if (operation) throw new Error(`Cannot ${name}: ${operation} is already in progress`);
    return fn();
  };
  return {
    open: path => {
      if (typeof path !== 'string' || !path.trim()) return Promise.reject(new TypeError('open(path) requires a file path'));
      if (!/\.(glb|skp)$/i.test(path)) return Promise.reject(new TypeError('open(path) supports .glb or .skp files'));
      return run('open', update => runtime.open(path, update));
    },
    bounds: filter => runtime.bounds(filter || 'model'),
    section: options => mutate('section', () => runtime.section(options || {})),
    exportDXF: options => {
      if (!options || typeof options.path !== 'string' || !options.path.trim()) return Promise.reject(new TypeError('exportDXF({path}) requires an output path'));
      return run('exportDXF', () => runtime.exportDXF(options));
    },
    elevations: options => {
      if (!options || typeof options.path !== 'string' || !options.path.trim()) return Promise.reject(new TypeError('elevations({path}) requires an output directory'));
      if (typeof runtime.elevations !== 'function') return Promise.reject(new Error('TR3D-MD elevations are unavailable'));
      return run('elevations', update => runtime.elevations(options, update));
    },
    select: query => mutate('select', () => runtime.select(query || {})),
    isolate: () => mutate('isolate', () => runtime.isolate()),
    showAll: () => mutate('showAll', () => runtime.showAll?.()),
    screenshot: path => {
      if (typeof path !== 'string' || !path.trim()) return Promise.reject(new TypeError('screenshot(path) requires an output path'));
      return runtime.screenshot(path);
    },
    status: () => ({ operation, progress, ...(runtime.status?.() || {}) }),
    log: (...args) => {
      if (args.length) { log(...args); return entries.length; }
      return entries.slice();
    },
  };
}

export function installTr3dApi(runtime) {
  const api = createTr3dApi(runtime);
  globalThis.tr3d = api;
  for (const entry of pendingLogs.splice(0)) api.log(...entry);
  globalThis.addEventListener?.('error', event => api.log('error', event.message || 'Uncaught error'));
  globalThis.addEventListener?.('unhandledrejection', event => api.log('error', event.reason?.message || String(event.reason)));
  return api;
}
