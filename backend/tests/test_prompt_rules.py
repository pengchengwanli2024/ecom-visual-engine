from app.services.prompt_rules import apply_composition_rules, fix_lens


def test_main_drops_macro_and_adds_hero_lens():
    src = (
        "Commercial hero product photograph of scarf, 85mm f/2.8 macro, "
        "clean blurred negative space"
    )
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


def test_main_left_safe_area_forces_empty_zone_and_placement():
    out = apply_composition_rules("hero shot of scarf", "main", "left")
    assert "left third" in out and "pure seamless studio background" in out
    assert "right two thirds" in out


def test_right_safe_area_names_product_placement():
    out = apply_composition_rules("scarf on a chair", "scene", "right")
    assert "right third" in out
    assert "left two thirds" in out


def test_top_safe_area():
    out = apply_composition_rules("scarf", "scene", "top")
    assert "top third" in out and "bottom two thirds" in out


def test_detail_is_untouched():
    src = "macro detail of wool texture"
    assert apply_composition_rules(src, "detail", "left") == src


def test_unknown_safe_area_is_untouched():
    src = "hero shot"
    assert apply_composition_rules(src, "main", "none") == src


def test_idempotent():
    once = apply_composition_rules("hero", "main", "left")
    twice = apply_composition_rules(once, "main", "left")
    assert once == twice


def test_combined_with_lens_fix():
    src = "hero shot, 85mm f/2.8 macro"
    out = apply_composition_rules(fix_lens(src, "main"), "main", "left")
    assert "85mm" not in out and "50mm" in out and "pure seamless studio background" in out
