from __future__ import annotations

import io
import tarfile

import pytest

from scripts import object_backup


class FixtureS3:
    def __init__(self, objects=None):
        self.objects = dict(objects or {})
        self.written = []

    def get_paginator(self, operation):
        assert operation == "list_objects_v2"
        return self

    def paginate(self, *, Bucket):
        return [{"Contents": [{"Key": key, "ETag": '"fixture"'} for key in self.objects]}]

    def get_object(self, *, Bucket, Key, IfMatch):
        assert IfMatch == '"fixture"'
        data = self.objects[Key]
        return {
            "Body": io.BytesIO(data), "ContentLength": len(data),
            "ContentType": "image/png", "Metadata": {"kind": "fixture"},
        }

    def list_objects_v2(self, *, Bucket, MaxKeys):
        return {"Contents": [{"Key": key} for key in self.objects][:MaxKeys]}

    def put_object(self, *, Bucket, Key, Body, ContentLength, IfNoneMatch, Metadata, ContentType):
        assert IfNoneMatch == "*"
        assert Key not in self.objects
        assert Metadata == {"kind": "fixture"}
        assert ContentType == "image/png"
        content = Body.read()
        assert len(content) == ContentLength
        self.objects[Key] = content
        self.written.append(Key)


def test_snapshot_round_trip_preserves_keys_and_bytes_and_refuses_nonempty_bucket() -> None:
    expected = {"workspaces/test/首图.png": b"first image", "renders/empty.png": b""}
    stream = io.BytesIO()
    stats = object_backup.snapshot(FixtureS3(expected), "source", stream)
    assert stats == {"source_bucket": "source", "object_count": 2, "object_bytes": 11}

    target = FixtureS3()
    stream.seek(0)
    with tarfile.open(fileobj=stream, mode="r:gz") as archive:
        restored = object_backup.restore(target, "target", archive)
    assert restored["target_bucket"] == "target"
    assert target.objects == expected

    stream.seek(0)
    with tarfile.open(fileobj=stream, mode="r:gz") as archive:
        with pytest.raises(ValueError, match="空的恢复桶"):
            object_backup.restore(target, "target", archive)
    assert target.written == list(expected)


def test_corrupt_object_archive_is_rejected_before_any_write() -> None:
    original = io.BytesIO()
    object_backup.snapshot(FixtureS3({"original.png": b"file"}), "source", original)
    original.seek(0)
    with tarfile.open(fileobj=original, mode="r:gz") as data:
        manifest = data.extractfile(object_backup.MANIFEST).read()
    corrupted = io.BytesIO()
    with tarfile.open(fileobj=corrupted, mode="w:gz") as archive:
        object_backup.add_entry(archive, object_backup.object_path(0), 4, io.BytesIO(b"fake"))
        object_backup.add_entry(archive, object_backup.MANIFEST, len(manifest), io.BytesIO(manifest))
    corrupted.seek(0)
    target = FixtureS3()
    with tarfile.open(fileobj=corrupted, mode="r:gz") as archive:
        with pytest.raises(ValueError, match="内容校验失败"):
            object_backup.restore(target, "target", archive)
    assert target.objects == {}
