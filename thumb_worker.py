import io
import json
import os
import subprocess
import sys
from PIL import Image, ImageOps

# Guard against decompression bombs and oversized raw pulls
Image.MAX_IMAGE_PIXELS = 80_000_000
MAX_FULL_IMAGE_BYTES = 64 * 1024 * 1024
ALLOWED_CACHE_DIR = os.path.realpath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), ".thumb-cache")
)


def apply_orientation(img: Image.Image, orientation: int) -> Image.Image:
    if orientation == 2:
        return img.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    if orientation == 3:
        return img.rotate(180, expand=True)
    if orientation == 4:
        return img.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    if orientation == 5:
        return img.transpose(Image.Transpose.FLIP_LEFT_RIGHT).rotate(270, expand=True)
    if orientation == 6:
        return img.rotate(270, expand=True)
    if orientation == 7:
        return img.transpose(Image.Transpose.FLIP_LEFT_RIGHT).rotate(90, expand=True)
    if orientation == 8:
        return img.rotate(90, expand=True)
    return img


def extract_exif_orientation(raw_bytes: bytes) -> int:
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            exif = img.getexif()
            if exif:
                return int(exif.get(274, 1))
    except Exception:
        pass
    return 1


def assert_safe_output_path(out_path: str) -> str:
    resolved = os.path.realpath(out_path)
    if os.path.commonpath([resolved, ALLOWED_CACHE_DIR]) != ALLOWED_CACHE_DIR:
        raise ValueError("Output thumbnail path must reside inside .thumb-cache")
    return resolved


def save_webp_atomic(img: Image.Image, out_path: str, max_size: int) -> None:
    safe_out = assert_safe_output_path(out_path)

    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (15, 17, 23))
        bg.paste(rgba, mask=rgba.split()[-1])
        img = bg
    elif img.mode != "RGB":
        img = img.convert("RGB")

    img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)

    out_dir = os.path.dirname(safe_out)
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    tmp_path = f"{safe_out}.{os.getpid()}.tmp"
    try:
        img.save(tmp_path, format="WEBP", quality=78, method=4)
        os.replace(tmp_path, safe_out)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise


def run_adb_bytes(adb_path: str, args: list[str], timeout: int = 25) -> bytes:
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    proc = subprocess.run(
        [adb_path, *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        creationflags=creationflags,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(err or f"adb exited with code {proc.returncode}")
    return proc.stdout


def try_exif_fast_path(adb_path: str, remote_path: str, out_path: str, max_size: int) -> bool:
    head = run_adb_bytes(adb_path, ["exec-out", "head", "-c", "131072", remote_path], timeout=15)
    if len(head) < 64 or head[:2] != b"\xff\xd8":
        return False

    start = head.find(b"\xff\xd8", 2)
    if start == -1:
        return False
    end = head.find(b"\xff\xd9", start + 2)
    if end == -1:
        return False

    thumb_bytes = head[start : end + 2]
    try:
        with Image.open(io.BytesIO(thumb_bytes)) as timg:
            if max(timg.size) < 120:
                return False
            orientation = extract_exif_orientation(head)
            timg.load()
            processed = apply_orientation(timg, orientation)
            save_webp_atomic(processed, out_path, max_size)
            return True
    except Exception:
        return False


def process_full(adb_path: str, remote_path: str, out_path: str, max_size: int) -> None:
    limit = MAX_FULL_IMAGE_BYTES + 1
    data = run_adb_bytes(adb_path, ["exec-out", "head", "-c", str(limit), remote_path], timeout=45)
    if not data:
        raise RuntimeError("Empty image data")
    if len(data) > MAX_FULL_IMAGE_BYTES:
        raise RuntimeError("Image exceeds maximum thumbnail source size (64 MB)")

    with Image.open(io.BytesIO(data)) as img:
        if img.format == "JPEG":
            try:
                img.draft("RGB", (max_size, max_size))
            except Exception:
                pass
        img = ImageOps.exif_transpose(img)
        save_webp_atomic(img, out_path, max_size)


def handle_request(adb_path: str, req: dict) -> dict:
    req_id = req.get("id")
    remote_path = str(req.get("remotePath", ""))
    out_path = str(req.get("outPath", ""))
    max_size = max(32, min(1024, int(req.get("maxSize", 360))))

    try:
        if not remote_path.startswith("/") or any(ord(c) < 32 for c in remote_path):
            raise ValueError("Invalid remote image path")
        assert_safe_output_path(out_path)

        ext = os.path.splitext(remote_path)[1].lower()
        if ext in (".jpg", ".jpeg"):
            if try_exif_fast_path(adb_path, remote_path, out_path, max_size):
                return {"id": req_id, "ok": True, "source": "exif"}

        process_full(adb_path, remote_path, out_path, max_size)
        return {"id": req_id, "ok": True, "source": "full"}
    except Exception as exc:
        return {"id": req_id, "ok": False, "error": str(exc)}


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: thumb_worker.py <adb_path>\n")
        return 2

    adb_path = sys.argv[1]
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            sys.stdout.write(json.dumps({"id": None, "ok": False, "error": str(exc)}) + "\n")
            sys.stdout.flush()
            continue

        resp = handle_request(adb_path, req)
        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
