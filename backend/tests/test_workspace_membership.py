import asyncio
from types import SimpleNamespace

from app.workbench.workspaces import has_any_workspace


class _Result:
    def __init__(self, row):
        self._row = row

    def first(self):
        return self._row


class _Session:
    def __init__(self, row):
        self._row = row

    async def execute(self, *_args, **_kwargs):
        return _Result(self._row)


def test_user_without_membership_is_not_considered_member():
    assert asyncio.run(has_any_workspace(_Session(None), "user_x")) is False


def test_user_with_any_row_is_considered_member():
    row = SimpleNamespace(id="member_1")
    assert asyncio.run(has_any_workspace(_Session(row), "user_x")) is True
