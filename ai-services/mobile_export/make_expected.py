"""Compute frontend/src/ondevice/__fixtures__/expected.json for the self-test screen.

For every case (fixture x on-device entry point) this records:
  expected   what the phone must return. Image + audio cases (reference
             "server"): the SERVER's own response - app.py with the original
             .pt / Keras / TF-Hub YAMNet / sklearn models - so the self-test is a
             server-parity test. Same JSON as the Flask endpoint: on success
             {ok: true, result: <endpoint payload>}, on a user-facing rejection
             {ok: false, code, message, userError: true, status, body}.
             Document cases (reference "device-recording"): see OCR below.
  deviceReference  (image/audio) what the Python reference of the ON-DEVICE
             pipeline returns (reference.py: exported multi-shape TFLite / JSON
             models + app.py's own post-processing); `parity` compares it with
             the server (same outcome, max score delta).
  server     (OCR) what the Flask code returns (RapidOCR) - parity information only.
  tolerance  how the self-test compares the phone's output with `expected`;
             scoreAbs covers the measured device-reference vs server delta
             (fp16 YOLO weights) and the implementation-sensitivity probe.
  margin     how far the deciding scores are from their thresholds; cases with
             a small margin are flagged `fragile`.
  sensitivity  how much `expected` moves under plausible implementation
             differences (another JPEG encoder for the q90 round trip + area
             letterbox resize; a different audio resampler).
             Tolerances are widened to cover it.

OCR cannot run ML Kit on Windows: the device expectation is app.py's parser
applied to ML Kit / PdfBox output recorded on the Android emulator
(ocr_recordings/*.json). The self-test checks the listed structured fields
exactly and the text by character error rate.

Existing OCR cases (and top-level keys this script does not produce) are kept
byte-identical unless --regen-ocr is given: OCR expectations are owned by the
OCR recordings (ocr_recordings/) and may be refreshed separately.

Usage: python -I make_expected.py [--regen-ocr]
"""
import argparse
import datetime
import hashlib
import json
import math
import os
import re
import sys
import time
import types

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import cv2  # noqa: E402

from common import AI_DIR, ASSETS_DIR, FIXTURES_DIR, HERE, read_json, sha256_file, write_json  # noqa: E402
from make_fixtures import FIXTURES, fixture_files  # noqa: E402
from reference import DeviceApp, call_endpoint  # noqa: E402

DEFAULT_CONF_TOL = 0.02
OCR_CONF_TOL = 0.05
CER_MAX = 0.02
DURATION_TOL = {'wav': 0.02, 'm4a': 0.06}  # AAC priming/padding may add a frame or two

# Recorded engine output used for the OCR device expectation (fixture file -> recording).
OCR_RECORDINGS = {
    'vet-report-bruno.png': ['vet-report-bruno.mlkit.json'],
    'vet-report-phone-photo.jpg': ['vet-report-phone-photo.mlkit.json'],
    'vet-report-phone-exif6.jpg': ['vet-report-phone-exif6.mlkit.json'],
    'vet-report-scanned.pdf': ['vet-report-scanned.p1.mlkit.json'],
    'vet-report-textlayer.pdf': ['vet-report-textlayer.pdfbox.json'],
}

# Ground truth of the OCR fixture documents (what the page actually says), in the
# parser's output format. Each OCR case gets a `truth` block: fields the device
# expectation reads correctly are enforced (the self-test fails if the phone
# misses them); the others are known engine misreads, reported as warnings.
_BRUNO_TRUTH = {
    'pet_name': 'Bruno', 'species': 'Dog', 'breed': 'Golden Retriever', 'age': '4 years', 'sex': 'Male',
    'weight_kg': 28.5, 'owner_name': 'Ayesha Khan', 'vet_name': 'Dr. Imran Siddiqui',
    'clinic_name': 'Happy Paws Veterinary Clinic', 'visit_date': '2026-03-14', 'follow_up_date': '2026-03-21',
    'diagnosis': 'Otitis externa (left ear), mild dermatitis',
    'symptoms': 'Itching, ear scratching, mild redness in left ear',
    'medications': [{'name': 'Amoxicillin', 'dosage': '250 mg'}, {'name': 'Otomax ear drops', 'dosage': '5 drops'},
                    {'name': 'Prednisolone', 'dosage': '5 mg'}],
    'vaccinations': ['Rabies (booster)', 'DHPP'],
}
OCR_TRUTH = {
    'vet-report-bruno.png': _BRUNO_TRUTH,
    'vet-report-phone-photo.jpg': _BRUNO_TRUTH,
    'vet-report-phone-exif6.jpg': _BRUNO_TRUTH,
    'vet-report-scanned.pdf': _BRUNO_TRUTH,
    'vet-report-textlayer.pdf': {  # make_fixtures.TEXTLAYER_ROWS
        'pet_name': 'Bruno', 'species': 'Dog', 'weight_kg': 18.5, 'age': '4 years', 'visit_date': '2026-11-02',
        'vet_name': 'Dr. Hina Raza', 'clinic_name': 'Greenfield Animal Clinic',
        'diagnosis': 'Otitis externa (left ear)', 'follow_up_date': '2026-11-16',
        'medications': [{'name': 'Amoxicillin', 'dosage': '250 mg'}, {'name': 'Otomax drops', 'dosage': '4 drops'}],
    },
}

# document.js toOcrEntries(): ML Kit / Apple Vision lines are floored at OCR_MIN_SCORE
# and ML Kit boxes are made MLKIT_BOX_HEIGHT_SCALE taller about their centre line.
PLATFORM_MIN_SCORE = 0.5
MLKIT_BOX_HEIGHT_SCALE = 1.25

ENDPOINTS = {
    'detectBreed': lambda sp: '/predict/breed' + (f'/{sp}' if sp else ''),
    'detectEyeDisease': lambda sp: f'/predict/eye-disease/{sp}',
    'detectEmotion': lambda sp: f'/predict/emotion/{sp}',
    'extractDocument': lambda sp: '/ocr/extract',
}
KIND_OF = {'detectBreed': 'breed', 'detectEyeDisease': 'eye', 'detectEmotion': 'emotion', 'extractDocument': 'ocr'}


def log(msg):
    print(msg, flush=True)


# ─── Case list ───────────────────────────────────────────────────────────────
def build_cases():
    """(case id, fixture key, file, mime, fn, species) for every check the phone runs."""
    by_id = {fx['id']: fx for fx in FIXTURES}
    plan = [
        # images: primary call first, then cross-species / gate rejections
        ('dog_stray', 'detectBreed', 'dog'), ('dog_stray', 'detectBreed', None), ('dog_stray', 'detectBreed', 'cat'),
        ('dog_stray', 'detectEyeDisease', 'cat'),
        ('dog_shiba', 'detectBreed', 'dog'), ('dog_shiba', 'detectEyeDisease', 'dog'),
        ('cat_kitten', 'detectEyeDisease', 'cat'), ('cat_kitten', 'detectBreed', 'cat'),
        ('cat_kitten', 'detectBreed', 'dog'),
        ('cat_siamese_exif', 'detectBreed', 'cat'), ('cat_siamese_exif', 'detectEyeDisease', 'cat'),
        ('dog_eye_cataract', 'detectEyeDisease', 'dog'), ('dog_eye_cataract', 'detectEyeDisease', 'cat'),
        ('cat_eye_conjunctivitis', 'detectEyeDisease', 'cat'), ('cat_eye_conjunctivitis', 'detectEyeDisease', 'dog'),
        ('nonpet_teapot', 'detectBreed', None), ('nonpet_teapot', 'detectEyeDisease', 'dog'),
        # audio (both variants for the primary call; cross-species on wav only)
        ('cat_meow', 'detectEmotion', 'cat'), ('cat_meow', 'detectEmotion', 'dog', 'wav'),
        ('cat_meow_socks', 'detectEmotion', 'cat'),
        ('dog_bark', 'detectEmotion', 'dog'), ('dog_bark', 'detectEmotion', 'cat', 'wav'),
        ('dog_bark_perro', 'detectEmotion', 'dog'),
        ('noise_doorbell', 'detectEmotion', 'cat'),
        # documents
        ('doc_bruno', 'extractDocument', None), ('doc_phone', 'extractDocument', None),
        ('doc_phone_exif', 'extractDocument', None), ('doc_scanned', 'extractDocument', None),
        ('doc_textlayer', 'extractDocument', None), ('doc_locked', 'extractDocument', None),
    ]
    cases = []
    for fid, fn, species, *only in plan:
        fx = by_id[fid]
        for name, mime in fixture_files(fx):
            variant = os.path.splitext(name)[1][1:] if fx['kind'] == 'audio' else None
            if only and variant != only[0]:
                continue
            key = fid + (f'.{variant}' if variant else '')
            cid = f"{fn}:{species or 'any'}:{key}"
            cases.append({'id': cid, 'fixture': key, 'file': name, 'mimeType': mime, 'fn': fn, 'species': species,
                          'variant': variant})
    return cases


# ─── Result normalisation ────────────────────────────────────────────────────
def as_expected(status, body):
    """Flask (status, JSON) -> the on-device Result shape (minus engine/timings)."""
    if status == 200:
        return {'ok': True, 'result': body}
    return {'ok': False, 'code': body.get('code'), 'message': body.get('message'),
            'userError': 400 <= status < 500, 'status': status, 'body': body}


def top_label(fn, exp):
    if not exp['ok']:
        return exp['code']
    r = exp['result']
    return {'detectBreed': r.get('breed'), 'detectEyeDisease': r.get('disease'),
            'detectEmotion': r.get('emotion'), 'extractDocument': None}[fn]


def scores_of(fn, exp):
    """Flat {name: score} of every probability a tolerance applies to."""
    if not exp['ok']:
        body = exp['body']
        return {k: body[k] for k in ('classifier_confidence', 'detection_confidence', 'confidence')
                if isinstance(body.get(k), (int, float))}
    r = exp['result']
    out = {'confidence': r['confidence']}
    if fn == 'detectBreed':
        out.update({f"top:{b['breed']}": b['confidence'] for b in r['top_breeds']})
    elif fn == 'detectEyeDisease':
        out.update({f'all:{k}': v for k, v in r['all_diseases'].items()})
    elif fn == 'detectEmotion':
        out.update({f'all:{k}': v for k, v in r['all_emotions'].items()})
        out['audio_duration_seconds'] = r['audio_duration_seconds']
    return out


def max_delta(a, b):
    keys = set(a) | set(b)
    return max((abs(a.get(k, 0.0) - b.get(k, 0.0)) for k in keys), default=0.0)


def margin_of(fn, exp, app):
    """Distance of the deciding score(s) from the nearest decision boundary."""
    if not exp['ok']:
        body = exp['body']
        if exp['code'] == 'AUDIO_MISMATCH':
            return {'classifier_confidence_minus_half': round(body['classifier_confidence'] - 0.5, 4)}
        if exp['code'] == 'NO_DETECTION' and isinstance(body.get('confidence'), (int, float)):
            return {'threshold_minus_best': round(app.EYE_DISEASE_CONFIDENCE_THRESHOLD - body['confidence'], 4)}
        if exp['code'] == 'LOW_CONFIDENCE':
            return {'threshold_minus_best': round(app.BREED_CONFIDENCE_THRESHOLD - body['confidence'], 4)}
        return {}
    r = exp['result']
    if fn == 'detectBreed':
        confs = sorted((b['confidence'] for b in r['top_breeds']), reverse=True)
        return {'best_minus_threshold': round(r['confidence'] - app.BREED_CONFIDENCE_THRESHOLD, 4),
                'top1_minus_top2': round(confs[0] - (confs[1] if len(confs) > 1 else 0.0), 4)}
    if fn == 'detectEyeDisease':
        confs = sorted(r['all_diseases'].values(), reverse=True)
        return {'best_minus_threshold': round(r['confidence'] - app.EYE_DISEASE_CONFIDENCE_THRESHOLD, 4),
                'top1_minus_top2': round(confs[0] - confs[1], 4)}
    if fn == 'detectEmotion':
        confs = sorted(r['all_emotions'].values(), reverse=True)
        return {'top1_minus_top2': round(confs[0] - confs[1], 4)}
    return {}


def tolerance_for(case, exp, sensitivity):
    """sensitivity: the largest score delta the expectation is known to move by."""
    fn = case['fn']
    conf_tol = max(DEFAULT_CONF_TOL, math.ceil(2 * sensitivity * 100) / 100)
    if not exp['ok']:
        tol = {'compare': 'code + message exact; numeric extras within scoreAbs',
               'exact': ['code', 'message'] + [k for k in ('detected_species', 'expected_species') if k in exp['body']],
               'scoreAbs': conf_tol}
        if exp['code'] == 'INVALID_INPUT' and 'password' in (exp['message'] or ''):
            tol['acceptCodes'] = ['INVALID_INPUT', 'E_PDF_PASSWORD']
        return tol
    if fn == 'detectBreed':
        return {'compare': 'labels exact, scores within scoreAbs; top_breeds entries below '
                           'topBreedsMinConfidence are optional on either side',
                'exact': ['breed', 'species', 'is_mixed', 'mixed_breeds', 'mixed_label'],
                'scoreAbs': conf_tol, 'topBreedsMinConfidence': 0.25}
    if fn == 'detectEyeDisease':
        return {'compare': 'labels/text exact; confidence and every all_diseases score within scoreAbs',
                'exact': ['disease', 'severity', 'recommendation', 'pet_type'], 'scoreAbs': conf_tol}
    if fn == 'detectEmotion':
        return {'compare': 'labels/text exact; confidence and every all_emotions score within scoreAbs',
                'exact': ['emotion', 'pet_type', 'advice'], 'scoreAbs': conf_tol,
                'durationAbs': DURATION_TOL[case['variant']]}
    raise ValueError(fn)


# ─── OCR (device expectation from recorded engine output) ────────────────────
def ocr_device_expected(app, fixture_file):
    """Run app.py's own ordering + parsing over the recorded ML Kit / PdfBox output."""
    pages = []
    sources = []
    for rec_name in OCR_RECORDINGS[fixture_file]:
        rec = read_json(os.path.join(HERE, 'ocr_recordings', rec_name))
        sources.append({'recording': f'ai-services/mobile_export/ocr_recordings/{rec_name}', 'engine': rec['engine']})
        if 'lines' in rec:  # OCR engine output -> RapidOCR-style triples (document.js toOcrEntries)
            lines, conf = app._order_ocr_lines(device_ocr_entries(rec))
            pages.append({'lines': lines, 'confidence': conf, 'source': 'ocr'})
        else:
            for page in rec['pages']:
                lines = [ln.strip() for ln in page['lines'] if ln.strip()]
                pages.append({'lines': lines, 'confidence': 1.0, 'source': 'text_layer'})
    # Tail of app._compute_ocr (identical in the JS assembleResult port).
    all_lines = [ln for p in pages for ln in p['lines']]
    text = '\n\n'.join('\n'.join(p['lines']) for p in pages if p['lines']).strip()
    weights = [max(app._alnum_count('\n'.join(p['lines'])), 1) for p in pages if p['lines']]
    confs = [p['confidence'] for p in pages if p['lines']]
    structured = app.extract_structured(all_lines)
    result = {
        'text': text,
        'structured': structured,
        'summary': app.build_summary(structured, len(all_lines)),
        'confidence': round(sum(c * w for c, w in zip(confs, weights)) / sum(weights), 4),
        'pages': len(pages),
        'page_sources': [p['source'] for p in pages],
        'truncated_pages': False,
    }
    return json.loads(json.dumps(result)), sources


def _scale_box_height(box, k):
    """document.js scaleBoxHeight(): same float operations, same order."""
    tl, tr, br, bl = [[float(p[0]), float(p[1])] for p in box[:4]]

    def grow(top, bottom):
        mx = (top[0] + bottom[0]) / 2
        my = (top[1] + bottom[1]) / 2
        return ([mx + (top[0] - mx) * k, my + (top[1] - my) * k],
                [mx + (bottom[0] - mx) * k, my + (bottom[1] - my) * k])
    tl2, bl2 = grow(tl, bl)
    tr2, br2 = grow(tr, br)
    return [tl2, tr2, br2, bl2]


def device_ocr_entries(rec):
    """Recorded recognizeText() output -> [box, text, score], exactly like document.js toOcrEntries()."""
    engine = rec.get('engineId') or ''
    floor = PLATFORM_MIN_SCORE if re.match(r'(?:mlkit|apple-vision)', engine) else 0.0
    k = MLKIT_BOX_HEIGHT_SCALE if engine.startswith('mlkit') else 1.0
    out = []
    for ln in rec['lines']:
        box = [[float(p[0]), float(p[1])] for p in ln['corners'][:4]]
        if k != 1.0:
            box = _scale_box_height(box, k)
        raw = 1.0 if ln.get('confidence') is None else float(ln['confidence'])
        out.append([box, ln['text'], max(raw, floor)])
    return out


def _truth_text(v):
    return re.sub(r'\s+', ' ', str(v)).strip().strip('.').strip()


def truth_matches(key, want, got):
    """Same rule as selfTest.js truthMatches()."""
    if got is None:
        return False
    if key == 'medications':
        def pair(m):
            return _truth_text(m.get('name', '')).lower() + '|' + re.sub(r'\s+', '', str(m.get('dosage', ''))).lower()
        return isinstance(got, list) and sorted(map(pair, want)) == sorted(map(pair, got))
    if isinstance(want, (int, float)):
        return isinstance(got, (int, float)) and not isinstance(got, bool) and abs(got - want) < 0.011
    if isinstance(want, list):
        return isinstance(got, list) and sorted(_truth_text(x).lower() for x in want) == sorted(_truth_text(x).lower() for x in got)
    return _truth_text(got) == _truth_text(want)


def cer(a, b):
    """Character error rate of b against reference a (Levenshtein / len(a))."""
    if not a:
        return 0.0 if not b else 1.0
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1] / len(a)


def ocr_case(case, dev_app, srv_app, data):
    fixture_file = case['file']
    if fixture_file in OCR_RECORDINGS:
        result, rec_sources = ocr_device_expected(dev_app, fixture_file)
        exp = {'ok': True, 'result': result}
    else:  # e.g. the locked PDF: rejected before any OCR engine runs
        status, body = call_endpoint(dev_app, 'ocr', data)
        exp, rec_sources = as_expected(status, body), []
    entry = {'expected': exp, 'expectedSource': rec_sources}
    if srv_app is not None:
        status, body = call_endpoint(srv_app, 'ocr', data)
        entry['server'] = {'status': status, 'body': body}
    if exp['ok'] and fixture_file in OCR_TRUTH:
        truth = OCR_TRUTH[fixture_file]
        st0 = exp['result']['structured']
        ok_keys = sorted(k for k, v in truth.items() if truth_matches(k, v, st0.get(k)))
        entry['truth'] = {
            'compare': 'ground truth of the document: strings whitespace-normalised exact, numbers within 0.011, '
                       'lists order-free (case-insensitive), medications as name|dosage pairs; fields in enforce '
                       'FAIL when wrong, the others WARN (known engine misreads)',
            'fields': truth,
            'enforce': ok_keys,
            'knownMisses': sorted(set(truth) - set(ok_keys)),
        }
    if exp['ok']:
        st = exp['result']['structured']
        srv = entry.get('server', {}).get('body') or {}
        srv_st = srv.get('structured') or {}
        agree = sorted(k for k in st if json.dumps(st[k], sort_keys=True) == json.dumps(srv_st.get(k), sort_keys=True))
        text_layer_only = all(src == 'text_layer' for src in exp['result']['page_sources'])
        # Text-layer extraction is deterministic: every field must match. For OCR'd pages a
        # field is "exact" when two independent engines (ML Kit on the emulator, RapidOCR on
        # the server) read it identically; the remaining fields depend on engine-specific
        # spacing/glyph choices and are compared as informational (warn, not fail).
        exact_keys = sorted(st) if (text_layer_only or not srv) else agree
        entry['tolerance'] = {
            'compare': 'structured fields in structuredExact must equal expected.result.structured exactly '
                       '(FAIL otherwise); fields in structuredInformational are compared and reported (WARN); '
                       'text CER <= cerMax against expected.result.text; pages/page_sources/truncated_pages '
                       'exact; confidence within confidenceAbs; summary compared exactly only if summaryExact',
            'structuredExact': exact_keys,
            'structuredInformational': sorted(set(st) - set(exact_keys)),
            'cerMax': CER_MAX,
            'confidenceAbs': OCR_CONF_TOL,
            'exact': ['pages', 'page_sources', 'truncated_pages'],
            'summaryExact': len(exact_keys) == len(st),
        }
        if srv:
            entry['parity'] = {
                'serverStatus': entry['server']['status'],
                'structuredKeysDevice': sorted(st.keys()),
                'structuredKeysServer': sorted(srv_st.keys()),
                'structuredFieldsEqual': agree,
                'structuredFieldsDiffer': sorted((set(st) | set(srv_st)) - set(agree)),
                'textCerVsServer': round(cer(srv.get('text', ''), exp['result']['text']), 4),
            }
    else:
        entry['tolerance'] = tolerance_for(case, exp, 0.0)
        if 'server' in entry:
            entry['parity'] = {'sameOutcome': entry['server']['status'] == exp['status'] and
                               entry['server']['body'].get('code') == exp['code']}
    return entry


# ─── Main ────────────────────────────────────────────────────────────────────
def librosa_shim(res_type):
    """librosa stand-in whose load() resamples with a different filter (sensitivity probe)."""
    import librosa
    return types.SimpleNamespace(load=lambda *a, **k: librosa.load(*a, res_type=res_type, **k),
                                 effects=librosa.effects, __name__='librosa')


SERVER_SOURCE = ('server: ai-services/app.py with the original models (.pt via ultralytics, '
                 'audio_classifier.keras, TF-Hub YAMNet, sklearn random forests)')


def _case_text(case):
    """How write_json(indent=1) lays out one element of payload['cases'] (2-space nesting)."""
    return json.dumps(case, ensure_ascii=False, indent=1).replace('\n', '\n  ')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--regen-ocr', action='store_true',
                        help='recompute the OCR cases too (default: keep the existing ones byte-identical)')
    args = parser.parse_args()

    expected_path = os.path.join(FIXTURES_DIR, 'expected.json')
    old_raw = open(expected_path, encoding='utf-8').read() if os.path.exists(expected_path) else ''
    old = json.loads(old_raw) if old_raw else {}
    old_ocr = {c['id']: c for c in old.get('cases', []) if c.get('call', {}).get('fn') == 'extractDocument'}

    from common import load_app
    dev = DeviceApp('device_app')
    # Implementation-sensitivity probe: OpenCV's JPEG encoder for the q90 round trip
    # (the phone uses Bitmap.compress / ImageIO) and area instead of bilinear letterbox resize.
    alt = DeviceApp('device_app_alt', interpolation=cv2.INTER_AREA, jpeg_codec='cv2')
    alt.app.librosa = librosa_shim('polyphase')                         # resampler sensitivity
    srv = load_app('srv_app')
    srv.result_cache = srv.ResultCache(0)

    out_cases = []
    for case in build_cases():
        path = os.path.join(FIXTURES_DIR, case['file'])
        with open(path, 'rb') as fh:
            data = fh.read()
        fn, species = case['fn'], case['species']
        entry = {'id': case['id'], 'fixture': case['fixture'], 'file': case['file'], 'mimeType': case['mimeType'],
                 'call': {'fn': fn, 'species': species}, 'endpoint': ENDPOINTS[fn](species)}
        if fn == 'extractDocument':
            if not args.regen_ocr and case['id'] in old_ocr:
                entry = old_ocr[case['id']]
            else:
                entry.update(ocr_case(case, dev.app, srv, data))
        else:
            kind = KIND_OF[fn]
            t0 = time.perf_counter()
            s_status, s_body = call_endpoint(srv, kind, data, species, case['file'])
            server_ms = (time.perf_counter() - t0) * 1000
            exp = as_expected(s_status, s_body)
            t0 = time.perf_counter()
            d_status, d_body = call_endpoint(dev.app, kind, data, species, case['file'])
            device_ms = (time.perf_counter() - t0) * 1000
            dev_exp = as_expected(d_status, d_body)
            trail = dev.trail()
            a_status, a_body = call_endpoint(alt.app, kind, data, species, case['file'])
            alt.trail()
            alt_exp = as_expected(a_status, a_body)
            same_alt = (dev_exp['ok'] == alt_exp['ok'] and top_label(fn, dev_exp) == top_label(fn, alt_exp))
            sens = max_delta(scores_of(fn, dev_exp), scores_of(fn, alt_exp)) if same_alt else None
            same = dev_exp['ok'] == exp['ok'] and top_label(fn, dev_exp) == top_label(fn, exp)
            par = max_delta(scores_of(fn, dev_exp), scores_of(fn, exp)) if same else None
            entry['reference'] = 'server'
            entry['expected'] = exp
            entry['expectedSource'] = SERVER_SOURCE
            entry['deviceReference'] = dev_exp
            entry['debug'] = {'yolo': trail} if trail else {}
            entry['sensitivity'] = {
                'probe': 'cv2 JPEG q90 + INTER_AREA letterbox' if kind != 'emotion' else 'polyphase resampler',
                'sameOutcome': same_alt, 'maxScoreDelta': None if sens is None else round(sens, 4),
            }
            entry['parity'] = {
                'sameOutcome': same, 'deviceTop': top_label(fn, dev_exp), 'serverTop': top_label(fn, exp),
                'maxScoreDelta': None if par is None else round(par, 4),
                'hostMs': {'server': round(server_ms, 1), 'deviceReference': round(device_ms, 1)},
            }
            entry['tolerance'] = tolerance_for(case, exp, max(sens or 0.0, par or 0.0))
            entry['margin'] = margin_of(fn, exp, srv)
            tol = entry['tolerance']['scoreAbs']
            entry['fragile'] = (not same_alt) or (not same) or any(abs(v) < 2 * tol for v in entry['margin'].values())
        out_cases.append(entry)
        flag = ' FRAGILE' if entry.get('fragile') else ''
        par_info = entry.get('parity', {})
        log(f"[case] {entry['id']:48s} -> {top_label(fn, entry['expected'])!s:24s} "
            f"device={par_info.get('deviceTop', par_info.get('serverStatus', '-'))!s:20s} "
            f"d={par_info.get('maxScoreDelta')}{flag}")

    non_ocr = [c for c in out_cases if c['call']['fn'] != 'extractDocument']
    ocr = [c for c in out_cases if c['call']['fn'] == 'extractDocument']
    payload = {
        'version': 1,
        'generatedAt': datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),
        'generator': 'ai-services/mobile_export/make_expected.py',
        'appPySha256': sha256_file(os.path.join(AI_DIR, 'app.py')),
        'modelsJsonSha256': hashlib.sha256(open(os.path.join(ASSETS_DIR, 'models.json'), 'rb').read()).hexdigest(),
        'resultShape': {
            'ok': '{ ok: true, result: <Flask endpoint JSON>, engine: "device", timings }',
            'error': '{ ok: false, code, message, userError, fallback } - expected also carries the full Flask '
                     'error body (`body`) and HTTP `status` for reference',
        },
        'references': {
            'server': 'image + audio cases: expected = the server response (' + SERVER_SOURCE[8:] + ')',
            'device-recording': 'document cases: expected = recorded ML Kit / PdfBox output through app.py\'s parser',
        },
        'defaults': {'scoreAbs': DEFAULT_CONF_TOL, 'ocrConfidenceAbs': OCR_CONF_TOL, 'cerMax': CER_MAX},
        'summary': {
            'cases': len(out_cases),
            'fragile': [c['id'] for c in out_cases if c.get('fragile')],
            'deviceReferenceDiffersFromServer': [c['id'] for c in non_ocr if not c['parity']['sameOutcome']],
            'maxDeviceReferenceScoreDelta': max((c['parity']['maxScoreDelta'] or 0.0 for c in non_ocr), default=0.0),
            'serverOutcomeDiffers': [c['id'] for c in ocr
                                     if c.get('parity') and c['parity'].get('sameOutcome') is False],
        },
        'cases': out_cases,
    }
    # Top-level keys written by other tools (e.g. the OCR refresh) are carried over.
    for k, v in old.items():
        if k not in payload:
            payload[k] = v
    write_json(expected_path, payload)
    if not args.regen_ocr:
        new_raw = open(expected_path, encoding='utf-8').read()
        for c in ocr:
            if c['id'] in old_ocr:
                text = _case_text(c)
                assert text in old_raw and text in new_raw, f'{c["id"]}: OCR case not byte-identical'
        log(f'[expected] {sum(c["id"] in old_ocr for c in ocr)} OCR cases kept byte-identical')
    log(f"[expected] {len(out_cases)} cases -> {expected_path}")
    log(f"[expected] fragile: {payload['summary']['fragile']}")
    log(f"[expected] device reference differs from server: {payload['summary']['deviceReferenceDiffersFromServer']}")
    log(f"[expected] max device-reference score delta: {payload['summary']['maxDeviceReferenceScoreDelta']}")


if __name__ == '__main__':
    main()
