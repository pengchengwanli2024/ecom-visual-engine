"""运营域只读计算：单位经济与补货测算。

设计约束（见 docs/ARCHITECTURE_UNIFIED.md 第 4 节）：
- 缺参数返回 HOLD 并列出 missing，绝不填默认值；
- 金额与比例一律 Decimal，禁止 float 参与结算；
- 不内嵌平台税率与汇率，全部由调用方提供；
- 纯函数，不写库、不调平台。
"""
from __future__ import annotations

import re
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP
from typing import Any

MONEY_FIELDS = (
    "purchase_cost",
    "domestic_shipping",
    "packaging",
    "fulfillment_cost",
    "electronic_fee",
)
RATE_FIELDS = ("commission_rate", "payment_rate", "return_rate", "ad_rate")
UNIT_FIELDS = ("currency", "price", *MONEY_FIELDS, *RATE_FIELDS)
STOCK_FIELDS = (
    "available",
    "sold_units",
    "window_days",
    "lead_time_days",
    "safety_days",
    "pack_size",
)

MAX_AMOUNT = Decimal(10) ** 12


def draft(model: str) -> dict[str, Any]:
    """草稿包络：默认不可直接使用，等调用方补齐并复核。"""
    return {
        "model": model,
        "status": "HOLD",
        "data_source": "caller_input",
        "review_required": True,
        "marketplace_writes": False,
        "missing": [],
    }


def _number(value: Any, name: str, *, minimum: Decimal = Decimal(0),
            maximum: Decimal = MAX_AMOUNT, integer: bool = False) -> Decimal:
    # bool 是 int 的子类，必须显式排除
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        raise ValueError(f"invalid_{name}")
    n = value if isinstance(value, Decimal) else Decimal(str(value))
    if not n.is_finite() or not (minimum <= n <= maximum):
        raise ValueError(f"invalid_{name}")
    if integer and n != n.to_integral_value():
        raise ValueError(f"invalid_{name}")
    return n


def _missing(data: dict[str, Any], fields: tuple[str, ...]) -> list[str]:
    return [k for k in fields if data.get(k) is None]


def _money(v: Decimal) -> Decimal:
    return v.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def validate_partial(data: dict[str, Any]) -> None:
    """Validate the fields that *are* present; completeness is not required.

    `unit_economics` returns HOLD before parsing numbers when something is
    missing, which would let an operator save `price=-1` in a half-filled
    profile. Saving must validate what it receives.
    """
    if not isinstance(data, dict):
        raise ValueError("invalid_analysis_input")
    if "currency" in data:
        currency = data["currency"]
        if not isinstance(currency, str) or not re.fullmatch(r"[A-Z]{3}", currency):
            raise ValueError("invalid_currency")
    if "price" in data:
        _money(_number(data["price"], "price", minimum=Decimal("0.01")))
    for key in MONEY_FIELDS:
        if key in data:
            _money(_number(data[key], key))
    for key in RATE_FIELDS:
        if key in data:
            _number(data[key], key, maximum=Decimal(1))


def unit_economics(data: dict[str, Any]) -> dict[str, Any]:
    """贡献毛利 = 售价 - (固定成本项 + 各费率 × 售价)。"""
    if not isinstance(data, dict):
        raise ValueError("invalid_analysis_input")
    result = draft("explicit_unit_contribution")
    result.update(contribution=None, contribution_rate=None, total_cost=None)
    result["missing"] = _missing(data, UNIT_FIELDS)
    if result["missing"]:
        return result

    currency = data["currency"]
    if not isinstance(currency, str) or not re.fullmatch(r"[A-Z]{3}", currency):
        raise ValueError("invalid_currency")

    price = _money(_number(data["price"], "price", minimum=Decimal("0.01")))
    components: dict[str, Decimal] = {
        k: _money(_number(data[k], k)) for k in MONEY_FIELDS
    }
    for key in RATE_FIELDS:
        rate = _number(data[key], key, maximum=Decimal(1))
        components[key.removesuffix("_rate")] = _money(price * rate)

    total = _money(sum(components.values()))
    contribution = _money(price - total)
    result.update(
        status="CALCULATED",
        currency=currency,
        rounding_decimals=2,
        price=float(price),
        cost_breakdown={k: float(v) for k, v in components.items()},
        total_cost=float(total),
        contribution=float(contribution),
        contribution_rate=float((contribution / price).quantize(Decimal("0.000001"))),
        assumptions=[
            "所有金额使用调用方声明的币种，不做汇率换算。",
            "费率按售价计提；实际平台扣费以账单为准。",
            "两位小数贡献模型，不是结算或会计凭证。",
        ],
    )
    return result


def restock_plan(
    data: dict[str, Any], *, snapshot_window_days: Decimal | None = None
) -> dict[str, Any]:
    """基于观察窗口的库存覆盖测算；零销量不推断需求。"""
    if not isinstance(data, dict):
        raise ValueError("invalid_analysis_input")
    result = draft("windowed_stock_cover")
    result.update(velocity=None, days_of_cover=None, target_units=None,
                  suggested_qty=None, urgency=None)
    required = STOCK_FIELDS
    if snapshot_window_days is not None:
        required = tuple(field for field in STOCK_FIELDS if field != "window_days")
    result["missing"] = _missing(data, required)
    if result["missing"]:
        return result

    available = _number(data["available"], "available", integer=True)
    sold = _number(data["sold_units"], "sold_units", integer=True)
    window = _number(
        data["window_days"] if snapshot_window_days is None else snapshot_window_days,
        "window_days",
        minimum=Decimal(1),
        maximum=Decimal(365),
        integer=snapshot_window_days is None,
    )
    lead = _number(data["lead_time_days"], "lead_time_days",
                   maximum=Decimal(365), integer=True)
    safety = _number(data["safety_days"], "safety_days",
                     maximum=Decimal(365), integer=True)
    pack = _number(data["pack_size"], "pack_size",
                   minimum=Decimal(1), maximum=Decimal(10) ** 9, integer=True)

    if sold == 0:
        # 没有需求证据时不建议补货，也不把覆盖天数算成 0
        result.update(status="CALCULATED", velocity=0, days_of_cover=None,
                      target_units=0, suggested_qty=0, urgency="P2",
                      reason="no_demand_observed",
                      assumptions=["观察窗口内零销量，不推断需求。"])
        return result

    velocity = sold / window
    cover = available / velocity
    target = velocity * (lead + safety)
    quantity = max(Decimal(0), target - available)
    packs = (quantity / pack).to_integral_value(rounding=ROUND_CEILING)
    urgency = "P0" if cover <= lead else "P1" if cover <= lead + safety else "P2"

    result.update(
        status="CALCULATED",
        velocity=float(velocity.quantize(Decimal("0.000001"))),
        days_of_cover=float(cover.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
        target_units=int(target.to_integral_value(rounding=ROUND_CEILING)),
        suggested_qty=int(packs * pack),
        urgency=urgency,
        assumptions=[
            "销量按提供的观察窗口外推，不代表未来需求。",
            "available 为当前可用库存，在途未计入。",
            "不创建采购单，也不修改平台库存。",
        ],
    )
    return result


def input_schema(fields: tuple[str, ...]) -> dict[str, Any]:
    props: dict[str, Any] = {}
    for key in fields:
        if key == "currency":
            props[key] = {
                "type": "string",
                "pattern": "^[A-Z]{3}$",
                "description": "调用方声明的 ISO 4217 币种，不做汇率换算。",
            }
        elif key in RATE_FIELDS:
            props[key] = {
                "type": "number",
                "minimum": 0,
                "maximum": 1,
                "description": "按售价计提的比例，范围 0–1。",
            }
        elif key in STOCK_FIELDS:
            props[key] = {"type": "integer", "minimum": 0}
        elif key in MONEY_FIELDS:
            props[key] = {
                "type": "number",
                "minimum": 0,
                "description": "调用方提供的金额，与 currency 同币种。",
            }
        elif key == "price":
            props[key] = {"type": "number", "minimum": 0.01}
        else:
            props[key] = {"type": "number", "minimum": 0}
    return {"type": "object", "properties": props, "additionalProperties": False}
