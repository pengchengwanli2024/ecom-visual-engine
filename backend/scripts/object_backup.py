#!/usr/bin/env python3
"""Export, verify, and restore the application's private S3 object bucket."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import shutil
import sys
import tarfile
import tempfile
from contextlib import closing
from pathlib import Path
from typing import Any, BinaryIO

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from pydantic_settings import BaseSettings, SettingsConfigDict

FORMAT = "ecomflow-s3-backup-v1"
MANIFEST = "manifest.json"
HTTP_METADATA = ("ContentType", "CacheControl", "ContentDisposition", "ContentEncoding", "ContentLanguage")


class ObjectStorageSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file_encoding="utf-8", extra="ignore")

    s3_endpoint_url: str = ""
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    s3_bucket_name: str = "ecom-assets"

    def client(self):
        return boto3.client(
            "s3",
            endpoint_url=self.s3_endpoint_url,
            aws_access_key_id=self.s3_access_key or None,
            aws_secret_access_key=self.s3_secret_key or None,
            region_name="us-east-1",
            config=Config(
                s3={"addressing_style": "path"},
                connect_timeout=5,
                read_timeout=60,
                retries={"total_max_attempts": 3},
            ),
        )


class HashReader:
    def __init__(self, source: BinaryIO) -> None:
        self.source = source
        self.digest = hashlib.sha256()

    def read(self, size: int) -> bytes:
        chunk = self.source.read(size)
        self.digest.update(chunk)
        return chunk


def object_path(index: int) -> str:
    return f"objects/{index:09d}"


def add_entry(archive: tarfile.TarFile, name: str, size: int, source: BinaryIO) -> None:
    entry = tarfile.TarInfo(name)
    entry.size = size
    entry.mode = 0o600
    archive.addfile(entry, source)


def snapshot(client, bucket: str, output: BinaryIO) -> dict[str, Any]:
    records = []
    seen = set()
    with tarfile.open(fileobj=output, mode="w|gz", compresslevel=3) as archive:
        for page in client.get_paginator("list_objects_v2").paginate(Bucket=bucket):
            for item in page.get("Contents", []):
                key = item["Key"]
                if key in seen:
                    raise ValueError("对象列表在备份期间发生变化")
                seen.add(key)
                response = client.get_object(Bucket=bucket, Key=key, IfMatch=item["ETag"])
                size = response["ContentLength"]
                with response["Body"] as body:
                    reader = HashReader(body)
                    add_entry(archive, object_path(len(records)), size, reader)
                    records.append({
                        "key": key,
                        "size": size,
                        "sha256": reader.digest.hexdigest(),
                        "headers": {name: response[name] for name in HTTP_METADATA if response.get(name)},
                        "metadata": response.get("Metadata", {}),
                    })
        manifest = json.dumps(
            {"format": FORMAT, "source_bucket": bucket, "objects": records},
            ensure_ascii=False, separators=(",", ":"),
        ).encode("utf-8")
        add_entry(archive, MANIFEST, len(manifest), io.BytesIO(manifest))
    return summary(bucket, records)


def summary(bucket: str, records: list[dict[str, Any]]) -> dict[str, Any]:
    return {"source_bucket": bucket, "object_count": len(records), "object_bytes": sum(row["size"] for row in records)}


def verify(archive: tarfile.TarFile) -> tuple[str, list[dict[str, Any]]]:
    entries = archive.getmembers()
    if not entries or entries[-1].name != MANIFEST or not all(entry.isfile() for entry in entries):
        raise ValueError("对象备份缺少清单或包含无效条目")
    manifest_file = archive.extractfile(entries[-1])
    if manifest_file is None:
        raise ValueError("无法读取对象备份清单")
    with manifest_file:
        manifest = json.load(manifest_file)
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT:
        raise ValueError("对象备份格式不支持")
    bucket = manifest.get("source_bucket")
    records = manifest.get("objects")
    if not isinstance(bucket, str) or not bucket or not isinstance(records, list) or len(records) != len(entries) - 1:
        raise ValueError("对象备份清单不完整")

    seen = set()
    for index, record in enumerate(records):
        entry = entries[index]
        if not isinstance(record, dict):
            raise ValueError("对象记录格式无效")
        key = record.get("key")
        size = record.get("size")
        digest = record.get("sha256")
        headers = record.get("headers")
        metadata = record.get("metadata")
        if (
            entry.name != object_path(index)
            or not isinstance(key, str) or not key or key in seen
            or type(size) is not int or size != entry.size
            or not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest)
            or not isinstance(headers, dict) or set(headers) - set(HTTP_METADATA)
            or any(not isinstance(value, str) for value in headers.values())
            or not isinstance(metadata, dict)
            or any(not isinstance(name, str) or not isinstance(value, str) for name, value in metadata.items())
        ):
            raise ValueError("对象备份清单与归档条目不一致")
        seen.add(key)
        with archive.extractfile(entry) as body:
            if hashlib.file_digest(body, "sha256").hexdigest() != digest:
                raise ValueError(f"对象内容校验失败（条目 {index + 1}）")
    return bucket, records


def restore(client, bucket: str, archive: tarfile.TarFile) -> dict[str, Any]:
    source, records = verify(archive)
    if client.list_objects_v2(Bucket=bucket, MaxKeys=1).get("Contents"):
        raise ValueError("目标对象桶已有对象，请使用空的恢复桶")
    entries = archive.getmembers()
    for index, record in enumerate(records):
        with archive.extractfile(entries[index]) as content, tempfile.SpooledTemporaryFile(
            max_size=8 * 1024 * 1024,
        ) as staged:
            reader = HashReader(content)
            shutil.copyfileobj(reader, staged)
            if reader.digest.hexdigest() != record["sha256"]:
                raise ValueError(f"对象归档在恢复期间发生变化（条目 {index + 1}）")
            staged.seek(0)
            client.put_object(
                Bucket=bucket, Key=record["key"], Body=staged,
                ContentLength=record["size"], Metadata=record["metadata"],
                IfNoneMatch="*", **record["headers"],
            )
    return {**summary(source, records), "target_bucket": bucket}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    export = commands.add_parser("snapshot")
    export.add_argument("--env-file", type=Path)
    export.add_argument("--if-configured", action="store_true")
    inspect = commands.add_parser("verify")
    inspect.add_argument("archive", type=Path)
    recover = commands.add_parser("restore")
    recover.add_argument("archive", type=Path)
    recover.add_argument("--env-file", type=Path)
    recover.add_argument("--bucket", required=True, help="Existing empty restore bucket")
    args = parser.parse_args()
    try:
        if args.command == "verify":
            with tarfile.open(args.archive, "r:gz") as archive:
                bucket, records = verify(archive)
            print(json.dumps(summary(bucket, records)))
            return 0
        settings = ObjectStorageSettings(_env_file=args.env_file)
        if not settings.s3_endpoint_url.strip():
            if args.command == "snapshot" and args.if_configured:
                print("S3 endpoint is not configured", file=sys.stderr)
                return 0
            raise ValueError("S3_ENDPOINT_URL is required")
        with closing(settings.client()) as client:
            if args.command == "snapshot":
                result = snapshot(client, settings.s3_bucket_name, sys.stdout.buffer)
                print(json.dumps(result), file=sys.stderr)
            else:
                with tarfile.open(args.archive, "r:gz") as archive:
                    print(json.dumps(restore(client, args.bucket, archive)))
        return 0
    except (OSError, ValueError, tarfile.TarError, BotoCoreError, ClientError) as exc:
        print(f"[object-backup] {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
