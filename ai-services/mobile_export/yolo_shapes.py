"""Multi-shape YOLOv8 TFLite models: one file per detector, one signature per letterbox shape.

Why: app.py calls each .pt model with ultralytics defaults, and for .pt models the predictor
letterboxes with ``LetterBox(imgsz, auto=True, stride=32)`` (minimum rectangle): the image is
resized so its long side is ``imgsz`` and the SHORT side is padded only up to the next multiple
of 32. A 4:3 photo therefore runs at 480x640, not 640x640. A square-only export sees extra
padding the server never sees, which moved confidences by up to ~0.12 and flipped ~10-16 % of
labels on real photos. Running the exact server input shape restores parity.

Possible shapes for imgsz S (stride 32): long side S, short side 32..S, both orientations,
i.e. ``2 * S/32 - 1`` shapes (39 for 640, 47 for 768).

How: every shape is exported separately with the normal ultralytics path
(``export(format='tflite', half=True, imgsz=(h, w))`` -> onnx2tf), then the single-subgraph
flatbuffers are merged into ONE model with one subgraph + SignatureDef per shape
(key ``h{H}_w{W}``, input ``images``, output ``output0``). Weight buffers are byte-identical
across shapes (verified: only ~13 small constants -- anchors, strides, reshape targets --
differ), so buffers are deduplicated by content hash and the file grows only by those
shape-specific constants. Subgraph 0 / the first signature is the square shape, so legacy
code that runs the primary subgraph still gets the old square model.

Usage:
  python -I yolo_shapes.py export [--models a,b] [--jobs N]   # per-shape exports (cached in build/)
  python -I yolo_shapes.py merge  [--models a,b]              # merge + verify into frontend/assets/models
  python -I yolo_shapes.py worker NAME HxW [HxW ...]           # internal (one export process)
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from common import ASSETS_DIR, BUILD_DIR, MODELS_DIR, YOLO_MODELS, ensure_dir, sha256_file, setup_env  # noqa: E402

STRIDE = 32
SHAPES_DIR = os.path.join(BUILD_DIR, 'yolo_shapes')
INPUT_NAME = 'images'
OUTPUT_NAME = 'output0'


def log(msg):
    print(msg, flush=True)


def letterbox_shapes(imgsz, stride=STRIDE):
    """All ultralytics LetterBox(auto=True) output shapes (h, w) for a model trained at imgsz.
    The square shape comes first (it becomes subgraph 0 = the default signature)."""
    assert imgsz % stride == 0
    shapes = [(imgsz, imgsz)]
    for short in range(imgsz - stride, 0, -stride):
        shapes += [(short, imgsz), (imgsz, short)]
    return shapes


def signature_key(h, w):
    return f'h{h}_w{w}'


def shape_file(name, h, w):
    return os.path.join(SHAPES_DIR, name, f'{h}x{w}.tflite')


def _source_tag(name):
    return sha256_file(os.path.join(MODELS_DIR, f'{name}.pt'))


# ─── per-shape export ────────────────────────────────────────────────────────
def export_shape(name, h, w):
    """ultralytics tflite export of one fixed (h, w) input; cached by the .pt hash."""
    dst = shape_file(name, h, w)
    tag_path = dst + '.src'
    tag = _source_tag(name)
    if os.path.exists(dst) and os.path.exists(tag_path) and open(tag_path).read().strip() == tag:
        return dst, False
    from ultralytics import YOLO
    ensure_dir(os.path.dirname(dst))
    work = ensure_dir(os.path.join(SHAPES_DIR, 'work', f'{name}_{h}x{w}'))
    pt = os.path.join(work, f'{name}.pt')
    shutil.copy2(os.path.join(MODELS_DIR, f'{name}.pt'), pt)
    calib = 'calibration_image_sample_data_20x128x128x3_float32.npy'
    for cand in (os.path.join(BUILD_DIR, 'yolo', calib), os.path.join(SHAPES_DIR, calib)):
        if os.path.exists(cand):
            shutil.copy2(cand, os.path.join(work, calib))  # ultralytics would download it otherwise
            break
    cwd = os.getcwd()
    os.chdir(work)
    try:
        YOLO(pt).export(format='tflite', half=True, imgsz=(h, w), nms=False, verbose=False)
    finally:
        os.chdir(cwd)
    out = os.path.join(work, f'{name}_saved_model', f'{name}_float16.tflite')
    if not os.path.exists(out):
        raise RuntimeError(f'{name} {h}x{w}: export produced no {out}')
    shutil.copy2(out, dst)
    with open(tag_path, 'w') as fh:
        fh.write(tag)
    shutil.rmtree(work, ignore_errors=True)  # ~150 MB of SavedModel/ONNX per shape
    return dst, True


def export_all_shapes(names, jobs=2):
    """Export every missing shape of every model, `jobs` worker processes in parallel."""
    todo = []
    for name in names:
        tag = _source_tag(name)
        for (h, w) in letterbox_shapes(YOLO_MODELS[name]['imgsz']):
            dst = shape_file(name, h, w)
            if os.path.exists(dst) and os.path.exists(dst + '.src') and open(dst + '.src').read().strip() == tag:
                continue
            todo.append((name, h, w))
    log(f'[shapes] {len(todo)} shape exports to run ({jobs} parallel)')
    if not todo:
        return
    ensure_dir(SHAPES_DIR)
    # Round-robin batches so each worker gets a mix (process start-up is amortised per batch).
    batches = [todo[i::jobs] for i in range(jobs)]
    procs = []
    t0 = time.time()
    for i, batch in enumerate(batches):
        if not batch:
            continue
        args = [sys.executable, '-I', os.path.abspath(__file__), 'worker']
        # one worker handles items of possibly several models: encode name:HxW
        args += [f'{n}:{h}x{w}' for (n, h, w) in batch]
        logf = open(os.path.join(SHAPES_DIR, f'worker{i}.log'), 'a')
        procs.append((subprocess.Popen(args, stdout=logf, stderr=subprocess.STDOUT), logf, batch))
    failed = []
    for p, logf, batch in procs:
        rc = p.wait()
        logf.close()
        if rc != 0:
            failed.append(rc)
    log(f'[shapes] exports finished in {time.time() - t0:.0f}s')
    if failed:
        raise RuntimeError(f'{len(failed)} export workers failed; see {SHAPES_DIR}/worker*.log')


def worker(items):
    setup_env()
    for item in items:
        name, hw = item.split(':')
        h, w = (int(v) for v in hw.split('x'))
        t0 = time.time()
        for attempt in range(2):
            try:
                path, fresh = export_shape(name, h, w)
                break
            except Exception as exc:  # onnx2tf occasionally fails to rename a temp file on Windows
                log(f'[worker] {name} {h}x{w} attempt {attempt + 1} failed: {exc!r}')
                shutil.rmtree(os.path.join(SHAPES_DIR, 'work', f'{name}_{h}x{w}'), ignore_errors=True)
                if attempt:
                    raise
        log(f'[worker] {name} {h}x{w} -> {path} ({os.path.getsize(path) / 1e6:.2f} MB, {time.time() - t0:.0f}s)')


# ─── merge ───────────────────────────────────────────────────────────────────
def merge(name, shapes=None, dst=None):
    """Merge the per-shape files into one multi-signature model with shared buffers."""
    imgsz = YOLO_MODELS[name]['imgsz']
    shapes = shapes or letterbox_shapes(imgsz)
    dst = dst or os.path.join(ASSETS_DIR, f'{name}.tflite')
    return merge_files([(signature_key(h, w), shape_file(name, h, w)) for (h, w) in shapes], dst)


def merge_files(entries, dst):
    """Generic merge: [(signature_key, single-subgraph .tflite path)] -> one model at dst.
    Subgraph i = entries[i]; byte-identical buffers are stored once."""
    from tensorflow.lite.python import schema_py_generated as schema
    from tensorflow.lite.tools import flatbuffer_utils as fu

    out = None
    op_index = {}       # (builtin, deprecated, custom, version) -> index in out.operatorCodes
    buf_index = {}      # sha1 of data -> index in out.buffers
    for si, (key, path) in enumerate(entries):
        src = fu.read_model(path)
        assert len(src.subgraphs) == 1, f'{path}: expected 1 subgraph'
        if out is None:
            out = schema.ModelT()
            out.version = src.version
            out.description = src.description
            out.operatorCodes = []
            out.subgraphs = []
            empty = schema.BufferT()
            out.buffers = [empty]  # buffer 0: the mandatory empty sentinel
            buf_index[None] = 0
            out.signatureDefs = []
            # Keep the converter metadata of the first (square) model.
            out.metadata = []
            for md in src.metadata or []:
                b = schema.BufferT()
                b.data = src.buffers[md.buffer].data
                out.buffers.append(b)
                m = schema.MetadataT()
                m.name = md.name
                m.buffer = len(out.buffers) - 1
                out.metadata.append(m)
        # operator codes
        op_map = {}
        for i, oc in enumerate(src.operatorCodes):
            k = (oc.builtinCode, oc.deprecatedBuiltinCode, oc.customCode, oc.version)
            if k not in op_index:
                op_index[k] = len(out.operatorCodes)
                out.operatorCodes.append(oc)
            op_map[i] = op_index[k]
        # buffers (deduplicated by content)
        bmap = {}
        sg = src.subgraphs[0]
        for t in sg.tensors:
            if t.buffer in bmap:
                continue
            data = src.buffers[t.buffer].data
            if data is None or len(data) == 0:
                bmap[t.buffer] = 0
                continue
            bkey = hashlib.sha1(bytes(data)).hexdigest() + f":{len(data)}"
            if bkey not in buf_index:
                b = schema.BufferT()
                b.data = data
                out.buffers.append(b)
                buf_index[bkey] = len(out.buffers) - 1
            bmap[t.buffer] = buf_index[bkey]
        for t in sg.tensors:
            t.buffer = bmap[t.buffer]
        for op in sg.operators:
            op.opcodeIndex = op_map[op.opcodeIndex]
        sg.name = key.encode() if si else b'main'
        out.subgraphs.append(sg)
        sig = schema.SignatureDefT()
        sig.signatureKey = key
        sig.subgraphIndex = si
        tin = schema.TensorMapT()
        tin.name = INPUT_NAME
        tin.tensorIndex = sg.inputs[0]
        tout = schema.TensorMapT()
        tout.name = OUTPUT_NAME
        tout.tensorIndex = sg.outputs[0]
        sig.inputs = [tin]
        sig.outputs = [tout]
        out.signatureDefs.append(sig)
    fu.write_model(out, dst)
    return dst


def verify_merged(name, path=None, shapes=None, threads=4, seed=0):
    """Every signature of the merged file must give bit-identical outputs to its single-shape file.

    Checked two ways per shape:
      view    the single-signature view the native module builds (XNNPACK, as on the phone)
              vs the single-shape export with XNNPACK -- must be bit-identical;
      runner  get_signature_runner(key) on the merged model vs the single-shape export, both
              without the default (XNNPACK) delegate -- checks the SignatureDef wiring without
              packing all subgraphs at once (that costs ~1.9 GB for 39 shapes).
    """
    import numpy as np
    from ai_edge_litert.interpreter import Interpreter, OpResolverType
    imgsz = YOLO_MODELS[name]['imgsz']
    shapes = shapes or letterbox_shapes(imgsz)
    path = path or os.path.join(ASSETS_DIR, f'{name}.tflite')
    with open(path, 'rb') as fh:
        data = fh.read()
    keys = [signature_key(h, w) for (h, w) in shapes]
    assert list(signature_subgraphs(data).keys()) == keys, f'{name}: signature keys differ'
    plain = OpResolverType.BUILTIN_WITHOUT_DEFAULT_DELEGATES
    merged = Interpreter(model_content=data, num_threads=threads, experimental_op_resolver_type=plain)
    assert list(merged.get_signature_list().keys()) == keys, f'{name}: LiteRT signature list differs'
    rng = np.random.default_rng(seed)
    single_bytes = []

    def run_single(model_kwargs, x, resolver=None):
        kw = {'experimental_op_resolver_type': resolver} if resolver is not None else {}
        it = Interpreter(num_threads=threads, **model_kwargs, **kw)
        it.allocate_tensors()
        it.set_tensor(it.get_input_details()[0]['index'], x)
        it.invoke()
        return it.get_tensor(it.get_output_details()[0]['index'])

    for (h, w), key in zip(shapes, keys):
        x = rng.random((1, h, w, 3), dtype=np.float32)
        single = shape_file(name, h, w)
        anchors = (h // 8) * (w // 8) + (h // 16) * (w // 16) + (h // 32) * (w // 32)
        ref = run_single({'model_path': single}, x)
        got = run_single({'model_content': single_signature_view(data, key)}, x)
        assert got.shape == ref.shape == (1, ref.shape[1], anchors), f'{name} {key}: {got.shape} vs {ref.shape}'
        if not np.array_equal(got, ref):
            raise AssertionError(f'{name} {key}: view differs from the single-shape model '
                                 f'(max {float(np.max(np.abs(got - ref)))})')
        ref_plain = run_single({'model_path': single}, x, plain)
        got_sig = merged.get_signature_runner(key)(**{INPUT_NAME: x})[OUTPUT_NAME]
        if not np.array_equal(got_sig, ref_plain):
            raise AssertionError(f'{name} {key}: signature runner differs from the single-shape model '
                                 f'(max {float(np.max(np.abs(got_sig - ref_plain)))})')
        single_bytes.append(os.path.getsize(single))
    return {
        'signatures': len(shapes),
        'bitIdentical': True,
        'bytes': os.path.getsize(path),
        'squareSingleBytes': single_bytes[0],
        'separateFilesBytes': sum(single_bytes),
    }


# ─── single-signature view (what the native module does before creating an interpreter) ──────
# LiteRT applies the XNNPACK delegate to EVERY subgraph when an interpreter is created, so a
# 39-subgraph model would pack the weights 39 times (~1.9 GB, measured on the host). The native
# module therefore never instantiates the multi-shape file directly: it patches a private
# (copy-on-write) mapping of it so that the model's `subgraphs` vector holds only the wanted
# subgraph and `signature_defs` is empty -- a plain single-subgraph model whose bytes otherwise
# stay where they are (weights shared, nothing copied). This is the Python reference of
# OndeviceAi's FlatbufferView (Kotlin/Swift); the JVM test compares against its output.
_MODEL_SUBGRAPHS, _MODEL_SIGNATURE_DEFS = 2, 7       # tflite schema field ids of table Model
_SIG_KEY, _SIG_SUBGRAPH_INDEX = 2, 4                  # field ids of table SignatureDef


def _u32(b, o):
    return int.from_bytes(b[o:o + 4], 'little')


def _field(b, table, fid):
    vt = table - int.from_bytes(b[table:table + 4], 'little', signed=True)
    vt_size = int.from_bytes(b[vt:vt + 2], 'little')
    pos = 4 + 2 * fid
    return int.from_bytes(b[vt + pos:vt + pos + 2], 'little') if pos + 2 <= vt_size else 0


def _vector(b, table, fid):
    off = _field(b, table, fid)
    if not off:
        return None, 0
    vec = table + off + _u32(b, table + off)
    return vec, _u32(b, vec)


def _elem(b, vec, i):
    p = vec + 4 + 4 * i
    return p + _u32(b, p)


def signature_subgraphs(data):
    """{signature_key: subgraph_index} of a .tflite flatbuffer."""
    root = _u32(data, 0)
    vec, n = _vector(data, root, _MODEL_SIGNATURE_DEFS)
    out = {}
    for i in range(n):
        sig = _elem(data, vec, i)
        koff = _field(data, sig, _SIG_KEY)
        kpos = sig + koff + _u32(data, sig + koff)
        key = bytes(data[kpos + 4:kpos + 4 + _u32(data, kpos)]).decode()
        soff = _field(data, sig, _SIG_SUBGRAPH_INDEX)
        out[key] = _u32(data, sig + soff) if soff else 0
    return out


def single_signature_view(data, key):
    """Copy of `data` whose only subgraph is the one behind signature `key` (no signatures left)."""
    buf = bytearray(data)
    index = signature_subgraphs(buf)[key]
    root = _u32(buf, 0)
    vec, n = _vector(buf, root, _MODEL_SUBGRAPHS)
    assert 0 <= index < n
    target = _elem(buf, vec, index)
    buf[vec + 4:vec + 8] = (target - (vec + 4)).to_bytes(4, 'little')
    buf[vec:vec + 4] = (1).to_bytes(4, 'little')
    svec, _ = _vector(buf, root, _MODEL_SIGNATURE_DEFS)
    if svec is not None:
        buf[svec:svec + 4] = (0).to_bytes(4, 'little')
    return bytes(buf)


def signature_table(name):
    """[{key, height, width, anchors}] for models.json."""
    imgsz = YOLO_MODELS[name]['imgsz']
    return [{'key': signature_key(h, w), 'height': h, 'width': w,
             'anchors': (h // 8) * (w // 8) + (h // 16) * (w // 16) + (h // 32) * (w // 32)}
            for (h, w) in letterbox_shapes(imgsz)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    e = sub.add_parser('export')
    e.add_argument('--models', default=','.join(YOLO_MODELS))
    e.add_argument('--jobs', type=int, default=2)
    m = sub.add_parser('merge')
    m.add_argument('--models', default=','.join(YOLO_MODELS))
    m.add_argument('--no-verify', action='store_true')
    wk = sub.add_parser('worker')
    wk.add_argument('items', nargs='+')
    args = ap.parse_args()
    setup_env()
    if args.cmd == 'worker':
        worker(args.items)
    elif args.cmd == 'export':
        export_all_shapes([n for n in args.models.split(',') if n], jobs=args.jobs)
    elif args.cmd == 'merge':
        for name in [n for n in args.models.split(',') if n]:
            t0 = time.time()
            path = merge(name)
            log(f'[merge] {name}: {path} ({os.path.getsize(path) / 1e6:.2f} MB, {time.time() - t0:.0f}s)')
            if not args.no_verify:
                log(f'[merge] {name}: verify {json.dumps(verify_merged(name))}')


if __name__ == '__main__':
    main()
