"""Package the current source tree for the Windows video acceptance run."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import stat
import subprocess
import tempfile
import unicodedata
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = "WINDOWS-CANDIDATE.json"
REQUIRED_FILES = {
    "docker-compose.yml",
    "docker-compose.local.yml",
    "docker-compose.windows-video.yml",
    "backend/app/comfy/workflows/wf_i2v_video.json",
    "backend/scripts/check_video_workflow.py",
    "backend/scripts/verify_h3_delivery.py",
    "backend/scripts/verify_marketplace_delivery.py",
    "frontend/package-lock.json",
    "frontend/scripts/marketplace-delivery-timing.mjs",
    "frontend/scripts/record-marketplace-delivery.mjs",
    "scripts/start-windows-video.ps1",
}
LOCAL_NAMES = {
    ".git", ".ds_store", ".local", ".pytest_cache", ".venv", "__pycache__",
    "data", "dist", "node_modules",
}
LOCAL_EXTENSIONS = {
    ".db", ".key", ".log", ".p12", ".pem", ".pfx", ".safetensors", ".sqlite", ".sqlite3",
}
WINDOWS_INVALID = re.compile(r'[<>:"\\|?*\x00-\x1f]')
WINDOWS_RESERVED = re.compile(r"(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\..*)?", re.IGNORECASE)
CANDIDATE_ARTIFACT = re.compile(r"ecomflow-windows-video-[a-f0-9]{12}\.zip(?:\.sha256)?")
SECRET_MARKERS = tuple(re.compile(pattern) for pattern in (
    rb"-----BEGIN (?:OPENSSH |RSA |EC |DSA )?PRIVATE KEY-----",
    rb"\b(?:ghp_[A-Za-z0-9]{32,}|github_pat_[A-Za-z0-9_]{65,})",
    rb"\bsk_live_[0-9A-Za-z]{16,}",
    rb"\bsk-proj-[0-9A-Za-z_-]{36,}",
    rb"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b",
))


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args], cwd=ROOT)


def file_list() -> list[Path]:
    listed = git("ls-files", "--cached", "--others", "--exclude-standard", "-z").split(b"\0")
    files = []
    windows_paths = {MANIFEST.casefold()}
    for raw in sorted(set(filter(None, listed))):
        name = raw.decode("utf-8")
        path = ROOT / name
        if CANDIDATE_ARTIFACT.fullmatch(path.name):
            continue
        if not path.exists() and not path.is_symlink():
            continue  # A tracked file deleted from the current checkout.
        if path.resolve() != path or not path.is_file():
            raise ValueError(f"Package source must be a regular file: {name}")
        if any(
            not part or part in {".", ".."}
            or part.casefold() in LOCAL_NAMES
            or (part.casefold().startswith(".env") and not part.casefold().endswith(".example"))
            or WINDOWS_INVALID.search(part) or WINDOWS_RESERVED.fullmatch(part)
            or part.endswith((" ", "."))
            for part in name.split("/")
        ) or path.suffix.casefold() in LOCAL_EXTENSIONS:
            raise ValueError(f"Local-only file or invalid Windows path: {name}")
        folded = unicodedata.normalize("NFC", name).casefold()
        if folded in windows_paths:
            raise ValueError(f"Windows path collision: {name}")
        windows_paths.add(folded)
        files.append(path)
    present = {path.relative_to(ROOT).as_posix() for path in files}
    missing = REQUIRED_FILES - present
    if missing:
        raise ValueError("Missing candidate sources: " + ", ".join(sorted(missing)))
    return files


def write_member(archive: ZipFile, name: str, content: bytes, executable: bool = False) -> None:
    member = ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
    member.create_system = 3
    member.external_attr = (stat.S_IFREG | (0o755 if executable else 0o644)) << 16
    archive.writestr(member, content, compress_type=ZIP_DEFLATED, compresslevel=6)


def package(output_dir: Path) -> dict:
    files = {}
    digests = {}
    for path in file_list():
        name = path.relative_to(ROOT).as_posix()
        body = path.read_bytes()
        if b"\0" not in body[:4096] and any(marker.search(body) for marker in SECRET_MARKERS):
            raise ValueError(f"Credential pattern found in package source: {name}")
        files[name] = (body, bool(path.stat().st_mode & 0o111))
        digests[name] = hashlib.sha256(body).hexdigest()

    canonical = json.dumps(digests, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    source_digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    candidate = f"ecomflow-windows-video-{source_digest[:12]}"
    filename = candidate + ".zip"
    metadata = {
        "schema": "ecomflow-windows-candidate-v1",
        "candidate": candidate,
        "source_sha256": source_digest,
        "base_commit": git("rev-parse", "HEAD").decode().strip(),
        "source_file_count": len(files),
        "files": digests,
    }
    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output_dir) as scratch:
        archive_path = Path(scratch) / filename
        with ZipFile(archive_path, "w") as archive:
            for name, (body, executable) in files.items():
                write_member(archive, f"{candidate}/{name}", body, executable)
            body = json.dumps(metadata, ensure_ascii=False, indent=2).encode("utf-8") + b"\n"
            write_member(archive, f"{candidate}/{MANIFEST}", body)
        archive_hash = hashlib.sha256(archive_path.read_bytes()).hexdigest()
        checksum_path = archive_path.with_suffix(".zip.sha256")
        checksum_path.write_text(f"{archive_hash}  {filename}\n", encoding="ascii", newline="\n")
        archive_path.replace(output_dir / filename)
        checksum_path.replace(output_dir / checksum_path.name)
    return {
        "candidate": candidate,
        "archive": str(output_dir / filename),
        "sha256": archive_hash,
        "source_sha256": source_digest,
        "source_file_count": len(files),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True, help="Directory for the ZIP and its SHA-256 file")
    args = parser.parse_args()
    try:
        result = package(args.output_dir.resolve())
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        raise SystemExit(str(exc)) from exc
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
