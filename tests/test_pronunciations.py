"""Spoken forms passed with --pronunciations: applied to the audio text only."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from screencast_narrator.merge import _load_pronunciations, _text_for_display, _text_for_tts


def _write(tmp_path: Path, content: dict) -> Path:
    file = tmp_path / "pronunciations.json"
    file.write_text(json.dumps(content), encoding="utf-8")
    return file


def test_spoken_form_replaces_the_word_in_the_audio_text():
    text = "I sign in to idpulse as the administrator."
    assert _text_for_tts(text, {"idpulse": "eye-dee-pulse"}) == "I sign in to eye-dee-pulse as the administrator."


def test_display_text_keeps_the_written_word():
    assert _text_for_display("idpulse saves the value.") == "idpulse saves the value."


def test_word_is_matched_without_regard_to_case():
    assert _text_for_tts("Idpulse saves. IDPULSE reads.", {"idpulse": "eye-dee-pulse"}) == "eye-dee-pulse saves. eye-dee-pulse reads."


def test_only_whole_words_are_replaced():
    assert _text_for_tts("the idpulse-Rolle of idpulses", {"idpulse": "eye-dee-pulse"}) == "the eye-dee-pulse-Rolle of idpulses"


def test_pronounced_tag_wins_over_the_list():
    text = '<pronounced as="I D pulse">idpulse</pronounced> and idpulse'
    assert _text_for_tts(text, {"idpulse": "eye-dee-pulse"}) == "I D pulse and eye-dee-pulse"


def test_spoken_form_is_inserted_literally():
    assert _text_for_tts("C++ and a.b", {"C++": r"C plus plus \1", "a.b": "a dot b"}) == r"C plus plus \1 and a dot b"


def test_without_a_list_the_text_is_unchanged():
    assert _text_for_tts("idpulse saves the value.") == "idpulse saves the value."


def test_load_returns_the_section_of_the_language(tmp_path: Path):
    file = _write(tmp_path, {"en": {"idpulse": "eye-dee-pulse"}, "de": {"idpulse": "Ei-Di-Pals"}})
    assert _load_pronunciations(file, "de") == {"idpulse": "Ei-Di-Pals"}


def test_load_without_a_section_for_the_language_is_empty(tmp_path: Path):
    file = _write(tmp_path, {"en": {"idpulse": "eye-dee-pulse"}})
    assert _load_pronunciations(file, "fr") == {}


def test_load_without_a_file_is_empty():
    assert _load_pronunciations(None, "en") == {}


def test_load_of_a_missing_file_fails(tmp_path: Path):
    with pytest.raises(FileNotFoundError):
        _load_pronunciations(tmp_path / "absent.json", "en")


def test_load_refuses_a_spoken_form_that_is_no_text(tmp_path: Path):
    file = _write(tmp_path, {"en": {"idpulse": 5}})
    with pytest.raises(ValueError, match="idpulse"):
        _load_pronunciations(file, "en")
