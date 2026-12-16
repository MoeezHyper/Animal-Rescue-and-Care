"""End-to-end check: the app's JS on-device pipelines against expected.json.

Runs every case in frontend/src/ondevice/__fixtures__/expected.json through the
real JavaScript code (src/ondevice/pipelines.js, ocr/document.js) with a mocked
native module, and judges the Result with the self-test's own evaluateCaseV1.
The mock answers exactly what the native module would return on the phone:

  images     runImageModel -> raw TFLite output for the reference device input
             (app.py prepare_inference_image + ultralytics rect letterbox, run
             through the matching signature of the multi-shape model; reference.py)
             plus the letterbox geometry the native module reports
  audio      decodeAudio -> the reference 16 kHz waveform; runModel -> the
             recorded YAMNet / species-head outputs, in call order, after
             checking that the JS input tensor equals the Python one
  documents  recognizeText / analyzePdf -> the ML Kit / PdfBox recordings in
             ocr_recordings/ (locked PDF -> E_PDF_PASSWORD)

So a PASS means expected.json, the exported models and the JS post-processing
agree; what remains device-specific is only the native decode/OCR itself.

Usage: python -I check_js_pipelines.py   (needs `node` on PATH; ~1 min)
Exit code 1 when any case fails.
"""
import base64
import json
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np  # noqa: E402

from common import BUILD_DIR, FIXTURES_DIR, FRONTEND_DIR, HERE, ensure_dir, read_json  # noqa: E402
from reference import DeviceApp, call_endpoint, yamnet_hop_windows  # noqa: E402


def _b64(values):
    return base64.b64encode(np.asarray(values, dtype='<f4').tobytes()).decode()


def dump_images(dev, cases):
    """Per image fixture and YOLO model: what native runImageModel returns."""
    app = dev.app
    out = {}
    for name in sorted({c['file'] for c in cases if c['call']['fn'] in ('detectBreed', 'detectEyeDisease')}):
        with open(os.path.join(FIXTURES_DIR, name), 'rb') as fh:
            data = fh.read()
        full_h, full_w = np.asarray(app.decode_image_rgb(data)).shape[:2]
        prepared = app.prepare_inference_image(data)       # RGB, <= 640 px, JPEG q90 round trip
        cap = max(prepared.shape[:2]) / max(full_w, full_h)  # native folds the cap into `ratio`
        out[name] = {}
        for key, model in dev.yolo.items():
            raw, geo = model.raw(prepared)
            out[name][key] = {'output': _b64(raw), 'shape': list(raw.shape), 'ratio': geo['ratio'] * cap,
                              'padX': geo['padX'], 'padY': geo['padY'], 'width': int(full_w), 'height': int(full_h),
                              'inputSize': model.size, 'inputWidth': geo['inputWidth'],
                              'inputHeight': geo['inputHeight'], 'resizedWidth': geo['resizedWidth'],
                              'resizedHeight': geo['resizedHeight'], 'preparedWidth': int(prepared.shape[1]),
                              'preparedHeight': int(prepared.shape[0]), 'letterbox': model.mode,
                              'signature': geo['signature']}
    return out


def dump_audio(dev, cases):
    """Per emotion case: the decoded waveform and every runModel call in order."""
    app = dev.app
    calls = []
    yamnet, head = app.yamnet_model, app.audio_classifier_model
    plain_embed = yamnet.embed

    def recording_embed(waveform):
        rows = plain_embed(waveform)
        for window, row in zip(yamnet_hop_windows(waveform), rows):
            calls.append({'model': 'yamnet', 'input': _b64(window), 'output': _b64(row), 'shape': [1, 1024]})
        return rows

    class RecordingHead:
        def __call__(self, x, training=False):
            probs = head(x)
            calls.append({'model': 'audio_head', 'input': _b64(np.asarray(x).reshape(-1)),
                          'output': _b64(probs.reshape(-1)), 'shape': [1, 3]})
            return probs

    yamnet.embed = recording_embed
    app.audio_classifier_model = RecordingHead()
    out = {}
    try:
        for case in cases:
            if case['call']['fn'] != 'detectEmotion':
                continue
            with open(os.path.join(FIXTURES_DIR, case['file']), 'rb') as fh:
                data = fh.read()
            waveform = app.preprocess_audio_for_yamnet(data, case['file'])
            calls.clear()
            call_endpoint(app, 'emotion', data, case['call']['species'], case['file'])
            out[case['id']] = {'waveform': _b64(waveform), 'calls': list(calls)}
    finally:
        yamnet.embed = plain_embed
        app.audio_classifier_model = head
    return out


def main():
    node = shutil.which('node')
    if not node:
        sys.exit('node is not on PATH')
    expected = read_json(os.path.join(FIXTURES_DIR, 'expected.json'))
    dev = DeviceApp('device_app_js_check')
    dump = {'images': dump_images(dev, expected['cases']), 'audio': dump_audio(dev, expected['cases'])}
    dump_path = os.path.join(ensure_dir(BUILD_DIR), 'js_pipeline_inputs.json')
    with open(dump_path, 'w', encoding='utf-8') as fh:
        json.dump(dump, fh)
    proc = subprocess.run([node, os.path.join(HERE, 'check_js_pipelines.mjs'), FRONTEND_DIR, HERE, dump_path],
                          cwd=FRONTEND_DIR, check=False)
    sys.exit(proc.returncode)


if __name__ == '__main__':
    main()
