from app.services.prompt_rules import fix_lens


def test_main_drops_macro_and_adds_hero_lens():
    src = ("Commercial hero product photograph of scarf, 85mm f/2.8 macro, "
           "clean blurred negative space")
    out = fix_lens(src, "main")
    assert "85mm" not in out
    assert "macro" not in out.lower()
    assert "50mm" in out and "f/8" in out


def test_detail_keeps_macro_and_gets_100mm():
    src = "Extreme macro close-up of scarf surface, 85mm f/2.8"
    out = fix_lens(src, "detail")
    assert "100mm" in out
    assert "macro" in out.lower()


def test_scene_uses_35mm():
    out = fix_lens("Product on a wooden desk, 85mm f/1.4", "scene")
    assert "35mm" in out and "f/4" in out
    assert "85mm" not in out


def test_empty_prompt_passthrough():
    assert fix_lens("", "main") == ""
    assert fix_lens(None, "main") is None
