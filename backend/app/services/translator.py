from typing import Literal

from app.config import get_settings, usable_secret
from app.services.gpu_lease import local_model_lease

settings = get_settings()
Locale = Literal["zh", "en", "ja", "de", "fr", "ar", "ru"]

# 离线译制词表覆盖策划模板里的标准卖点，保证无密钥时按钮仍可替换文字层。
PHRASES: dict[str, dict[str, str]] = {
    "高点击首屏主图": {
        "zh": "高点击首屏主图",
        "en": "High-CTR hero image",
        "ja": "高クリック率のメインビジュアル",
        "de": "Hero-Bild mit hoher Klickrate",
    },
    "极简桌面使用场景": {
        "zh": "极简桌面使用场景",
        "en": "Minimal desk-in-use scene",
        "ja": "ミニマルなデスク使用シーン",
        "de": "Minimalistische Schreibtischszene",
    },
    "自然晨光居家场景": {
        "zh": "自然晨光居家场景",
        "en": "Morning light home scene",
        "ja": "朝日のリビングシーン",
        "de": "Wohnszene im Morgenlicht",
    },
    "户外便携随行场景": {
        "zh": "户外便携随行场景",
        "en": "Outdoor carry scene",
        "ja": "屋外の携帯シーン",
        "de": "Mobile Outdoor-Szene",
    },
    "礼盒陈列氛围场景": {
        "zh": "礼盒陈列氛围场景",
        "en": "Gift-set display scene",
        "ja": "ギフト陳列の雰囲気カット",
        "de": "Geschenkset-Inszenierung",
    },
    "微距材质纹理特写": {
        "zh": "微距材质纹理特写",
        "en": "Macro material texture",
        "ja": "素材テクスチャのマクロ",
        "de": "Makro der Materialtextur",
    },
    "精密接缝工艺特写": {
        "zh": "精密接缝工艺特写",
        "en": "Precision seam close-up",
        "ja": "精密な継ぎ目の接写",
        "de": "Nahaufnahme der Präzisionsnaht",
    },
    "核心结构局部放大": {
        "zh": "核心结构局部放大",
        "en": "Core structure detail",
        "ja": "コア構造の拡大",
        "de": "Detail der Kernstruktur",
    },
    "主场景缓慢推轨特写": {
        "zh": "主场景缓慢推轨特写",
        "en": "Slow dolly hero shot",
        "ja": "ゆっくり寄るヒーローショット",
        "de": "Langsame Dolly-Heldenaufnahme",
    },
    "45度环绕光影展示": {
        "zh": "45度环绕光影展示",
        "en": "45-degree orbit lighting",
        "ja": "45度オービットの光演出",
        "de": "45-Grad-Umrundung mit Licht",
    },
    "精工品质 · 旗舰体验": {
        "zh": "精工品质 · 旗舰体验",
        "en": "Precision craft. Flagship feel.",
        "ja": "精緻な品質、フラッグシップ体験",
        "de": "Präzision. Flaggschiff-Erlebnis.",
    },
    "全场景长效耐用": {
        "zh": "全场景长效耐用",
        "en": "Durable across every scene",
        "ja": "あらゆるシーンで長く使える",
        "de": "Langlebig in jedem Szenario",
    },
}

_INDEX: dict[str, dict[str, str]] = {}
for _row in PHRASES.values():
    for _text in _row.values():
        _INDEX[_text] = _row


_EXTRA: dict[str, dict[str, str]] = {
    "高点击首屏主图": {"fr": "Visuel héro à fort taux de clic", "ar": "صورة رئيسية عالية النقر", "ru": "Главный кадр с высоким CTR"},
    "极简桌面使用场景": {"fr": "Scène de bureau minimale", "ar": "مشهد مكتب بسيط", "ru": "Минималистичная сцена на столе"},
    "自然晨光居家场景": {"fr": "Intérieur en lumière du matin", "ar": "مشهد منزلي بضوء الصباح", "ru": "Домашняя сцена в утреннем свете"},
    "户外便携随行场景": {"fr": "Scène nomade en extérieur", "ar": "مشهد حمل خارجي", "ru": "Сцена для ношения на улице"},
    "礼盒陈列氛围场景": {"fr": "Mise en scène coffret cadeau", "ar": "مشهد عرض صندوق الهدايا", "ru": "Подача подарочного набора"},
    "微距材质纹理特写": {"fr": "Macro de la texture", "ar": "لقطة ماكرو لخامة المادة", "ru": "Макро текстуры материала"},
    "精密接缝工艺特写": {"fr": "Gros plan du joint précis", "ar": "لقطة قريبة للدرز الدقيق", "ru": "Крупный план точного шва"},
    "核心结构局部放大": {"fr": "Détail de la structure", "ar": "تفاصيل البنية الأساسية", "ru": "Деталь основной конструкции"},
    "主场景缓慢推轨特写": {"fr": "Travelling lent sur le héros", "ar": "حركة اقتراب بطيئة", "ru": "Медленный наезд на главный кадр"},
    "45度环绕光影展示": {"fr": "Orbite à 45° et lumière", "ar": "دوران 45 درجة مع الإضاءة", "ru": "Облёт на 45° со светом"},
    "精工品质 · 旗舰体验": {"fr": "Précision. Sensation flagship.", "ar": "جودة دقيقة وتجربة رائدة", "ru": "Точность. Флагманское ощущение."},
    "全场景长效耐用": {"fr": "Durable dans chaque scène", "ar": "متين في كل مشهد", "ru": "Долговечность в любой сцене"},
}


def offline_translate(text: str, lang: Locale) -> str:
    row = _INDEX.get(text.strip())
    if row and lang in row:
        return row[lang]
    if row and lang in _EXTRA.get(row["zh"], {}):
        return _EXTRA[row["zh"]][lang]
    return text


def _provider_ready() -> bool:
    provider = settings.vlm_provider.lower()
    if provider == "local":
        return bool(settings.local_vlm_base_url.strip()) and bool(
            settings.local_vlm_model.strip()
        )
    if provider == "openai":
        return usable_secret(settings.openai_api_key)
    if provider == "deepseek":
        return usable_secret(settings.deepseek_api_key)
    return usable_secret(settings.gemini_api_key)


async def translate_overlay(title: str, sub: str, lang: Locale) -> tuple[str, str]:
    if _provider_ready():
        try:
            return await _vlm_translate(title, sub, lang)
        except Exception:
            pass
    return offline_translate(title, lang), offline_translate(sub, lang)


async def _vlm_translate(title: str, sub: str, lang: Locale) -> tuple[str, str]:
    import json

    import httpx

    lang_name = {
        "zh": "简体中文",
        "en": "English",
        "ja": "日本語",
        "de": "Deutsch",
        "fr": "Français",
        "ar": "العربية",
        "ru": "Русский",
    }[lang]
    instruction = (
        "将电商海报标题与副标题译成目标语言，保留卖点语气，不要添加引号。"
        '只输出 JSON：{"title":"...","sub":"..."}'
    )
    user = f"目标语言：{lang_name}\n标题：{title}\n副标题：{sub}"
    provider = settings.vlm_provider.lower()
    if provider in {"openai", "deepseek", "local"}:
        base_url = (
            settings.deepseek_base_url
            if provider == "deepseek"
            else (
                settings.local_vlm_base_url
                if provider == "local"
                else settings.openai_base_url
            )
        )
        api_key = (
            settings.deepseek_api_key
            if provider == "deepseek"
            else (
                settings.local_vlm_api_key
                if provider == "local"
                else settings.openai_api_key
            )
        )
        model = (
            settings.deepseek_qa_model
            if provider == "deepseek"
            else (
                settings.local_vlm_qa_model
                if provider == "local"
                else settings.openai_qa_model
            )
        )
        async with local_model_lease(base_url, 40.0):
            async with httpx.AsyncClient(timeout=40.0) as client:
                resp = await client.post(
                    f"{base_url.rstrip('/')}/chat/completions",
                    headers={"Authorization": f"Bearer {api_key}"},
                    json={
                        "model": model,
                        "temperature": 0.2,
                        "response_format": {"type": "json_object"},
                        "messages": [
                            {"role": "system", "content": instruction},
                            {"role": "user", "content": user},
                        ],
                    },
                )
                resp.raise_for_status()
                raw = resp.json()["choices"][0]["message"]["content"]
    else:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=settings.gemini_api_key)
        resp = await client.aio.models.generate_content(
            model=settings.vlm_qa_model,
            contents=user,
            config=types.GenerateContentConfig(
                system_instruction=instruction,
                response_mime_type="application/json",
                temperature=0.2,
            ),
        )
        raw = resp.text or "{}"
    data = json.loads(raw)
    return str(data.get("title") or title), str(data.get("sub") or sub)
