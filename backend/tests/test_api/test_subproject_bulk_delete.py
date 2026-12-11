"""C-17: 하위 프로젝트 여러 건을 한 번에 삭제."""
from .test_permissions import env  # noqa: F401  (참여자·외부인이 있는 테스트 환경 재사용)


def _ids(client):
    return {sp["id"] for sp in client.get("/subprojects").json()}


def test_participant_deletes_selected_subprojects(env):
    client, state, ids = env
    state["user"] = "member"
    r = client.post(
        "/subprojects/bulk-delete",
        json={"subproject_ids": [ids["assigned"], ids["unassigned"], ids["assigned"]]},
    )
    assert r.status_code == 200, r.text
    assert r.json() == {"deleted": 2}
    state["user"] = "admin"
    assert not ({ids["assigned"], ids["unassigned"]} & _ids(client))


def test_outsider_cannot_delete_and_nothing_is_removed(env):
    client, state, ids = env
    state["user"] = "outsider"
    r = client.post("/subprojects/bulk-delete", json={"subproject_ids": [ids["assigned"]]})
    assert r.status_code == 403
    state["user"] = "admin"
    assert ids["assigned"] in _ids(client)


def test_unknown_id_rolls_back_whole_request(env):
    client, state, ids = env
    state["user"] = "admin"
    r = client.post(
        "/subprojects/bulk-delete",
        json={"subproject_ids": [ids["assigned"], 999999]},
    )
    assert r.status_code == 404
    assert ids["assigned"] in _ids(client)


def test_empty_selection_is_rejected(env):
    client, state, _ = env
    state["user"] = "admin"
    assert client.post("/subprojects/bulk-delete", json={"subproject_ids": []}).status_code == 422
