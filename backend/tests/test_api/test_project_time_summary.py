"""B-119: 프로젝트 카드 '투입 시간' = 하위 프로젝트 검증 시간 단계별 합계의 합."""
from .test_edit_version import env  # noqa: F401  (같은 테스트 환경 재사용)


def _summary(client, project_id):
    rows = client.get("/projects/time-summary").json()
    return next((row for row in rows if row["project_id"] == project_id), None)


def test_time_summary_matches_subproject_verify_totals(env):
    client, ids = env

    # 담당자별 기록 없이 예전 칸에만 적힌 1차 검증 시간 50분 → 사람을 알 수 없음
    r = client.put(
        f"/subprojects/{ids['sub']}",
        json={"first_setup_min": 30, "first_aud_min": 20},
    )
    assert r.status_code == 200, r.text
    row = _summary(client, ids["project"])
    assert row["total_seconds"] == 50 * 60
    assert [(m["user_id"], m["user_name"], m["total_seconds"]) for m in row["members"]] == [
        (0, "담당자 미구분", 50 * 60)
    ]

    # InReview 는 담당자별 기록 15분 → 그 사람 몫으로 잡힌다
    r = client.put(
        f"/subprojects/{ids['sub']}/time-entries",
        json={"stage": "inreview", "role": "inreviewer", "setup_min": 10, "work_min": 5},
    )
    assert r.status_code == 200, r.text
    sub_total = client.get(f"/subprojects/{ids['sub']}").json()["total_minutes"]
    row = _summary(client, ids["project"])
    assert row["total_seconds"] == sub_total * 60 == 65 * 60
    members = {m["user_id"]: m["total_seconds"] for m in row["members"]}
    assert members == {ids["admin"]: 15 * 60, 0: 50 * 60}


def test_time_summary_omits_projects_without_verify_time(env):
    client, ids = env
    assert _summary(client, ids["project"]) is None
