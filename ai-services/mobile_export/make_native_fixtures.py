"""Fixtures for the native module's JVM tests of the RECT letterbox and the multi-shape model view.

Writes frontend/modules/ondevice-ai/android/src/test/resources/rect/:
  plans.json        ultralytics LetterBox geometry for ~700 image sizes (auto=True stride 32 for
                    imgsz 640/768, plus auto=False exact targets), measured from LetterBox's own
                    output (fill colour != 114 -> resized area), not re-derived from the formula
  src_*.rgb.gz      source RGB images (content: a fixture photo, PIL-Lanczos resized)
  lb_*.rgb.gz       ultralytics 8.4 LetterBox(new_shape=imgsz, auto=True, stride=32) of each source
                    (cv2.resize INTER_LINEAR on the BGR array, centred pad 114), as RGB
  multi.tflite      tiny 3-subgraph model merged with yolo_shapes.merge_files
  manifest.json     cases + sha256 of yolo_shapes.single_signature_view(multi, key) for each key

RGB file format (same as resources/parity): gzip of [int32 LE width, int32 LE height, RGB bytes],
each channel stored as the difference (mod 256) from the pixel on its left.

Run: python -I make_native_fixtures.py
"""
import gzip
import hashlib
import json
import os
import random
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np  # noqa: E402

from common import FIXTURES_DIR, FRONTEND_DIR, ensure_dir, setup_env  # noqa: E402

OUT = os.path.join(FRONTEND_DIR, 'modules', 'ondevice-ai', 'android', 'src', 'test', 'resources', 'rect')


def write_rgb(path, rgb):
    h, w = rgb.shape[:2]
    a = rgb.astype(np.int16)
    sub = a.copy()
    sub[:, 1:, :] = (a[:, 1:, :] - a[:, :-1, :]) % 256
    payload = np.array([w, h], '<i4').tobytes() + sub.astype(np.uint8).tobytes()
    with gzip.open(path, 'wb', compresslevel=9) as fh:
        fh.write(payload)


def letterbox(rgb, imgsz, auto=True, new_shape=None):
    import cv2
    from ultralytics.data.augment import LetterBox
    lb = LetterBox(new_shape or (imgsz, imgsz), auto=auto, stride=32)
    out = lb(image=cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
    return cv2.cvtColor(out, cv2.COLOR_BGR2RGB)


def measured_plan(w, h, imgsz=None, target=None):
    """Run LetterBox on a constant image and read the geometry back from its output."""
    img = np.full((h, w, 3), 200, np.uint8)
    if target:
        out = letterbox(img, None, auto=False, new_shape=target)
    else:
        out = letterbox(img, imgsz, auto=True)
    H, W = out.shape[:2]
    ys, xs = np.where(out[:, :, 0] != 114)
    top, left = int(ys.min()), int(xs.min())
    new_h, new_w = int(ys.max()) - top + 1, int(xs.max()) - left + 1
    return {'w': w, 'h': h, 'imgsz': imgsz, 'target': list(target) if target else None,
            'H': H, 'W': W, 'newW': new_w, 'newH': new_h, 'left': left, 'top': top}


def tiny_models(tmp):
    """Three single-subgraph models whose only difference is the input shape + a shape constant."""
    import tensorflow as tf
    rng = np.random.default_rng(7)
    kernel = tf.constant(rng.standard_normal((3, 3, 3, 4)).astype(np.float32))
    bias = tf.constant(rng.standard_normal(4).astype(np.float32))
    paths = []
    for (h, w) in [(64, 64), (32, 64), (64, 32)]:
        def make(h, w):
            anchors = tf.constant((np.arange(h * w, dtype=np.float32) / (h * w)).reshape(1, h * w, 1))

            @tf.function(input_signature=[tf.TensorSpec([1, h, w, 3], tf.float32)])
            def f(x):
                y = tf.nn.relu(tf.nn.conv2d(x, kernel, 1, 'SAME') + bias)
                return tf.reshape(y, [1, h * w, 4]) + anchors
            return f

        conv = tf.lite.TFLiteConverter.from_concrete_functions([make(h, w).get_concrete_function()])
        path = os.path.join(tmp, f'tiny_{h}x{w}.tflite')
        with open(path, 'wb') as fh:
            fh.write(conv.convert())
        paths.append((f'h{h}_w{w}', path, (h, w)))
    return paths


def main():
    setup_env()
    from PIL import Image
    import yolo_shapes as ys
    ensure_dir(OUT)
    rnd = random.Random(1234)

    plans = []
    sizes = {(640, 480), (480, 640), (640, 427), (427, 640), (640, 360), (360, 640), (640, 640), (500, 500),
             (320, 240), (211, 158), (97, 173), (640, 1), (1, 640), (640, 15), (639, 17), (640, 304), (640, 305),
             (640, 336), (640, 337), (608, 640), (640, 593), (1, 1), (33, 31)}
    while len(sizes) < 340:
        sizes.add((rnd.randint(1, 640), rnd.randint(1, 640)))
    for (w, h) in sorted(sizes):
        for imgsz in (640, 768):
            plans.append(measured_plan(w, h, imgsz=imgsz))
    for (w, h, th, tw) in [(640, 480, 640, 640), (480, 640, 640, 640), (640, 427, 480, 640), (211, 158, 320, 320),
                           (97, 173, 256, 256), (640, 360, 384, 640), (300, 400, 640, 480)]:
        plans.append(measured_plan(w, h, target=(th, tw)))
    with open(os.path.join(OUT, 'plans.json'), 'w', newline='\n') as fh:
        json.dump(plans, fh, separators=(',', ':'))

    photo = np.asarray(Image.open(os.path.join(FIXTURES_DIR, 'dog_shiba.jpg')).convert('RGB'))
    cases = []
    # Small imgsz keeps the fixtures small (the arithmetic does not depend on it) + one real case each
    # for 640 (upscale 480x360 -> 640x480) and 768 (cat-eye: 640-capped portrait -> 768x512).
    for (w, h, imgsz) in [(211, 158, 256), (97, 173, 256), (120, 90, 160), (90, 120, 160), (100, 57, 160),
                          (160, 7, 160), (63, 160, 160), (480, 360, 640), (427, 640, 768)]:
        src = np.asarray(Image.fromarray(photo).resize((w, h), Image.LANCZOS))
        out = letterbox(src, imgsz)
        sname, oname = f'src_{w}x{h}.rgb.gz', f'lb_{w}x{h}_{imgsz}.rgb.gz'
        write_rgb(os.path.join(OUT, sname), src)
        write_rgb(os.path.join(OUT, oname), out)
        cases.append({'src': sname, 'file': oname, 'imgsz': imgsz, 'H': out.shape[0], 'W': out.shape[1]})

    with tempfile.TemporaryDirectory() as tmp:
        entries = tiny_models(tmp)
        multi = os.path.join(OUT, 'multi.tflite')
        ys.merge_files([(k, p) for k, p, _ in entries], multi)
        data = open(multi, 'rb').read()
        sigs = ys.signature_subgraphs(data)
        views = {}
        from ai_edge_litert.interpreter import Interpreter
        for k, p, (h, w) in entries:
            view = ys.single_signature_view(data, k)
            views[k] = {'subgraph': sigs[k], 'sha256': hashlib.sha256(view).hexdigest(), 'height': h, 'width': w}
            # The view must run and equal the single-shape model.
            x = np.random.default_rng(1).random((1, h, w, 3), dtype=np.float32)
            outs = []
            for content in (view, open(p, 'rb').read()):
                it = Interpreter(model_content=content)
                it.allocate_tensors()
                it.set_tensor(it.get_input_details()[0]['index'], x)
                it.invoke()
                outs.append(it.get_tensor(it.get_output_details()[0]['index']))
            assert np.array_equal(outs[0], outs[1]), k
    manifest = {'letterbox': cases, 'multi': {'file': 'multi.tflite', 'subgraphs': len(entries),
                                              'sha256': hashlib.sha256(data).hexdigest(), 'views': views}}
    with open(os.path.join(OUT, 'manifest.json'), 'w', newline='\n') as fh:
        json.dump(manifest, fh, indent=1)
        fh.write('\n')
    print(f'{len(plans)} plans, {len(cases)} letterbox cases, multi.tflite {len(data)} bytes -> {OUT}')


if __name__ == '__main__':
    main()
