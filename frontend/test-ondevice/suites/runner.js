'use strict';
// (7) Public API scheduling (src/ondevice/runner.js, used by index.js):
// one run at a time, a per-run time limit that starts when the run starts,
// queue release on timeout, abort of a timed-out run's native calls, and
// "never throws". Real timers with short limits; no React Native needed.
// Also the model pool (createModelPool, used by models.js): load once, failed
// loads not cached, retain(feature) unloads the rest but keeps the species gate,
// unloadAll, unload errors swallowed.
const { Suite, importSrc } = require('../lib/util');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function runnerSuite() {
  const s = new Suite('runner');
  const { createRunner, abortableNative, NATIVE_METHODS, createModelPool } = await importSrc('runner.js');

  // 1. Serialisation: the second run starts only after the first settles.
  {
    const run = createRunner({ timeouts: { image: 1000 } });
    const events = [];
    const task = (name, ms) => async () => {
      events.push(`start ${name}`);
      await sleep(ms);
      events.push(`end ${name}`);
      return { ok: true, result: name };
    };
    const [a, b] = await Promise.all([run('image', task('a', 30)), run('image', task('b', 5))]);
    s.check('runs are serialised', events.join(',') === 'start a,end a,start b,end b', events.join(','));
    s.check('results are delivered per run', a.result === 'a' && b.result === 'b');
  }

  // 2. The limit applies to the run itself, not to time spent queued.
  {
    const run = createRunner({ timeouts: { image: 60 } });
    const first = run('image', async () => { await sleep(45); return { ok: true, result: 1 }; });
    const second = run('image', async () => { await sleep(45); return { ok: true, result: 2 }; });
    const [r1, r2] = await Promise.all([first, second]);
    s.check('queued run is not charged for waiting', r1.ok && r2.ok && r2.result === 2,
      JSON.stringify([r1, r2]));
  }

  // 3. A hung run times out, frees the queue and is aborted.
  {
    const run = createRunner({ timeouts: { image: 40 } });
    let control = null;
    const t0 = Date.now();
    const hung = run('image', (c) => { control = c; return new Promise(() => {}); });
    const next = run('image', async () => ({ ok: true, result: 'next' }));
    const r1 = await hung;
    s.check('hung run -> E_TIMEOUT fallback', !r1.ok && r1.code === 'E_TIMEOUT' && r1.fallback === true && r1.userError === false,
      JSON.stringify(r1));
    s.check('timed-out run is marked aborted', control && control.aborted === true);
    const r2 = await Promise.race([next, sleep(500).then(() => null)]);
    s.check('queue is released after a timeout', r2 && r2.ok && r2.result === 'next', JSON.stringify(r2));
    s.check('next run did not wait for the hung one', Date.now() - t0 < 400, `${Date.now() - t0} ms`);
  }

  // 4. Thrown errors and rejections become fallbacks (never throws).
  {
    const run = createRunner({ timeouts: { audio: 1000 } });
    const r1 = await run('audio', () => { throw new Error('boom'); });
    const r2 = await run('audio', () => Promise.reject(new Error('async boom')));
    s.check('sync throw -> fallback', !r1.ok && r1.fallback && r1.code === 'E_DEVICE' && r1.message === 'boom', JSON.stringify(r1));
    s.check('rejection -> fallback', !r2.ok && r2.fallback && r2.message === 'async boom', JSON.stringify(r2));
    const r3 = await run('audio', async () => ({ ok: true, result: 3 }));
    s.check('queue keeps working after failures', r3.ok && r3.result === 3);
  }

  // 5. Unknown kind: no limit, still runs.
  {
    const run = createRunner({ timeouts: {} });
    const r = await run('other', async () => ({ ok: true, result: 'x' }));
    s.check('kind without a limit still runs', r.ok && r.result === 'x');
  }

  // 6. abortableNative: passes calls through until aborted, then rejects with E_TIMEOUT.
  {
    const calls = [];
    const native = {};
    for (const name of NATIVE_METHODS) native[name] = async (...args) => { calls.push([name, args]); return name; };
    native.isAvailable = () => true;
    const control = { aborted: false };
    const g = abortableNative(native, control);
    s.check('wraps every pipeline method', NATIVE_METHODS.every((m) => typeof g[m] === 'function'));
    const v = await g.runModel('h', [1], [1]);
    s.check('passes calls and args through', v === 'runModel' && calls.length === 1 && calls[0][1][0] === 'h');
    control.aborted = true;
    let err = null;
    try {
      await g.decodeAudio('file:///x.wav', {});
    } catch (e) {
      err = e;
    }
    s.check('aborted -> rejects E_TIMEOUT without calling native', err && err.code === 'E_TIMEOUT' && calls.length === 1);
  }

  // 7. End to end with a real pipeline: a timed-out emotion run stops issuing YAMNet calls.
  {
    const { runEmotion } = await importSrc('pipelines.js');
    const { createModelMeta } = await importSrc('modelMeta.js');
    const run = createRunner({ timeouts: { audio: 50 } });
    let modelCalls = 0;
    const native = {
      loadModel: async () => 'h',
      runImageModel: async () => { throw new Error('unused'); },
      decodeAudio: async () => new Float32Array(16000 * 10).fill(0.01),
      runModel: async () => {
        modelCalls++;
        await sleep(10);
        return { outputs: [{ data: new Float32Array(1024), shape: [1, 1024] }] };
      },
      recognizeText: async () => ({ lines: [] }),
      analyzePdf: async () => ({ pages: [] }),
    };
    const r = await run('audio', (control) => runEmotion({
      native: abortableNative(native, control),
      getHandle: async () => 'h',
      getForest: () => { throw new Error('unused'); },
      meta: createModelMeta(null),
    }, 'cat', 'file:///a.wav'));
    s.check('slow emotion run -> E_TIMEOUT fallback', !r.ok && r.code === 'E_TIMEOUT' && r.fallback, JSON.stringify(r));
    const atTimeout = modelCalls;
    await sleep(80);
    s.check('aborted pipeline stops calling the model', modelCalls <= atTimeout + 1, `${atTimeout} -> ${modelCalls}`);
  }

  // 8. Model pool.
  {
    const loads = [];
    const unloads = [];
    let failNext = false;
    let unloadThrows = false;
    const pool = createModelPool({
      load: async (key) => {
        loads.push(key);
        await sleep(2);
        if (failNext) {
          failNext = false;
          throw Object.assign(new Error('load failed'), { code: 'E_MODEL' });
        }
        return `h:${key}:${loads.length}`;
      },
      unload: async (h) => {
        unloads.push(h);
        if (unloadThrows) throw new Error('unload failed');
      },
      alwaysKeep: ['gate'],
    });
    const [a, b] = await Promise.all([pool.get('gate'), pool.get('gate')]);
    s.check('pool: concurrent gets load once', a === b && loads.length === 1, JSON.stringify(loads));
    await pool.get('breed');
    s.check('pool: cached handle reused', (await pool.get('breed')) === 'h:breed:2' && loads.length === 2);
    failNext = true;
    const err = await pool.get('eye').then(() => null, (e) => e);
    s.check('pool: failed load rejects with the native error', err && err.code === 'E_MODEL');
    s.check('pool: failed load is not cached', !pool.loadedKeys().includes('eye'));
    const eye = await pool.get('eye');
    s.check('pool: retry after a failed load', eye === 'h:eye:4', eye);
    const dropped = await pool.retain(['eye']);
    s.check('pool: retain unloads other features, keeps the species gate',
      JSON.stringify(dropped) === '["breed"]' && JSON.stringify(unloads) === '["h:breed:2"]'
      && pool.loadedKeys().sort().join(',') === 'eye,gate', JSON.stringify({ dropped, unloads, keys: pool.loadedKeys() }));
    const again = await pool.get('breed');
    s.check('pool: an unloaded model reloads on demand', again === 'h:breed:5' && loads.length === 5, again);
    const loading = pool.get('audio');
    const dropped2 = await pool.retain([]);
    await loading;
    s.check('pool: retain waits for an in-flight load, then unloads it',
      dropped2.sort().join(',') === 'audio,breed,eye' && unloads.includes('h:audio:6'), JSON.stringify({ dropped2, unloads }));
    unloadThrows = true;
    const all = await pool.unloadAll().then((v) => v, (e) => e);
    s.check('pool: unloadAll includes the gate and swallows unload errors',
      Array.isArray(all) && all.join(',') === 'gate' && pool.loadedKeys().length === 0, String(all));
    unloadThrows = false;
    failNext = true;
    pool.get('x').catch(() => {});
    const none = await pool.retain([]);
    s.check('pool: a model whose load failed is not "unloaded"', none.length === 0 && !unloads.some((h) => /x/.test(h)));
  }

  return s;
};
