"""跨境电商多语种文案翻译引擎（支持在线 VLM 批量翻译 + 离线跨境电商词库与短语分词器）。

特性：
1. 每次请求动态读取 `get_settings()`，杜绝导入期缓存过期；显式识别 `VLM_PROVIDER=offline`。
2. 覆盖 `zh / en / ru / ja / de / fr / ar` 7 个语种的演示模板短语与 160+ 高频跨境电商材质/规格/营销词条，
   支持最长匹配分词、复合分句拆解与数字/单位（档、小时、分钟、折、g、ml、IPX 等）无损保留。
3. 提供向后兼容的 `offline_translate()`、`translate_overlay()` 以及面向多图层精修台的
   `translate_text_items()`、`translate_overlay_with_meta()`（含 `translated` 与 `engine` 元数据）。
"""

from __future__ import annotations

import json
import re
from typing import Any, Literal

from app.config import get_settings, usable_secret
from app.services.gpu_lease import local_model_lease

Locale = Literal["zh", "en", "ja", "de", "fr", "ar", "ru"]
SUPPORTED_LOCALES: tuple[Locale, ...] = ("zh", "en", "ja", "de", "fr", "ar", "ru")

# 兼容旧测试对 translator.settings 的 monkeypatch；生产环境默认 None，每次调用实时读取 get_settings()
settings: Any = None


def _current_settings() -> Any:
    return settings if settings is not None else get_settings()

# 保留历史策划模板的 12 条精确短语（兼容既有单测与旧版模板）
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


def _row(en: str, ru: str, ja: str, de: str, fr: str, ar: str, zh: str = "") -> dict[str, str]:
    out = {"en": en, "ru": ru, "ja": ja, "de": de, "fr": fr, "ar": ar}
    if zh:
        out["zh"] = zh
    return out


# 演示/模板整句与高频跨境电商营销短语（7 语种全覆盖）
E_COMMERCE_PHRASES: dict[str, dict[str, str]] = {
    "示例磨豆机": _row(
        "Demo Coffee Grinder",
        "Кофемолка (демо)",
        "サンプルコーヒーミル",
        "Demo-Kaffeemühle",
        "Moulin à café démo",
        "مطحنة قهوة تجريبية",
    ),
    "双击画布文字直接修改卖点": _row(
        "Double-click canvas text to edit selling points",
        "Дважды нажмите на текст для правки преимуществ",
        "キャンバスの文字をダブルクリックして訴求点を編集",
        "Doppelklick auf Text zum Bearbeiten der Verkaufsargumente",
        "Double-cliquez sur le texte pour modifier les arguments",
        "انقر مرتين على النص لتعديل نقاط البيع",
    ),
    "航空铝机身 · 36档精调": _row(
        "Aerospace Aluminum Body · 36-Step Precision Grind",
        "Корпус из авиационного алюминия · 36 ступеней помола",
        "航空アルミボディ・36段階精密調整",
        "Luftfahrt-Aluminiumgehäuse · 36 Mahlgrade",
        "Corps en aluminium aéronautique · 36 niveaux précis",
        "هيكل ألمنيوم طيران · 36 درجة طحن دقيقة",
    ),
    "航空铝机身": _row(
        "Aerospace Aluminum Body",
        "Корпус из авиационного алюминия",
        "航空アルミボディ",
        "Luftfahrt-Aluminiumgehäuse",
        "Corps en aluminium aéronautique",
        "هيكل ألمنيوم طيران",
    ),
    "36档精调": _row(
        "36-Step Precision Grind",
        "36 ступеней точного помола",
        "36段階精密調整",
        "36 präzise Mahlgrade",
        "36 niveaux de réglage précis",
        "36 درجة ضبط دقيق",
    ),
    "爆款旗舰新品": _row(
        "Bestselling Flagship New Arrival",
        "Флагманская новинка — хит продаж",
        "大人気フラッグシップ新作",
        "Bestseller-Flaggschiff-Neuheit",
        "Nouveauté phare best-seller",
        "إصدار رائد جديد الأكثر مبيعاً",
    ),
    "限时直降": _row(
        "Limited-Time Price Drop",
        "Скидка на ограниченное время",
        "期間限定値下げ",
        "Zeitlich begrenzter Rabatt",
        "Baisse de prix limitée",
        "خصم مباشر لفترة محدودة",
    ),
    "限时特惠": _row(
        "Limited-Time Offer",
        "Спецпредложение дня",
        "期間限定セール",
        "Zeitlich begrenztes Angebot",
        "Offre à durée limitée",
        "عرض خاص لفترة محدودة",
    ),
    "精工品质": _row(
        "Precision Craftsmanship",
        "Прецизионное качество",
        "精緻な品質",
        "Präzisionsqualität",
        "Qualité de précision",
        "جودة تصنيع دقيقة",
    ),
    "跨境爆款": _row(
        "Global Bestseller",
        "Хит трансграничных продаж",
        "越境ヒット商品",
        "Internationaler Bestseller",
        "Best-seller international",
        "الأكثر مبيعاً عالمياً",
    ),
    "手摇咖啡磨豆机": _row(
        "Manual Coffee Grinder",
        "Ручная кофемолка",
        "手挽きコーヒーミル",
        "Hand-Kaffeemühle",
        "Moulin à café manuel",
        "مطحنة قهوة يدوية",
    ),
    "高点击主图": _row(
        "High-CTR Hero Image",
        "Главное фото с высоким CTR",
        "高クリック率メイン画像",
        "Klickstarkes Hauptbild",
        "Image principale à fort CTR",
        "صورة رئيسية عالية النقر",
    ),
    "一键成图": _row(
        "One-Click Studio Render",
        "Генерация в один клик",
        "ワンクリック画像生成",
        "Ein-Klick-Bildgenerierung",
        "Rendu studio en un clic",
        "توليد الصور بنقرة واحدة",
    ),
    "核心卖点": _row(
        "Key Selling Points",
        "Ключевые преимущества",
        "主な訴求ポイント",
        "Zentrale Verkaufsargumente",
        "Arguments clés",
        "نقاط البيع الرئيسية",
    ),
    "品质保证": _row(
        "Quality Guaranteed",
        "Гарантия качества",
        "品質保証",
        "Qualitätsgarantie",
        "Qualité garantie",
        "ضمان الجودة",
    ),
    "官方正品": _row(
        "Official Authentic",
        "Официальный оригинал",
        "公式正規品",
        "Offizielles Original",
        "Authentique officiel",
        "منتج أصلي رسمي",
    ),
    "新品首发": _row(
        "New Launch Debut",
        "Премьера новинки",
        "新作先行発売",
        "Neuheiten-Premiere",
        "Lancement exclusif",
        "إطلاق حصري جديد",
    ),
    "热销爆款": _row(
        "Hot Bestseller",
        "Хит продаж",
        "売れ筋ヒット商品",
        "Top-Bestseller",
        "Best-seller tendance",
        "الأكثر رواجاً ومبيعاً",
    ),
    "爆款热销": _row(
        "Top Bestseller",
        "Хит продаж",
        "大人気・好評発売中",
        "Bestseller im Trend",
        "Succès des ventes",
        "الأكثر مبيعاً",
    ),
    "全网热销": _row(
        "Top Seller Everywhere",
        "Бестселлер сети",
        "全サイト人気No.1",
        "Online-Bestseller",
        "N°1 des ventes en ligne",
        "الأعلى مبيعاً عبر الإنترنت",
    ),
    "全场包邮": _row(
        "Free Shipping Sitewide",
        "Бесплатная доставка",
        "全品送料無料",
        "Kostenloser Versand",
        "Livraison gratuite",
        "شحن مجاني للجميع",
    ),
    "买一送一": _row(
        "Buy 1 Get 1 Free",
        "1+1 в подарок",
        "1点購入で1点無料",
        "2 zum Preis von 1",
        "1 acheté, 1 offert",
        "اشترِ واحداً واحصل على الثاني مجاناً",
    ),
    "极速发货": _row(
        "Fast Dispatch",
        "Быстрая отправка",
        "スピード発送",
        "Schneller Versand",
        "Expédition rapide",
        "شحن سريع فوري",
    ),
    "人体工学设计": _row(
        "Ergonomic Design",
        "Эргономичный дизайн",
        "人間工学デザイン",
        "Ergonomisches Design",
        "Design ergonomique",
        "تصميم مريح لليد",
    ),
    "一机多用": _row(
        "All-in-One Versatility",
        "Многофункциональность",
        "1台多役",
        "Vielseitig einsetzbar",
        "Tout-en-un polyvalent",
        "متعدد الاستخدامات",
    ),
    "轻巧便携": _row(
        "Lightweight & Portable",
        "Лёгкий и портативный",
        "軽量・コンパクト",
        "Leicht & tragbar",
        "Léger et portable",
        "خفيف ومحمول",
    ),
    "超长续航": _row(
        "Ultra-Long Battery Life",
        "Сверхдолгая автономность",
        "超ロングバッテリー",
        "Extra lange Akkulaufzeit",
        "Autonomie longue durée",
        "عمر بطارية طويل جداً",
    ),
    "静音低噪": _row(
        "Whisper-Quiet Operation",
        "Тихая работа",
        "静音・低騒音",
        "Flüsterleiser Betrieb",
        "Fonctionnement ultra-silencieux",
        "تشغيل هادئ منخفض الضوضاء",
    ),
    "食品级材质": _row(
        "Food-Grade Material",
        "Пищевой материал",
        "食品グレード素材",
        "Lebensmittelechtes Material",
        "Matériau de qualité alimentaire",
        "مادة آمنة غذائياً",
    ),
    "防滑底座": _row(
        "Non-Slip Base",
        "Нескользящее основание",
        "滑り止めベース",
        "Rutschfester Boden",
        "Base antidérapante",
        "قاعدة مانعة للانزلاق",
    ),
    "大促价签": _row(
        "Promo Price Tag",
        "Акционный ценник",
        "セール価格タグ",
        "Aktionspreisschild",
        "Étiquette prix promo",
        "بطاقة سعر العرض",
    ),
    "立即抢购": _row(
        "Shop Now",
        "Купить сейчас",
        "今すぐ購入",
        "Jetzt sichern",
        "Acheter maintenant",
        "تسوّق الآن",
    ),
    "海外仓直发": _row(
        "Direct from Overseas Warehouse",
        "Прямая доставка со склада",
        "海外倉庫から直送",
        "Direktversand ab Lager",
        "Expédition directe entrepôt local",
        "شحن مباشر من المستودع",
    ),
    "旗舰升级": _row(
        "Flagship Upgrade",
        "Флагманское обновление",
        "フラッグシップ進化",
        "Flaggschiff-Upgrade",
        "Version phare améliorée",
        "ترقية رائدة",
    ),
    "极速体验": _row(
        "Ultra-Fast Experience",
        "Молниеносный опыт",
        "スピード体験",
        "Ultraschnelles Erlebnis",
        "Expérience ultra-rapide",
        "تجربة فائقة السرعة",
    ),
    "极简美学": _row(
        "Minimalist Aesthetics",
        "Минималистичная эстетика",
        "ミニマル美学",
        "Minimalistische Ästhetik",
        "Esthétique minimaliste",
        "جماليات بسيطة",
    ),
    "轻奢质感": _row(
        "Accessible Luxury Texture",
        "Премиальная фактура",
        "上質なラグジュアリー感",
        "Edle Haptik",
        "Texture luxe discret",
        "ملمس فاخر أنيق",
    ),
    "匠心打造": _row(
        "Masterfully Crafted",
        "Мастерское исполнение",
        "匠の仕上げ",
        "Meisterhaft gefertigt",
        "Façonné avec soin",
        "مصنوع بعناية فائقة",
    ),
    "日常场景": _row(
        "Everyday Scene",
        "Повседневная сцена",
        "日常シーン",
        "Alltagsszene",
        "Scène du quotidien",
        "مشهد يومي",
    ),
    "居家光线": _row(
        "Natural Home Light",
        "Домашний свет",
        "ホームライティング",
        "Wohnlicht",
        "Lumière naturelle intérieure",
        "إضاءة منزلية طبيعية",
    ),
    "自然窗光": _row(
        "Soft Window Light",
        "Мягкий свет из окна",
        "自然な窓光",
        "Natürliches Fensterlicht",
        "Lumière douce de fenêtre",
        "ضوء نافذة طبيعي",
    ),
    "轻便出门": _row(
        "Easy On-the-Go",
        "Удобно брать с собой",
        "軽快なお出かけ",
        "Leicht für unterwegs",
        "Facile à emporter",
        "سهل الحمل للتنقل",
    ),
    "礼盒与桌面": _row(
        "Gift Box & Tabletop",
        "Подарочная коробка и стол",
        "ギフトボックス＆デスク",
        "Geschenkbox & Tisch",
        "Coffret cadeau et bureau",
        "صندوق هدايا وسطح مكتب",
    ),
    "近看仍然清楚": _row(
        "Crisp Even Up Close",
        "Чёткость вблизи",
        "近づいても鮮明",
        "Auch im Detail gestochen scharf",
        "Net même de très près",
        "واضح حتى عن قرب",
    ),
    "接缝与倒角": _row(
        "Precision Seams & Chamfers",
        "Точные швы и фаски",
        "継ぎ目と面取り仕上げ",
        "Präzise Nähte & Fasen",
        "Joints et chanfreins précis",
        "فواصل وحواف مشطوفة بدقة",
    ),
    "关键部件": _row(
        "Core Components",
        "Ключевые узлы",
        "コアパーツ",
        "Kernkomponenten",
        "Composants essentiels",
        "المكونات الأساسية",
    ),
    "放进真实使用环境": _row(
        "In Real-Life Context",
        "В реальной обстановке",
        "リアルな使用シーンに配置",
        "Im realen Einsatzkontext",
        "En situation réelle",
        "في بيئة استخدام حقيقية",
    ),
    "双轴承稳定同心": _row(
        "Dual-Bearing Concentric Stability",
        "Двойной подшипник для соосности",
        "デュアルベアリング高精度同心軸",
        "Doppellager für präzisen Rundlauf",
        "Double roulement concentrique stable",
        "ثبات محوري مزدوج المحامل",
    ),
    "卖点文案": _row(
        "Selling Point Copy",
        "Продающий текст",
        "訴求コピー",
        "Verkaufstext",
        "Texte de vente",
        "نص نقاط البيع",
    ),
    "营销文案": _row(
        "Marketing Copy",
        "Маркетинговый текст",
        "マーケティングコピー",
        "Marketingtext",
        "Texte marketing",
        "نص تسويقي",
    ),
    "电商文案": _row(
        "E-Commerce Copy",
        "Текст для карточки товара",
        "ECコピー",
        "E-Commerce-Text",
        "Texte e-commerce",
        "نص تجارة إلكترونية",
    ),
}

# 170+ 高频跨境电商词元库（用于最长匹配复合短语翻译）
TERM_LEXICON: dict[str, dict[str, str]] = {
    # --- 产品与核心部件 ---
    "磨豆机": _row("Coffee Grinder", "кофемолка", "コーヒーミル", "Kaffeemühle", "moulin à café", "مطحنة قهوة"),
    "咖啡机": _row("Coffee Maker", "кофемашина", "コーヒーメーカー", "Kaffeemaschine", "machine à café", "آلة قهوة"),
    "咖啡壶": _row("Coffee Pot", "кофейник", "コーヒーポット", "Kaffeekanne", "cafetière", "إبريق قهوة"),
    "手冲壶": _row("Pour-Over Kettle", "чайник пуровер", "ドリップケトル", "Handfilter-Kanne", "bouilloire pour-over", "إبريق ترشيح"),
    "咖啡": _row("Coffee", "кофе", "コーヒー", "Kaffee", "café", "قهوة"),
    "保温杯": _row("Insulated Tumbler", "термокружка", "保温ボトル", "Thermobecher", "mug isotherme", "كوب حراري"),
    "陶瓷杯": _row("Ceramic Mug", "керамическая кружка", "セラミックマグ", "Keramiktasse", "tasse en céramique", "كوب سيراميك"),
    "水杯": _row("Tumbler", "стакан", "タンブラー", "Trinkbecher", "gobelet", "كوب"),
    "茶具": _row("Tea Set", "чайный набор", "茶器セット", "Teeservice", "service à thé", "طقم شاي"),
    "蓝牙耳机": _row("Bluetooth Earbuds", "Bluetooth-наушники", "Bluetoothイヤホン", "Bluetooth-Kopfhörer", "écouteurs Bluetooth", "سماعات بلوتوث"),
    "耳机": _row("Headphones", "наушники", "ヘッドホン", "Kopfhörer", "casque audio", "سماعات"),
    "音箱": _row("Speaker", "колонка", "スピーカー", "Lautsprecher", "enceinte", "مكبر صوت"),
    "充电宝": _row("Power Bank", "пауэрбанк", "モバイルバッテリー", "Powerbank", "batterie externe", "شاحن متنقل"),
    "充电器": _row("Charger", "зарядное устройство", "充電器", "Ladegerät", "chargeur", "شاحن"),
    "数据线": _row("Data Cable", "кабель", "データケーブル", "Datenkabel", "câble de données", "كابل بيانات"),
    "筋膜枪": _row("Massage Gun", "массажный пистолет", "マッサージガン", "Massagepistole", "pistolet de massage", "مسدس مساج"),
    "吹风机": _row("Hair Dryer", "фен", "ヘアドライヤー", "Haartrockner", "sèche-cheveux", "مجفف شعر"),
    "剃须刀": _row("Electric Shaver", "электробритва", "電気シェーバー", "Rasierer", "rasoir électrique", "ماكينة حلاقة"),
    "电动牙刷": _row("Electric Toothbrush", "электрощётка", "電動歯ブラシ", "elektrische Zahnbürste", "brosse à dents électrique", "فرشاة أسنان كهربائية"),
    "空气炸锅": _row("Air Fryer", "аэрогриль", "ノンフライヤー", "Heißluftfritteuse", "friteuse sans huile", "قلاية هوائية"),
    "榨汁机": _row("Juicer", "соковыжималка", "ジューサー", "Entsafter", "extracteur de jus", "عصارة"),
    "加湿器": _row("Humidifier", "увлажнитель", "加湿器", "Luftbefeuchter", "humidificateur", "مرطب هواء"),
    "香薰机": _row("Aroma Diffuser", "аромадиффузор", "アロマディフューザー", "Aroma-Diffuser", "diffuseur d'arômes", "معطر جو"),
    "台灯": _row("Desk Lamp", "настольная лампа", "デスクライト", "Schreibtischlampe", "lampe de bureau", "مصباح مكتب"),
    "露营灯": _row("Camping Lantern", "кемпинговый фонарь", "キャンプランタン", "Campinglampe", "lanterne de camping", "مصباح تخييم"),
    "吸尘器": _row("Vacuum Cleaner", "пылесос", "掃除機", "Staubsauger", "aspirateur", "مكنسة كهربائية"),
    "投影仪": _row("Projector", "проектор", "プロジェクター", "Beamer", "projecteur", "جهاز عرض"),
    "背包": _row("Backpack", "рюкзак", "バックパック", "Rucksack", "sac à dos", "حقيبة ظهر"),
    "行李箱": _row("Suitcase", "чемодан", "スーツケース", "Koffer", "valise", "حقيبة سفر"),
    "手表": _row("Watch", "часы", "腕時計", "Armbanduhr", "montre", "ساعة يد"),
    "键盘": _row("Keyboard", "клавиатура", "キーボード", "Tastatur", "clavier", "لوحة مفاتيح"),
    "鼠标": _row("Mouse", "мышь", "マウス", "Maus", "souris", "فأرة"),
    "支架": _row("Stand", "подставка", "スタンド", "Ständer", "support", "حامل"),
    "手机壳": _row("Phone Case", "чехол для телефона", "スマホケース", "Handyhülle", "coque de téléphone", "غلاف هاتف"),
    "瑜伽垫": _row("Yoga Mat", "коврик для йоги", "ヨガマット", "Yogamatte", "tapis de yoga", "سجادة يوغا"),
    "帐篷": _row("Tent", "палатка", "テント", "Zelt", "tente", "خيمة"),
    "收纳盒": _row("Storage Box", "органайзер", "収納ボックス", "Aufbewahrungsbox", "boîte de rangement", "صندوق تخزين"),
    "化妆镜": _row("Vanity Mirror", "зеркало для макияжа", "メイクミラー", "Kosmetikspiegel", "miroir de maquillage", "مرآة مكياج"),
    "精华液": _row("Serum", "сыворотка", "美容液", "Serum", "sérum", "سيروم"),
    "面霜": _row("Face Cream", "крем для лица", "フェイスクリーム", "Gesichtscreme", "crème visage", "كريم وجه"),
    "香水": _row("Perfume", "парфюм", "香水", "Parfüm", "parfum", "عطر"),
    "宠物窝": _row("Pet Bed", "лежанка для питомца", "ペットベッド", "Haustierbett", "panier pour animal", "سرير للحيوانات"),
    "磨芯": _row("Burr Core", "жернова", "挽き刃", "Mahlwerk", "meule", "قلب الطحن"),
    "机身": _row("Body", "корпус", "ボディ", "Gehäuse", "corps", "الهيكل"),
    "手柄": _row("Handle", "рукоятка", "ハンドル", "Griff", "poignée", "مقبض"),
    "底座": _row("Base", "основание", "ベース", "Basis", "base", "قاعدة"),
    "滤网": _row("Filter Mesh", "фильтр", "フィルター", "Filter", "filtre", "فلتر"),
    "刀头": _row("Blade Head", "блок лезвий", "ブレード", "Scherkopf", "tête de coupe", "رأس الشفرة"),
    "屏幕": _row("Display", "экран", "ディスプレイ", "Display", "écran", "شاشة"),
    "电池": _row("Battery", "батарея", "バッテリー", "Akku", "batterie", "بطارية"),
    "礼盒": _row("Gift Box", "подарочный набор", "ギフトボックス", "Geschenkbox", "coffret cadeau", "صندوق هدايا"),
    "套装": _row("Kit", "комплект", "セット", "Set", "coffret", "طقم"),
    # --- 材质与工艺 ---
    "航空铝": _row("Aerospace Aluminum", "авиационный алюминий", "航空アルミ", "Luftfahrt-Aluminium", "aluminium aéronautique", "ألمنيوم الطيران"),
    "铝合金": _row("Aluminum Alloy", "алюминиевый сплав", "アルミ合金", "Aluminiumlegierung", "alliage d'aluminium", "سبيكة ألمنيوم"),
    "钛合金": _row("Titanium Alloy", "титановый сплав", "チタン合金", "Titanlegierung", "alliage de titane", "سبيكة تيتانيوم"),
    "304不锈钢": _row("304 Stainless Steel", "нержавеющая сталь 304", "304ステンレス", "304 Edelstahl", "acier inox 304", "فولاذ مقاوم للصدأ 304"),
    "316不锈钢": _row("316 Stainless Steel", "нержавеющая сталь 316", "316ステンレス", "316 Edelstahl", "acier inox 316", "فولاذ مقاوم للصدأ 316"),
    "不锈钢": _row("Stainless Steel", "нержавеющая сталь", "ステンレス", "Edelstahl", "acier inoxydable", "فولاذ مقاوم للصدأ"),
    "高硼硅玻璃": _row("Borosilicate Glass", "боросиликатное стекло", "耐熱ガラス", "Borosilikatglas", "verre borosilicate", "زجاج بوروسيليكات"),
    "陶瓷": _row("Ceramic", "керамика", "セラミック", "Keramik", "céramique", "سيراميك"),
    "玻璃": _row("Glass", "стекло", "ガラス", "Glas", "verre", "زجاج"),
    "食品级硅胶": _row("Food-Grade Silicone", "пищевой силикон", "食品グレードシリコン", "Lebensmittelsilikon", "silicone alimentaire", "سيليكون غذائي"),
    "硅胶": _row("Silicone", "силикон", "シリコン", "Silikon", "silicone", "سيليكون"),
    "头层牛皮": _row("Full-Grain Leather", "натуральная кожа", "本革", "Vollnarbenleder", "cuir pleine fleur", "جلد طبيعي فاخر"),
    "真皮": _row("Genuine Leather", "натуральная кожа", "本革", "Echtleder", "cuir véritable", "جلد طبيعي"),
    "纯棉": _row("100% Cotton", "100% хлопок", "綿100%", "100% Baumwolle", "100% coton", "قطن صافي"),
    "碳纤维": _row("Carbon Fiber", "углеволокно", "カーボンファイバー", "Carbonfaser", "fibre de carbone", "ألياف الكربون"),
    "胡桃木": _row("Walnut Wood", "ореховое дерево", "ウォールナット", "Walnussholz", "bois de noyer", "خشب الجوز"),
    "实木": _row("Solid Wood", "массив дерева", "天然木", "Massivholz", "bois massif", "خشب طبيعي"),
    "磨砂": _row("Matte Frosted", "матовый", "マット仕上げ", "Mattiert", "fini mat", "ملمس مطفي"),
    "哑光": _row("Matte", "матовый", "マット", "Matt", "mat", "مطفي"),
    "金属": _row("Metal", "металл", "メタル", "Metall", "métal", "معدن"),
    "材质": _row("Material", "материал", "素材", "Material", "matériau", "خامة"),
    "工艺": _row("Craftsmanship", "исполнение", "仕上げ", "Verarbeitung", "finition", "حرفية"),
    "结构": _row("Structure", "конструкция", "構造", "Struktur", "structure", "بنية"),
    # --- 核心特性与形容词 ---
    "手摇": _row("Manual", "ручной", "手挽き", "Hand-", "manuel", "يدوي"),
    "手冲": _row("Pour-Over", "пуровер", "ハンドドリップ", "Pour-Over", "pour-over", "تقطير يدوي"),
    "意式": _row("Espresso", "эспрессо", "エスプレッソ", "Espresso", "espresso", "إسبريسو"),
    "电动": _row("Electric", "электрический", "電動", "elektrisch", "électrique", "كهربائي"),
    "升级款": _row("Upgraded Edition", "обновлённая версия", "アップグレード版", "Upgrade-Version", "version améliorée", "إصدار مطوّر"),
    "旗舰款": _row("Flagship Edition", "флагманская версия", "フラッグシップ版", "Flaggschiff-Version", "édition phare", "إصدار رائد"),
    "旗舰版": _row("Flagship Edition", "флагманская версия", "フラッグシップ版", "Flaggschiff-Edition", "édition phare", "الإصدار الرائد"),
    "专业版": _row("Pro Edition", "версия Pro", "プロ版", "Pro-Version", "édition Pro", "إصدار احترافي"),
    "便携款": _row("Portable Edition", "портативная версия", "携帯モデル", "Kompakt-Edition", "format nomade", "إصدار محمول"),
    "礼盒装": _row("Gift Box Edition", "подарочное издание", "ギフト仕様", "Geschenkset", "coffret cadeau", "عبوة هدايا"),
    "便携": _row("Portable", "портативный", "携帯", "tragbar", "portable", "محمول"),
    "迷你": _row("Mini", "мини", "ミニ", "Mini", "mini", "صغير"),
    "超薄": _row("Ultra-Slim", "ультратонкий", "超薄型", "ultradünn", "ultra-fin", "فائق النحافة"),
    "轻量化": _row("Lightweight", "облегчённый", "軽量設計", "Leichtbau", "allégé", "خفيف الوزن"),
    "轻巧": _row("Compact & Light", "лёгкий", "軽量", "leicht", "léger", "خفيف"),
    "轻至": _row("Only", "всего", "わずか", "nur", "seulement", "بوزن فقط"),
    "折叠": _row("Foldable", "складной", "折りたたみ", "faltbar", "pliable", "قابل للطي"),
    "可拆卸": _row("Detachable", "съёмный", "分解可能", "abnehmbar", "détachable", "قابل للفك"),
    "可水洗": _row("Washable", "моющийся", "水洗い可能", "abwaschbar", "lavable", "قابل للغسل"),
    "可冲洗": _row("Rinse-Safe", "можно мыть водой", "丸洗い可能", "abspülbar", "rinçable à l'eau", "قابل للشطف"),
    "防水": _row("Waterproof", "водонепроницаемый", "防水", "wasserdicht", "étanche", "مقاوم للماء"),
    "防尘": _row("Dustproof", "пылезащитный", "防塵", "staubdicht", "anti-poussière", "مقاوم للغبار"),
    "防摔": _row("Drop-Resistant", "ударопрочный", "耐衝撃", "stoßfest", "antichoc", "مقاوم للسقوط"),
    "防滑": _row("Non-Slip", "нескользящий", "滑り止め", "rutschfest", "antidérapant", "مانع للانزلاق"),
    "防漏": _row("Leak-Proof", "герметичный", "漏れ防止", "auslaufsicher", "anti-fuite", "مانع للتسرب"),
    "耐高温": _row("Heat-Resistant", "термостойкий", "耐熱", "hitzebeständig", "résistant à la chaleur", "مقاوم للحرارة"),
    "耐磨": _row("Wear-Resistant", "износостойкий", "耐摩耗", "verschleißfest", "résistant à l'usure", "مقاوم للتآكل"),
    "静音": _row("Quiet", "бесшумный", "静音", "leise", "silencieux", "هادئ"),
    "低噪": _row("Low-Noise", "низкий шум", "低騒音", "geräuscharm", "faible bruit", "ضوضاء منخفضة"),
    "高清": _row("HD", "HD", "高画質", "HD", "HD", "عالي الدقة"),
    "超清": _row("Ultra-HD", "Ultra-HD", "超高精細", "Ultra-HD", "Ultra-HD", "فائق الدقة"),
    "极速": _row("Ultra-Fast", "сверхбыстрый", "超高速", "ultraschnell", "ultra-rapide", "فائق السرعة"),
    "快充": _row("Fast Charge", "быстрая зарядка", "急速充電", "Schnellladung", "charge rapide", "شحن سريع"),
    "无线": _row("Wireless", "беспроводной", "ワイヤレス", "kabellos", "sans fil", "لاسلكي"),
    "蓝牙": _row("Bluetooth", "Bluetooth", "Bluetooth", "Bluetooth", "Bluetooth", "بلوتوث"),
    "智能": _row("Smart", "умный", "スマート", "smart", "intelligent", "ذكي"),
    "自动": _row("Automatic", "автоматический", "自動", "automatisch", "automatique", "تلقائي"),
    "恒温": _row("Constant Temp", "постоянная температура", "恒温", "Konstanttemperatur", "température constante", "حرارة ثابتة"),
    "精密": _row("Precision", "прецизионный", "精密", "Präzisions-", "de précision", "دقيق"),
    "精调": _row("Precision Adjust", "точная настройка", "精密調整", "Feinjustierung", "réglage précis", "ضبط دقيق"),
    "微调": _row("Fine-Tune", "микронастройка", "微調整", "Feinabstimmung", "réglage fin", "ضبط ناعم"),
    "高效": _row("High-Efficiency", "высокоэффективный", "高効率", "hocheffizient", "haute efficacité", "عالي الكفاءة"),
    "节能": _row("Energy-Saving", "энергосберегающий", "省エネ", "energiesparend", "économe en énergie", "موفر للطاقة"),
    "环保": _row("Eco-Friendly", "экологичный", "エコ", "umweltfreundlich", "écologique", "صديق للبيئة"),
    "安全": _row("Safe", "безопасный", "安全", "sicher", "sûr", "آمن"),
    "食品级": _row("Food-Grade", "пищевой", "食品グレード", "lebensmittelecht", "qualité alimentaire", "آمن غذائياً"),
    "耐用": _row("Durable", "долговечный", "高耐久", "langlebig", "durable", "متين"),
    "持久": _row("Long-Lasting", "стойкий", "長持ち", "langanhaltend", "longue tenue", "طويل الأمد"),
    "强力": _row("Powerful", "мощный", "強力", "leistungsstark", "puissant", "قوي"),
    "细腻": _row("Fine & Smooth", "тонкий", "繊細", "fein", "fin", "ناعم ودقيق"),
    "均匀": _row("Uniform", "равномерный", "均一", "gleichmäßig", "homogène", "متجانس"),
    "舒适": _row("Comfortable", "комфортный", "快適", "komfortabel", "confortable", "مريح"),
    "透气": _row("Breathable", "дышащий", "通気性", "atmungsaktiv", "respirant", "مسامي"),
    "保暖": _row("Thermal Warm", "тёплый", "保温", "wärmend", "chaud", "دافئ"),
    "亲肤": _row("Skin-Friendly", "приятный к коже", "肌に優しい", "hautfreundlich", "doux pour la peau", "لطيف على البشرة"),
    "极简": _row("Minimalist", "минималистичный", "ミニマル", "minimalistisch", "minimaliste", "بسيط"),
    "轻奢": _row("Luxury", "премиум", "ラグジュアリー", "Luxus", "luxe", "فاخر"),
    "复古": _row("Vintage", "винтажный", "ヴィンテージ", "Vintage", "vintage", "كلاسيكي"),
    "户外": _row("Outdoor", "для улицы", "アウトドア", "Outdoor", "extérieur", "خارجي"),
    "居家": _row("Home", "для дома", "ホーム", "Zuhause", "maison", "منزلي"),
    "办公": _row("Office", "для офиса", "オフィス", "Büro", "bureau", "مكتبي"),
    "桌面": _row("Desktop", "настольный", "デスク", "Schreibtisch", "bureau", "سطح المكتب"),
    "旅行": _row("Travel", "для путешествий", "トラベル", "Reise", "voyage", "سفر"),
    "随行": _row("On-the-Go", "в дорогу", "持ち運び", "unterwegs", "nomade", "للتنقل"),
    "专业": _row("Pro", "профессиональный", "プロ仕様", "Profi", "professionnel", "احترافي"),
    "经典": _row("Classic", "классический", "クラシック", "Klassisch", "classique", "كلاسيكي"),
    "限量": _row("Limited Edition", "лимитированный", "限定", "limitiert", "édition limitée", "إصدار محدود"),
    "首发": _row("First Launch", "премьера", "先行発売", "Premiere", "avant-première", "إطلاق أول"),
    "热销": _row("Best-Selling", "хит продаж", "人気", "Bestseller", "très vendu", "الأكثر مبيعاً"),
    "爆款": _row("Bestseller", "хит продаж", "ヒット商品", "Bestseller", "best-seller", "الأكثر مبيعاً"),
    "旗舰": _row("Flagship", "флагманский", "フラッグシップ", "Flaggschiff", "phare", "رائد"),
    "新品": _row("New Arrival", "новинка", "新作", "Neuheit", "nouveauté", "وصل حديثاً"),
    "高点击": _row("High-CTR", "высокий CTR", "高クリック率", "klickstark", "fort CTR", "نقر مرتفع"),
    "跨境": _row("Cross-Border", "международный", "越境", "grenzüberschreitend", "international", "عابر للحدود"),
    "限时": _row("Limited-Time", "ограниченно", "期間限定", "zeitlich begrenzt", "durée limitée", "لفترة محدودة"),
    "直降": _row("Price Drop", "снижение цены", "値下げ", "Preissenkung", "remise directe", "تخفيض مباشر"),
    "特惠": _row("Special Offer", "спеццена", "特価", "Sonderpreis", "offre spéciale", "عرض خاص"),
    "包邮": _row("Free Shipping", "бесплатная доставка", "送料無料", "kostenloser Versand", "livraison gratuite", "شحن مجاني"),
    "正品": _row("Authentic", "оригинал", "正規品", "Original", "authentique", "أصلي"),
    "现货": _row("In Stock", "в наличии", "在庫あり", "auf Lager", "en stock", "متوفر"),
    "续航": _row("Battery Life", "автономность", "バッテリー持続", "Akkulaufzeit", "autonomie", "عمر البطارية"),
    "充电": _row("Charging", "зарядка", "充電", "Laden", "charge", "شحن"),
    "质保": _row("Warranty", "гарантия", "保証", "Garantie", "garantie", "ضمان"),
    "优惠": _row("Discount", "скидка", "割引", "Rabatt", "remise", "خصم"),
    "折扣": _row("Off", "скидка", "オフ", "Rabatt", "réduction", "خصم"),
    "升级": _row("Upgraded", "обновлённый", "アップグレード", "verbessert", "amélioré", "مطوّر"),
    "加强": _row("Reinforced", "усиленный", "強化", "verstärkt", "renforcé", "مقوّى"),
    "加厚": _row("Thickened", "утолщённый", "厚手", "verstärkt", "épaissi", "سميك"),
    "精致": _row("Refined", "изысканный", "精巧", "fein", "raffiné", "أنيق"),
    "精工": _row("Precision-Made", "прецизионный", "精巧な", "präzisionsgefertigt", "de précision", "متقن الصنع"),
    "品质": _row("Quality", "качество", "品質", "Qualität", "qualité", "جودة"),
    "体验": _row("Experience", "опыт", "体験", "Erlebnis", "expérience", "تجربة"),
    "设计": _row("Design", "дизайн", "デザイン", "Design", "design", "تصميم"),
    "颜值": _row("Aesthetics", "эстетика", "デザイン性", "Ästhetik", "esthétique", "أناقة"),
    "示例": _row("Demo", "демо", "サンプル", "Demo", "démo", "تجريبي"),
    "主图": _row("Hero Image", "главное фото", "メイン画像", "Hauptbild", "image principale", "صورة رئيسية"),
    "详情": _row("Detail", "детали", "詳細", "Detail", "détail", "تفاصيل"),
    "卖点": _row("Selling Point", "преимущество", "訴求点", "Verkaufsargument", "argument", "نقطة بيع"),
    "场景": _row("Scene", "сцена", "シーン", "Szene", "scène", "مشهد"),
    "细节": _row("Details", "детали", "ディテール", "Details", "détails", "تفاصيل"),
    "陈列": _row("Display", "выкладка", "ディスプレイ", "Präsentation", "présentation", "عرض"),
    "光影": _row("Lighting", "свет и тень", "光影", "Lichtspiel", "jeux de lumière", "إضاءة وظلال"),
    "推近": _row("Push-In", "наезд", "プッシュイン", "Heranfahren", "travelling avant", "تقريب"),
    "环绕": _row("Orbit", "облёт", "オービット", "Umkreisen", "orbite", "دوران"),
    "主场景": _row("Main Scene", "главная сцена", "メインシーン", "Hauptszene", "scène principale", "المشهد الرئيسي"),
    "双击": _row("Double-Click", "дважды нажмите", "ダブルクリック", "Doppelklick", "double-cliquez", "انقر مرتين"),
    "画布": _row("Canvas", "холст", "キャンバス", "Leinwand", "toile", "اللوحة"),
    "文字": _row("Text", "текст", "テキスト", "Text", "texte", "نص"),
    "直接": _row("Directly", "напрямую", "直接", "direkt", "directement", "مباشرة"),
    "修改": _row("Edit", "изменить", "編集", "bearbeiten", "modifier", "تعديل"),
    "研磨": _row("Grinding", "помол", "挽き", "Mahlen", "mouture", "طحن"),
    "萃取": _row("Extraction", "экстракция", "抽出", "Extraktion", "extraction", "استخلاص"),
    "保温": _row("Heat Retention", "сохранение тепла", "保温", "Warmhaltung", "maintien au chaud", "حفظ الحرارة"),
    "保冷": _row("Cold Retention", "сохранение холода", "保冷", "Kalthaltung", "maintien au froid", "حفظ البرودة"),
    "保鲜": _row("Freshness", "свежесть", "鮮度保持", "Frische", "fraîcheur", "حفظ الطزاجة"),
    "杀菌": _row("Sterilizing", "стерилизация", "除菌", "Sterilisation", "stérilisation", "تعقيم"),
    "净化": _row("Purifying", "очистка", "浄化", "Reinigung", "purification", "تنقية"),
    "收纳": _row("Storage", "хранение", "収納", "Aufbewahrung", "rangement", "تنظيم"),
    "防烫": _row("Anti-Scald", "защита от ожогов", "火傷防止", "Verbrühungsschutz", "anti-brûlure", "مقاوم للحرارة"),
    "磁吸": _row("Magnetic", "магнитный", "マグネット", "magnetisch", "magnétique", "مغناطيسي"),
    "全自动": _row("Fully Automatic", "полностью автоматический", "全自動", "vollautomatisch", "entièrement automatique", "أوتوماتيكي بالكامل"),
    "大容量": _row("Large Capacity", "большой объём", "大容量", "großes Fassungsvermögen", "grande capacité", "سعة كبيرة"),
    "高颜值": _row("Sleek Design", "стильный дизайн", "高デザイン性", "stilvolles Design", "design élégant", "تصميم أنيق"),
    "高性价比": _row("Great Value", "отличная цена", "高コスパ", "Top-Preis-Leistung", "excellent rapport qualité-prix", "قيمة رائعة"),
    "官方直营": _row("Official Store", "официальный магазин", "公式直営", "Offizieller Shop", "boutique officielle", "المتجر الرسمي"),
    "品质优选": _row("Quality Pick", "выбор качества", "厳選品質", "Qualitätswahl", "sélection qualité", "اختيار الجودة"),
    "全球购": _row("Global Shop", "мировые товары", "グローバル通販", "Global-Shop", "achat international", "تسوق عالمي"),
    "满减": _row("Spend & Save", "скидка от суммы", "まとめ買い割", "Staffelrabatt", "remise par palier", "وفر أكثر عند الشراء"),
    "立减": _row("Instant Off", "мгновенная скидка", "即時割引", "Sofortrabatt", "réduction immédiate", "خصم فوري"),
    "赠品": _row("Free Gift", "подарок", "特典ギフト", "Gratis-Geschenk", "cadeau offert", "هدية مجانية"),
    "推荐": _row("Recommended", "рекомендуем", "おすすめ", "Empfohlen", "recommandé", "موصى به"),
    "精选": _row("Selected", "избранное", "厳選", "Ausgewählt", "sélectionné", "مختار"),
    "严选": _row("Curated", "тщательный отбор", "厳選", "kuratiert", "sélection stricte", "منتقى بعناية"),
    "优选": _row("Preferred", "лучший выбор", "おすすめ", "bevorzugt", "privilégié", "مفضل"),
    "一键": _row("One-Click", "в один клик", "ワンクリック", "Ein-Klick", "en un clic", "بنقرة واحدة"),
    "成图": _row("Render", "генерация", "画像生成", "Rendering", "rendu", "توليد"),
    "产品": _row("Product", "товар", "製品", "Produkt", "produit", "منتج"),
    "商品": _row("Product", "товар", "商品", "Produkt", "produit", "منتج"),
    "品牌": _row("Brand", "бренд", "ブランド", "Marke", "marque", "علامة تجارية"),
    "精准": _row("Precision", "точный", "精密", "präzise", "précis", "دقيق"),
    "精确": _row("Accurate", "точный", "精確", "exakt", "exact", "دقيق"),
    "磨芯": _row("Burr Core", "жернова", "挽き刃", "Mahlwerk", "meule", "قلب الطحن"),
    "手冲": _row("Pour-Over", "пуровер", "ハンドドリップ", "Pour-Over", "pour-over", "تقطير يدوي"),
    "刻度": _row("Dial Scale", "шкала", "目盛り", "Skala", "graduation", "تدريج"),
    "防滑": _row("Non-Slip", "противоскользящий", "滑り止め", "rutschfest", "antidérapant", "مضاد للانزلاق"),
    "静音": _row("Quiet", "тихий", "静音", "leise", "silencieux", "هادئ"),
    "礼盒": _row("Gift Box", "подарочная коробка", "ギフトボックス", "Geschenkbox", "coffret cadeau", "صندوق هدايا"),
    "套装": _row("Set", "набор", "セット", "Set", "coffret", "طقم"),
    "实拍": _row("Real Shot", "реальное фото", "実写", "Originalfoto", "photo réelle", "تصوير حقيقي"),
    "耐用": _row("Durable", "прочный", "高耐久", "langlebig", "durable", "متين"),
}

# 构建统一精准索引（支持任意语言反向查回中文或互译）
_FULL_PHRASE_MAP: dict[str, dict[str, str]] = {}
for _zh_key, _langs in PHRASES.items():
    merged = {"zh": _zh_key, **_langs, **_EXTRA.get(_zh_key, {})}
    _FULL_PHRASE_MAP[_zh_key] = merged
for _zh_key, _langs in E_COMMERCE_PHRASES.items():
    if _zh_key not in _FULL_PHRASE_MAP:
        _FULL_PHRASE_MAP[_zh_key] = {"zh": _zh_key, **_langs}

_INDEX: dict[str, dict[str, str]] = {}
_INDEX_LOWER: dict[str, dict[str, str]] = {}
for _row_data in _FULL_PHRASE_MAP.values():
    for _val in _row_data.values():
        _clean_v = _val.strip()
        if _clean_v:
            _INDEX[_clean_v] = _row_data
            _INDEX_LOWER[_clean_v.lower()] = _row_data

# 将所有词条合并用于最长匹配分词（按中文键长度降序）
_COMBINED_ZH_TERMS: dict[str, dict[str, str]] = {}
for _k, _v in _FULL_PHRASE_MAP.items():
    _COMBINED_ZH_TERMS[_k] = _v
for _k, _v in TERM_LEXICON.items():
    if _k not in _COMBINED_ZH_TERMS:
        _COMBINED_ZH_TERMS[_k] = {"zh": _k, **_v}

_SORTED_ZH_KEYS: list[str] = sorted(_COMBINED_ZH_TERMS.keys(), key=len, reverse=True)
_ZH_BY_FIRST_CHAR: dict[str, list[str]] = {}
for _k in _SORTED_ZH_KEYS:
    if _k:
        _ZH_BY_FIRST_CHAR.setdefault(_k[0], []).append(_k)

# 反向英文→中文短语词典（供 en -> zh 离线回译）
_EN_TO_ZH: dict[str, str] = {}
for _zh_k, _entry in _COMBINED_ZH_TERMS.items():
    _en_v = _entry.get("en", "").strip().lower()
    if _en_v and _en_v not in _EN_TO_ZH:
        _EN_TO_ZH[_en_v] = _zh_k

_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_CLAUSE_SPLIT_RE = re.compile(r"(\s*[·•|｜/—–\n，,；;：:]\s*)")
_NUM_UNIT_RE = re.compile(
    r"^(\d+(?:\.\d+)?)\s*(档|小时|分钟|秒|天|年|月|折|件|套|色|级|倍|层|克|千克|毫升|升|毫米|厘米|米|瓦|伏|毫安|度)"
)
_ALNUM_TOKEN_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._%°+\-:/]*")

_UNIT_LABELS: dict[str, dict[str, str]] = {
    "档": _row("-Step", " ступеней", "段階", " Stufen", " niveaux", " درجة", "档"),
    "小时": _row(" Hours", " ч", "時間", " Std.", " h", " ساعة", "小时"),
    "分钟": _row(" Min", " мин", "分", " Min.", " min", " دقيقة", "分钟"),
    "秒": _row("s", " сек", "秒", " Sek.", " s", " ث", "秒"),
    "天": _row(" Days", " дн.", "日間", " Tage", " jours", " أيام", "天"),
    "年": _row("-Year", " г.", "年", " Jahre", " ans", " سنوات", "年"),
    "月": _row(" Months", " мес.", "ヶ月", " Monate", " mois", " أشهر", "月"),
    "件": _row(" Pcs", " шт.", "点", " Stk.", " pcs", " قطع", "件"),
    "套": _row(" Sets", " компл.", "セット", " Sets", " sets", " أطقم", "套"),
    "色": _row(" Colors", " цветов", "色", " Farben", " couleurs", " ألوان", "色"),
    "级": _row("-Level", " ур.", "レベル", "-Stufe", " niveaux", " مستوى", "级"),
    "倍": _row("x", "x", "倍", "x", "x", "×", "倍"),
    "层": _row("-Layer", " сл.", "層", "-lagig", " couches", " طبقات", "层"),
    "克": _row("g", " г", "g", " g", " g", " جم", "克"),
    "千克": _row("kg", " кг", "kg", " kg", " kg", " كجم", "千克"),
    "毫升": _row("ml", " мл", "ml", " ml", " ml", " مل", "毫升"),
    "升": _row("L", " л", "L", " L", " L", " لتر", "升"),
    "毫米": _row("mm", " мм", "mm", " mm", " mm", " مم", "毫米"),
    "厘米": _row("cm", " см", "cm", " cm", " cm", " سم", "厘米"),
    "米": _row("m", " м", "m", " m", " m", " م", "米"),
    "瓦": _row("W", " Вт", "W", " W", " W", " واط", "瓦"),
    "伏": _row("V", " В", "V", " V", " V", " فولت", "伏"),
    "毫安": _row("mAh", " мАч", "mAh", " mAh", " mAh", " مللي أمبير", "毫安"),
    "度": _row("°", "°", "度", "°", "°", "°", "度"),
}


def _format_discount_zhe(raw_num: str, lang: Locale) -> str:
    try:
        zhe = float(raw_num)
    except ValueError:
        return f"{raw_num}折"
    if 0 < zhe < 10:
        pct = round((10.0 - zhe) * 10)
        if lang == "en":
            return f"{pct}% OFF"
        if lang == "ru":
            return f"Скидка {pct}%"
        if lang == "ja":
            return f"{pct}%オフ"
        if lang == "de":
            return f"{pct}% Rabatt"
        if lang == "fr":
            return f"-{pct}%"
        if lang == "ar":
            return f"خصم {pct}%"
    return f"{raw_num}折"


def _format_num_unit(num: str, unit: str, lang: Locale) -> str:
    if unit == "折":
        return _format_discount_zhe(num, lang)
    suffix = _UNIT_LABELS.get(unit, {}).get(lang)
    if suffix is None:
        return f"{num}{unit}"
    return f"{num}{suffix}"


def _join_tokens(tokens: list[str], lang: Locale) -> str:
    cleaned = [tok.strip() for tok in tokens if tok and tok.strip()]
    if not cleaned:
        return ""
    if lang == "ja":
        out = cleaned[0]
        for tok in cleaned[1:]:
            if out[-1].isascii() and out[-1].isalnum() and tok[0].isascii() and tok[0].isalnum():
                out += " " + tok
            else:
                out += tok
        return out
    if lang == "zh":
        out = cleaned[0]
        for tok in cleaned[1:]:
            if out[-1].isascii() and tok[0].isascii():
                out += " " + tok
            else:
                out += tok
        return out
    return " ".join(cleaned)


def _localize_separator(sep: str, lang: Locale) -> str:
    core = sep.strip()
    if "\n" in sep:
        return "\n"
    if core in {"·", "•"}:
        return "・" if lang == "ja" else " · "
    if core in {"|", "｜"}:
        return " | "
    if core == "/":
        return " / "
    if core in {"，", ","}:
        return "、" if lang in {"zh", "ja"} else ", "
    if core in {"；", ";"}:
        return "；" if lang in {"zh", "ja"} else "; "
    if core in {"：", ":"}:
        return "：" if lang in {"zh", "ja"} else ": "
    if core in {"—", "–"}:
        return " — "
    return sep


def _translate_clause(clause: str, lang: Locale) -> tuple[str, bool]:
    stripped = clause.strip()
    if not stripped:
        return clause, False

    exact = _INDEX.get(stripped) or _INDEX_LOWER.get(stripped.lower())
    if exact and lang in exact:
        target_text = exact[lang]
        return target_text, target_text != stripped

    if lang == "zh":
        # 尝试英文词元回译中文
        if stripped.lower() in _EN_TO_ZH:
            return _EN_TO_ZH[stripped.lower()], True
        return stripped, False

    total_cjk = len(_CJK_RE.findall(stripped))
    if total_cjk == 0:
        return stripped, False

    tokens: list[str] = []
    matched_cjk = 0
    pos = 0
    length = len(stripped)

    while pos < length:
        ch = stripped[pos]
        if ch.isspace():
            pos += 1
            continue

        # 1. 数字 + 中文单位（如 36档 / 24小时 / 8.5折）
        num_match = _NUM_UNIT_RE.match(stripped[pos:])
        if num_match:
            num_str, unit_str = num_match.group(1), num_match.group(2)
            tokens.append(_format_num_unit(num_str, unit_str, lang))
            matched_cjk += len(unit_str)
            pos += num_match.end()
            continue

        # 2. 最长匹配中文词条（短语优先于单词）
        matched_key = None
        for cand in _ZH_BY_FIRST_CHAR.get(ch, ()):
            if stripped.startswith(cand, pos):
                matched_key = cand
                break
        if matched_key is not None:
            entry = _COMBINED_ZH_TERMS[matched_key]
            translated_piece = entry.get(lang) or entry.get("en") or matched_key
            tokens.append(translated_piece)
            matched_cjk += len(_CJK_RE.findall(matched_key))
            pos += len(matched_key)
            continue

        # 3. 英文/数字/规格编号（IPX7 / 350g / 4K / 5200K / 3:4 等原样保留）
        alnum = _ALNUM_TOKEN_RE.match(stripped[pos:])
        if alnum:
            tokens.append(alnum.group(0))
            pos += alnum.end()
            continue

        # 4. 轻连接助词（的/与/和/及/可/带/配）在目标外语中可省略或转连接词
        if ch in {"的", "之"}:
            pos += 1
            continue
        if ch in {"与", "和", "及", "、"}:
            conj = {
                "en": "&",
                "ru": "и",
                "ja": "・",
                "de": "&",
                "fr": "et",
                "ar": "و",
            }.get(lang, "&")
            tokens.append(conj)
            matched_cjk += 1
            pos += 1
            continue

        # 未命中的中文字符保留原字
        tokens.append(ch)
        pos += 1

    # 覆盖率守卫：避免对完全未知的中文字符串（如 "未知文案"）做残缺拼接
    if matched_cjk == 0 or (matched_cjk / float(total_cjk)) < 0.5:
        return stripped, False

    assembled = _join_tokens(tokens, lang)
    if not assembled or assembled == stripped:
        return stripped, False
    return assembled, True


def offline_translate_with_meta(text: str, lang: Locale) -> tuple[str, bool]:
    """离线翻译单条文本，返回 (译文, 是否实际发生翻译)。"""
    raw = str(text or "")
    stripped = raw.strip()
    if not stripped:
        return raw, False

    # 1. 整句精确命中（覆盖所有历史 PHRASES 与演示短语）
    exact = _INDEX.get(stripped) or _INDEX_LOWER.get(stripped.lower())
    if exact and lang in exact:
        target_val = exact[lang]
        return target_val, target_val != stripped

    # 2. 按常见分句标点（· / | / ， / ： / 换行）拆分逐段翻译
    parts = _CLAUSE_SPLIT_RE.split(stripped)
    if len(parts) == 1:
        return _translate_clause(stripped, lang)

    out_parts: list[str] = []
    any_translated = False
    for idx, part in enumerate(parts):
        if idx % 2 == 1:
            out_parts.append(_localize_separator(part, lang))
        else:
            tr, did = _translate_clause(part, lang)
            out_parts.append(tr)
            if did:
                any_translated = True

    if not any_translated:
        return raw, False
    result = "".join(out_parts).strip()
    return result, result != stripped


def offline_translate(text: str, lang: Locale) -> str:
    """离线翻译单条文本（保持既有函数签名与返回值兼容）。"""
    translated, _ = offline_translate_with_meta(text, lang)
    return translated


def _provider_ready() -> bool:
    """每次调用动态读取配置；明确识别 offline 模式，绝不误用旧缓存或错误回落 Gemini。"""
    cfg = _current_settings()
    provider = str(getattr(cfg, "vlm_provider", "offline") or "offline").strip().lower()
    if provider in {"", "offline", "none"}:
        return False
    if provider == "local":
        return bool(str(getattr(cfg, "local_vlm_base_url", "") or "").strip()) and bool(
            str(getattr(cfg, "local_vlm_model", "") or "").strip()
        )
    if provider == "openai":
        return usable_secret(str(getattr(cfg, "openai_api_key", "") or ""))
    if provider == "deepseek":
        return usable_secret(str(getattr(cfg, "deepseek_api_key", "") or ""))
    if provider == "gemini":
        return usable_secret(str(getattr(cfg, "gemini_api_key", "") or ""))
    return False


_LANG_NAMES: dict[str, str] = {
    "zh": "简体中文",
    "en": "English",
    "ja": "日本語",
    "de": "Deutsch",
    "fr": "Français",
    "ar": "العربية",
    "ru": "Русский",
}


async def _vlm_chat_json(instruction: str, user_prompt: str) -> dict[str, Any]:
    import httpx

    cfg = _current_settings()
    provider = str(getattr(cfg, "vlm_provider", "offline") or "offline").strip().lower()
    if provider in {"openai", "deepseek", "local"}:
        base_url = (
            cfg.deepseek_base_url
            if provider == "deepseek"
            else (
                cfg.local_vlm_base_url
                if provider == "local"
                else cfg.openai_base_url
            )
        )
        api_key = (
            cfg.deepseek_api_key
            if provider == "deepseek"
            else (
                cfg.local_vlm_api_key
                if provider == "local"
                else cfg.openai_api_key
            )
        )
        model = (
            cfg.deepseek_qa_model
            if provider == "deepseek"
            else (
                cfg.local_vlm_qa_model
                if provider == "local"
                else cfg.openai_qa_model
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
                            {"role": "user", "content": user_prompt},
                        ],
                    },
                )
                resp.raise_for_status()
                raw = resp.json()["choices"][0]["message"]["content"]
    else:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=cfg.gemini_api_key)
        resp = await client.aio.models.generate_content(
            model=cfg.vlm_qa_model,
            contents=user_prompt,
            config=types.GenerateContentConfig(
                system_instruction=instruction,
                response_mime_type="application/json",
                temperature=0.2,
            ),
        )
        raw = resp.text or "{}"
    parsed = json.loads(raw)
    return parsed if isinstance(parsed, dict) else {}


async def _vlm_translate(title: str, sub: str, lang: Locale) -> tuple[str, str]:
    lang_name = _LANG_NAMES[lang]
    instruction = (
        "将电商海报标题与副标题译成目标语言，保留卖点语气，不要添加引号。"
        '只输出 JSON：{"title":"...","sub":"..."}'
    )
    user = f"目标语言：{lang_name}\n标题：{title}\n副标题：{sub}"
    data = await _vlm_chat_json(instruction, user)
    return str(data.get("title") or title), str(data.get("sub") or sub)


async def _vlm_translate_batch(
    items: list[str],
    lang: Locale,
    *,
    copy_style: str = "",
    product_context: str = "",
) -> list[str]:
    lang_name = _LANG_NAMES[lang]
    instruction = (
        "你是跨境电商视觉文案本地化专家。请将 JSON 数组 items 中的每一条画布文字逐一译为目标语言，"
        "保持卖点简洁有力、保留数字与规格单位，数组长度与顺序必须与输入完全一致，不要添加多余引号。"
        '只输出 JSON：{"items":["..."]}'
    )
    user_payload: dict[str, Any] = {
        "target_language": lang_name,
        "target_code": lang,
        "items": items,
    }
    if copy_style:
        user_payload["copy_style"] = copy_style
    if product_context:
        user_payload["product_context"] = product_context[:300]
    data = await _vlm_chat_json(instruction, json.dumps(user_payload, ensure_ascii=False))
    raw_items = data.get("items")
    if not isinstance(raw_items, list) or len(raw_items) != len(items):
        raise ValueError("VLM batch translation returned invalid items list")
    return [str(val if val is not None else orig) for val, orig in zip(raw_items, items)]


async def translate_text_items(
    items: list[str],
    lang: Locale,
    *,
    copy_style: str = "",
    product_context: str = "",
) -> dict[str, Any]:
    """批量翻译多条文本（优先在线 VLM，离线或失败时自动走跨境电商离线词库分词器）。"""
    if not items:
        return {
            "items": [],
            "item_translated": [],
            "translated": False,
            "engine": "vlm" if _provider_ready() else "offline_lexicon",
        }

    non_empty_indices = [i for i, text in enumerate(items) if str(text or "").strip()]
    if not non_empty_indices:
        return {
            "items": list(items),
            "item_translated": [False] * len(items),
            "translated": False,
            "engine": "offline_lexicon",
        }

    if _provider_ready():
        try:
            non_empty_inputs = [str(items[i]) for i in non_empty_indices]
            vlm_outputs = await _vlm_translate_batch(
                non_empty_inputs,
                lang,
                copy_style=copy_style,
                product_context=product_context,
            )
            merged = list(items)
            flags = [False] * len(items)
            for idx, translated_val in zip(non_empty_indices, vlm_outputs):
                orig = str(items[idx] or "")
                cleaned = translated_val.strip() or orig
                merged[idx] = cleaned
                flags[idx] = cleaned.strip() != orig.strip()
            return {
                "items": merged,
                "item_translated": flags,
                "translated": any(flags),
                "engine": "vlm",
            }
        except Exception:
            pass

    out_items: list[str] = []
    out_flags: list[bool] = []
    for raw in items:
        tr, did = offline_translate_with_meta(str(raw or ""), lang)
        out_items.append(tr)
        out_flags.append(did)
    return {
        "items": out_items,
        "item_translated": out_flags,
        "translated": any(out_flags),
        "engine": "offline_lexicon",
    }


async def translate_overlay_with_meta(
    title: str,
    sub: str,
    lang: Locale,
    *,
    copy_style: str = "",
    product_context: str = "",
) -> dict[str, Any]:
    """翻译主副标题并返回结构化元数据 `{title, sub, translated, engine}`。"""
    if _provider_ready():
        try:
            t_out, s_out = await _vlm_translate(title, sub, lang)
            changed = (t_out.strip() != title.strip()) or (s_out.strip() != sub.strip())
            return {
                "title": t_out,
                "sub": s_out,
                "translated": changed,
                "engine": "vlm",
            }
        except Exception:
            pass
    t_out, t_did = offline_translate_with_meta(title, lang)
    s_out, s_did = offline_translate_with_meta(sub, lang)
    return {
        "title": t_out,
        "sub": s_out,
        "translated": t_did or s_did,
        "engine": "offline_lexicon",
    }


async def translate_overlay(title: str, sub: str, lang: Locale) -> tuple[str, str]:
    """向后兼容的双返回值翻译入口。"""
    res = await translate_overlay_with_meta(title, sub, lang)
    return str(res["title"]), str(res["sub"])
