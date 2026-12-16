"""Verify the exported on-device models against the original ai-services models.

  YOLO     multi-shape TFLite fp16 (the signature for each input shape, through the
           single-signature view the phone uses) vs PyTorch .pt on the SAME
           ultralytics rect-letterboxed input (LetterBox auto=True, stride 32, as
           app.py predicts): max |diff| of the raw box coordinates (pixels) and
           class scores, and whether the post-NMS detections (labels, order) agree.
           Besides the fixtures, centre crops of the demo photo at several aspect
           ratios exercise portrait, landscape and extreme signatures.
  YAMNet   fixed-input TFLite, one call per 0.48 s hop, vs the TF-Hub SavedModel
           run on the whole waveform: per-frame max |diff| + mean-embedding cosine.
  Head     TFLite vs Keras on real mean embeddings + random non-negative vectors.
  RF       JSON tree evaluator vs sklearn predict_proba.

Inputs are the self-test fixtures when they exist (images/audio in
frontend/src/ondevice/__fixtures__) plus demo-assets/stray-dog.jpg and a few
synthetic waveforms, so verification never needs the network.
Usage: python -I verify_models.py   (also run by export_all.py)
"""
import glob
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np  # noqa: E402

from common import (ASSETS_DIR, BUILD_DIR, DEMO_DIR, FIXTURES_DIR, MODELS_DIR, YOLO_MODELS, load_app,  # noqa: E402
                    patch_keras_dense, read_json, setup_env, write_json)

setup_env()


def _images():
    paths = [os.path.join(DEMO_DIR, 'stray-dog.jpg')]
    paths += sorted(p for p in glob.glob(os.path.join(FIXTURES_DIR, '*'))
                    if p.lower().endswith(('.jpg', '.jpeg', '.png')) and 'vet-report' not in os.path.basename(p))
    return list(dict.fromkeys(paths))


def _waveforms():
    """(name, 16 kHz float32 waveform) — fixture WAVs via librosa + synthetic clips."""
    import librosa
    out = []
    for p in sorted(glob.glob(os.path.join(FIXTURES_DIR, '*.wav'))):
        out.append((os.path.basename(p), librosa.load(p, sr=16000, mono=True)[0]))
    rng = np.random.default_rng(0)
    sr = 16000
    for k, seconds in enumerate((0.7, 1.9, 4.3)):
        t = np.arange(int(sr * seconds)) / sr
        tone = 0.4 * np.sin(2 * np.pi * rng.uniform(300, 900) * t) * (np.sin(2 * np.pi * rng.uniform(1, 4) * t) > 0)
        out.append((f'synthetic_{k}_{seconds}s', (tone + 0.02 * rng.standard_normal(len(t))).astype(np.float32)))
    return out


def _rgb_inputs(app):
    """(label, RGB array): fixtures/demo photos + centre crops at several aspect ratios."""
    out = []
    for path in _images():
        with open(path, 'rb') as fh:
            out.append((os.path.basename(path), np.asarray(app.decode_image_rgb(fh.read()))))
    base = out[0][1]
    h, w = base.shape[:2]
    for aw, ah in ((16, 9), (9, 16), (3, 1), (1, 3), (5, 4), (2, 3), (21, 9)):
        cw, ch = (w, round(w * ah / aw)) if w * ah / aw <= h else (round(h * aw / ah), h)
        y0, x0 = (h - ch) // 2, (w - cw) // 2
        out.append((f'{out[0][0]}@{aw}x{ah}', np.ascontiguousarray(base[y0:y0 + ch, x0:x0 + cw])))
    return out


def verify_yolo(report):
    import torch
    from ultralytics import YOLO
    from reference import TFLiteYolo, yolo_postprocess
    app = load_app('srv_app')
    inputs = _rgb_inputs(app)
    for name, spec in YOLO_MODELS.items():
        conf = spec['predict']['conf']
        net = YOLO(os.path.join(MODELS_DIR, f'{name}.pt')).model.float().eval()
        tfl = TFLiteYolo(name)
        box_diff = score_diff = box_diff_conf = 0.0
        det_rows, same, shapes = [], 0, set()
        for label, rgb in inputs:
            out, geo = tfl.raw(rgb)                                              # boxes normalised
            img, *_ = tfl.letterbox(rgb)
            in_hw = img.shape[:2]
            shapes.add(geo['signature'])
            x = torch.from_numpy(img.astype(np.float32) / 255.0).permute(2, 0, 1)[None]
            with torch.no_grad():
                y = net(x)
            ref = (y[0] if isinstance(y, (list, tuple)) else y).numpy()        # [1, 4+nc, N], boxes in pixels
            scale = np.array([in_hw[1], in_hw[0], in_hw[1], in_hw[0]], np.float32)[None, :, None]
            out_px = out.copy()
            out_px[:, :4, :] *= scale
            box_diff = max(box_diff, float(np.abs(out_px[:, :4] - ref[:, :4]).max()))
            score_diff = max(score_diff, float(np.abs(out[:, 4:] - ref[:, 4:]).max()))
            confident = ref[0, 4:].max(axis=0) > conf  # anchors that can survive the conf filter
            if confident.any():
                box_diff_conf = max(box_diff_conf, float(np.abs(out_px[0, :4, confident] - ref[0, :4, confident]).max()))
            ref_norm = ref.copy()
            ref_norm[:, :4, :] /= scale
            d_ref = yolo_postprocess(ref_norm, in_hw, conf, rgb.shape[:2])
            d_tfl = yolo_postprocess(out, in_hw, conf, rgb.shape[:2])
            lab = lambda d: [(tfl.names[int(c)], round(float(s), 3)) for s, c in zip(d[1], d[2])][:3]  # noqa: E731
            top_same = [c for c in d_ref[2][:1]] == [c for c in d_tfl[2][:1]]
            same += top_same
            conf_delta = float(abs(d_ref[1][0] - d_tfl[1][0])) if len(d_ref[1]) and len(d_tfl[1]) and top_same else None
            det_rows.append({'image': label, 'signature': geo['signature'], 'pt': lab(d_ref), 'tflite': lab(d_tfl),
                             'top1_same': bool(top_same), 'top1_conf_delta': conf_delta})
        report['yolo'][name] = {
            'imgsz': spec['imgsz'], 'images': len(inputs), 'signatures': sorted(shapes),
            'max_abs_box_px': round(box_diff, 4),
            'max_abs_box_px_candidates': round(box_diff_conf, 4),
            'max_abs_class_score': round(score_diff, 5), 'top1_agree': f'{same}/{len(inputs)}', 'detections': det_rows,
        }
        print(f'[verify] {name}: {len(shapes)} signatures, box max|d|={box_diff:.3f}px (candidates '
              f'{box_diff_conf:.3f}px) score max|d|={score_diff:.5f} top1 agree {same}/{len(inputs)}', flush=True)


def verify_audio(report):
    import joblib
    import keras
    import tensorflow as tf
    from export_all import yamnet_saved_model_dir
    from reference import ChunkedYamnet, JsonForest, TFLiteHead
    yam = tf.saved_model.load(yamnet_saved_model_dir())
    chunked = ChunkedYamnet()
    frame_diff, cos_min, means, rows = 0.0, 1.0, [], []
    for name, wave in _waveforms():
        ref = yam(tf.constant(wave))[1].numpy()
        got = chunked.embed(wave)
        assert ref.shape == got.shape, (name, ref.shape, got.shape)
        d = float(np.abs(ref - got).max())
        a, b = ref.mean(0), got.mean(0)
        cos = float(a @ b / np.linalg.norm(a) / np.linalg.norm(b))
        frame_diff, cos_min = max(frame_diff, d), min(cos_min, cos)
        means.append(b)
        rows.append({'clip': name, 'frames': int(ref.shape[0]), 'max_abs': round(d, 5), 'mean_cosine': round(cos, 7)})
    report['yamnet'] = {'clips': rows, 'max_abs_frame_embedding': round(frame_diff, 5), 'min_mean_cosine': round(cos_min, 7)}
    print(f'[verify] yamnet: frame max|d|={frame_diff:.4f} min cosine={cos_min:.6f} over {len(rows)} clips', flush=True)

    patch_keras_dense()
    head_k = keras.models.load_model(os.path.join(MODELS_DIR, 'audio_classifier.keras'), compile=False)
    head_t = TFLiteHead()
    rng = np.random.default_rng(1)
    X = np.vstack([np.array(means, np.float32), np.abs(rng.normal(0, 0.3, (300, 1024))).astype(np.float32)])
    ref = head_k.predict(X, verbose=0)
    got = np.vstack([head_t(x[None]) for x in X])
    report['audio_head'] = {'samples': len(X), 'max_abs_prob': round(float(np.abs(ref - got).max()), 6),
                            'argmax_agree': float((ref.argmax(1) == got.argmax(1)).mean())}
    print(f'[verify] audio_head: max|d|={report["audio_head"]["max_abs_prob"]} argmax agree '
          f'{report["audio_head"]["argmax_agree"]:.3f}', flush=True)

    for pet in ('cat', 'dog'):
        rf = joblib.load(os.path.join(MODELS_DIR, f'{pet}_emotion_model.pkl'))
        forest = JsonForest(os.path.join(ASSETS_DIR, f'{pet}_emotion_rf.json'))
        ref = rf.predict_proba(X)
        got = forest.predict_proba(X)
        report['rf'][pet] = {'samples': len(X), 'max_abs_prob': float(np.abs(ref - got).max()),
                             'argmax_agree': float((ref.argmax(1) == got.argmax(1)).mean())}
        print(f'[verify] {pet}_emotion_rf: max|d|={report["rf"][pet]["max_abs_prob"]:.3g} '
              f'argmax agree {report["rf"][pet]["argmax_agree"]:.3f}', flush=True)


def main():
    report = {'yolo': {}, 'rf': {}, 'models': read_json(os.path.join(ASSETS_DIR, 'models.json'))['generatedAt']}
    verify_yolo(report)
    verify_audio(report)
    write_json(os.path.join(BUILD_DIR, 'verify_report.json'), report)
    print(f'[verify] report -> {os.path.join(BUILD_DIR, "verify_report.json")}', flush=True)
    return report


if __name__ == '__main__':
    main()
