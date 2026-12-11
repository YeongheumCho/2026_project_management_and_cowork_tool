"""B-117: 템플릿에서 추가한 검증 LEVEL 선택지(예: PHEV)도 저장된다."""
from .test_edit_version import env  # noqa: F401  (같은 테스트 환경 재사용)


def test_template_level_option_is_saved(env):
    client, ids = env
    r = client.put(f"/subprojects/{ids['sub']}", json={"verification_level": "PHEV"})
    assert r.status_code == 200, r.text
    assert r.json()["verification_level"] == "PHEV"


def test_default_level_still_saved(env):
    client, ids = env
    r = client.put(f"/subprojects/{ids['sub']}", json={"verification_level": "LV2"})
    assert r.status_code == 200, r.text
    assert r.json()["verification_level"] == "LV2"


def test_level_longer_than_column_is_rejected(env):
    client, ids = env
    r = client.put(f"/subprojects/{ids['sub']}", json={"verification_level": "L" * 21})
    assert r.status_code == 422
