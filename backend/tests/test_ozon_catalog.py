"""Ozon 类目树拍平与检索（纯函数）。"""
from app.commerce.ozon_publisher import (
    flatten_type_rows,
    normalize_attribute_values,
    normalize_category_attributes,
    search_type_rows,
    summarize_ozon_product_card,
)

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


def test_normalize_category_attributes_sorts_required_first_and_filters_invalid():
    raw = [
        {"id": 9048, "name": "Название модели", "is_required": False, "type": "String"},
        {"id": 85, "name": "Бренд", "is_required": True, "dictionary_id": 28732849},
        {"id": 10096, "name": "Цвет", "is_required": True, "dictionary_id": 4388, "is_collection": True},
        {"id": "bad", "name": "broken"},
        "garbage",
    ]
    all_rows = normalize_category_attributes(raw)
    assert [row["id"] for row in all_rows] == [85, 10096, 9048]
    assert all_rows[0]["is_required"] is True
    assert all_rows[1]["is_collection"] is True

    req_rows = normalize_category_attributes(raw, required_only=True)
    assert [row["id"] for row in req_rows] == [85, 10096]


def test_normalize_attribute_values_filters_and_limits():
    raw = [
        {"id": 61576, "value": "серый", "info": "Grey"},
        {"id": 61574, "value": "черный", "info": "Black"},
        {"id": 61575, "value": "белый", "info": "White"},
        {"id": 0, "value": "invalid"},
    ]
    assert normalize_attribute_values(raw, query="grey") == [
        {"id": 61576, "value": "серый", "info": "Grey"}
    ]
    assert len(normalize_attribute_values(raw, limit=2)) == 2


def test_summarize_ozon_product_card_handles_object_and_string_images_and_missing():
    card_with_objects = {
        "result": [
            {
                "id": 123456789,
                "offer_id": "SKU-EXAMPLE-01",
                "name": "Шарф кашемировый",
                "images": [
                    {"file_name": "https://cdn.example.com/1.jpg", "default": True},
                    {"file_name": "https://cdn.example.com/2.jpg", "default": False},
                    {"file_name": "https://cdn.example.com/1.jpg", "default": False},
                ],
                "depth": 0,
                "width": 0,
                "height": 0,
                "weight": 0,
                "attributes": [{"id": 85}, {"id": 10096}],
            }
        ]
    }
    summary = summarize_ozon_product_card(card_with_objects, offer_id="SKU-EXAMPLE-01")
    assert summary["found"] is True
    assert summary["product_id"] == 123456789
    assert summary["images_count"] == 2
    assert summary["dimensions_complete"] is False
    assert summary["weight_complete"] is False
    assert summary["missing_on_card"] == ["dimensions", "weight"]

    card_with_strings = {
        "result": [
            {
                "id": 99,
                "offer_id": "SKU-2",
                "images": ["https://cdn.example.com/a.jpg"],
                "depth": 100,
                "width": 200,
                "height": 30,
                "weight": 450,
            }
        ]
    }
    complete = summarize_ozon_product_card(card_with_strings, offer_id="SKU-2")
    assert complete["found"] is True
    assert complete["images_count"] == 1
    assert complete["dimensions_complete"] is True
    assert complete["weight_complete"] is True
    assert complete["missing_on_card"] == []

    missing = summarize_ozon_product_card({"result": []}, offer_id="SKU-MISSING")
    assert missing["found"] is False
    assert missing["missing_on_card"] == ["card_not_found"]
