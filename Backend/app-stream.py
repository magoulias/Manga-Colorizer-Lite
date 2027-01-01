import argparse
import base64
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import random
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import os
import gc

import PIL.Image
import numpy as np
from flask import Flask, Response, request, jsonify, abort
from flask_cors import CORS
from werkzeug.serving import WSGIRequestHandler

from denoisator import MangaDenoiser
from colorizator import MangaColorizator
from upscalator import MangaUpscaler
from utils.utils import distance_from_grayscale, generate_random_id, \
    image_to_webp_bytes, bytes_to_data_url, load_image_as_base64, save_image, sanitize_string, clear_torch_cache


app = Flask(__name__)
CORS(app, resources={r"/*": {"origins": "*"}}, expose_headers=["X-MC-Status", "X-MC-Cache"])

DEFAULT_MODEL_PATHS = {
    # Colorizers
    'AlacGAN': 'networks/generator.zip',
    'CycleGAN': 'networks/latest_net_G_A.pth',

    # Upscalers
    'ESRGAN': 'networks/RealESRGAN_x4plus_anime_6B.pt',
    'GigaGAN': 'networks/GigaGAN.ckpt'
}

def resolve_paths(config):
    if config.colorizer_path is None:
        config.colorizer_path = DEFAULT_MODEL_PATHS.get(config.colorizer_type)
        print(f"[*] Defaulting colorizer path to: {config.colorizer_path}")

    if config.upscaler_path is None:
        config.upscaler_path = DEFAULT_MODEL_PATHS.get(config.upscaler_type)
        print(f"[*] Defaulting upscaler path to: {config.upscaler_path}")

class ModelSettings:
    pass


def _parse_bool_header(val, default):
    if val is None or val == '':
        return default
    return str(val).strip().lower() in ('1', 'true', 'yes', 'on')


def _parse_int_header(val, default):
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def run_inference_pipeline(rid, image, denoise, denoise_sigma, colorize, upscale, upscale_factor, max_width=0):
    # Serialize GPU inference to prevent MPS/CUDA command-queue contention and shared-state races
    # while allowing HTTP/decode/WebP-encode to run concurrently on CPU threads.
    with inference_lock:
        if denoise:
            print(f'[*] [{rid}] Denoising image...')
            image = denoise_image(rid, image, denoiser, denoise_sigma)

        # Zero-copy GPU handoff when both AlacGAN and ESRGAN run back-to-back on GPU
        if colorize and upscale and hasattr(colorizer.strategy, 'process_image_tensor') and hasattr(upscaler.strategy, 'upscale_tensor'):
            print(f'[*] [{rid}] Colorizing + Upscaling (x{upscale_factor}) on GPU...')
            t0 = time.time()
            colorizer.set_image(image, 0)
            color_tensor = colorizer.colorize_tensor()
            t_col = time.time() - t0
            t1 = time.time()
            image = upscaler.upscale_tensor(color_tensor, upscale_factor, max_width=max_width)
            t_up = time.time() - t1
            print(f'[+] [{rid}] Colorized ({t_col:.2f}s) + Upscaled x{upscale_factor} ({t_up:.2f}s) -> {[*image.shape]}')
            return image

        if colorize:
            print(f'[*] [{rid}] Colorizing image...')
            image = colorize_image(rid, image, colorizer)

        if upscale:
            print(f'[*] [{rid}] Upscaling image...')
            image = upscale_image(rid, image, upscaler, upscale_factor)

    return image


def process_image_request(rid, orig_image_binary, img_name, img_width, img_height,
                          colorize, upscale, denoise, denoise_sigma, upscale_factor,
                          cache, manga_title, manga_chapter, check_grayscale=False, max_width=0):
    cache_key = hashlib.sha1(orig_image_binary).hexdigest() + f':{int(denoise)}:{denoise_sigma}:{int(colorize)}:{int(upscale)}:{upscale_factor}:{max_width}'
    with mem_cache_lock:
        cached_bytes = mem_cache.get(cache_key)
        if cached_bytes is not None:
            mem_cache.move_to_end(cache_key)
            print(f'[+] [{rid}] Memory cache hit (instant)')
            return cached_bytes, 'hit', None

    imgio = io.BytesIO(orig_image_binary)
    pil_image = PIL.Image.open(imgio)
    if pil_image.mode not in ('RGB', 'RGBA', 'L'):
        pil_image = pil_image.convert('RGB')
    if check_grayscale:
        # Use a realistic threshold (mean channel diff > 12) so minor JPEG/WebP compression tint
        # or warm scan paper on B&W manga is not falsely skipped as already colored.
        coloredness = distance_from_grayscale(pil_image.convert('RGB'))
        print(f'[+] [{rid}] Image distance from grayscale: {coloredness:.2f}')
        if coloredness > 12:
            print(f'[+] [{rid}] Image already colored: {coloredness:.2f}')
            return None, 'skipped', f'Image: {img_name}, Already colored: {coloredness:.2f} > 12'

    image = np.array(pil_image)
    # Only pass max_width into GPU pipeline if disk caching isn't requesting full-res output
    gpu_max_width = max_width if not cache else 0
    image = run_inference_pipeline(rid, image, denoise, denoise_sigma, colorize, upscale, upscale_factor, max_width=gpu_max_width)

    if cache:
        try:
            if manga_title and manga_chapter and rid not in img_name:
                save_to_cache(manga_title, manga_chapter, img_name, image)
                print(f'[+] [{rid}] Image cached')
            else:
                print(f'[-] [{rid}] Caching enabled, but manga details could not be detected, skipping')
        except Exception as te:
            print(f'[-] [{rid}] Error while caching: {te}')

    # Optional Retina/mobile width cap if not already applied on GPU
    if max_width and max_width > 0 and image.shape[1] > max_width:
        new_h = max(1, int(round(image.shape[0] * (max_width / image.shape[1]))))
        image = np.array(PIL.Image.fromarray(image).resize((max_width, new_h), PIL.Image.Resampling.LANCZOS))

    webp_bytes = image_to_webp_bytes(image)
    with mem_cache_lock:
        mem_cache[cache_key] = webp_bytes
        if len(mem_cache) > MEM_CACHE_MAX:
            mem_cache.popitem(last=False)
    return webp_bytes, 'miss', None


@app.route('/')
def index():
    return 'Manga Colorizer is Up and Running!'


@app.route('/colorize-binary', methods=['POST'])
def colorize_binary():
    """Zero-base64 binary endpoint: accepts raw image bytes (or X-MC-URL) and returns raw image/webp bytes."""
    rid = generate_random_id()
    img_name = urllib.parse.unquote(request.headers.get('X-MC-Name', f'Image-{rid}'))
    try:
        img_url = request.headers.get('X-MC-URL', '')
        img_width = _parse_int_header(request.headers.get('X-MC-Width'), -1)
        img_height = _parse_int_header(request.headers.get('X-MC-Height'), -1)
        colorize = _parse_bool_header(request.headers.get('X-MC-Colorize'), config.colorize)
        upscale = _parse_bool_header(request.headers.get('X-MC-Upscale'), config.upscale)
        denoise = _parse_bool_header(request.headers.get('X-MC-Denoise'), config.denoise)
        denoise_sigma = _parse_int_header(request.headers.get('X-MC-Denoise-Sigma'), config.denoise_sigma)
        upscale_factor = _parse_int_header(request.headers.get('X-MC-Upscale-Factor'), config.upscale_factor)
        cache = _parse_bool_header(request.headers.get('X-MC-Cache'), False)
        manga_title = urllib.parse.unquote(request.headers.get('X-MC-Title', ''))
        manga_chapter = urllib.parse.unquote(request.headers.get('X-MC-Chapter', ''))
        max_width = _parse_int_header(request.headers.get('X-MC-Max-Width'), 0)

        if denoise_sigma < 0:
            denoise_sigma = config.denoise_sigma
        if upscale_factor != 4:
            upscale_factor = config.upscale_factor

        check_model_availability(rid, colorize, config.colorize, 'colorize')
        check_model_availability(rid, upscale, config.upscale, 'upscale')
        check_model_availability(rid, denoise, config.denoise, 'denoise')

        if manga_title and manga_chapter and cache and rid not in img_name:
            cache_filename = get_cache_filename(manga_title, manga_chapter, img_name)
            if os.path.exists(cache_filename):
                print(f'[+] [{rid}] Retrieving cached image (binary)')
                with open(cache_filename, 'rb') as f:
                    return Response(f.read(), mimetype='image/webp', headers={'X-MC-Cache': 'disk', 'X-MC-Status': 'ok'})

        print(f'[+] [{rid}] [bin] Requested: {img_name} ({img_width}x{img_height}) C={colorize} U={upscale}(x{upscale_factor}) D={denoise}')

        raw_body = request.get_data()
        check_grayscale = False
        if raw_body:
            orig_image_binary = raw_body
        elif img_url:
            orig_image_binary = retrieve_image_binary(rid, request, img_url)
            if not orig_image_binary:
                return jsonify({'msg': f'Image: {img_name}, Error: Failed to retrieve image from URL'}), 502
            check_grayscale = True
        else:
            return jsonify({'msg': f'Image: {img_name}, Error: Neither body nor X-MC-URL found'}), 400

        webp_bytes, cache_status, skip_msg = process_image_request(
            rid, orig_image_binary, img_name, img_width, img_height,
            colorize, upscale, denoise, denoise_sigma, upscale_factor,
            cache, manga_title, manga_chapter, check_grayscale=check_grayscale, max_width=max_width
        )
        if skip_msg is not None:
            return Response(b'', status=204, headers={'X-MC-Status': 'skipped'})
        return Response(webp_bytes, mimetype='image/webp', headers={'X-MC-Cache': cache_status, 'X-MC-Status': 'ok'})

    except RuntimeError as e:
        print(f'[!] [{rid}] Error: {e}')
        handle_cuda_error(e)

    return jsonify({'msg': f'Image: {img_name}, Error: Unable to colorize'}), 500


@app.route('/colorize-image-data', methods=['POST'])
def colorize_image_data():
    rid = generate_random_id()
    img_name = f'Image-{rid}'

    try:
        req_json = request.get_json()
        img_name = req_json.get('imgName', f'Image-{rid}')
        img_url = req_json.get('imgURL', '')
        img_data = req_json.get('imgData')
        img_width = req_json.get('imgWidth', -1)
        img_height = req_json.get('imgHeight', -1)
        colorize = req_json.get('colorize', config.colorize)
        upscale = req_json.get('upscale', config.upscale)
        denoise = req_json.get('denoise', config.denoise)
        denoise_sigma = req_json.get('denoiseSigma', config.denoise_sigma)
        upscale_factor = req_json.get('upscaleFactor', config.upscale_factor)
        cache = req_json.get('cache', False)
        manga_title = req_json.get('mangaTitle', '')
        manga_chapter = req_json.get('mangaChapter', '')
        max_width = _parse_int_header(req_json.get('maxWidth'), 0)

        if denoise_sigma < 0:
            print(f'[-] [{rid}] Denoiser sigma ({denoise_sigma}) cannot be negative, using default')
            denoise_sigma = config.denoise_sigma

        if upscale_factor != 4:  # x2 is broken upstream ('ScaleFactor=2 is broken')
            print(f'[-] [{rid}] Upscale factor ({upscale_factor}) must be 2 or 4, using default')
            upscale_factor = config.upscale_factor

        check_model_availability(rid, colorize, config.colorize, 'colorize')
        check_model_availability(rid, upscale, config.upscale, 'upscale')
        check_model_availability(rid, denoise, config.denoise, 'denoise')

        if manga_title and manga_chapter:
            print(f'[+] [{rid}] Detected manga: {manga_title} >> {manga_chapter}')
            if cache and not rid in img_name:
                cached_image = load_from_cache(manga_title, manga_chapter, img_name)
                if cached_image:
                    print(f'[+] [{rid}] Retrieving cached image')
                    return jsonify({'colorImgData': cached_image})

        print(f'[+] [{rid}] Requested image: {img_name}, Width: {img_width}, Height: {img_height}')
        print(f'[+] [{rid}] Colorize: {colorize}, Upscale: {upscale}{f"(x{upscale_factor})" if upscale else ""}, Denoise: {denoise}')

        if img_data:
            img_metadata, img_data64 = img_data.split(',', 1)
            orig_image_binary = base64.decodebytes(bytes(img_data64, encoding='utf-8'))
        elif img_url:  # Could not find imgData, look for imgURL instead
            orig_image_binary = retrieve_image_binary(rid, request, img_url)
        else:
            msg = 'Neither imgData nor imgURL found in the request'
            print(f'[-] [{rid}] {msg}')
            return jsonify({'msg': f'Image: {img_name}, Error: {msg}'})

        webp_bytes, _, skip_msg = process_image_request(
            rid, orig_image_binary, img_name, img_width, img_height,
            colorize, upscale, denoise, denoise_sigma, upscale_factor,
            cache, manga_title, manga_chapter, check_grayscale=not img_data, max_width=max_width
        )
        if skip_msg is not None:
            return jsonify({'msg': skip_msg})

        return jsonify({'colorImgData': bytes_to_data_url(webp_bytes)})

    except RuntimeError as e:
        print(f'[!] [{rid}] Error: {e}')
        handle_cuda_error(e)

    response = jsonify({'msg': f'Image: {img_name}, Error: Unable to colorize'})
    return response


def handle_cuda_error(e):
    global colorizer, upscaler, denoiser

    if 'CUDA error: an illegal memory access was encountered' \
        in str(e) or 'CUDA out of memory' in str(e) or \
        'CUDA error: misaligned address' in str(e):
        print(f'[-] CUDA Error encountered, reinitializing...')
        colorizer = None
        upscaler = None
        denoiser = None
        clear_torch_cache()
        gc.collect()
        initialize_components()

def get_cache_filename(manga_title, manga_chapter, image_name):
    chapter_dir = get_cache_dir(manga_title, manga_chapter)
    filename = f"{sanitize_string(image_name.strip())}.webp"
    return os.path.join(chapter_dir, filename)

def get_cache_dir(manga_title, manga_chapter):
    title_dir = os.path.join(config.cache_root.strip().replace(' ', '_'), sanitize_string(manga_title.strip()))
    chapter_dir = os.path.join(title_dir, sanitize_string(manga_chapter.strip()))
    return chapter_dir

def save_to_cache(manga_title, manga_chapter, image_name, image):
    cache_filename = get_cache_filename(manga_title, manga_chapter, image_name)
    os.makedirs(os.path.dirname(cache_filename), exist_ok=True)
    save_image(image, cache_filename)

def load_from_cache(manga_title, manga_chapter, image_name):
    cache_filename = get_cache_filename(manga_title, manga_chapter, image_name)
    if os.path.exists(cache_filename):
        return load_image_as_base64(cache_filename)
    return None

def check_model_availability(rid, requested, available, name):
    if requested and not available:
        print(f'[-] [{rid}] Requested {name}, but model is not initialized, please run the server without --no-{name}')


def retrieve_image_binary(rid, original_request, url):
    user_agent = original_request.headers.get('User-Agent', '')
    referer = request.referrer if request.referrer else ''
    origin = request.origin if request.origin else ''

    referer = referer if referer else origin
    origin = origin if origin else referer

    headers = {
        'User-Agent': user_agent,
        'Referer': referer,
        'Origin': origin,
        'Accept': 'image/png;q=1.0,image/jpg;q=0.9,image/webp;q=0.7,image/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.5',
        'Accept-Encoding': 'identity'
    }

    print(f'[*] Retrieving image from url={url}')
    try:
        req = urllib.request.Request(url, headers=headers)
        return urllib.request.urlopen(req).read()
    except urllib.error.URLError as e:
        print(f'[!] [{rid}] URLError: {e.reason}')
        abort(500)
    except os.error as ex:
        print(f'[!] [{rid}] Retrieve error: {ex}')
    return False


def denoise_image(rid, image, denoiser, sigma):
    start_time = time.time()
    denoised_image = denoiser.denoise(image, sigma)
    elapsed_time = time.time() - start_time
    print(f'[+] [{rid}] Denoised image {[*image.shape]}->{[*denoised_image.shape]} in {elapsed_time:.2f} seconds.')
    return denoised_image


def colorize_image(rid, image, colorizer, size=0):
    start_time = time.time()
    colorizer.set_image(image, size)
    colorized_image = colorizer.colorize()
    elapsed_time = time.time() - start_time
    print(f'[+] [{rid}] Colorized image {[*image.shape]}->{[*colorized_image.shape]} in {elapsed_time:.2f} seconds.')
    return colorized_image


def upscale_image(rid, image, upscaler, factor):
    start_time = time.time()
    upscaled_image = upscaler.upscale(image, factor)
    elapsed_time = time.time() - start_time
    print(f'[+] [{rid}] Upscaled image (x{factor}) {[*image.shape]}->{[*upscaled_image.shape]} in {elapsed_time:.2f} seconds.')
    return upscaled_image


config = None
colorizer = None
upscaler = None
denoiser = None
inference_lock = threading.Lock()
mem_cache = OrderedDict()
mem_cache_lock = threading.Lock()
MEM_CACHE_MAX = 150

def initialize_components():
    global colorizer, upscaler, denoiser

    t0 = time.time()
    with ThreadPoolExecutor(max_workers=3) as pool:
        f_col = pool.submit(MangaColorizator, config) if config.colorize else None
        f_up = pool.submit(MangaUpscaler, config) if config.upscale else None
        f_den = pool.submit(MangaDenoiser, config) if config.denoise else None
        colorizer = f_col.result() if f_col else None
        upscaler = f_up.result() if f_up else None
        denoiser = f_den.result() if f_den else None
    print(f'[+] Components initialized in {time.time() - t0:.2f}s')


def warmup_models():
    """Pre-compile Metal/CUDA kernels in background so even the first manga page hits steady-state speed."""
    if config.device not in ('mps', 'cuda'):
        return
    try:
        t0 = time.time()
        dummy = np.full((128, 128, 3), 200, dtype=np.uint8)
        run_inference_pipeline('WARMUP', dummy, config.denoise, config.denoise_sigma,
                               config.colorize, config.upscale, config.upscale_factor)
        print(f'[+] GPU kernels warmed up in {time.time() - t0:.2f}s')
    except Exception as e:
        print(f'[-] Warmup skipped: {e}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Run Manga Colorizer server')
    parser.add_argument('--device', choices=['auto', 'cpu', 'cuda', 'mps'], default='auto', help='Device to use')

    parser.add_argument('--colorizer_path', default=None, help='Path to colorizer weights')
    parser.add_argument('--colorizer_type', choices=['AlacGAN', 'CycleGAN'], default='AlacGAN',
                        help='Which architecture: AlacGAN or CycleGAN')

    parser.add_argument('--upscaler_path', default=None, help='Path to upscaler weights')
    parser.add_argument('--upscaler_type', choices=['ESRGAN', 'GigaGAN'], default='ESRGAN',
                        help='Which architecture: ESRGAN or GigaGAN')

    parser.add_argument('--no-ssl', dest='ssl', action='store_false', default=True, help='Disable SSL context.')
    parser.add_argument('--no-upscale', dest='upscale', action='store_false', default=True, help='Disable upscaling')
    parser.add_argument('--no-colorize', dest='colorize', action='store_false', default=True,
                        help='Disable colorization')
    parser.add_argument('--no-denoise', dest='denoise', action='store_false', default=True, help='Disable denoiser')

    parser.add_argument('--upscale_factor', choices=[2, 4], default=4, type=int, help='Upscale by x2 or x4')
    parser.add_argument('--denoise_sigma', default=25, type=int, help='How much noise to expect from the image')
    parser.add_argument('--port', default=5000, type=int, help='Port to bind the server to')

    config = parser.parse_args()

    import torch
    if config.device == 'auto':  # NVIDIA GPU, else Apple Silicon, else CPU
        config.device = 'cuda' if torch.cuda.is_available() else 'mps' if torch.backends.mps.is_available() else 'cpu'
    if config.device == 'cuda':
        torch.backends.cudnn.benchmark = True
    elif config.device == 'cpu':
        torch.set_num_threads(os.cpu_count() or 4)
    precision = 'FP16' if config.device in ('mps', 'cuda') else 'FP32'
    print(f"[*] Using device: {config.device} ({precision})")

    # Model Configuration
    # 1. ESRGAN Settings: single-pass full image on GPU (MPS/CUDA) avoids 12-tile overhead; tile on CPU
    config.esrgan = ModelSettings()
    config.esrgan.tile_size = 0 if config.device in ('mps', 'cuda') else 256
    config.esrgan.tile_pad = 10

    # 2. GigaGAN (AuraSR) Settings
    config.gigagan = ModelSettings()
    config.gigagan.batch_size = 4  # Modify to 8, 16, or even 32 if enough VRAM
    config.gigagan.use_overlap = False  # True = High Quality (Slow x2), False = Fast

    # 3. AlacGAN Settings
    config.alacgan = ModelSettings()
    config.alacgan.tile_size = 0
    config.alacgan.tile_pad = 0
    config.alacgan.image_size = 576

    # 4. CycleGAN Settings
    config.cyclegan = ModelSettings()
    config.cyclegan.tile_size = 0
    config.cyclegan.tile_pad = 0
    config.cyclegan.image_size = 512

    resolve_paths(config)

    initialize_components()
    threading.Thread(target=warmup_models, daemon=True).start()

    # Enable HTTP/1.1 keep-alive so the browser reuses a persistent connection across pages
    WSGIRequestHandler.protocol_version = "HTTP/1.1"

    if config.ssl:
        context = ('ssl/server.crt', 'ssl/server.key')
        app.run(host='0.0.0.0', port=config.port, ssl_context=context, threaded=True)
    else:
        app.run(host='0.0.0.0', port=config.port, threaded=True)
