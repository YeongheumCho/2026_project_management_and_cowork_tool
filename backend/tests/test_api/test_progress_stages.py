"""B-124: 진행률을 업무 단계별로 기록하고, 하위 프로젝트 진행률은 기록된 단계들의 평균."""
from .test_permissions import env  # noqa: F401  (담당자·관리자가 있는 테스트 환경 재사용)


def _log(client, sp_id, percent, stage=None):
    body = {"progress_percent": percent, "work_date": "2026-02-10"}
    if stage is not None:
        body["stage"] = stage
    r = client.post(f"/subprojects/{sp_id}/progress", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def _progress(client, sp_id):
    return client.get(f"/subprojects/{sp_id}").json()["progress"]


def test_untagged_logs_keep_previous_rule(env):
    client, state, ids = env
    state["user"] = "member"
    _log(client, ids["assigned"], 40)
    assert _progress(client, ids["assigned"]) == 40


def test_stage_logs_are_averaged(env):
    client, state, ids = env
    state["user"] = "member"
    saved = _log(client, ids["assigned"], 100, "first_verify")
    assert saved["stage"] == "first_verify"
    # InReview 를 시작하기 전에는 1차 검증 진행률이 곧 전체 진행률이다
    assert _progress(client, ids["assigned"]) == 100

    _log(client, ids["assigned"], 20, "inreview")
    assert _progress(client, ids["assigned"]) == 60

    summary = client.get(f"/subprojects/{ids['assigned']}/progress/summary").json()
    assert summary["progress"] == 60
    assert [(s["stage"], s["stage_label"], s["progress"]) for s in summary["stages"]] == [
        ("first_verify", "1차 검증", 100),
        ("inreview", "InReview", 20),
    ]


def test_each_stage_splits_between_its_own_people(env):
    client, state, ids = env
    state["user"] = "member"
    _log(client, ids["assigned"], 100, "first_verify")
    state["user"] = "admin"
    _log(client, ids["assigned"], 50, "inreview")
    # 1차 검증: 담당자 1명 100% → 100
    # InReview: 담당자 + 기록한 관리자 2명, 관리자 50% → 25
    assert _progress(client, ids["assigned"]) == 62.5


def test_unknown_stage_is_rejected(env):
    client, state, ids = env
    state["user"] = "member"
    r = client.post(
        f"/subprojects/{ids['assigned']}/progress",
        json={"progress_percent": 10, "work_date": "2026-02-10", "stage": "review"},
    )
    assert r.status_code == 422
