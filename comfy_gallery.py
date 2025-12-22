import argparse
import base64
import ctypes
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import urllib
from datetime import datetime
from PIL import Image, PngImagePlugin, ImageDraw

import importlib
import requests
from aiohttp import web
from tqdm import tqdm
import webbrowser


# SERVERs
DOMAIN = '127.0.0.1'
PORT = 8189
ROOT = os.path.dirname(os.path.abspath(__file__))

# FEATURES
NO_BROWSER = False
PURGE_CACHE = False

# GENERAL GLOBALS
IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp"]
VIDEO_EXTENSIONS = [".mp4"]
ALLOWED_EXTENSIONS = IMAGE_EXTENSIONS + VIDEO_EXTENSIONS
CP_FILE = 'web'+os.sep+'extensions'+os.sep+'core'+os.sep+'colorPalette.js'
DB_CACHED = False
IMAGE_PATHS = [
    "output",
    "input"
]
THUMBNAIL_DIRECTORY = os.path.join(ROOT, "temp")
TITLE = "ComfyGallery"


# FUNCTIONS
class cstr(str):
    class color:
        END = '\033[0m'
        BOLD, ITALIC, UNDERLINE, BLINK, BLINK2, SELECTED = ['\033[%dm' % (i,) for i in range(1, 7)]
        BLACK, RED, GREEN, YELLOW, BLUE, VIOLET, BEIGE, WHITE = ['\033[%dm' % (i,) for i in range(30, 38)]
        BLACKBG, REDBG, GREENBG, YELLOWBG, BLUEBG, VIOLETBG, BEIGEBG, WHITEBG = ['\033[%dm' % (i,) for i in range(40, 48)]
        GREY, LIGHTRED, LIGHTGREEN, LIGHTYELLOW, LIGHTBLUE, LIGHTVIOLET, LIGHTBEIGE, LIGHTWHITE = ['\033[%dm' % (i,) for i in range(90, 98)]
        GREYBG, LIGHTREDBG, LIGHTGREENBG, LIGHTYELLOWBG, LIGHTBLUEBG, LIGHTVIOLETBG, LIGHTBEIGEBG, LIGHTWHITEBG = ['\033[%dm' % (i,) for i in range(100, 108)]
        @staticmethod
        def add_code(name, code):
            if not hasattr(cstr.color, name.upper()):
                setattr(cstr.color, name.upper(), code)
            else:
                raise ValueError(f"'cstr' object already contains a code with the name '{name}'.")

    def __new__(cls, text):
        return super().__new__(cls, text)

    def __getattr__(self, attr):
        if attr.lower().startswith("_cstr"):
            code = getattr(self.color, attr.upper().lstrip("_cstr"))
            modified_text = self.replace(f"__{attr[1:]}__", f"{code}")
            return cstr(modified_text)
        elif attr.upper() in dir(self.color):
            code = getattr(self.color, attr.upper())
            modified_text = f"{code}{self}{self.color.END}"
            return cstr(modified_text)
        elif attr.lower() in dir(cstr):
            return getattr(cstr, attr.lower())
        else:
            raise AttributeError(f"'cstr' object has no attribute '{attr}'")

    def print(self, **kwargs):
        print(self, **kwargs)
        
#! MESSAGE TEMPLATES
cstr.color.add_code("msg", f"{cstr.color.LIGHTVIOLET}ComfyGallery{cstr.color.END}: ")
cstr.color.add_code("access", f"{cstr.color.LIGHTVIOLET}ComfyGallery{cstr.color.END} ({cstr.color.LIGHTYELLOW}Access-Log{cstr.color.END}): ")
cstr.color.add_code("warning", f"{cstr.color.LIGHTVIOLET}ComfyGallery{cstr.color.END} {cstr.color.LIGHTYELLOW}Warning: {cstr.color.END}")
cstr.color.add_code("error", f"{cstr.color.LIGHTVIOLET}ComfyGallery{cstr.color.END} {cstr.color.RED}Error: {cstr.color.END}")

def window_title(title):
    ctypes.windll.kernel32.SetConsoleTitleW(title)

def get_full_path(category, path):
    full_path = None
    for base_path in IMAGE_PATHS:
        if os.path.basename(base_path) == category:
            base_folder = base_path
            full_path = os.path.join(base_folder, path)
            break
    
    if not full_path:
        cstr(f"Unable to determine image path from category {cstr.color.LIGHTYELLOW}{category}{cstr.color.END} and path {cstr.color.BOLD}{path}{cstr.color.END}").error.print()
        return None
        
    if not os.path.exists(full_path):
        cstr(f"Unable to find image at requested path: {cstr.color.BOLD}{full_path}{cstr.color.END}").error.print()
        return None
        
    return full_path
    
def filter_arguments(allowed_args):
    filtered_args = [arg for arg in sys.argv if arg in allowed_args]
    sys.argv = [sys.argv[0]] + filtered_args

def get_color_palettes(path):
    if os.path.exists(path):
        with open(path, 'r') as file:
            theme_code = file.read()
    else:
        with open(os.path.join(ROOT, 'cg_default_themes.json'), 'r') as file:
            theme_code = file.read()
            color_palettes = json.loads(theme_code)
            cstr(f"Unable to locate ComfyUI color palette file at {cstr.color.BOLD}{path}{cstr.color.END}, defaulting to built-in light/dark themes.").warning.print()
            return color_palettes
    match = re.search(r'const colorPalettes = ({.*?});', theme_code, re.DOTALL)
    if match:
        color_palettes = match.group(1)
        color_palettes = re.sub(r'\s\/\/\s.*$', '', color_palettes, flags=re.MULTILINE)
        color_palettes = re.sub(r',(\s*?})', r'\1', color_palettes)
        color_palettes = json.loads(color_palettes)          
        return color_palettes
    return {}
    
def split_paths(arg):
    paths = arg.split(',')
    paths = [path.strip() for path in paths]
    return paths

def create_cors_middleware(allowed_origin: str):
    @web.middleware
    async def cors_middleware(request: web.Request, handler):
        if request.method == "OPTIONS":
            # Pre-flight request. Reply successfully:
            response = web.Response()
        else:
            response = await handler(request)

        response.headers['Access-Control-Allow-Origin'] = allowed_origin
        response.headers['Access-Control-Allow-Methods'] = 'POST, GET, DELETE, PUT, OPTIONS'
        response.headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization'
        response.headers['Access-Control-Allow-Credentials'] = 'true'
        return response

    return cors_middleware

def format_bytes(size_bytes):
    size = float(size_bytes)
    units = ["B", "KB", "MB", "GB", "TB"]
    for unit in units:
        if size < 1024.0 or unit == units[-1]:
            if unit == "B":
                return f"{int(size)} {unit}"
            return f"{size:.1f} {unit}"
        size /= 1024.0

def is_image_extension(extension):
    return extension.lower() in IMAGE_EXTENSIONS

def is_video_extension(extension):
    return extension.lower() in VIDEO_EXTENSIONS

def is_video_path(path):
    _, extension = os.path.splitext(path)
    return is_video_extension(extension)

def get_ffmpeg_path():
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        return ffmpeg

    venv_bin = os.path.dirname(sys.executable)
    candidates = [
        os.path.join(venv_bin, "ffmpeg"),
        os.path.join(venv_bin, "ffmpeg.exe"),
    ]
    for candidate in candidates:
        if os.path.exists(candidate):
            return candidate

    try:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
        if ffmpeg and os.path.exists(ffmpeg):
            return ffmpeg
    except Exception:
        pass

    return None

def build_image_info(full_path, relative_path):
    try:
        stat_info = os.stat(full_path)
    except OSError:
        return None

    _, extension = os.path.splitext(relative_path)
    extension = extension.lower()
    is_video = is_video_extension(extension)
    mtime = int(stat_info.st_mtime)
    return {
        "path": relative_path.replace("\\", "/"),
        "size_bytes": stat_info.st_size,
        "size": format_bytes(stat_info.st_size),
        "mtime": mtime,
        "mtime_text": datetime.fromtimestamp(mtime).strftime("%Y-%m-%d %H:%M"),
        "ext": extension,
        "is_video": is_video,
        "media_type": "video" if is_video else "image"
    }

def get_paths(category, path):
    result = {
        "directories": [],
        "images": []
    }

    for image_path in IMAGE_PATHS:
        if os.path.basename(image_path) == category:
            base_folder = image_path
            path = path if not path.startswith('/') else ''
            path = path.replace('/', os.path.sep)
            target_folder = os.path.join(base_folder, path)
            combined_path = os.path.abspath(target_folder)

            if not combined_path.startswith(base_folder):
                return json.dumps(result, indent=4)

            try:
                if not path or path == "":
                    for item in os.listdir(image_path):
                        item_path = os.path.join(image_path, item)
                        if os.path.isdir(item_path):
                            relative_path = os.path.relpath(item_path, base_folder).replace("\\", "/")
                            result["directories"].append(relative_path)
                        else:
                            extension = os.path.splitext(item)[1].lower()
                            if extension in ALLOWED_EXTENSIONS:
                                image_relative_path = os.path.join(path, item)
                                image_info = build_image_info(item_path, image_relative_path)
                                if image_info:
                                    result["images"].append(image_info)
                else:
                    for item in os.listdir(combined_path):
                        item_path = os.path.join(combined_path, item)
                        if os.path.isdir(item_path):
                            relative_path = os.path.relpath(item_path, base_folder).replace("\\", "/")
                            result["directories"].append(relative_path)
                        else:
                            extension = os.path.splitext(item)[1].lower()
                            if extension in ALLOWED_EXTENSIONS:
                                image_relative_path = os.path.join(path, item)
                                image_info = build_image_info(item_path, image_relative_path)
                                if image_info:
                                    result["images"].append(image_info)
            except Exception as e:
                cstr(f"There was an error with a path request for category `{category}` and path `{path}`").error.print()
                print(e)

            break
        
        if result['directories']:
            result['directories'] = sorted(result['directories'])
        if result['images']:
            result['images'] = sorted(result['images'], key=lambda image: image["path"].lower())

    return json.dumps(result)

def generate_video_placeholder(width=400, height=225):
    image = Image.new("RGB", (width, height), color=(32, 32, 32))
    draw = ImageDraw.Draw(image)
    triangle = [
        (int(width * 0.42), int(height * 0.32)),
        (int(width * 0.42), int(height * 0.68)),
        (int(width * 0.7), int(height * 0.5))
    ]
    draw.polygon(triangle, fill=(225, 225, 225))
    draw.rectangle([2, 2, width - 3, height - 3], outline=(70, 70, 70), width=2)
    output_buffer = io.BytesIO()
    image.save(output_buffer, "JPEG", quality=85)
    placeholder_bytes = output_buffer.getvalue()
    output_buffer.close()
    return placeholder_bytes

def build_video_thumbnail(full_path, thumbnail_path):
    ffmpeg = get_ffmpeg_path()
    if ffmpeg:
        try:
            subprocess.run(
                [
                    ffmpeg,
                    "-y",
                    "-ss", "00:00:00",
                    "-i", full_path,
                    "-frames:v", "1",
                    "-vf", "scale=if(gt(iw,ih),400,-1):if(gt(iw,ih),-1,400)",
                    "-q:v", "4",
                    thumbnail_path
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL
            )
        except Exception:
            pass

    if os.path.exists(thumbnail_path):
        with open(thumbnail_path, "rb") as thumbnail_file:
            return thumbnail_file.read()

    placeholder = generate_video_placeholder()
    with open(thumbnail_path, "wb") as thumbnail_file:
        thumbnail_file.write(placeholder)
    return placeholder

def compress_image(category, path):
    full_path = get_full_path(category, path)
    if full_path:
        _, extension = os.path.splitext(full_path)
        is_video = is_video_extension(extension)
        try:
            stat_info = os.stat(full_path)
        except OSError:
            return b''

        if is_video:
            hash_input = f"{full_path}-{stat_info.st_size}-{stat_info.st_mtime}".encode("utf-8")
            thumbnail_extension = ".jpg"
        else:
            with open(full_path, "rb") as image_file:
                image_data = image_file.read()
            hash_input = image_data
            thumbnail_extension = extension

        thumbnail_filename = os.path.basename(full_path)
        thumbnail_root, _ = os.path.splitext(thumbnail_filename)
        thumbnail_base = thumbnail_root if is_video else thumbnail_filename
        hash_object = hashlib.sha256(hash_input)
        hash_hex = hash_object.hexdigest()
        cleaned_hash = re.sub(r"[^a-zA-Z0-9]", "", hash_hex)
        thumbnail_filename = f"{thumbnail_base}_{cleaned_hash}{thumbnail_extension}"
        thumbnail_path = os.path.join(THUMBNAIL_DIRECTORY, thumbnail_filename)

        if os.path.exists(thumbnail_path):
            with open(thumbnail_path, "rb") as thumbnail_file:
                return thumbnail_file.read()

        if is_video:
            return build_video_thumbnail(full_path, thumbnail_path)

        try:
        
            image = Image.open(full_path)

            if image.mode != "RGB":
                image = image.convert("RGB")

            width, height = image.size
            aspect_ratio = min(200 / width, 400 / height)
            new_width = int(width * aspect_ratio)
            new_height = int(height * aspect_ratio)
            resized_image = image.resize((new_width, new_height), Image.Resampling(1))
            output_buffer = io.BytesIO()
            resized_image.save(output_buffer, "JPEG", quality=90)
            compressed_bytes = output_buffer.getvalue()
            output_buffer.close()

            with open(thumbnail_path, "wb") as thumbnail_file:
                thumbnail_file.write(compressed_bytes)

            return compressed_bytes
            
        except OSError as e:
            cstr(f"The image from category {cstr.color.LIGHTYELLOW}{category}{cstr.color.END} at {cstr.color.BOLD}{path}{cstr.color.END} may be corrupted.").error.print()
            print(f"Error Message: {e}")
        
    return b''

# ROUTE FUNCTIONS

# GET DIRECTORY PATHS
async def get_directory(request):
    category = request.query.get("category")
    path = request.query.get("path")
    category = urllib.parse.unquote(category) if category else None
    path = urllib.parse.unquote(path) if path else None

    if category is None or path is None:
        cstr("A request for folder paths is being made without query paramters.").warning.print()
        return web.Response(text="Missing query parameters 'category' or 'path'", status=400)

    json_result = get_paths(category, path)
    return web.json_response(json_result)
  
# GET IMAGE THUMBNAIL  
async def get_image(request):
    category = request.query.get("category")
    path = request.query.get("path")
    category = urllib.parse.unquote(category) if category else None
    path = urllib.parse.unquote(path) if path else None
    compressed_bytes = compress_image(category, path)
    response = web.StreamResponse()
    response.content_type = 'image/jpeg'
    response.content_length = len(compressed_bytes)
    await response.prepare(request)
    await response.write(compressed_bytes)
    await response.write_eof()

    return response
    
# SEARCH IMAGES
async def search_images(request):
    def search_image_paths(search_query):
        results = {"images": []}

        for base_path in IMAGE_PATHS:
            if os.path.isdir(base_path):
                for root, _, files in os.walk(base_path):
                    for file in files:
                        file_path = os.path.join(root, file)
                        if is_valid_media(file_path):
                            matched_objects = search_query_in_filename(file, search_query) or search_query_in_workflow(file_path, search_query)
                            if matched_objects:
                                relative_path = os.path.relpath(file_path, base_path)
                                image_info = build_image_info(file_path, relative_path)
                                if not image_info:
                                    continue
                                result = {
                                    "category": os.path.basename(base_path),
                                    "path": image_info["path"],
                                    "size": image_info["size"],
                                    "size_bytes": image_info["size_bytes"],
                                    "mtime": image_info["mtime"],
                                    "mtime_text": image_info["mtime_text"],
                                    "ext": image_info["ext"],
                                    "is_video": image_info["is_video"],
                                    "media_type": image_info["media_type"],
                                    "matched": matched_objects[1][1] if len(matched_objects) > 1 and len(matched_objects[1]) > 1 else matched_objects,
                                }
                                results["images"].append(result)

        return results

    def is_valid_media(file_path):
        _, extension = os.path.splitext(file_path)
        return extension.lower() in ALLOWED_EXTENSIONS

    def search_query_in_filename(filename, search_query):
        matched_objects = []
        for query in search_query.split():
            if query.lower() in filename.lower():
                matched_objects.append(([], None))
        return matched_objects

    def search_query_in_workflow(file_path, search_query):
        matched_objects = []
        if is_video_path(file_path):
            return matched_objects
        try:
            image = Image.open(file_path)
            workflow = image.text.get("workflow")
            if workflow:
                json_obj = json.loads(workflow)
                matched_objects = is_search_query_match(json_obj, search_query, [])
        except Exception as e:
            pass
        return matched_objects

    def is_search_query_match(json_obj, search_query, path):
        matched_objects = []
        if isinstance(json_obj, dict):
            for key, value in json_obj.items():
                new_path = path + [key]
                if is_match(key, value, search_query):
                    matched_objects.append((new_path, json_obj))
                matched_objects.extend(is_search_query_match(value, search_query, new_path))
        elif isinstance(json_obj, list):
            for index, item in enumerate(json_obj):
                new_path = path + [index]
                matched_objects.extend(is_search_query_match(item, search_query, new_path))
        elif isinstance(json_obj, tuple):
            for index, item in enumerate(json_obj):
                new_path = path + [index]
                matched_objects.extend(is_search_query_match(item, search_query, new_path))
        return matched_objects

    def is_match(key, value, search_query):
        term = search_query.lower()
        return term in str(key).lower() or term in str(value).lower()

    query = request.query.get("query")
    query = urllib.parse.unquote(query) if query else None
    
    result = {"images": []}
    
    if query:
        result = search_image_paths(query)

    return web.Response(text=json.dumps(result), content_type='application/json')
    
# DELETE IMAGE
last_image = ()
async def delete_image(request):
    global last_image
    category = request.query.get("category")
    path = request.query.get("path")
    category = urllib.parse.unquote(category) if category else None
    path = urllib.parse.unquote(path) if path else None

    if last_image:
        if last_image == (category, path):
            return web.Response(text=json.dumps({"success":True}), content_type='application/json')
            
    last_image = (category, path)
    full_path = get_full_path(category, path)

    try:
        os.remove(full_path)
        cstr(f"Successfully deleted file: {full_path}").msg.print()
        return web.Response(text=json.dumps({"success":True}), content_type='application/json')
    except FileNotFoundError:
        pass
    except Exception as e:
        cstr(f"An error occurred while deleting file: {full_path}").error.print()
        print(e)
    return web.Response(text=json.dumps({"success":False}), content_type='application/json')
    
# GET WORKFLOWS
last_image = None
async def get_workflow(request):
    global last_image
    category = request.query.get("category")
    path = request.query.get("path")
    category = urllib.parse.unquote(category) if category else None
    path = urllib.parse.unquote(path) if path else None
    full_path = get_full_path(category, path)
    if not full_path or is_video_path(full_path):
        return web.Response(text=json.dumps({}, indent=4), content_type='text/plain')

    image = Image.open(full_path)
    
    workflow = {}
    
    if hasattr(image, 'text'):
        if 'workflow' in image.text:
            workflow = json.loads(image.text['workflow'])

    return web.Response(text=json.dumps(workflow, indent=4), content_type='text/plain')

        
    
# GET FAV ICON SVG
async def get_fav_icon(request):
    svg = '''<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" shape-rendering="geometricPrecision" image-rendering="optimizeQuality" fill-rule="evenodd" xmlns:v="https://vecta.io/nano"><path fill="#C1344E" d="M816.5 139.5c.762 1.762 2.096 2.762 4 3 125.583 111.584 181.75 251.584 168.5 420-21.063 159.595-99.897 281.095-236.5 364.5-102.486 57.637-211.82 76.64-328 57C286.266 955.677 179.1 882.51 103 764.5c-29.733-48.125-50.567-99.792-62.5-155-27.685-151.595 6.481-287.262 102.5-407C248.583 82.322 381.75 25.489 542.5 32c102.956 7.351 194.29 43.185 274 107.5zm71 331c7.284 56.848.117 111.848-21.5 165-19.757 51.712-49.09 97.046-88 136-64.708 66.104-143.208 105.271-235.5 117.5-50.532 4.638-99.532-2.028-147-20-33.858-12.091-65.191-28.591-94-49.5-.473-1.406-1.473-2.073-3-2 0-.667-.333-1-1-1a608.67 608.67 0 0 1-67.5-70c-42.768-57.276-68.102-121.609-76-193-2.956-46.221 4.044-90.887 21-134 15.195-41.082 36.528-78.415 64-112 32.099-38.788 69.599-70.955 112.5-96.5 35.984-19.662 73.984-33.995 114-43 56.31-10.79 111.31-6.123 165 14 50.397 17.513 95.064 44.18 134 80 27.031 25.32 50.864 53.154 71.5 83.5 23.534 39.115 40.7 80.782 51.5 125z" opacity=".996"/><path fill="#000001" d="M887.5 470.5c-10.8-44.218-27.966-85.885-51.5-125-20.636-30.346-44.469-58.18-71.5-83.5-38.936-35.82-83.603-62.487-134-80-53.69-20.123-108.69-24.79-165-14-40.016 9.005-78.016 23.338-114 43-42.901 25.545-80.401 57.712-112.5 96.5-27.472 33.585-48.805 70.918-64 112-16.956 43.113-23.956 87.779-21 134 7.898 71.391 33.232 135.724 76 193a608.67 608.67 0 0 0 67.5 70c-41.104-29.937-75.937-65.937-104.5-108-79.92-130.022-80.586-260.356-2-391 35.965-52.966 80.799-96.799 134.5-131.5 134.728-75.885 266.394-70.885 395 15 49.702 36.358 90.202 80.858 121.5 133.5 23.469 42.573 38.636 87.907 45.5 136z" opacity=".432"/><path d="M816.5 139.5c1.904.238 3.238 1.238 4 3-1.904-.238-3.238-1.238-4-3z" opacity=".004"/><path fill="#000001" d="M820.5 142.5c96.391 73.675 157.224 170.342 182.5 290 24.59 129.49 2.92 250.49-65 363-76.025 116.49-182.525 188.99-319.5 217.5-140.775 24.96-269.442-3.37-386-85-106.222-80.207-170.222-186.374-192-318.5 11.933 55.208 32.767 106.875 62.5 155C179.1 882.51 286.266 955.677 424.5 984c116.18 19.64 225.514.637 328-57C889.103 843.595 967.937 722.095 989 562.5c13.25-168.416-42.917-308.416-168.5-420z" opacity=".426"/><path fill="#C1344E" d="M682.5 281.5c.473 1.406 1.473 2.073 3 2 .667 0 1 .333 1 1 30.306 26.132 56.473 55.799 78.5 89 44.091 70.989 52.424 145.989 25 225-14.961 37.283-35.961 70.616-63 100-32.169 36.189-70.002 64.689-113.5 85.5-82.407 34.114-161.74 28.114-238-18-53.495-35.159-96.328-80.326-128.5-135.5-10.459-20.228-18.625-41.228-24.5-63-15.198-77.186.302-147.52 46.5-211 29.415-39.42 64.582-72.586 105.5-99.5 91.333-54 182.667-54 274 0 11.93 7.453 23.264 15.62 34 24.5z" opacity=".998"/><path d="M682.5 281.5c1.527-.073 2.527.594 3 2-1.527.073-2.527-.594-3-2z" opacity=".004"/><path fill="#000001" d="M686.5 284.5c43.046 31.208 78.213 69.542 105.5 115 39.782 74.119 45.448 150.786 17 230-14.726 35.146-34.726 66.813-60 95-24.558 27.247-52.058 50.747-82.5 70.5-76.32 45.405-156.32 53.072-240 23-35.146-14.726-66.813-34.726-95-60-30.748-27.721-56.581-59.221-77.5-94.5-16.814-29.941-27.314-61.941-31.5-96 5.875 21.772 14.041 42.772 24.5 63 32.172 55.174 75.005 100.341 128.5 135.5 76.26 46.114 155.593 52.114 238 18 43.498-20.811 81.331-49.311 113.5-85.5 27.039-29.384 48.039-62.717 63-100 27.424-79.011 19.091-154.011-25-225-22.027-33.201-48.194-62.868-78.5-89z" opacity=".419"/><path d="M298.5 817.5c1.527-.073 2.527.594 3 2-1.527.073-2.527-.594-3-2z" opacity=".004"/></svg>'''
    
    return web.Response(text=svg, content_type="image/svg+xml")
    
async def index(request):
    return web.Response(text=HTML, content_type='text/html')
    

if __name__ == "__main__":

    # Startup
    try:
        window_title(TITLE)
    except AttributeError as e:
        pass
    
    cstr("Starting ComfyUI Gallery ...").msg.print()
    ffmpeg_path = get_ffmpeg_path()
    if ffmpeg_path:
        cstr(f"FFmpeg detected at {cstr.color.BOLD}{ffmpeg_path}{cstr.color.END}").msg.print()
    else:
        cstr("FFmpeg not detected. Video thumbnails will use the placeholder image.").warning.print()
       
    # CLI Arguments
        
    parser = argparse.ArgumentParser(prog='comfyui_explorer.py')
    parser.add_argument("--no-browser", action="store_true", help="Do not launch system browser when the server launches.")
    parser.add_argument("--purge-cache", action="store_true", help="Delete the image gallery cache on startup.")
    parser.add_argument('--image-paths', type=split_paths)
    parser.add_argument('--comfyui-path', type=str, default=None, help="Path to ComfyUI root directory.")
    parser.add_argument('--comfyui-color-palette', type=str, default=None, help="Path to a ComfyUI colorPalette.js file")
    args = parser.parse_args()

    if args.no_browser:
        NO_BROWSER = True
    if args.image_paths:
        for _ in args.image_paths:
            IMAGE_PATHS.append(_)
    if args.purge_cache:
        PURGE_CACHE = True
    if args.comfyui_path:
        CP_FILE = os.path.join(args.comfyui_path, CP_FILE)
        new_image_paths = []
        for img_path in IMAGE_PATHS:
            if not os.path.isabs(img_path):
                new_image_paths.append(os.path.join(args.comfyui_path, img_path))
            else:
                new_image_paths.append(img_path)
        IMAGE_PATHS = new_image_paths
    else:
        CP_FILE = os.path.join(ROOT, CP_FILE)
        new_image_paths = []
        for img_path in IMAGE_PATHS:
            if not os.path.isabs(img_path):
                new_image_paths.append(os.path.join(ROOT, img_path))
            else:
                new_image_paths.append(img_path)
        IMAGE_PATHS = new_image_paths
    if args.comfyui_color_palette:
        CP_FILE = args.comfyui_color_palette
    
            
    # HANDLE TEMP PATH
    if os.path.exists(THUMBNAIL_DIRECTORY) and PURGE_CACHE:
        shutil.rmtree(THUMBNAIL_DIRECTORY)
    os.makedirs(THUMBNAIL_DIRECTORY, exist_ok=True)
    
    # Setup CSS Colors
    COLORS = get_color_palettes(CP_FILE)

    light_css_colors = ""
    for key, value in COLORS['light']['colors']['node_slot'].items():
        light_css_colors += f"\t\t\t--{key.lower().replace('_','-')}: {value};\n"
    for key, value in COLORS['light']['colors']['comfy_base'].items():
        light_css_colors += f"\t\t\t--{key.lower().replace('_','-')}: {value};\n"
    light_css_colors += f"\t\t\t--header-bg: {COLORS['light']['colors']['litegraph_base']['NODE_DEFAULT_BOXCOLOR']};\n"
    light_css_colors += f"\t\t\t--class-menu-bg: {COLORS['light']['colors']['litegraph_base']['WIDGET_BGCOLOR']};\n"
    light_css_colors += f"\t\t\t--class-info-bg: {COLORS['light']['colors']['litegraph_base']['NODE_DEFAULT_BGCOLOR']};\n"
    light_css_colors += f"\t\t\t--main-text-color: {COLORS['light']['colors']['litegraph_base']['NODE_SELECTED_TITLE_COLOR']};\n"
    light_css_colors += f"\t\t\t--text-color: {COLORS['light']['colors']['litegraph_base']['NODE_TEXT_COLOR']};\n"
    light_css_colors += f"\t\t\t--alt-text-color: {COLORS['light']['colors']['litegraph_base']['NODE_TITLE_COLOR']};\n"
    light_css_colors += f"\t\t\t--alt-2-text-color: {COLORS['light']['colors']['litegraph_base']['WIDGET_SECONDARY_TEXT_COLOR']};\n"
    light_css_colors += f"\t\t\t--shadow-color: {COLORS['light']['colors']['litegraph_base']['DEFAULT_SHADOW_COLOR']};\n"
    light_css_colors += f"\t\t\t--link-color: {COLORS['light']['colors']['litegraph_base']['LINK_COLOR']};\n"
    light_css_colors += f"\t\t\t--event-link-color: {COLORS['light']['colors']['litegraph_base']['EVENT_LINK_COLOR']};\n"
    light_css_colors += f"\t\t\t--connecting-link-color: {COLORS['light']['colors']['litegraph_base']['CONNECTING_LINK_COLOR']};\n"
    light_css_colors += f"\t\t\t--connecting-link-color: {COLORS['light']['colors']['litegraph_base']['CONNECTING_LINK_COLOR']};\n"


    dark_css_colors = ""
    for key, value in COLORS['dark']['colors']['node_slot'].items():
        dark_css_colors += f"\t\t\t--{key.lower().replace('_','-')}: {value};\n"
    for key, value in COLORS['dark']['colors']['comfy_base'].items():
        dark_css_colors += f"\t\t\t--{key.lower().replace('_','-')}: {value};\n"
    dark_css_colors += f"\t\t\t--header-bg: {COLORS['dark']['colors']['litegraph_base']['NODE_DEFAULT_BOXCOLOR']};\n"
    dark_css_colors += f"\t\t\t--class-menu-bg: {COLORS['dark']['colors']['litegraph_base']['WIDGET_BGCOLOR']};\n"
    dark_css_colors += f"\t\t\t--class-info-bg: {COLORS['dark']['colors']['litegraph_base']['NODE_DEFAULT_BGCOLOR']};\n"
    dark_css_colors += f"\t\t\t--main-text-color: {COLORS['dark']['colors']['litegraph_base']['NODE_SELECTED_TITLE_COLOR']};\n"
    dark_css_colors += f"\t\t\t--text-color: {COLORS['dark']['colors']['litegraph_base']['NODE_TEXT_COLOR']};\n"
    dark_css_colors += f"\t\t\t--alt-text-color: {COLORS['dark']['colors']['litegraph_base']['NODE_TITLE_COLOR']};\n"
    dark_css_colors += f"\t\t\t--alt-2-text-color: {COLORS['dark']['colors']['litegraph_base']['WIDGET_SECONDARY_TEXT_COLOR']};\n"
    dark_css_colors += f"\t\t\t--shadow-color: {COLORS['dark']['colors']['litegraph_base']['DEFAULT_SHADOW_COLOR']};\n"
    dark_css_colors += f"\t\t\t--link-color: {COLORS['dark']['colors']['litegraph_base']['LINK_COLOR']};\n"
    dark_css_colors += f"\t\t\t--event-link-color: {COLORS['dark']['colors']['litegraph_base']['EVENT_LINK_COLOR']};\n"
    dark_css_colors += f"\t\t\t--connecting-link-color: {COLORS['dark']['colors']['litegraph_base']['CONNECTING_LINK_COLOR']};\n"
        
    # Define the ComfyUI Dictionary Webpage
    HTML = '''
    <!DOCTYPE html>
    <html data-theme="light">
    <head>
        <title>ComfyGallery</title>
        <meta charset="UTF-8">
        <link rel="icon" type="image/svg+xml" href="http://''' + DOMAIN + ''':''' + str(PORT) + '''/favicon.svg">
        <style id="theme-styles">
        
            /* GLOBAL COLORS */
        
            [data-theme="dark"] {
                ''' + dark_css_colors + '''
                --trans-light: rgba(255,255,255,0.5);
                --trans-dark: rgba(0,0,0,0.5);
                --svg-invert: invert(100%);
                --svg-active: invert(68%) sepia(79%) saturate(727%) hue-rotate(338deg) brightness(101%) contrast(101%);
                --svg-cat-color: invert(27%) sepia(49%) saturate(3049%) hue-rotate(327deg) brightness(85%) contrast(85%);
                --svg-menu-color: invert(58%) sepia(86%) saturate(342%) hue-rotate(108deg) brightness(95%) contrast(81%);
                --content-text-color: rgba(0,0,0,0.75);
                --content-text-shadow: 2px 2px 2px rgba(0,0,0,0.15);
                --cat-color: #c1344e;
                --menu-color: #39bf90;
                --gen-title: #EFEFEF;
            }

            [data-theme="light"] {
                ''' + light_css_colors + '''
                --trans-light: rgba(255,255,255,0.25);
                --trans-dark: rgba(0,0,0,0.25);
                --svg-invert: none;
                --svg-active: invert(70%) sepia(92%) saturate(1082%) hue-rotate(3deg) brightness(107%) contrast(106%);
                --svg-cat-color: invert(59%) sepia(72%) saturate(2627%) hue-rotate(183deg) brightness(102%) contrast(92%);
                --svg-menu-color: invert(60%) sepia(35%) saturate(1025%) hue-rotate(175deg) brightness(84%) contrast(90%);
                --content-text-color: rgba(0,0,0,0.75);
                --content-text-shadow: 2px 2px 2px rgba(0,0,0,0.15);
                --cat-color: #42a5f5;
                --menu-color: #4693ce;
                --gen-title: #eee;
            }
            
            /* MAIN BODY */
            
            body {
                font-family: sans-serif;
                margin: 0;
                background-color: var(--header-bg);
                text-shadow: 1px 1px 0px var(--shadow-color);
            }
            
            a, a:link, a:visited { color: var(--clip); transition: color .2s ease; }
            a:hover { color: var(--main-text-color); }
            a:active: { color: var(--image); }
                    
            #class-list-container #class-list .header p a.logo-link {
                display: inline-block;
                text-decoration: none;
                color: inherit !important;
                transition: all .2s ease;
            }
            
            #class-list-container #class-list .header p a.logo-link:hover { transform: scale(1.05) !important; }
            
            footer {
                position: fixed;
                height: 30px;
                background-color: var(--tr-odd-bg-color);
                box-shadow: inset 0px -10px 40px var(--shadow-color);
                border-top: 2px solid var(--trans-light);
                padding-top: 5px;
                padding: 10px 20px;
                text-align: right;
                bottom: 0;
                right: 0;
                left: 0;
                transition: background-color .125s ease;
            }
            
            footer .footer-content { font-size: 15px; color: var(--main-text-color); }
            
            footer .footer-content .node-bullet {
                color: var(--cat-color);
                font-size: 16px;
                margin-left: -1px;
                margin-right: -1px;
                vertical-align: inherit;
            }
            
            footer .footer-links {
                display: inline-block;
                margin-right: 20px;
                line-height: 30px;
            }
            
            footer .footer-links .link {
                padding-right: 10px;
                border-right: 1px solid var(--trans-dark);
                margin-left: 10px;
            }

            h1 {
                text-align: center;
            }
            
            /* INPUT */
            
            button {
                padding: 5px;
                background-color: var(--gen-title);
                border-radius: 5px;
                border: 1px solid var(--bg-color);
                font-size: 15px;
                font-weight: bold;
                color: var(--content-text-color);
            }
            
            button:hover {
                border-color: var(--clip);
            }
            
            button.active {
                background-color: var(--conditioning);
                border-color: var(--border-color);
            }
            
            .relative-container {
                position: relative !important;
            }

            /* NODE CLASS LIST */

            #logo-container {
                position: relative;
                background-color: var(--bg-color);
                border-bottom: 3px solid var(--alt-text-color);
                box-shadow: 0px 0px 25px 11px rgba(0,0,0,0.25);
                z-index: 1000;
            }

            #logo-container .header {
                position: relative;
                padding: 0;
                margin: 0;
                height: 80px;
            }

            #logo-container .header p {
                margin: 0;
                position: absolute;
                top: 40%;
                left: 60px;
                transform: translateY(-50%);
                text-transform: uppercase;
                letter-spacing: 2px;
                font-weight: bold;
                font-size: 28px;
                color: var(--main-text-color);
                text-shadow: 2px 2px 0 var(--shadow-color);
                line-height: 15px;
                text-dectoration: none;
            }
            
            #logo-container .header p a,
            #logo-container .header p a:link,
            #logo-container .header p a:active,
            #logo-container .header p a:visited {
                color: var(--main-text-color);
                text-decoration: none !important;
                transition: all .2s ease;
            }
            
            #logo-container .header p a:hover {
                color: var(--clip);
            }
            
            #logo-container .header p a .comfyui {
                font-size: small;
                padding-bottom: 4px;
                display: inline-block;
                padding-left: 2px;
            }
            
            /* CLASS INFO */

            #class-info {
                width: 100%;
                color: var(--main-text-color);
                overflow: auto;
                transition: background-color .125s ease;
                padding-bottom: 0;
            }
            
            #class-info .content {
                padding: 10px;
                padding-bottom: 0;
                margin: 10px 50px 0 50px
            }
            
            #class-info .content .title {
                margin: 10px 0;
                font-size: 28px;
                color: var(--gen-title);
                text-shadow: 2px 2px 0 var(--shadow-color);
                border-bottom: 1px solid var(--trans-dark);
                padding-bottom: 4px;
            }
            
            #class-info .content .title .subtitle { font-weight: 100; color: var(--content-text-color); }
            #class-info .content h2,
            #class-info .content h3 { margin: 10px 5px; color: var(--main-text-color); }
            #class-info .content h4 { color: var(--main-text-color); }
            #class-info .content p { max-width: 1280px; margin: 4px; }
            #class-info .content p.description { margin: 15px 5px; font-size: 16px; }
            #class-info .content .class-info-address { font-size: 18px; margn-left: 5px; }
            li.active { background-color: var(--shadow-color); color: var(--text-color) !important; }
            
            .node-bullet {
                color: var(--cat-color);
                font-size: 30px;
                vertical-align: top;
                display: inline-block;
                margin-left: -2px;
                margin-right: -2px;
                padding-top: 2px;
            }
            
            /* General Content */
            
            .gen-container {
                background-color: var(--bg-color);
                box-shadow: 0 0 0 5px var(--comfy-menu-bg);
                margin-top: 20px;
                margin-bottom: 25px;
                margin-left: 0;
                margin-right: 0;
                border-radius: 8px;
            }
            
            .gen-menu {
                background-color: var(--class-info-bg);
                border-bottom: 1px solid rgba(0,0,0,0.25);
                border-top: 1px solid rgba(255,255,255,0.25);
                padding: 5px 10px;
                box-shadow: inset 0 0 20px var(--shadow-color);
                color: var(--alt-2-text-color);
            }
                    
            .gen-container h3 {
                padding: 10px !important;
                margin: 0 !important;
                border-bottom: 1px solid var(--shadow-color);
                border-top: 3px solid rgba(255,255,255,0.2);
                background-color: var(--cat-color);
                border-top-right-radius: 8px;
                border-top-left-radius: 8px;
                color: var(--gen-title) !important;
                text-shadow: 2px 2px 0 var(--shadow-color);
            }
            
            .gen-container .gen-content {
                padding: 0 !important;
                margin: 0 !important;
                border-top: 1px solid var(--trans-light);
                font-size: 16px;
            }
            
            .gen-container .gen-content .gen-content-subcontainer { padding: 5px 15px; }
            .gen-container .gen-content .gen-content-subcontainer h4 { margin-top: 5px; }
            
            .gen-scroll {
                overflow: auto;
                max-height: fit-content;
                height: 500px;
                resize: vertical;
                border-top: 1px solid var(--trans-light);
            }
            
            .code {
                display: inline-block;
                width: 95%;
                color: inherit;
                padding: 10px;
                border-radius: 3px;
                margin-bottom: 5px;
                opacity: 0.75;
                background-color: rgba(255,255,255,0.2);
                border-bottom: 1px solid rgba(0,0,0,0.15);
                border-right: 1px solid rgba(0,0,0,0.15);
                border-left: 1px solid var(--trans-light);
                border-top: 1px solid var(--trans-light);
                box-shadow: inset -20px -5px 60px var(--shadow-color);
            }
            
            .font-normal {
                font-weight: normal !important;
                text-decoration: none !important;
            }
            
            .font-normal a {
                font-weight: normal;
                text-decoration: none !important;
            }
            
            .code h5 { margin: 5px; var(--alt-2-text-color); }
            
            .code ol {
                margin: 0;
                padding-left: 20px;
                counter-reset: item;
                list-style-type: none;
                counter-reset: combo-id -1;
            }
            
            .code ol li { margin: 0 5px 0 5px; counter-increment: combo-id; }
            
            .code ol li:before {
                display: inline-block;
                width: 45px;
                margin-right: 10px;
                text-align: right;
                content: " [" counter(combo-id) "] ";
            }
                 
            .text-block {
                max-width: 70ch;
                line-height: 1.5;
                text-align: justify;
                text-justify: inter-word;
                font-size: 16px;
                margin-bottom: 25px !important; 
            }
                    
            /* Image Gallery */
            
            .image-gallery {
                display: flex;
                margin: 10px;
                flex-wrap: wrap;
                justify-content: flex-start;
                align-items: flex-start;
                gap: 10px;
                justify-content: space-evenly;
            }

            .image-container {
                flex: 0 0 calc(25% - 10px);
                max-width: 400px;
                height: auto;
                display: flex;
                flex-direction: column;
                justify-content: center;
                align-items: center;
                background-color: var(--trans-dark);
                border: 1px solid var(--border-color);
                border-radius: 8px;
                overflow:hidden;
            }
            
            .image-container a img { max-width: 400px; }
            #image-gallery { margin-bottom: 20px !important; padding-bottom: 0 !important; }
            .gen-scroll.image-gallery-scroll,
            .image-gallery-scroll { height: 300px; max-height: fit-content }
            #image-gallery.content .gen-container .gen-content-subcontainer.gen-scroll { padding-top: 80px; height: 75vh; }
            
            .gen-gallery-container {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
                gap: 14px;
                align-items: start;
            }

            .gen-gallery-container.view-masonry {
                display: block;
                column-count: 4;
                column-gap: 14px;
            }

            @media (max-width: 1200px) {
                .gen-gallery-container.view-masonry { column-count: 3; }
            }

            @media (max-width: 900px) {
                .gen-gallery-container.view-masonry { column-count: 2; }
            }

            @media (max-width: 600px) {
                .gen-gallery-container.view-masonry { column-count: 1; }
            }

            #button-container {
                position: absolute;
                top: 70px;
                left: 0;
                right: 0;
                padding: 8px;
                background-color: rgba(65,65,65,0.5);
                z-index: 9999;
                line-height: 50px;
                display: flex;
                align-items: center;
                gap: 10px;
                flex-wrap: wrap;
            }
            
            #button-container button {
                padding: 5px;
                background-color: var(--gen-title);
                border-radius: 5px;
                border: 1px solid var(--bg-color);
                font-size: 15px;
                font-weight: bold;
                color: var(--content-text-color);
            }
            
            #button-container button:hover { border-color: var(--clip); }
            
            #home-button {
                background-color: var(--cat-color) !important;
                border: 1px solid var(--clip-vision);
                border-radius: 5px;
                color: var(--gen-title);
            }
            
            #home-button:disabled, #button-container button:disabled {
                background-color: var(--class-menu-bg) !important;
                border: 1px solid var(--border-color) !important;
                color: var(--border-color);
                opacity: 0.7;
            }

            .directory {
                display: flex;
                padding: 10px;
                flex: 0 0 calc(12%);
                align-items: center;
                background-color: var(--trans-dark);
                border: 1px solid transparent;
                border-radius: 8px;
                font-weight: bold;
                word-wrap: break-word;
                cursor: pointer;
                transition: all .2s ease;
            }
            
            .directory:before {
                display: inline-block;
                content: '📂';
                margin-right: 5px;
                margin-bottom: 5px;
            }
            
            .directory:hover { box-shadow: inset 0 0 20px var(--class-info-bg); color: var(--clip); }

            .gallery-image-container {
                height: fit-content !important;
                padding: 8px;
                background-color: var(--class-info-bg);
                border-radius: 8px;
                border: 1px solid var(--border-color);
                box-shadow: inset 0px 0px 10px var(--bg-color);
                transition: transform .2s ease;
                display: flex;
                flex-direction: column;
                gap: 6px;
            }

            .gen-gallery-container.view-masonry .gallery-image-container {
                display: inline-flex;
                flex-direction: column;
                width: 100%;
                margin-bottom: 14px;
                break-inside: avoid;
            }
            
            .gallery-image-container:hover { transform: scale(1.05); box-shadow: 0 0 5px var(--clip); }
            
            .gen-image-link { cursor: pointer; }

            .gallery-thumb {
                position: relative;
                width: 100%;
                aspect-ratio: 1 / 1;
                overflow: hidden;
                border-radius: 6px;
                border: 1px solid var(--border-color);
                background-color: var(--bg-color);
                box-shadow: inset 0px 0px 10px var(--bg-color);
            }

            .gallery-thumb img {
                width: 100%;
                height: 100%;
                object-fit: cover;
                transition: transform .2s ease;
            }

            .gallery-thumb.video-thumb::after {
                content: '';
                position: absolute;
                left: 50%;
                top: 50%;
                transform: translate(-35%, -50%);
                width: 0;
                height: 0;
                border-top: 14px solid transparent;
                border-bottom: 14px solid transparent;
                border-left: 22px solid rgba(255,255,255,0.85);
                filter: drop-shadow(0 2px 6px rgba(0,0,0,0.6));
                pointer-events: none;
            }

            .gallery-image-container:hover .gallery-thumb img {
                transform: scale(1.05);
            }

            .gen-gallery-container.view-masonry .gallery-thumb {
                aspect-ratio: auto;
            }

            .gen-gallery-container.view-masonry .gallery-thumb img {
                height: auto;
            }
            
            .gen-gallery-image-title {
                font-size: 12px;
                letter-spacing: 1px;
                text-align: center; 
                padding-top: 5px;
                padding-bottom: 5px;
                overflow:hidden;
                word-wrap: break-word;
            }

            .gen-gallery-image-meta {
                font-size: 10px;
                text-align: center;
                opacity: 0.8;
                padding-bottom: 4px;
                line-height: 1.2;
            }
            
            #category-dropdown { display: inline-block !important; }
            
            #category-dropdown select {
                background-color: var(--cat-color);
                font-weight: bold;
                font-size: 28px;
                border: 1px solid var(--border-color);
                border-radius: 4px;
                padding: 5px;
                color: var(--gen-title);
                font-size: 28px;
                text-shadow: 2px 2px 2px var(--shadow-color);
                box-shadow: 0 0 0 2px var(--fg-color);
            }
            
            .gen-gal-sep {
                display: block !important;
                margin-bottom: 20px;
                width: 100%;
                border-top: 1px solid rgba(255,255,255,0.2);
                border-bottom: 2px solid rgba(0,0,0,0.3);
                box-shadow: 0 2px 2px rgba(0,0,0,0.2);
            }
            
            .image-gallery-actions {
                margin-left: auto;
                display: flex;
                align-items: center;
                gap: 10px;
                flex-wrap: wrap;
            }

            .image-gallery-search {
                margin-right: 0;
            }
            
            .image-gallery-search input {
                padding: 5px;
                border-radius: 6px;
                font-size: 17px;
                color: var(--main-text-color);
                background-color: var(--bg-color);
                border: 2px solid var(--fg-color);
                width: 300px;
                min-width: 100px;
                opacity: 0.5;
                transition: all .2s ease;
            }
            
            .image-gallery-search input:focus {
                border-color: var(--clip);
                opacity:1;
            }

            .image-gallery-controls {
                display: flex;
                gap: 8px;
            }

            .image-gallery-controls select {
                padding: 5px;
                border-radius: 6px;
                font-size: 14px;
                color: var(--main-text-color);
                background-color: var(--bg-color);
                border: 2px solid var(--fg-color);
                opacity: 0.7;
                transition: all .2s ease;
            }

            .image-gallery-controls select:focus {
                border-color: var(--clip);
                opacity: 1;
                outline: none;
            }
                        
            /* NODE SEARCH */
            
            .search-container { position: relative; }
            
            #search {
                display: inline-block;
                width: 100%;
                background-color: var(--tr-odd-bg-color);
                border-top: 1px solid var(--trans-dark);
                border-bottom: 1px solid var(--trans-dark);
                border-left: none;
                border-right: none;
                padding: 8px 44px;
                box-shadow: inset -2px -2px 4px var(--shadow-color);
                color: var(--text-color);
                font-size: 18px;
                box-shadow: inset -2px -0px 8px var(--shadow-color);
                transition: background-color, color  .125s ease;
            }
            
            .search-icon {
                position: absolute;
                top: 50%;
                left: 15px;
                transform: translateY(-55%);
            }
            
            .search-icon:before{ content: '🔎︎'; color: var(--clip); }
            
            /* IMAGE MODAL */
            
            #image-modal {
                transition: all .3s ease !important;
                display: none;
                opacity: 0;
                position: fixed;
                top: 0;
                left: 0;
                right: 0;
                bottom: 0;
                z-index: 10000;
                background-color: rgba(5,5,5,0.9);
                box-shadow: inset 0 0 500px 250px rgb(0,0,0);
            }
            
            .image-modal-view {
                position: fixed;
                top: 50%;
                left: 50%;
                transform: translate(-50%, -50%);
                width: 92vw;
                height: 90vh;
                padding: 16px;
                background-color: var(--class-menu-bg);
                box-shadow: 0 0 100px rgba(0,0,0,0.5);
                border-radius: 12px;
                z-index: 11000;
                display: flex;
                flex-direction: column;
                gap: 10px;
            }

            .image-modal-toolbar {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
            }

            .image-modal-toolbar .modal-group {
                display: flex;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
            }

            .image-modal-toolbar button {
                padding: 6px 10px;
                background-color: var(--gen-title);
                border-radius: 6px;
                border: 1px solid var(--bg-color);
                font-size: 13px;
                font-weight: bold;
                color: var(--content-text-color);
                cursor: pointer;
            }

            .image-modal-toolbar button:hover { border-color: var(--clip); }

            .image-modal-toolbar button:disabled {
                background-color: var(--class-menu-bg);
                border: 1px solid var(--border-color);
                color: var(--border-color);
                cursor: default;
            }

            #modal-counter {
                font-size: 12px;
                opacity: 0.7;
                margin-left: 4px;
            }

            .image-modal-body {
                flex: 1;
                display: flex;
                gap: 12px;
                min-height: 0;
            }

            .image-modal-canvas {
                flex: 1;
                position: relative;
                background-color: rgba(0,0,0,0.6);
                border-radius: 8px;
                border: 1px solid var(--border-color);
                overflow: hidden;
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: grab;
            }

            .image-modal-canvas.video-mode {
                cursor: default;
            }

            .image-modal-canvas.dragging {
                cursor: grabbing;
            }

            #modal-image {
                max-width: none;
                max-height: none;
                transform-origin: center center;
            }

            #modal-video {
                max-width: 100%;
                max-height: 100%;
                display: none;
            }

            .image-modal-meta {
                width: 280px;
                max-width: 32vw;
                background-color: var(--class-info-bg);
                border: 1px solid var(--border-color);
                border-radius: 8px;
                padding: 12px;
                overflow-y: auto;
            }

            @media (max-width: 900px) {
                .image-modal-body {
                    flex-direction: column;
                }

                .image-modal-meta {
                    width: 100%;
                    max-width: none;
                }
            }

            .image-modal-meta h4 {
                margin: 0 0 10px 0;
                font-size: 16px;
                word-break: break-word;
            }

            .modal-meta-row {
                display: flex;
                flex-direction: column;
                gap: 2px;
                margin-bottom: 8px;
                font-size: 12px;
            }

            .modal-meta-label {
                text-transform: uppercase;
                letter-spacing: 1px;
                opacity: 0.7;
                font-size: 10px;
            }

            .modal-meta-value {
                word-break: break-word;
            }

            .modal-meta-block {
                margin-top: 10px;
                padding-top: 8px;
                border-top: 1px solid rgba(255,255,255,0.1);
            }

            .modal-meta-block pre {
                max-height: 180px;
                overflow: auto;
                white-space: pre-wrap;
                word-break: break-word;
                background-color: rgba(0,0,0,0.35);
                padding: 8px;
                border-radius: 6px;
            }

            .modal-meta-footer {
                margin-top: 10px;
                display: flex;
                gap: 8px;
                flex-wrap: wrap;
            }
            
            .del-confirm-block {
                display: none;
                opacity: 1;
                color: var(--clip);
                margin-left: 10px;
                margin-right: 20px;
            }
            
            #del-image-btn {
                background-color: var(--border-color);
                border-color: var(--error-text);
                color: var(--error-text);
                cursor: pointer;
            }
            
            #copy-workflow-btn {
                background-color: var(--image);
                color: var(--fg-color);
            }

            #copy-workflow-btn.active {
                box-shadow: 0 0 10px var(--clip);
            }
            
            #open-original-btn {
                background-color: var(--cat-color);
                color: var(--gen-title);
            }

            #modal-close-btn {
                background-color: var(--class-menu-bg);
                border-color: var(--border-color);
                color: var(--content-text-color);
            }
            
            /* THEME PICKER */
            
            #theme-picker {
                position: absolute;
                right: 70px;
                top: 23px;
                padding: 5px;
                background-color: var(--bg-color);
                border-radius: 100%;
                box-shadow: 0 0 6px var(--shadow-color);
                width: 24px;
                height: 24px;
                text-align: center;
                line-height: 24px;
                font-size: 32px;
                opacity: 0.25;
                transition: opacity .2s ease;
                z-index: 10000
            }
            
            #theme-picker:hover { opacity: 1.0; }
            
            #theme-picker div {
                user-select: none;
                -moz-user-select: none;
                -khtml-user-select: none;
                -webkit-user-select: none;
                -o-user-select: none;
                cursor: pointer;
                color: var(--main-text-color);
            }
            
            #theme-picker div.active-dark { text-shadow: 0 0 8px rbg(255,255,255); transition: text-shadow .2s ease; }
            #theme-picker div.active-light { text-shadow: 0 0 8px rbg(0,0,0); transition: text-shadow .2s ease; }
            #theme-picker div.active-light:hover,
            #theme-picker div.active-dark:hover { text-shadow: 0 0 10px var(--clip) !important; color: var(--clip); }
            
            /* SOURCE CODE */
            
            .gen-container h3 { position: relative; }
            
            .gen-container h3 .clipboard-act {
                position: absolute;
                right: 20px;
                top: 10px;
                background-image: url('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" class="icon icon-tabler icon-tabler-clipboard-text" width="24" height="24" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2"/><path d="M9 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z"/><path d="M9 12h6"/><path d="M9 16h6"/></svg>');

                background-repeat: no-repeat;
                background-position: center; 
                filter: var(--svg-invert);
                width: 20px;
                height: 20px;
                opacity: 0.75;
                cursor: pointer;
                transition: all .2s ease;
            }
            
            .gen-container h3 .clipboard-act:hover { opacity: 1.0; }
            
            .gen-container h3 .clipboard-act.active {
                background-image: url('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" class="icon icon-tabler icon-tabler-clipboard-check" width="24" height="24" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2" /><path d="M9 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z" /><path d="M9 14l2 2l4 -4" /></svg>');
                filter: var(--svg-active);
                opacity: 1.0;
            }
            
            /* ANIMATIONS */
            
            @keyframes pulse {
                0%   { opacity:1; }
                50%  { opacity:0.25; }
                100% { opacity:1; }
            }
            @-o-keyframes pulse{
                0%   { opacity:1; }
                50%  { opacity:0.25; }
                100% { opacity:1; }
            }
            @-moz-keyframes pulse{
                0%   { opacity:1; }
                50%  { opacity:0.25; }
                100% { opacity:1; }
            }
            @-webkit-keyframes pulse{
                0%   { opacity:1; }
                50%  { opacity:0.25; }
                100% { opacity:1; }
            }
            .loading {
               -webkit-animation: pulse 1s infinite;
               -moz-animation: pulse 1s infinite;
               -o-animation: pulse 1s infinite;
                animation: pulse 1s infinite;
            }

        </style>
    </head>
    <body>

        <!-- TEMPLATE -->
        <div class="page-content">
            <div id="logo-container">
                <div class="header">
                        <p>
                            <a id="logo-link" class="logo-link" href="#home" title="Go to homepage"><span class="comfyui">ComfyUI</span><br>
                            C<span class="node-bullet">&#10687;</span>mfy<span style="font-weight:normal;">Gallery</span></a>
                        </p>
                </div>
            </div>
            <div id="class-info">
                <h3><i class="loading">Loading...</i></h3>
            </div>
            <div id="theme-picker">
                <div id="theme-toggle" class="active-light">&#9681;</div>
            </div>
        </div>
        
        <footer>
            <div class="footer-content">
                <div class="footer-links">
                    <span class="link"><a href="https://github.com/comfyanonymous/ComfyUI" title="ComfyUI Github">ComfyUI Github</a></span>
                </div>
                &copy;2023 <strong>C<span class="node-bullet">&#10687;</span>MFY</span></strong>GALLERY [Alpha]. Licensed under <a href="http://www.gnu.org/licenses/gpl.html" target="_blank">GNU GPL-3</a>
            </div>
        </footer>
        
        <div id="image-modal" onclick="closeModal();">
            <div class="image-modal-view" onclick="event.stopPropagation();">
                <div class="image-modal-toolbar">
                    <div class="modal-group">
                        <button id="modal-prev-btn" disabled>Prev</button>
                        <button id="modal-next-btn" disabled>Next</button>
                        <span id="modal-counter">0 / 0</span>
                    </div>
                    <div class="modal-group">
                        <button id="zoom-out-btn">-</button>
                        <button id="zoom-in-btn">+</button>
                        <button id="zoom-reset-btn">Reset</button>
                        <button id="zoom-fit-btn">Fit</button>
                    </div>
                    <div class="modal-group">
                        <button id="open-original-btn">Open</button>
                        <button id="copy-workflow-btn">Copy Workflow</button>
                        <button id="del-image-btn">Delete</button>
                        <button id="modal-close-btn">Close</button>
                    </div>
                </div>
                <div id="del-confirm-modal" class="del-confirm-block" style="display:none;">
                    Are you sure? 
                    <button id="del-confirm">Yes</button>
                    <button id="del-abort">No</button>
                </div>
                <div class="image-modal-body">
                    <div class="image-modal-canvas" id="modal-canvas">
                        <img id="modal-image" src="#" alt="#" draggable="false">
                        <video id="modal-video" controls preload="metadata"></video>
                    </div>
                    <aside class="image-modal-meta">
                        <h4 id="modal-title">Image</h4>
                        <div class="modal-meta-row">
                            <div class="modal-meta-label">Path</div>
                            <div class="modal-meta-value" id="modal-path"></div>
                        </div>
                        <div class="modal-meta-row">
                            <div class="modal-meta-label">Size</div>
                            <div class="modal-meta-value" id="modal-size"></div>
                        </div>
                        <div class="modal-meta-row">
                            <div class="modal-meta-label">Modified</div>
                            <div class="modal-meta-value" id="modal-mtime"></div>
                        </div>
                        <div class="modal-meta-row">
                            <div class="modal-meta-label">Dimensions</div>
                            <div class="modal-meta-value" id="modal-dimensions"></div>
                        </div>
                        <div class="modal-meta-row">
                            <div class="modal-meta-label">Type</div>
                            <div class="modal-meta-value" id="modal-type"></div>
                        </div>
                        <div class="modal-meta-row">
                            <div class="modal-meta-label">Workflow</div>
                            <div class="modal-meta-value" id="modal-workflow"></div>
                        </div>
                        <div class="modal-meta-block" id="modal-matched-block" style="display:none;">
                            <div class="modal-meta-label">Matched</div>
                            <pre id="modal-matched"></pre>
                        </div>
                    </aside>
                </div>
            </div>
        </div>

        <script>
            const address = 'http://''' + DOMAIN + ''':''' + str(PORT) + '''',
                classListContainer = document.getElementById('class-list-container'),
                classList = document.getElementById('class-list'),
                classInfo = document.getElementById('class-info');
                imageModal = document.getElementById("image-modal"),
                modalCanvas = document.getElementById("modal-canvas"),
                modalImage = document.getElementById("modal-image"),
                modalVideo = document.getElementById("modal-video"),
                modalTitle = document.getElementById("modal-title"),
                modalPath = document.getElementById("modal-path"),
                modalSize = document.getElementById("modal-size"),
                modalMtime = document.getElementById("modal-mtime"),
                modalDimensions = document.getElementById("modal-dimensions"),
                modalType = document.getElementById("modal-type"),
                modalWorkflow = document.getElementById("modal-workflow"),
                modalMatchedBlock = document.getElementById("modal-matched-block"),
                modalMatched = document.getElementById("modal-matched"),
                modalPrevButton = document.getElementById("modal-prev-btn"),
                modalNextButton = document.getElementById("modal-next-btn"),
                modalCounter = document.getElementById("modal-counter"),
                zoomOutButton = document.getElementById("zoom-out-btn"),
                zoomInButton = document.getElementById("zoom-in-btn"),
                zoomResetButton = document.getElementById("zoom-reset-btn"),
                zoomFitButton = document.getElementById("zoom-fit-btn"),
                openOriginalButton = document.getElementById("open-original-btn"),
                modalCloseButton = document.getElementById("modal-close-btn"),
                delContainer = document.getElementById("del-confirm-modal"),
                deleteButton = document.getElementById("del-image-btn"),
                confirmButton = document.getElementById("del-confirm"),
                abortButton = document.getElementById("del-abort"),
                copyWorkflowBtn = document.getElementById("copy-workflow-btn"),
                logoLink = document.getElementById("logo-link")
                
            let pathHistory = [],
                selectedCategory,
                selectedPath,
                previousPath,
                categoryDropdown,
                galleryContainer,
                homeButton,
                backButton,
                galSearchInput,
                sortSelect,
                filterSelect,
                viewSelect,
                currentDirectories = [],
                currentImages = [],
                currentViewImages = [],
                currentView = "directory",
                currentModalIndex = -1,
                isModalOpen = false,
                zoomState = { scale: 1, x: 0, y: 0, dragging: false, startX: 0, startY: 0 };

            
            // OPACITY ANIMATIONS
            
            function fadeIn(element, speed=0.01, display='block') {
                const duration = speed * 1000;
                const startTime = performance.now();
                const initialOpacity = parseFloat(getComputedStyle(element).opacity);
                let opacity = initialOpacity;

                element.style.display = display;

                function animate(currentTime) {
                    const elapsedTime = currentTime - startTime;
                    const progress = Math.min(elapsedTime / duration, 1);

                    opacity = initialOpacity + progress * (1 - initialOpacity);
                    element.style.opacity = opacity;

                    if (progress < 1) {
                        requestAnimationFrame(animate);
                    }
                }

                requestAnimationFrame(animate);
            }

            function fadeOut(element, speed = 0.01) {
                const duration = speed * 1000; 
                const startTime = performance.now();
                let opacity = 1;

                function animate(currentTime) {
                    const elapsedTime = currentTime - startTime;
                    const progress = Math.min(elapsedTime / duration, 1);

                    opacity = 1 - progress;
                    element.style.opacity = opacity;

                    if (progress < 1) {
                        requestAnimationFrame(animate);
                    } else {
                        element.style.display = 'none'; 
                    }
                }

                requestAnimationFrame(animate);
            }                
            
            // THEME PICKER
            
            function setTheme(theme) {
                const themeStyles = document.getElementById('theme-styles');
              
                if (theme === 'dark') {
                    document.documentElement.setAttribute('data-theme', 'dark');
                    themeStyles.className = 'active-dark';
                } else if (theme === 'light') {
                    document.documentElement.setAttribute('data-theme', 'light');
                    themeStyles.className = 'active-light';
                }
              
                localStorage.setItem('theme', theme);
            }

            const themeToggle = document.getElementById('theme-toggle');
            themeToggle.addEventListener('click', function() {
                const currentTheme = document.documentElement.getAttribute('data-theme');
                const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
                setTheme(newTheme);
                themeToggle.className = newTheme === 'dark' ? 'active-dark' : 'active-light';
                themeToggle.innerHTML = newTheme === 'dark' ? '&#9681;' : '&#9681;';
            });

            const savedTheme = localStorage.getItem('theme');
            if (savedTheme) {
                setTheme(savedTheme);
            }
            
            function copySourceCode() {
                var copyButton = document.getElementById('copy-source');
                var sourceCodeBlock = document.querySelector('.source-code-block');

                copyButton.classList.add('active');
                setTimeout(function() {
                    copyButton.classList.remove('active');
                }, 1200);

                var plainSourceCode = sourceCodeBlock.innerText;

                var tempTextarea = document.createElement('textarea');
                tempTextarea.value = plainSourceCode;
                document.body.appendChild(tempTextarea);
                tempTextarea.select();
                document.execCommand('copy');
                document.body.removeChild(tempTextarea);
            }
           
           
            // GEN IMAGE GALLERY

            function generateImageGallery(categories) {
                classInfoDiv = document.getElementById('class-info');
                pathHistory = [];

                var html = `
                    <div id="image-gallery" class="content">
                        <div class="gen-container relative-container">
                            <h3 class="title"><div id="category-dropdown"></div> Gallery</h3>
                            <div class="gen-content-subcontainer gen-scroll">
                                <div id="button-container">
                                    <button id="home-button" disabled>Home</button>
                                    <button id="back-button" disabled>Back</button>
                                    <div class="image-gallery-actions">
                                        <div class="image-gallery-search"><input id="image-gallery-search-input" type="text" placeholder="Search by filename or workflow" /></div>
                                        <div class="image-gallery-controls">
                                            <select id="view-select" title="View mode">
                                                <option value="grid">Grid</option>
                                                <option value="masonry">Masonry</option>
                                            </select>
                                            <select id="sort-select" title="Sort images">
                                                <option value="name-asc">Name (A-Z)</option>
                                                <option value="name-desc">Name (Z-A)</option>
                                                <option value="mtime-desc">Newest</option>
                                                <option value="mtime-asc">Oldest</option>
                                                <option value="size-desc">Largest</option>
                                                <option value="size-asc">Smallest</option>
                                            </select>
                                            <select id="filter-select" title="Filter by file type">
                                                <option value="all">All Types</option>
                                                <option value="png">PNG</option>
                                                <option value="jpg">JPG/JPEG</option>
                                                <option value="webp">WEBP</option>
                                                <option value="gif">GIF</option>
                                                <option value="mp4">MP4</option>
                                            </select>
                                        </div>
                                    </div>
                                </div>
                                <div id="gen-gallery-container" class="gen-gallery-container"></div>
                            </div>
                        </div>
                    </div>
                `;

                classInfoDiv.innerHTML = html;
                
                categoryDropdown = document.getElementById('category-dropdown');
                galleryContainer = document.getElementById('gen-gallery-container');

                var dropdownHtml = '<select id="category-select">';
                for (var i = 0; i < categories.length; i++) {
                    if (i === 0) {
                        dropdownHtml += '<option value="' + categories[i] + '" selected>' + categories[i] + '</option>';
                    } else {
                        dropdownHtml += '<option value="' + categories[i] + '">' + categories[i] + '</option>';
                    }
                }
                dropdownHtml += '</select>';
                categoryDropdown.innerHTML = dropdownHtml;

                categorySelect = document.getElementById('category-select');
                selectedCategory = categories[0];

                categorySelect.addEventListener('change', function () {
                    selectedCategory = categorySelect.value;
                    loadImageGallery(selectedCategory, '/');
                });

                homeButton = document.getElementById('home-button');
                backButton = document.getElementById('back-button');
                galSearchInput = document.getElementById('image-gallery-search-input');
                sortSelect = document.getElementById('sort-select');
                filterSelect = document.getElementById('filter-select');
                viewSelect = document.getElementById('view-select');

                homeButton.addEventListener('click', handleHomeButtonClick);
                backButton.addEventListener('click', handleBackButtonClick);
                galSearchInput.addEventListener('keydown', function (event) {
                    if (event.key === 'Enter') {
                        var searchValue = galSearchInput.value.trim();
                        if (searchValue !== '') {
                            searchImages(searchValue);
                        }
                    }
                });

                sortSelect.addEventListener('change', function () {
                    renderGallery(selectedCategory, currentDirectories, currentImages);
                });

                filterSelect.addEventListener('change', function () {
                    renderGallery(selectedCategory, currentDirectories, currentImages);
                });

                viewSelect.addEventListener('change', function () {
                    setViewMode(viewSelect.value);
                    renderGallery(selectedCategory, currentDirectories, currentImages);
                });
    
                updateButtonStates(true);

                setViewMode(viewSelect.value);
                loadImageGallery(selectedCategory, '/');
            }
            
            function searchImages(query) {
                var url = '/search_images?query=' + encodeURIComponent(query);
                galleryContainer = document.getElementById('gen-gallery-container');
                
                galleryContainer.innerHTML = '<i class="loading">Searching images...</i>';
                
                fetch(url)
                    .then(response => response.json())
                    .then(data => {
                        console.log(data);
                        displaySearchResults(data);
                    })
                    .catch(error => console.error(error));
            }

            function formatTimestamp(epochSeconds) {
                if (!epochSeconds) {
                    return '';
                }
                var date = new Date(epochSeconds * 1000);
                return date.toLocaleString();
            }

            function formatBytes(bytes) {
                if (bytes === undefined || bytes === null) {
                    return '';
                }
                var size = Number(bytes);
                if (isNaN(size)) {
                    return '';
                }
                var units = ['B', 'KB', 'MB', 'GB', 'TB'];
                var unitIndex = 0;
                while (size >= 1024 && unitIndex < units.length - 1) {
                    size /= 1024;
                    unitIndex += 1;
                }
                if (unitIndex === 0) {
                    return Math.round(size) + ' ' + units[unitIndex];
                }
                return size.toFixed(1) + ' ' + units[unitIndex];
            }

            function setViewMode(mode) {
                if (!galleryContainer) {
                    return;
                }
                galleryContainer.classList.remove('view-grid', 'view-masonry');
                if (mode === 'masonry') {
                    galleryContainer.classList.add('view-masonry');
                } else {
                    galleryContainer.classList.add('view-grid');
                }
            }

            function applySortFilter(images) {
                var filtered = images.slice();
                var filterValue = filterSelect ? filterSelect.value : 'all';

                if (filterValue && filterValue !== 'all') {
                    filtered = filtered.filter(function(image) {
                        var ext = (image.ext || '').replace('.', '').toLowerCase();
                        if (filterValue === 'jpg') {
                            return ext === 'jpg' || ext === 'jpeg';
                        }
                        return ext === filterValue;
                    });
                }

                var sortValue = sortSelect ? sortSelect.value : 'name-asc';
                filtered.sort(function(a, b) {
                    if (sortValue === 'mtime-desc') {
                        return (b.mtime || 0) - (a.mtime || 0);
                    }
                    if (sortValue === 'mtime-asc') {
                        return (a.mtime || 0) - (b.mtime || 0);
                    }
                    if (sortValue === 'size-desc') {
                        return (b.size_bytes || 0) - (a.size_bytes || 0);
                    }
                    if (sortValue === 'size-asc') {
                        return (a.size_bytes || 0) - (b.size_bytes || 0);
                    }
                    var nameA = (a.path || '').toLowerCase();
                    var nameB = (b.path || '').toLowerCase();
                    if (sortValue === 'name-desc') {
                        return nameB.localeCompare(nameA);
                    }
                    return nameA.localeCompare(nameB);
                });

                return filtered;
            }

            function renderGallery(category, directories, images) {
                currentDirectories = directories || [];
                currentImages = images || [];
                setViewMode(viewSelect ? viewSelect.value : 'grid');

                var directoriesHtml = '';
                for (var i = 0; i < currentDirectories.length; i++) {
                    directoriesHtml += '<div class="directory" data-category="' + category + '" data-path="' + currentDirectories[i] + '">' + currentDirectories[i] + '</div>';
                    if (i == currentDirectories.length - 1) {
                        directoriesHtml += '<div class="gen-gal-sep"></div>';
                    }
                }

                var imagesHtml = '';
                var viewImages = applySortFilter(currentImages);
                currentViewImages = viewImages;

                for (var i = 0; i < viewImages.length; i++) {
                    var image = viewImages[i];
                    if (!image.category) {
                        image.category = category;
                    }
                    var imageCategory = image.category;
                    var filename = image.path.split("/").pop();
                    var isVideo = image.is_video === true;
                    var thumbClass = isVideo ? 'gallery-thumb video-thumb' : 'gallery-thumb';

                    var sizeText = image.size ? image.size : formatBytes(image.size_bytes);
                    var mtimeText = image.mtime_text ? image.mtime_text : formatTimestamp(image.mtime);
                    var metaText = '';
                    if (sizeText && mtimeText) {
                        metaText = sizeText + ' | ' + mtimeText;
                    } else {
                        metaText = sizeText || mtimeText;
                    }

                    imagesHtml += '<div id="image-container-' + i + '" class="gallery-image-container">';
                    imagesHtml += '<div class="' + thumbClass + '"><img id="gen-image-' + i + '" class="gen-image-link" data-category="' + imageCategory + '" data-path="' + image.path + '" data-index="' + i + '" src="/get_image?category=' + imageCategory + '&path=' + image.path + '" alt="' + filename + '"></div>';
                    imagesHtml += '<div class="gen-gallery-image-title" title="' + filename + '">' + filename + '</div>';
                    if (metaText) {
                        imagesHtml += '<div class="gen-gallery-image-meta" title="' + metaText + '">' + metaText + '</div>';
                    }
                    imagesHtml += '</div>';
                }

                if (viewImages.length === 0 && (!currentDirectories || currentDirectories.length === 0)) {
                    if (currentView === 'search') {
                        imagesHtml = '<i>No matches found.</i>';
                    } else {
                        imagesHtml = '<i>No images found.</i>';
                    }
                }

                galleryContainer.innerHTML = directoriesHtml + imagesHtml;

                var directoryElements = galleryContainer.getElementsByClassName('directory');
                for (var i = 0; i < directoryElements.length; i++) {
                    directoryElements[i].addEventListener('click', handleDirectoryClick);
                }

                var imgElements = galleryContainer.getElementsByClassName('gen-image-link');
                for (var i = 0; i < imgElements.length; i++) {
                    imgElements[i].addEventListener('click', handleImageModal);
                }

                updateButtonStates();
            }
            
            function displaySearchResults(searchResults) {
                var images = searchResults.images || [];
                galleryContainer = document.getElementById('gen-gallery-container');
                backButton.disabled = true;

                currentView = 'search';
                selectedPath = "/nd-search-results";
                renderGallery(selectedCategory, [], images);

                updateButtonStates();
            }
                        
            function deleteImage(category, path) {
                var url = '/delete_image?category=' + encodeURIComponent(category) + '&path=' + encodeURIComponent(path);
                return fetch(url)
                    .then(response => {
                        if (response.ok) {
                            return response.json();
                        }
                        throw new Error("Delete request failed");
                    })
                    .then(data => {
                        if (data.success === true) {
                            return true;
                        }
                        return false;
                    })
                    .catch(error => {
                        console.error(error);
                        return false;
                    });
            }
            
            function handleDirectoryClick(e) {
                previousPath = selectedPath;
                selectedPath = e.target.dataset.path;
                console.log("Directory path: " + selectedPath);
                pathHistory.push(previousPath);
                loadImageGallery(selectedCategory, selectedPath, previousPath);
            }

            function handleHomeButtonClick() {
                if (!homeButton.disabled) {
                    pathHistory.push(selectedPath);
                    selectedPath = '/';
                    loadImageGallery(selectedCategory, selectedPath);
                }
            }

            function handleBackButtonClick() {
                if (pathHistory.length > 0) {
                    selectedPath = pathHistory.pop();
                    console.log("Loading back path: " + selectedPath);
                    loadImageGallery(selectedCategory, selectedPath);
                }
            }
                        
            function handleImageModal(e) {
                e.preventDefault();
                var imageIndex = Number(e.target.dataset.index);
                if (isNaN(imageIndex)) {
                    return;
                }
                openModalAt(imageIndex);
            }

            function openModalAt(index) {
                if (!currentViewImages || currentViewImages.length === 0) {
                    return;
                }
                currentModalIndex = Math.max(0, Math.min(index, currentViewImages.length - 1));
                isModalOpen = true;
                delContainer.style.display = 'none';
                updateModalImage();
                fadeIn(imageModal, 0.2);
            }

            function closeModal() {
                isModalOpen = false;
                zoomState.dragging = false;
                modalCanvas.classList.remove('dragging');
                if (modalVideo) {
                    modalVideo.pause();
                    modalVideo.removeAttribute('src');
                    modalVideo.load();
                }
                fadeOut(delContainer, 0.1);
                fadeOut(imageModal, 0.1);
            }

            function getCurrentImage() {
                if (!currentViewImages || currentModalIndex < 0 || currentModalIndex >= currentViewImages.length) {
                    return null;
                }
                return currentViewImages[currentModalIndex];
            }

            function isVideoMedia(image) {
                return image && (image.is_video === true || image.media_type === 'video');
            }

            function isCurrentVideo() {
                return isVideoMedia(getCurrentImage());
            }

            function setZoomEnabled(enabled) {
                zoomInButton.disabled = !enabled;
                zoomOutButton.disabled = !enabled;
                zoomResetButton.disabled = !enabled;
                zoomFitButton.disabled = !enabled;
                modalCanvas.classList.toggle('video-mode', !enabled);
            }

            function updateNavButtons() {
                modalPrevButton.disabled = currentModalIndex <= 0;
                modalNextButton.disabled = currentModalIndex >= currentViewImages.length - 1;
            }

            function updateMatchedMeta(image) {
                if (image && image.matched) {
                    modalMatchedBlock.style.display = 'block';
                    modalMatched.textContent = JSON.stringify(image.matched, null, 2);
                } else {
                    modalMatchedBlock.style.display = 'none';
                    modalMatched.textContent = '';
                }
            }

            function summarizeWorkflow(workflow) {
                if (!workflow || Object.keys(workflow).length === 0) {
                    return 'None';
                }
                var summary = [];
                if (workflow.nodes) {
                    if (Array.isArray(workflow.nodes)) {
                        summary.push('Nodes: ' + workflow.nodes.length);
                    } else if (typeof workflow.nodes === 'object') {
                        summary.push('Nodes: ' + Object.keys(workflow.nodes).length);
                    }
                }
                if (workflow.links) {
                    if (Array.isArray(workflow.links)) {
                        summary.push('Links: ' + workflow.links.length);
                    } else if (typeof workflow.links === 'object') {
                        summary.push('Links: ' + Object.keys(workflow.links).length);
                    }
                }
                if (summary.length === 0) {
                    summary.push('Workflow data available');
                }
                return summary.join(' | ');
            }

            function fetchWorkflowSummary(category, path) {
                var url = '/get_workflow?category=' + encodeURIComponent(category) + '&path=' + encodeURIComponent(path);
                modalWorkflow.textContent = 'Loading...';
                fetch(url)
                    .then(response => {
                        if (response.ok) {
                            return response.json();
                        }
                        throw new Error("Could not retrieve workflow from: " + path);
                    })
                    .then(data => {
                        modalWorkflow.textContent = summarizeWorkflow(data);
                    })
                    .catch(() => {
                        modalWorkflow.textContent = 'None';
                    });
            }

            function updateModalImage() {
                var image = getCurrentImage();
                if (!image) {
                    return;
                }
                var category = image.category ? image.category : selectedCategory;
                var path = image.path;
                var filename = path.split("/").pop();
                var typeText = image.ext ? image.ext.replace('.', '').toUpperCase() : '';
                var isVideo = isVideoMedia(image);

                modalTitle.textContent = filename;
                modalPath.textContent = path;
                modalSize.textContent = image.size ? image.size : formatBytes(image.size_bytes);
                modalMtime.textContent = image.mtime_text ? image.mtime_text : formatTimestamp(image.mtime);
                modalCounter.textContent = (currentModalIndex + 1) + ' / ' + currentViewImages.length;
                modalDimensions.textContent = 'Loading...';
                updateNavButtons();
                updateMatchedMeta(image);
                resetZoom();
                setZoomEnabled(!isVideo);

                if (isVideo) {
                    modalImage.style.display = 'none';
                    modalImage.onload = null;
                    modalVideo.style.display = 'block';
                    modalVideo.src = category + '/' + path;
                    modalVideo.load();
                    modalVideo.onloadedmetadata = function() {
                        if (modalVideo.videoWidth && modalVideo.videoHeight) {
                            modalDimensions.textContent = modalVideo.videoWidth + ' x ' + modalVideo.videoHeight;
                        } else {
                            modalDimensions.textContent = 'Unknown';
                        }
                    };
                    modalVideo.onerror = function() {
                        modalDimensions.textContent = 'Unknown';
                    };
                    modalType.textContent = typeText || 'MP4';
                    modalWorkflow.textContent = 'None';
                    copyWorkflowBtn.disabled = true;
                } else {
                    modalVideo.pause();
                    modalVideo.removeAttribute('src');
                    modalVideo.load();
                    modalVideo.style.display = 'none';
                    modalVideo.onloadedmetadata = null;
                    modalImage.style.display = 'block';
                    modalImage.src = category + '/' + path;
                    modalType.textContent = typeText;
                    copyWorkflowBtn.disabled = false;
                    fetchWorkflowSummary(category, path);

                    modalImage.onload = function() {
                        modalDimensions.textContent = modalImage.naturalWidth + ' x ' + modalImage.naturalHeight;
                        fitZoom();
                    };
                }
            }

            function navigateModal(delta) {
                if (!isModalOpen) {
                    return;
                }
                var nextIndex = currentModalIndex + delta;
                if (nextIndex < 0 || nextIndex >= currentViewImages.length) {
                    return;
                }
                currentModalIndex = nextIndex;
                updateModalImage();
            }

            function applyZoom() {
                modalImage.style.transform = 'translate(' + zoomState.x + 'px, ' + zoomState.y + 'px) scale(' + zoomState.scale + ')';
            }

            function resetZoom() {
                zoomState.scale = 1;
                zoomState.x = 0;
                zoomState.y = 0;
                applyZoom();
            }

            function fitZoom() {
                if (isCurrentVideo()) {
                    return;
                }
                if (!modalCanvas || !modalImage.naturalWidth || !modalImage.naturalHeight) {
                    return;
                }
                var canvasRect = modalCanvas.getBoundingClientRect();
                var scaleX = canvasRect.width / modalImage.naturalWidth;
                var scaleY = canvasRect.height / modalImage.naturalHeight;
                zoomState.scale = Math.min(scaleX, scaleY);
                zoomState.x = 0;
                zoomState.y = 0;
                applyZoom();
            }

            function zoomIn() {
                if (isCurrentVideo()) {
                    return;
                }
                zoomState.scale = Math.min(zoomState.scale * 1.1, 8);
                applyZoom();
            }

            function zoomOut() {
                if (isCurrentVideo()) {
                    return;
                }
                zoomState.scale = Math.max(zoomState.scale / 1.1, 0.2);
                applyZoom();
            }

            function copyWorkflow() {
                var image = getCurrentImage();
                if (!image) {
                    return;
                }
                if (isVideoMedia(image)) {
                    return;
                }
                var category = image.category ? image.category : selectedCategory;
                var path = image.path;
                var url = '/get_workflow?category=' + encodeURIComponent(category) + '&path=' + encodeURIComponent(path);
                return fetch(url)
                    .then(response => {
                        if (response.ok) {
                            return response.json();
                        }
                        throw new Error("Could not retrieve workflow from: " + path);
                    })
                    .then(data => {
                        let dataString = JSON.stringify(data);
                        copyWorkflowBtn.classList.add('active');
                        setTimeout(function() {
                            copyWorkflowBtn.classList.remove('active');
                        }, 1200);
                        let selBox = document.createElement('textarea');
                        selBox.style.position = 'fixed';
                        selBox.style.left = '0';
                        selBox.style.top = '0';
                        selBox.style.opacity = '0';
                        selBox.value = dataString;
                        document.body.appendChild(selBox);
                        selBox.focus();
                        selBox.select();
                        document.execCommand('copy');
                        document.body.removeChild(selBox);
                        console.log("Workflow for " + path + " copied.")
                    })
                    .catch(error => {
                        console.log("Unable to copy workflow for " + path + ".");
                        console.error(error);
                        return false;
                    });
            }

            function handleDeleteConfirm() {
                var image = getCurrentImage();
                if (!image) {
                    return;
                }
                var category = image.category ? image.category : selectedCategory;
                var path = image.path;
                deleteImage(category, path)
                    .then(success => {
                        if (!success) {
                            console.error("Failed to delete image.");
                            return;
                        }
                        currentImages = currentImages.filter(function(item) {
                            var itemCategory = item.category ? item.category : category;
                            return !(item.path === path && itemCategory === category);
                        });
                        renderGallery(selectedCategory, currentDirectories, currentImages);
                        fadeOut(delContainer, 0.1);

                        if (!currentViewImages || currentViewImages.length === 0) {
                            closeModal();
                            return;
                        }
                        if (currentModalIndex >= currentViewImages.length) {
                            currentModalIndex = currentViewImages.length - 1;
                        }
                        updateModalImage();
                    });
            }

            function handleDeletePrompt() {
                fadeIn(delContainer, 0.2, "inline-block");
            }

            function handleDeleteAbort() {
                fadeOut(delContainer, 0.1);
            }

            modalPrevButton.addEventListener('click', function() {
                navigateModal(-1);
            });

            modalNextButton.addEventListener('click', function() {
                navigateModal(1);
            });

            zoomInButton.addEventListener('click', zoomIn);
            zoomOutButton.addEventListener('click', zoomOut);
            zoomResetButton.addEventListener('click', resetZoom);
            zoomFitButton.addEventListener('click', fitZoom);

            copyWorkflowBtn.addEventListener('click', copyWorkflow);
            deleteButton.addEventListener('click', handleDeletePrompt);
            confirmButton.addEventListener('click', handleDeleteConfirm);
            abortButton.addEventListener('click', handleDeleteAbort);
            modalCloseButton.addEventListener('click', closeModal);

            openOriginalButton.addEventListener('click', function() {
                var image = getCurrentImage();
                if (!image) {
                    return;
                }
                var category = image.category ? image.category : selectedCategory;
                var path = image.path;
                window.open(category + '/' + path, '_blank');
            });

            modalCanvas.addEventListener('wheel', function(e) {
                if (!isModalOpen) {
                    return;
                }
                if (isCurrentVideo()) {
                    return;
                }
                e.preventDefault();
                if (e.deltaY < 0) {
                    zoomIn();
                } else {
                    zoomOut();
                }
            }, { passive: false });

            modalCanvas.addEventListener('mousedown', function(e) {
                if (!isModalOpen) {
                    return;
                }
                if (isCurrentVideo()) {
                    return;
                }
                if (e.button !== 0) {
                    return;
                }
                zoomState.dragging = true;
                zoomState.startX = e.clientX - zoomState.x;
                zoomState.startY = e.clientY - zoomState.y;
                modalCanvas.classList.add('dragging');
            });

            window.addEventListener('mousemove', function(e) {
                if (!zoomState.dragging) {
                    return;
                }
                zoomState.x = e.clientX - zoomState.startX;
                zoomState.y = e.clientY - zoomState.startY;
                applyZoom();
            });

            window.addEventListener('mouseup', function() {
                if (!zoomState.dragging) {
                    return;
                }
                zoomState.dragging = false;
                modalCanvas.classList.remove('dragging');
            });

            document.addEventListener('keydown', function(e) {
                if (!isModalOpen) {
                    return;
                }
                if (e.key === 'Escape') {
                    closeModal();
                }
                if (e.key === 'ArrowRight') {
                    navigateModal(1);
                }
                if (e.key === 'ArrowLeft') {
                    navigateModal(-1);
                }
                if (e.key === '+' || e.key === '=') {
                    zoomIn();
                }
                if (e.key === '-') {
                    zoomOut();
                }
                if (e.key === '0') {
                    resetZoom();
                }
            });
            
            function loadImageGallery(category, path, previousPath) {
                var url = '/get_paths?category=' + encodeURIComponent(category) + '&path=' + encodeURIComponent(path);

                fetch(url)
                    .then(response => response.json())
                    .then(data => {
                        var json = JSON.parse(data);
                        selectedPath = path;
                        currentView = 'directory';
                        renderGallery(category, json.directories, json.images);
                    })
                    .catch(error => console.error(error));
            }

            function updateButtonStates(disable=false) {
                if (currentView === 'search') {
                    homeButton.disabled = true;
                    backButton.disabled = true;
                    return;
                }
                if (selectedPath === '/' || disable === true) {
                    if ( homeButton.disabled !== true )
                        homeButton.disabled = true;
                    if ( backButton.disabled !== true )
                        backButton.disabled = true;
                } else {
                    homeButton.disabled = false;
                    backButton.disabled = false;
                }
            }

            // PAGE NAVIGATION

            function pageNavigation() {
                let windowHash = window.location.hash;
                let hashName = decodeURIComponent(windowHash.replace('#', ''));

                if (hashName == 'home') {
                    var categories = [''' + ",".join('"' + os.path.basename(path) + '"' for path in IMAGE_PATHS) + '''];
                    generateImageGallery(categories);
                    return null;
                }

            }

            window.addEventListener('hashchange', pageNavigation);
            logoLink.addEventListener('click', pageNavigation)

            if ( window.location.hash === '' || window.location.hash ==='#home' ) {
                var categories = [''' + ",".join('"' + os.path.basename(path) + '"' for path in IMAGE_PATHS) + '''];
                generateImageGallery(categories);
            }

        </script>
    </body>
    </html>
    '''

    # HTTP SERVER

    cstr(f"Starting Server with Domain: {DOMAIN},  Port:{PORT}").msg.print()
    middlewares = [create_cors_middleware('*'), ] 
    app = web.Application(client_max_size=20971520, middlewares=middlewares)
    app.router.add_get('/get_image', get_image)
    app.router.add_get('/search_images', search_images)
    app.router.add_get('/get_paths', get_directory)
    app.router.add_get('/get_workflow', get_workflow)
    app.router.add_get('/delete_image', delete_image)
    app.router.add_get('/favicon.svg', get_fav_icon)
    for image_res in IMAGE_PATHS:
        resource = web.StaticResource('/' + os.path.basename(image_res), image_res)
        app.router.register_resource(resource)
    app.router.add_get('/', index)

    if not NO_BROWSER:
        webbrowser.open_new_tab(f'http://{DOMAIN}:{PORT}')
    web.run_app(app, host=DOMAIN, port=int(PORT))
