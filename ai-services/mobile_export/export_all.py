"""Export every ai-services model for on-device inference and verify the result.

Writes into frontend/assets/models/:
  cat_dog_detection.tflite, pet_breed.tflite, dog_eyes_disease.tflite,
  cat_eyes_disease.tflite   YOLOv8 detectors, fp16 weights, float32 I/O, ONE file per
                            detector with one SignatureDef per ultralytics rect-letterbox
                            shape (key h{H}_w{W}; weights shared, see yolo_shapes.py):
                            NHWC [1,H,W,3] RGB 0..1 -> [1, 4+nc, N] (no NMS)
  yamnet.tflite             YAMNet, fixed [15600] waveform input -> [1, 1024]
                            embedding (one 0.96 s patch per call), fp32 (bit-exact)
  audio_head.tflite         audio_classifier.keras species head, [1,1024] -> [1,3]
  cat_emotion_rf.json,
  dog_emotion_rf.json       RandomForest tree dumps (see README "RF format")
  models.json               metadata: files, shapes, labels, thresholds, sha256

Usage (from anywhere; see README.md for the Python environment):
  python -I export_all.py                  # export everything + verify
  python -I export_all.py --only yolo,rf   # subset (yolo, yamnet, head, rf)
  python -I export_all.py --jobs 3         # parallel per-shape YOLO exports (~1 GB RAM each)
  python -I export_all.py --verify-only    # re-verify the current assets
The verification report is printed and saved to build/verify_report.json.
"""
import argparse
import datetime
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from common import (ASSETS_DIR, BUILD_DIR, LETTERBOX_PAD, MODELS_DIR, TFHUB_CACHE_DIR, YAMNET_HANDLE,  # noqa: E402
                    YAMNET_HOP, YAMNET_SAMPLE_RATE, YAMNET_WINDOW, YOLO_MODELS, YOLO_NMS_DEFAULTS, ensure_dir,
                    load_app, patch_keras_dense, read_json, setup_env, sha256_file, tflite_io, write_json)

setup_env()

STEPS = ('yolo', 'yamnet', 'head', 'rf')
# Shared with app.py (asserted against it in build_metadata so they can never drift).
AUDIO_LABELS = ['cat', 'dog', 'none']


def log(msg):
    print(msg, flush=True)


# ─── YOLOv8 → multi-shape TFLite ─────────────────────────────────────────────
def export_yolo(names, jobs=2):
    """Per-shape ultralytics exports (cached in build/yolo_shapes), merged into one
    multi-signature file per detector in assets, each signature verified bit-identical."""
    import yolo_shapes
    t0 = time.time()
    yolo_shapes.export_all_shapes(names, jobs=jobs)
    report = {}
    for name in names:
        dst = yolo_shapes.merge(name)
        report[name] = yolo_shapes.verify_merged(name)
        log(f'[yolo] {name}: {len(yolo_shapes.letterbox_shapes(YOLO_MODELS[name]["imgsz"]))} shapes -> {dst} '
            f'({os.path.getsize(dst) / 1e6:.2f} MB; square-only export '
            f'{report[name]["squareSingleBytes"] / 1e6:.2f} MB; separate files would be '
            f'{report[name]["separateFilesBytes"] / 1e6:.1f} MB)')
    write_json(os.path.join(BUILD_DIR, 'yolo_merge_report.json'), report)
    log(f'[yolo] done in {time.time() - t0:.0f}s')


# ─── YAMNet → fixed-input TFLite ─────────────────────────────────────────────
def yamnet_saved_model_dir():
    """Local TF-Hub cache of YAMNet (downloaded once if missing)."""
    import tensorflow_hub as hub
    os.environ['TFHUB_CACHE_DIR'] = TFHUB_CACHE_DIR
    return hub.resolve(YAMNET_HANDLE)


def export_yamnet(half=False):
    """Default fp32 weights: embeddings bit-exact with the TF-Hub SavedModel the server runs.
    half=True (--yamnet-fp16) saves ~6.4 MB but fp16 rounding of the STFT/mel constants
    gives cosine >= 0.997 and flipped one near-tie emotion on ESC-50."""
    import tensorflow as tf
    yam = tf.saved_model.load(yamnet_saved_model_dir())

    # Only the 1024-d embedding is needed on the phone; dropping the 521-class
    # AudioSet scores head saves ~1 MB. The graph is otherwise unchanged.
    @tf.function(input_signature=[tf.TensorSpec([YAMNET_WINDOW], tf.float32)])
    def embed(waveform):
        _scores, embeddings, _spectrogram = yam(waveform)
        return {'embeddings': embeddings}

    conv = tf.lite.TFLiteConverter.from_concrete_functions([embed.get_concrete_function()], yam)
    if half:
        conv.optimizations = [tf.lite.Optimize.DEFAULT]
        conv.target_spec.supported_types = [tf.float16]
    conv.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS]  # no Flex ops on device
    dst = os.path.join(ASSETS_DIR, 'yamnet.tflite')
    with open(dst, 'wb') as fh:
        fh.write(conv.convert())
    log(f'[yamnet] -> {dst} ({os.path.getsize(dst) / 1e6:.2f} MB)')


# ─── Species head (Keras) → TFLite ───────────────────────────────────────────
def export_head():
    import keras
    import tensorflow as tf
    patch_keras_dense()
    model = keras.models.load_model(os.path.join(MODELS_DIR, 'audio_classifier.keras'), compile=False)
    sm_dir = os.path.join(BUILD_DIR, 'audio_head_saved_model')
    if os.path.isdir(sm_dir):
        shutil.rmtree(sm_dir)
    # TFLiteConverter.from_keras_model crashes on this Keras 3 model; the
    # SavedModel route (model.export) converts cleanly.
    model.export(sm_dir, verbose=False)
    conv = tf.lite.TFLiteConverter.from_saved_model(sm_dir)
    conv.optimizations = [tf.lite.Optimize.DEFAULT]
    conv.target_spec.supported_types = [tf.float16]
    dst = os.path.join(ASSETS_DIR, 'audio_head.tflite')
    with open(dst, 'wb') as fh:
        fh.write(conv.convert())
    log(f'[head] -> {dst} ({os.path.getsize(dst) / 1e6:.2f} MB)')


# ─── RandomForest → JSON ─────────────────────────────────────────────────────
def _num(v):
    """Compact JSON number: integral floats as ints (0.0 -> 0)."""
    v = float(v)
    return int(v) if v.is_integer() else v


def export_rf(pet):
    """Dump a fitted sklearn RandomForestClassifier as flat per-tree arrays.

    Node n is a leaf when left[n] == -1; then feature[n] indexes `leaf`, the
    tree's list of class-probability rows (classes_ order). Internal nodes go
    left when float32(x[feature[n]]) <= threshold[n]. Thresholds are stored as
    the largest float32 <= sklearn's float64 threshold: for float32 features
    the comparison is then bit-for-bit identical to sklearn, and the values fit
    a Float32Array. predict_proba = mean of the reached leaf rows.
    """
    import joblib
    import numpy as np
    rf = joblib.load(os.path.join(MODELS_DIR, f'{pet}_emotion_model.pkl'))
    trees = []
    for est in rf.estimators_:
        t = est.tree_
        values = t.value[:, 0, :]
        values = values / values.sum(axis=1, keepdims=True)  # already fractions in sklearn>=1.4; idempotent
        left, right = t.children_left.tolist(), t.children_right.tolist()
        feature, threshold, leaf = [], [], []
        for n in range(t.node_count):
            if left[n] == -1:
                feature.append(len(leaf))
                threshold.append(0)
                leaf.append([_num(v) for v in values[n]])
            else:
                thr64 = float(t.threshold[n])
                thr32 = np.float32(thr64)
                if float(thr32) > thr64:  # round toward -inf so x32 <= thr32  <=>  x32 <= thr64
                    thr32 = np.nextafter(thr32, np.float32(-np.inf))
                feature.append(int(t.feature[n]))
                threshold.append(thr32)  # np.float32: written in shortest float32 form
        trees.append({'left': left, 'right': right, 'feature': feature, 'threshold': threshold, 'leaf': leaf})
    classes = [c.item() if hasattr(c, 'item') else c for c in rf.classes_]
    app_labels = _app_emotion_labels(pet, classes)
    payload = {
        'format': 'sklearn-random-forest/v1',
        'pet': pet,
        'nFeatures': int(rf.n_features_in_),
        'classes': classes,
        'labels': app_labels,
        'nTrees': len(trees),
        'trees': trees,
    }
    dst = os.path.join(ASSETS_DIR, f'{pet}_emotion_rf.json')
    _write_compact_json(dst, payload)
    log(f'[rf] {pet}: {len(trees)} trees, {sum(len(t["left"]) for t in trees)} nodes -> {dst} '
        f'({os.path.getsize(dst) / 1e6:.2f} MB)')


def _write_compact_json(path, payload):
    """JSON with float32 thresholds written in their shortest round-trip form."""
    import json
    import numpy as np

    def enc(obj):
        if isinstance(obj, dict):
            return '{' + ','.join(json.dumps(k) + ':' + enc(v) for k, v in obj.items()) + '}'
        if isinstance(obj, list):
            return '[' + ','.join(enc(v) for v in obj) + ']'
        if isinstance(obj, np.floating):
            s = np.format_float_positional(obj, unique=True, trim='-') if abs(obj) >= 1e-4 or obj == 0 \
                else np.format_float_scientific(obj, unique=True, trim='-')
            return s
        return json.dumps(obj)
    with open(path, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write(enc(payload))


def _app_emotion_labels(pet, classes):
    """Display label per classes_ entry, resolved exactly like app.predict_from_waveform."""
    by_index = {'cat': {0: 'Angry', 1: 'Defense', 2: 'Distressed', 3: 'Fighting', 4: 'Happy'},
                'dog': {0: 'Angry', 1: 'Calm', 2: 'Distressed', 3: 'Neutral'}}[pet]
    lookup = {v.lower(): v for v in by_index.values()}
    return [by_index.get(c) if isinstance(c, int) else lookup.get(str(c).strip().lower()) for c in classes]


# ─── models.json ─────────────────────────────────────────────────────────────
def build_metadata():
    from ultralytics import YOLO
    app = load_app('srv_app')
    models = {}
    import yolo_shapes
    for name, spec in YOLO_MODELS.items():
        path = os.path.join(ASSETS_DIR, f'{name}.tflite')
        signatures = yolo_shapes.signature_table(name)
        with open(path, 'rb') as fh:
            data = fh.read()
        assert list(yolo_shapes.signature_subgraphs(data)) == [s['key'] for s in signatures], name
        # Square signature through the same single-subgraph view the phone uses.
        ins, outs, ops = tflite_io(path, content=yolo_shapes.single_signature_view(data, signatures[0]['key']))
        labels = [YOLO(os.path.join(MODELS_DIR, f'{name}.pt')).names[i] for i in range(outs[0]['shape'][1] - 4)]
        app_labels = {'pet_breed': app.PET_BREED_CLASSES, 'cat_eyes_disease': app.CAT_EYE_DISEASE_CLASSES,
                      'dog_eyes_disease': app.DOG_EYE_DISEASE_CLASSES}.get(name)
        assert app_labels is None or app_labels == labels, f'{name}: .pt names differ from app.py'
        models[name] = {
            'file': os.path.basename(path),
            'kind': 'yolov8-detect',
            'inputSize': spec['imgsz'],
            'inputShape': ins[0]['shape'],
            'inputLayout': 'NHWC float32 RGB 0..1, ultralytics LetterBox(auto=True, stride=32): long side '
                           '= inputSize, short side padded (114, centred) to the next multiple of 32; '
                           'run the signature h{H}_w{W} of that shape',
            'outputShape': outs[0]['shape'],
            'outputLayout': '[1, 4+nc, N]: rows 0-3 = cx, cy, w, h normalised to the input width/height; '
                            'rows 4.. = per-class scores (already sigmoid); no NMS in the graph; '
                            'N = (H/8)(W/8) + (H/16)(W/16) + (H/32)(W/32)',
            'letterbox': 'rect',
            'stride': yolo_shapes.STRIDE,
            'signatures': signatures,
            'labels': labels,
            'predict': {**spec['predict'], **{k: YOLO_NMS_DEFAULTS[k] for k in ('iou', 'maxDet', 'agnostic')}},
            'letterboxPad': LETTERBOX_PAD,
            'weights': 'fp16',
            'bytes': os.path.getsize(path),
            'sha256': sha256_file(path),
        }
    models['cat_dog_detection']['note'] = 'app.py lower-cases these labels (cat/dog) for the species gate'

    path = os.path.join(ASSETS_DIR, 'yamnet.tflite')
    ins, outs, ops = tflite_io(path)
    emb_index = next(o['index'] for o in outs if o['shape'][-1] == 1024)
    models['yamnet'] = {
        'file': 'yamnet.tflite',
        'kind': 'yamnet-embedding',
        'inputShape': ins[0]['shape'],
        'sampleRate': YAMNET_SAMPLE_RATE,
        'windowSamples': YAMNET_WINDOW,
        'hopSamples': YAMNET_HOP,
        'framing': 'zero-pad the waveform to max(15600, 15600 + k*7680) samples (smallest k), run one '
                   'window per 7680-sample hop, stack the [1,1024] embeddings, then mean-pool',
        'outputs': [{'index': o['index'], 'name': o['name'], 'shape': o['shape']} for o in outs],
        'embeddingOutputIndex': emb_index,
        'embeddingSize': 1024,
        'weights': 'fp16' if os.path.getsize(path) < 10e6 else 'fp32',  # fp32 ~ 15 MB
        'builtinOpsOnly': not any(op.startswith('Flex') for op in ops),
        'bytes': os.path.getsize(path),
        'sha256': sha256_file(path),
    }

    path = os.path.join(ASSETS_DIR, 'audio_head.tflite')
    ins, outs, ops = tflite_io(path)
    assert [app.AUDIO_CLASSIFIER_LABELS[i] for i in range(3)] == AUDIO_LABELS
    models['audio_head'] = {
        'file': 'audio_head.tflite',
        'kind': 'keras-dense-softmax',
        'inputShape': ins[0]['shape'],
        'outputShape': outs[0]['shape'],
        'labels': AUDIO_LABELS,
        'weights': 'fp16',
        'bytes': os.path.getsize(path),
        'sha256': sha256_file(path),
    }

    for pet in ('cat', 'dog'):
        path = os.path.join(ASSETS_DIR, f'{pet}_emotion_rf.json')
        rf = read_json(path)
        assert rf['labels'] == app.EMOTION_LABELS_BY_PET[pet], f'{pet} RF labels differ from app.py'
        models[f'{pet}_emotion_rf'] = {
            'file': os.path.basename(path),
            'kind': 'sklearn-random-forest',
            'format': rf['format'],
            'nFeatures': rf['nFeatures'],
            'nTrees': rf['nTrees'],
            'nodes': sum(len(t['left']) for t in rf['trees']),
            'classes': rf['classes'],
            'labels': rf['labels'],
            'bytes': os.path.getsize(path),
            'sha256': sha256_file(path),
        }

    meta = {
        'version': 1,
        'generatedAt': datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),
        'generator': 'ai-services/mobile_export/export_all.py',
        'sources': {
            'yolo': 'ai-services/models/*.pt via ultralytics export(format=tflite, half=True, imgsz=(H, W)) '
                    'per letterbox shape, merged by yolo_shapes.py',
            'yamnet': YAMNET_HANDLE,
            'audio_head': 'ai-services/models/audio_classifier.keras',
            'rf': 'ai-services/models/{cat,dog}_emotion_model.pkl',
        },
        'thresholds': {
            'speciesGate': app.SPECIES_GATE_THRESHOLD,
            'breedConfidence': app.BREED_CONFIDENCE_THRESHOLD,
            'breedCandidateConf': app.BREED_CANDIDATE_CONF,
            'mixedBreedTop1Max': app.MIXED_BREED_TOP1_MAX,
            'mixedBreedTop2Min': app.MIXED_BREED_TOP2_MIN,
            'mixedBreedIouMin': app.MIXED_BREED_IOU_MIN,
            'eyeDiseaseConfidence': app.EYE_DISEASE_CONFIDENCE_THRESHOLD,
            'minAudioSeconds': app.MIN_AUDIO_SECONDS,
            'maxAudioSeconds': app.MAX_AUDIO_SECONDS,
            'catEmotionSamples': app.TARGET_SAMPLES,
        },
        'models': models,
    }
    write_json(os.path.join(ASSETS_DIR, 'models.json'), meta)
    log(f'[meta] -> {os.path.join(ASSETS_DIR, "models.json")}')
    return meta


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--only', default=','.join(STEPS), help='comma list of: ' + ', '.join(STEPS))
    parser.add_argument('--verify-only', action='store_true')
    parser.add_argument('--no-verify', action='store_true')
    parser.add_argument('--yamnet-fp16', action='store_true',
                        help='export YAMNet with fp16 weights (-6.4 MB, not bit-exact; default fp32)')
    parser.add_argument('--jobs', type=int, default=2, help='parallel per-shape YOLO exports')
    args = parser.parse_args()
    ensure_dir(ASSETS_DIR)
    ensure_dir(BUILD_DIR)
    if not args.verify_only:
        steps = [s.strip() for s in args.only.split(',') if s.strip()]
        for step in steps:
            if step == 'yolo':
                export_yolo(list(YOLO_MODELS), jobs=args.jobs)
            elif step == 'yamnet':
                export_yamnet(half=args.yamnet_fp16)
            elif step == 'head':
                export_head()
            elif step == 'rf':
                for pet in ('cat', 'dog'):
                    export_rf(pet)
            else:
                parser.error(f'unknown step {step}')
        build_metadata()
    if not args.no_verify:
        import verify_models
        verify_models.main()


if __name__ == '__main__':
    main()
