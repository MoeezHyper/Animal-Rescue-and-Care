"""Build the on-device self-test fixtures in frontend/src/ondevice/__fixtures__/.

Media come from Wikimedia Commons (CC0 / public domain / CC BY / CC BY-SA,
recorded in SOURCES.md) and from demo-assets/. Every fixture is small:
images are re-encoded as JPEG q85 with the longest side <= 1024 px and all
metadata stripped (one image deliberately carries an EXIF Orientation tag to
exercise the native EXIF handling); audio clips are cut to <= 5 s and written
twice, as 22.05 kHz 16-bit WAV and as 44.1 kHz AAC-LC .m4a (what phone
recorders produce), so both native decoders and the resampler are tested.

Usage: python -I make_fixtures.py [--offline]
Downloads are cached in build/downloads (--offline uses only the cache).
Outputs: the media files, SOURCES.md and index.js (Metro require() list).
Run make_expected.py afterwards to (re)compute expected.json.
"""
import argparse
import html
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from common import BUILD_DIR, DEMO_DIR, FIXTURES_DIR, ensure_dir, read_json, write_json  # noqa: E402

USER_AGENT = 'AnimalRescueAndCare-fixtures/1.0 (test fixtures for an open-source student project; low volume)'
# commons.wikimedia.org's API is not reachable from every network; any Wikipedia
# API serves the same Commons file metadata through the shared file repository.
METADATA_API = 'https://en.wikipedia.org/w/api.php'
MAX_IMAGE_DIM = 1024
JPEG_QUALITY = 85
MAX_AUDIO_SECONDS = 5.0
WAV_RATE = 22050
M4A_RATE = 44100
PDF_PASSWORD = 'test'

# id -> definition. `kind` drives processing; `species` is the animal in the
# media (None for non-pet / documents). Commons titles are the source of truth
# for licences; SOURCES.md is generated from the live metadata.
FIXTURES = [
    # ── Images ───────────────────────────────────────────────────────────────
    {'id': 'dog_stray', 'kind': 'image', 'species': 'dog', 'file': 'dog_stray.jpg',
     'demo': 'stray-dog.jpg', 'keep_bytes': True,
     'note': 'App demo photo (kept byte-identical); the breed model is unsure between Phu Quoc Ridgeback and Shiba.'},
    {'id': 'dog_shiba', 'kind': 'image', 'species': 'dog', 'file': 'dog_shiba.jpg',
     'commons': 'File:Taka Shiba.jpg'},
    {'id': 'cat_kitten', 'kind': 'image', 'species': 'cat', 'file': 'cat_kitten.jpg',
     'commons': 'File:Kittyply edit1.jpg'},
    {'id': 'cat_siamese_exif', 'kind': 'image', 'species': 'cat', 'file': 'cat_siamese_exif6.jpg',
     'commons': 'File:Siamese (cat).JPG', 'exif_orientation': 6,
     'note': 'Pixels stored rotated 90 deg CCW with EXIF Orientation=6: the decoder must rotate it upright.'},
    {'id': 'dog_eye_cataract', 'kind': 'image', 'species': 'dog', 'file': 'dog_eye_cataract.jpg',
     'commons': 'File:Cão com catarata parte.jpg'},
    {'id': 'cat_eye_conjunctivitis', 'kind': 'image', 'species': 'cat', 'file': 'cat_eye_conjunctivitis.jpg',
     'commons': 'File:Cat Chlamydia spp.jpg'},
    {'id': 'nonpet_teapot', 'kind': 'image', 'species': None, 'file': 'nonpet_teapot.jpg',
     'commons': 'File:Teapot MET 161953.jpg'},
    # ── Audio (each written as .wav and .m4a) ───────────────────────────────
    {'id': 'cat_meow', 'kind': 'audio', 'species': 'cat', 'file': 'cat_meow', 'commons': 'File:Meow.ogg'},
    {'id': 'cat_meow_socks', 'kind': 'audio', 'species': 'cat', 'file': 'cat_meow_socks',
     'commons': 'File:Socks Clinton meow.wav'},
    {'id': 'dog_bark', 'kind': 'audio', 'species': 'dog', 'file': 'dog_bark', 'commons': 'File:Barking of a dog.ogg'},
    {'id': 'dog_bark_perro', 'kind': 'audio', 'species': 'dog', 'file': 'dog_bark_perro',
     'commons': 'File:Perro ladrando.ogg'},
    {'id': 'noise_doorbell', 'kind': 'audio', 'species': None, 'file': 'noise_doorbell',
     'commons': 'File:Electronic doorbell.ogg'},
    # ── Vet reports (OCR) ────────────────────────────────────────────────────
    {'id': 'doc_bruno', 'kind': 'document', 'species': None, 'file': 'vet-report-bruno.png',
     'demo': 'vet-report-bruno.png', 'keep_bytes': True, 'note': 'Clean digital render (1240x1754).'},
    {'id': 'doc_phone', 'kind': 'document', 'species': None, 'file': 'vet-report-phone-photo.jpg',
     'demo': 'vet-report-phone-photo.jpg', 'keep_bytes': True,
     'note': 'Phone photo of the printed report (1088x1469, already <= 1600 px).'},
    {'id': 'doc_phone_exif', 'kind': 'document', 'species': None, 'file': 'vet-report-phone-exif6.jpg',
     'demo': 'vet-report-phone-photo.jpg', 'exif_orientation': 6, 'max_dim': 1600,
     'note': 'The phone photo stored sideways with EXIF Orientation=6, as cameras save portrait shots.'},
    {'id': 'doc_scanned', 'kind': 'document', 'species': None, 'file': 'vet-report-scanned.pdf',
     'demo': 'vet-report-scanned.pdf', 'keep_bytes': True, 'note': 'Image-only (scanned) one-page PDF.'},
    {'id': 'doc_textlayer', 'kind': 'document', 'species': None, 'file': 'vet-report-textlayer.pdf',
     'generated': 'textlayer',
     'note': 'Text-layer PDF whose content stream is written bottom-up / right column first, so the text '
             'extractor must sort by position.'},
    {'id': 'doc_locked', 'kind': 'document', 'species': None, 'file': 'vet-report-locked.pdf',
     'generated': 'locked', 'note': f'The text-layer PDF encrypted (AES-256) with user password "{PDF_PASSWORD}".'},
]

MIME = {'.jpg': 'image/jpeg', '.png': 'image/png', '.pdf': 'application/pdf', '.wav': 'audio/wav',
        '.m4a': 'audio/mp4'}


def log(msg):
    print(msg, flush=True)


# ─── Downloads ───────────────────────────────────────────────────────────────
def _http_get(url, attempts=5):
    for attempt in range(attempts):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
            with urllib.request.urlopen(req, timeout=120) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            if exc.code != 429 or attempt == attempts - 1:
                raise
            time.sleep(20 * (attempt + 1))  # polite back-off on rate limits


def _strip_html(value):
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', value or ''))).strip()


def fetch_commons(title, offline=False, seed_dirs=()):
    """Download a Commons file (<= 1024 px thumbnail for big images). Returns (path, metadata).

    seed_dirs: folders that may already hold the original file (same name as on
    Commons); it is used instead of downloading, which avoids rate limits.
    """
    cache = ensure_dir(os.path.join(BUILD_DIR, 'downloads'))
    meta_path = os.path.join(cache, 'commons_meta.json')
    metas = read_json(meta_path) if os.path.exists(meta_path) else {}
    meta = metas.get(title)
    if meta is None:
        if offline:
            raise RuntimeError(f'{title} is not cached and --offline was given')
        query = {'action': 'query', 'titles': title, 'prop': 'imageinfo', 'format': 'json',
                 'iiprop': 'url|extmetadata|size|mime', 'iiurlwidth': MAX_IMAGE_DIM}
        data = json.loads(_http_get(METADATA_API + '?' + urllib.parse.urlencode(query)))
        page = next(iter(data['query']['pages'].values()))
        info = page['imageinfo'][0]
        ext = info['extmetadata']
        is_big_image = info.get('mime', '').startswith('image/') and info.get('width', 0) > MAX_IMAGE_DIM
        meta = {
            'title': page['title'],
            'page': info['descriptionurl'].split('?')[0],
            'url': ((info.get('thumburl') if is_big_image else None) or info['url']).split('?')[0],
            'original': info['url'].split('?')[0],
            'license': _strip_html(ext.get('LicenseShortName', {}).get('value')),
            'licenseUrl': ext.get('LicenseUrl', {}).get('value'),
            'artist': _strip_html(ext.get('Artist', {}).get('value')),
            'credit': _strip_html(ext.get('Credit', {}).get('value')),
        }
        metas[title] = meta
        write_json(meta_path, metas)
    name = urllib.parse.unquote(meta['url'].rsplit('/', 1)[1])
    path = os.path.join(cache, name)
    original_name = urllib.parse.unquote(meta['original'].rsplit('/', 1)[1])
    for seed in seed_dirs:
        seeded = os.path.join(seed, original_name)
        if not os.path.exists(path) and os.path.isfile(seeded) and os.path.getsize(seeded) > 0:
            path = os.path.join(cache, original_name)
            shutil.copyfile(seeded, path)
    if os.path.exists(os.path.join(cache, original_name)):
        path = os.path.join(cache, original_name)
    if not os.path.exists(path):
        if offline:
            raise RuntimeError(f'{name} is not cached and --offline was given')
        log(f'  downloading {meta["url"]}')
        data = _http_get(meta['url'])
        with open(path, 'wb') as fh:
            fh.write(data)
        time.sleep(5)
    return path, meta


# ─── Processing ──────────────────────────────────────────────────────────────
def write_image(src, dst, exif_orientation=None, max_dim=MAX_IMAGE_DIM, quality=JPEG_QUALITY):
    """Upright RGB, longest side <= max_dim, JPEG, no metadata.

    With exif_orientation=6 the pixels are stored rotated 90 deg CCW and the
    tag says "rotate 90 deg CW to display", i.e. the upright image is unchanged.
    """
    from PIL import Image, ImageOps
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im).convert('RGB')
    if max(im.size) > max_dim:
        scale = max_dim / max(im.size)
        im = im.resize((max(1, round(im.width * scale)), max(1, round(im.height * scale))), Image.LANCZOS)
    kwargs = {'quality': quality, 'optimize': True}
    if exif_orientation == 6:
        im = im.transpose(Image.Transpose.ROTATE_90)
        exif = Image.Exif()
        exif[0x0112] = 6
        kwargs['exif'] = exif.tobytes()
    elif exif_orientation:
        raise ValueError('only EXIF orientation 6 is generated')
    im.save(dst, 'JPEG', **kwargs)


def _ffmpeg():
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def write_audio(src, dst_base):
    """<= 5 s mono clip as 22.05 kHz PCM16 WAV and 44.1 kHz AAC-LC 64 kb/s M4A."""
    common = [_ffmpeg(), '-nostdin', '-y', '-loglevel', 'error', '-i', src, '-t', str(MAX_AUDIO_SECONDS),
              '-ac', '1', '-map_metadata', '-1', '-fflags', '+bitexact']
    subprocess.run(common + ['-ar', str(WAV_RATE), '-c:a', 'pcm_s16le', '-flags', '+bitexact', dst_base + '.wav'],
                   check=True)
    subprocess.run(common + ['-ar', str(M4A_RATE), '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart',
                             '-flags', '+bitexact', dst_base + '.m4a'], check=True)


TEXTLAYER_ROWS = [  # (x, y, text, font size) - a two-column form plus a medication table
    (50, 60, 'Greenfield Animal Clinic', 16),
    (50, 90, 'Pet Name:', 11), (150, 90, 'Bruno', 11), (320, 90, 'Species:', 11), (400, 90, 'Canine', 11),
    (50, 110, 'Weight:', 11), (150, 110, '18.5 kg', 11), (320, 110, 'Age:', 11), (400, 110, '4 years', 11),
    (50, 130, 'Date:', 11), (150, 130, '02/11/2026', 11), (320, 130, 'Vet:', 11), (400, 130, 'Dr. Hina Raza', 11),
    (50, 170, 'Diagnosis: Otitis externa (left ear)', 11),
    (50, 200, 'Medication', 11), (250, 200, 'Dose', 11), (400, 200, 'Frequency', 11),
    (50, 220, 'Amoxicillin', 11), (250, 220, '250 mg', 11), (400, 220, 'twice daily', 11),
    (50, 240, 'Otomax drops', 11), (250, 240, '4 drops', 11), (400, 240, 'once daily', 11),
    (50, 280, 'Next visit: 16 Nov 2026', 11),
]


def write_textlayer_pdf(dst):
    """A4 text-layer report written bottom-up (reversed rows), like many word-processor exports."""
    import fitz
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    for x, y, text, size in reversed(TEXTLAYER_ROWS):
        page.insert_text((x, y), text, fontsize=size, fontname='helv')
    doc.set_metadata({})
    doc.save(dst, garbage=4, deflate=True, no_new_id=True)
    doc.close()


def write_locked_pdf(src, dst):
    import fitz
    doc = fitz.open(src)
    doc.save(dst, encryption=fitz.PDF_ENCRYPT_AES_256, user_pw=PDF_PASSWORD, owner_pw=PDF_PASSWORD + '-owner',
             garbage=4, deflate=True)
    doc.close()


# ─── Outputs ─────────────────────────────────────────────────────────────────
def fixture_files(fx):
    """[(file name, mime type)] produced for a fixture."""
    if fx['kind'] == 'audio':
        return [(fx['file'] + '.wav', MIME['.wav']), (fx['file'] + '.m4a', MIME['.m4a'])]
    return [(fx['file'], MIME[os.path.splitext(fx['file'])[1].lower()])]


def write_index_js(fixtures):
    """Metro needs a static require() per asset, so the list is generated."""
    lines = [
        '/*',
        ' * On-device AI self-test fixtures.',
        ' * GENERATED by ai-services/mobile_export/make_fixtures.py - do not edit by hand.',
        ' * Sources and licences: SOURCES.md. Expected outputs: expected.json',
        ' * (computed by ai-services/mobile_export/make_expected.py).',
        ' *',
        ' * Each entry: { id, kind: "image"|"audio"|"document", species: "cat"|"dog"|null,',
        ' *   variant, file, mimeType, asset }   (asset = Metro module id for expo-asset).',
        ' * Audio fixtures appear twice (variant "wav" and "m4a"); case ids in',
        ' * expected.json reference fixtures by `${id}` + (variant ? `.${variant}` : "").',
        ' */',
        '',
        'export const FIXTURES = [',
    ]
    for fx in fixtures:
        for name, mime in fixture_files(fx):
            variant = os.path.splitext(name)[1][1:] if fx['kind'] == 'audio' else None
            key = fx['id'] + (f'.{variant}' if variant else '')
            species = f"'{fx['species']}'" if fx['species'] else 'null'
            variant_js = f"'{variant}'" if variant else 'null'
            lines.append(f"  {{ key: '{key}', id: '{fx['id']}', kind: '{fx['kind']}', species: {species}, "
                         f"variant: {variant_js}, file: '{name}', mimeType: '{mime}', "
                         f"asset: require('./{name}') }},")
    lines += [
        '];',
        '',
        '/** Fixture entry by key (e.g. "dog_stray", "cat_meow.m4a"). */',
        'export function getFixture(key) {',
        '  return FIXTURES.find((f) => f.key === key) || null;',
        '}',
        '',
        "export const EXPECTED = require('./expected.json');",
        '',
        'export default FIXTURES;',
        '',
    ]
    with open(os.path.join(FIXTURES_DIR, 'index.js'), 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('\n'.join(lines))


def write_sources_md(fixtures, metas):
    rows = []
    for fx in fixtures:
        names = ', '.join(f'`{n}`' for n, _ in fixture_files(fx))
        if 'commons' in fx:
            m = metas[fx['id']]
            author = m['artist'] or m['credit'] or 'unknown'
            lic = f"[{m['license']}]({m['licenseUrl']})" if m.get('licenseUrl') else m['license']
            src = f"Wikimedia Commons: [{m['title']}]({m['page']})"
        elif 'demo' in fx:
            author, lic = 'Animal Rescue & Care project', 'project asset'
            src = f"`demo-assets/{fx['demo']}`"
        else:
            author, lic = 'Animal Rescue & Care project', 'project asset'
            src = 'generated by `make_fixtures.py`'
        change = _changes(fx)
        rows.append(f'| {names} | {src} | {author} | {lic} | {change} |')
    text = [
        '# On-device self-test fixtures: sources and licences',
        '',
        'Generated by `ai-services/mobile_export/make_fixtures.py`. Media from Wikimedia',
        'Commons are used under the licence shown (CC0 / public domain / CC BY / CC BY-SA;',
        'attribution below). Modifications are listed per file. Regenerate with',
        '`python -I make_fixtures.py` and then `python -I make_expected.py`.',
        '',
        '| File(s) | Source | Author | Licence | Changes |',
        '| --- | --- | --- | --- | --- |',
        *rows,
        '',
        'Images are re-encoded as JPEG (quality 85, metadata stripped, longest side',
        f'<= {MAX_IMAGE_DIM} px) unless marked "unchanged". Audio is cut to <= {MAX_AUDIO_SECONDS:g} s, down-mixed to',
        f'mono and written as {WAV_RATE} Hz 16-bit WAV and {M4A_RATE} Hz AAC-LC 64 kb/s M4A.',
        '',
    ]
    with open(os.path.join(FIXTURES_DIR, 'SOURCES.md'), 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('\n'.join(text))


def _changes(fx):
    if fx.get('keep_bytes'):
        return 'unchanged'
    if fx['kind'] == 'audio':
        return f'first {MAX_AUDIO_SECONDS:g} s, mono, WAV + M4A'
    if fx.get('generated') == 'textlayer':
        return 'generated with PyMuPDF'
    if fx.get('generated') == 'locked':
        return f'AES-256 encrypted copy of the text-layer PDF (user password `{PDF_PASSWORD}`)'
    parts = ['resized/re-encoded JPEG']
    if fx.get('exif_orientation'):
        parts.append(f'pixels rotated 90 deg CCW + EXIF Orientation={fx["exif_orientation"]}')
    return ', '.join(parts)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--offline', action='store_true', help='use only cached downloads')
    parser.add_argument('--seed', action='append', default=[], help='folder with already-downloaded originals')
    args = parser.parse_args()
    ensure_dir(FIXTURES_DIR)
    metas = {}
    for fx in FIXTURES:
        out = os.path.join(FIXTURES_DIR, fx['file'])
        log(f'[fixture] {fx["id"]}')
        if 'commons' in fx:
            src, metas[fx['id']] = fetch_commons(fx['commons'], args.offline, args.seed)
        elif 'demo' in fx:
            src = os.path.join(DEMO_DIR, fx['demo'])
        else:
            src = None
        if fx['kind'] == 'audio':
            write_audio(src, out)
        elif fx.get('generated') == 'textlayer':
            write_textlayer_pdf(out)
        elif fx.get('generated') == 'locked':
            write_locked_pdf(os.path.join(FIXTURES_DIR, 'vet-report-textlayer.pdf'), out)
        elif fx.get('keep_bytes'):
            shutil.copyfile(src, out)
        else:
            write_image(src, out, fx.get('exif_orientation'), fx.get('max_dim', MAX_IMAGE_DIM))
    write_index_js(FIXTURES)
    write_sources_md(FIXTURES, metas)
    total = 0
    for fx in FIXTURES:
        for name, _ in fixture_files(fx):
            size = os.path.getsize(os.path.join(FIXTURES_DIR, name))
            total += size
            log(f'  {name:34s} {size / 1024:8.1f} KB')
    log(f'[fixture] media total {total / 1024 / 1024:.2f} MB -> {FIXTURES_DIR}')


if __name__ == '__main__':
    main()
