"""Ozon 类目树拍平与检索（纯函数）。"""
from app.commerce.ozon_publisher import flatten_type_rows, search_type_rows

TREE = [
    {
        "description_category_id": 100,
        "category_name": "Одежда",
        "children": [
            {
                "description_category_id": 200,
                "category_name": "Аксессуары",
                "children": [
                    {"type_id": 9001, "type_name": "Шарф"},
                    {"type_id": 9002, "type_name": "Платок"},
                ],
            }
        ],
    },
    {
        "description_category_id": 300,
        "category_name": "Электроника",
        "children": [
            {"description_category_id": 301, "category_name": "Аудио",
             "children": [{"type_id": 9100, "type_name": "Наушники"}]},
        ],
    },
]


def test_flatten_keeps_parent_category_and_path():
    rows = flatten_type_rows(TREE)
    assert [row["type_id"] for row in rows] == [9001, 9002, 9100]
    scarf = rows[0]
    assert scarf["description_category_id"] == 200
    assert scarf["path"] == ["Одежда", "Аксессуары", "Шарф"]


def test_flatten_handles_garbage():
    assert flatten_type_rows(None) == []
    assert flatten_type_rows([{"children": "nope"}]) == []
    assert flatten_type_rows([{"type_id": None, "category_name": "x"}]) == []


def test_search_matches_type_name_case_insensitively():
    rows = flatten_type_rows(TREE)
    assert [row["type_id"] for row in search_type_rows(rows, "шарф")] == [9001]
    assert [row["type_id"] for row in search_type_rows(rows, "АУДИО")] == [9100]


def test_search_matches_path_and_respects_limit():
    rows = flatten_type_rows(TREE)
    assert [row["type_id"] for row in search_type_rows(rows, "аксессуары")] == [9001, 9002]
    assert len(search_type_rows(rows, "", limit=2)) == 2
    assert search_type_rows(rows, "不存在的东西") == []
