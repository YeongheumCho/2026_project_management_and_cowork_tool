import json
from dataclasses import dataclass, field
from datetime import date, datetime, timezone

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.orm import Session, selectinload

from app.models.project import (
    DEFAULT_PROJECT_TYPES,
    DEFAULT_PROJECT_TYPES_JSON,
    DEFAULT_SUBTASK_TEMPLATE,
    ETC_SUBTASK_TEMPLATE,
    INSPECTION_SUBTASK_TEMPLATE,
    MajorProject,
    Project,
    STATUS_COMPLETED,
    STATUS_IN_PROGRESS,
    STATUS_PLANNED,
    SubProject,
    project_participants,
    subproject_assignees,
)
from app.models.progress_log import PROGRESS_STAGE_ORDER, ProgressLog
from app.models.time_entry import (
    STAGE_FIRST_VERIFY,
    STAGE_INREVIEW,
    STAGE_LABELS,
    SubProjectTimeEntry,
)
from app.models.user import User
from app.models.workflow import ProjectExecutionHistory, WORKLOG_RUNNING, WorkLog
from app.schemas.project import (
    HistoryStageMinutes,
    MajorProjectResponse,
    ProjectHistoryEntry,
    ProjectResponse,
)


# 프로젝트 유형 → 세부 태스크 템플릿 매핑
_TEMPLATE_BY_TYPE = {
    "official_inspection": INSPECTION_SUBTASK_TEMPLATE,
    "regular_inspection": INSPECTION_SUBTASK_TEMPLATE,
    "change_inspection": INSPECTION_SUBTASK_TEMPLATE,
    "etc_task": ETC_SUBTASK_TEMPLATE,
    "general": DEFAULT_SUBTASK_TEMPLATE,
}


# 업데이트 시 공통으로 복사할 KEFICO 필드 목록
_KEFICO_COPY_FIELDS = (
    "priority", "controller_name", "controller_version", "controller_country",
    "to_number", "to_assignee", "verification_level", "vehicle_type",
    "function_name", "function_owner", "verifier_id", "reviewer_id", "inreviewer_id",
    "seat_no", "controller_no", "avg_expected_minutes", "issue_note",
    "upload_done", "special_note", "completed_on",
    "first_verify_status", "first_setup_min", "first_aud_min", "first_review_min",
    "inreview_status", "inreview_setup_min", "inreview_aud_min", "inreview_feedback_min",
    "cr_no", "ip_addr", "change_feedback_min", "change_revalidate_min", "lin_std_hold_note",
    "etc_category", "etc_month", "etc_days", "etc_note",
    "weight",
)


# ========== helpers ==========

def _recalc_status_and_progress(sp: SubProject) -> None:
    total_weight = sum(float(t.weight) for t in sp.subtasks) or 1.0
    done_weight = sum(float(t.weight) for t in sp.subtasks if t.is_done)
    sp.progress = round(done_weight / total_weight * 100, 2)

    if sp.progress >= 100:
        sp.status = STATUS_COMPLETED
    elif done_weight > 0:
        sp.status = STATUS_IN_PROGRESS
    else:
        sp.status = STATUS_PLANNED


@dataclass
class ProgressStageGroup:
    """B-124: 한 단계(1차 검증·InReview·변경점 검증·구분 없음)의 진행률 계산 결과."""

    stage: str | None
    owner_ids: list[int]
    latest_by_user: dict[int, ProgressLog] = field(default_factory=dict)

    @property
    def share(self) -> float:
        return 100 / len(self.owner_ids) if self.owner_ids else 0.0

    @property
    def progress(self) -> float:
        return sum(
            self.share * ((self.latest_by_user[user_id].progress_percent if user_id in self.latest_by_user else 0) / 100)
            for user_id in self.owner_ids
        )


def _load_subproject_progress_logs(db: Session, subproject_id: int) -> list[ProgressLog]:
    """사람별로 최신 기록이 먼저 오도록 정렬한 하위 프로젝트 진행률 기록."""
    return list(
        db.scalars(
            select(ProgressLog)
            .where(ProgressLog.subproject_id == subproject_id)
            .order_by(
                ProgressLog.user_id.asc(),
                ProgressLog.work_date.desc(),
                ProgressLog.id.desc(),
            )
        ).all()
    )


def _progress_stage_groups(
    logs: list[ProgressLog],
    assignee_ids: set[int],
) -> list[ProgressStageGroup]:
    """진행률 기록을 단계별로 나눠 계산한다 (B-124).

    단계 안에서는 예전 규칙 그대로다: 담당자와 그 단계에 기록한 사람 수로 100을 나누고
    각자 최신 기록을 곱해 더한다. 기록이 하나라도 있는 단계만 돌려준다.
    단계를 고르지 않은 기록(예전 기록 포함)은 '구분 없음'(stage=None) 한 단계로 본다.
    logs 는 _load_subproject_progress_logs 처럼 사람별 최신순이어야 한다.
    """
    by_stage: dict[str | None, list[ProgressLog]] = {}
    for log in logs:
        by_stage.setdefault(log.stage, []).append(log)

    groups: list[ProgressStageGroup] = []
    for stage in PROGRESS_STAGE_ORDER:
        stage_logs = by_stage.get(stage)
        if not stage_logs:
            continue
        latest: dict[int, ProgressLog] = {}
        for log in stage_logs:
            latest.setdefault(log.user_id, log)
        owner_ids = sorted(assignee_ids | set(latest))
        groups.append(ProgressStageGroup(stage=stage, owner_ids=owner_ids, latest_by_user=latest))
    return groups


def _recalc_status_and_progress_from_logs(
    db: Session,
    sp: SubProject,
) -> None:
    assignee_ids = _subproject_assignee_ids(sp)
    logs = _load_subproject_progress_logs(db, sp.id)
    was_completed = sp.status == STATUS_COMPLETED
    if not assignee_ids and not logs:
        sp.progress = 0
        sp.status = STATUS_PLANNED
        return

    # B-124: 하위 프로젝트 진행률 = 기록이 있는 단계들의 진행률 평균.
    # 단계를 고르지 않은 기록만 있으면 예전과 똑같이 계산된다.
    groups = _progress_stage_groups(logs, assignee_ids)
    latest_date_by_user = {}
    for group in groups:
        for user_id, log in group.latest_by_user.items():
            previous = latest_date_by_user.get(user_id)
            if previous is None or log.work_date > previous:
                latest_date_by_user[user_id] = log.work_date
    sp.progress = round(sum(group.progress for group in groups) / len(groups), 2) if groups else 0
    if sp.progress >= 100:
        sp.status = STATUS_COMPLETED
        # B-104: 진행률 기록으로 100% 가 되면 그 기록 날짜를 완료일로 남긴다.
        # 예전에는 스톱워치 완료 때만 기록돼, 캘린더가 계획 종료일까지 그렸다.
        if sp.completed_on is None and latest_date_by_user:
            sp.completed_on = max(latest_date_by_user.values())
    elif sp.progress > 0:
        sp.status = STATUS_IN_PROGRESS
    else:
        sp.status = STATUS_PLANNED
    if was_completed and sp.status != STATUS_COMPLETED:
        # 완료였다가 진행률이 내려가면 완료일도 지운다 (다시 완료되면 새로 기록).
        sp.completed_on = None


def _has_subproject_progress_logs(db: Session, subproject_id: int) -> bool:
    return (
        db.scalar(
            select(ProgressLog.id)
            .where(ProgressLog.subproject_id == subproject_id)
            .limit(1)
        )
        is not None
    )


def _load_subproject(db: Session, subproject_id: int) -> SubProject:
    sp = db.scalar(
        select(SubProject)
        .options(
            selectinload(SubProject.subtasks),
            selectinload(SubProject.assignee),
            selectinload(SubProject.assignees),
            selectinload(SubProject.verifier),
            selectinload(SubProject.reviewer),
            selectinload(SubProject.inreviewer),
            selectinload(SubProject.verifiers),
            selectinload(SubProject.reviewers),
            selectinload(SubProject.inreviewers),
            selectinload(SubProject.creator),
        )
        .where(SubProject.id == subproject_id)
    )
    if not sp:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="하위 프로젝트를 찾을 수 없습니다.",
        )
    return sp


def _subproject_assignee_ids(sp: SubProject) -> set[int]:
    ids = {user.id for user in (sp.assignees or [])}
    if sp.assignee_id is not None:
        ids.add(sp.assignee_id)
    return ids


def _payload_assignee_ids(payload) -> list[int] | None:
    if "assignee_ids" in payload.model_fields_set:
        return list(dict.fromkeys(payload.assignee_ids or []))
    if "assignee_id" in payload.model_fields_set and payload.assignee_id is not None:
        return [payload.assignee_id]
    return None


def _load_valid_assignees(
    db: Session,
    project: Project | None,
    assignee_ids: list[int],
    allow_empty: bool = False,
    keep_ids: set[int] | None = None,
) -> list[User]:
    """keep_ids 는 이미 이 하위 프로젝트에 배정돼 있던 담당자 id 다.
    퇴사해서 비활성이 되었어도 기존 배정은 유지한다."""
    # B-83: 담당자를 비운 채로 하위 프로젝트를 만들고 나중에 지정할 수 있다.
    if not assignee_ids:
        if allow_empty:
            return []
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="담당자를 1명 이상 선택해주세요.",
        )

    keep_ids = keep_ids or set()
    active_or_kept = User.is_active.is_(True)
    if keep_ids:
        active_or_kept = or_(active_or_kept, User.id.in_(keep_ids))
    assignees = db.scalars(
        select(User)
        .where(User.id.in_(assignee_ids), active_or_kept)
        .order_by(User.name.asc())
    ).all()
    if len(assignees) != len(assignee_ids):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="유효하지 않은 담당자가 포함되어 있습니다.",
        )

    if project and project.participants:
        participant_ids = {member.id for member in project.participants}
        invalid = [
            user.name
            for user in assignees
            if user.id not in participant_ids and user.id not in keep_ids
        ]
        if invalid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="담당자는 해당 프로젝트 참여 인원 중에서만 선택할 수 있습니다.",
            )

    order = {user_id: index for index, user_id in enumerate(assignee_ids)}
    return sorted(assignees, key=lambda user: order[user.id])


def _set_subproject_assignees(sp: SubProject, assignees: list[User]) -> None:
    sp.assignees = assignees
    sp.assignee_id = assignees[0].id if assignees else None


def _payload_role_ids(payload, plural_name: str, singular_name: str) -> list[int] | None:
    if plural_name in payload.model_fields_set:
        return list(dict.fromkeys(getattr(payload, plural_name) or []))
    if singular_name in payload.model_fields_set:
        singular_id = getattr(payload, singular_name)
        return [] if singular_id is None else [singular_id]
    return None


def _load_valid_role_members(
    db: Session,
    project: Project,
    user_ids: list[int],
) -> list[User]:
    if not user_ids:
        return []
    members = db.scalars(
        select(User).where(User.id.in_(user_ids), User.is_active.is_(True))
    ).all()
    if len(members) != len(user_ids):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="유효하지 않은 담당자가 포함되어 있습니다.")
    if project.participants:
        participant_ids = {member.id for member in project.participants}
        if any(member.id not in participant_ids for member in members):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="담당자는 프로젝트 참여 인원 중에서만 선택할 수 있습니다.")
    order = {user_id: index for index, user_id in enumerate(user_ids)}
    return sorted(members, key=lambda member: order[member.id])


def _set_role_members(sp: SubProject, role: str, members: list[User]) -> None:
    setattr(sp, f"{role}s", members)
    setattr(sp, f"{role}_id", members[0].id if members else None)


def _apply_role_assignments(db: Session, project: Project, sp: SubProject, payload) -> None:
    for role in ("verifier", "reviewer", "inreviewer"):
        user_ids = _payload_role_ids(payload, f"{role}_ids", f"{role}_id")
        if user_ids is not None:
            _set_role_members(sp, role, _load_valid_role_members(db, project, user_ids))


def _serialize_major_project_response(major_project: MajorProject) -> MajorProjectResponse:
    return MajorProjectResponse(
        id=major_project.id,
        name=major_project.name,
        start_date=major_project.start_date,
        end_date=major_project.end_date,
        kickoff_date=major_project.kickoff_date,
        project_types=_major_project_project_types(major_project),
        is_default=bool(major_project.is_default),
        created_by=major_project.created_by,
        created_by_name=major_project.created_by_name,
        created_at=major_project.created_at,
        members=list(major_project.members or []),
        project_count=len(major_project.projects or []),
    )


def _major_project_project_types(major_project: MajorProject) -> list[str]:
    raw = major_project.project_types or DEFAULT_PROJECT_TYPES_JSON
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return list(DEFAULT_PROJECT_TYPES)
    if not isinstance(parsed, list):
        return list(DEFAULT_PROJECT_TYPES)
    values = [value.strip() for value in parsed if isinstance(value, str) and value.strip()]
    return list(dict.fromkeys(values)) or list(DEFAULT_PROJECT_TYPES)


def _ensure_project_type_allowed(major_project: MajorProject, project_type: str) -> None:
    if project_type not in _major_project_project_types(major_project):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="선택한 대프로젝트에서 사용할 수 없는 프로젝트 유형입니다.",
        )


def _load_major_project_for_user(
    db: Session,
    major_project_id: int,
    current_user: User,
) -> MajorProject:
    major_project = db.scalar(
        select(MajorProject)
        .options(selectinload(MajorProject.members), selectinload(MajorProject.projects))
        .where(MajorProject.id == major_project_id)
    )
    if not major_project:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="대프로젝트를 찾을 수 없습니다.",
        )
    if current_user.role != "admin" and current_user.id not in {user.id for user in major_project.members}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="본인이 배정된 대프로젝트만 사용할 수 있습니다.",
        )
    return major_project


def _load_active_users_keeping(
    db: Session,
    user_ids: list[int],
    keep_ids: set[int],
    role_label: str,
) -> list[User]:
    """재직 중인 사용자만 불러온다. 단 keep_ids 에 든 사람은 퇴사했어도 통과시킨다.

    거부할 때는 누가 왜 막혔는지 이름을 적어 준다.
    예전 문구("유효하지 않은 참여자가 포함되어 있습니다")만으로는
    퇴사 처리된 사람이 섞인 건지 알 수 없어, 재직 중인 인턴을 넣다가 막힌 것처럼 보였다.
    """
    unique_ids = list(dict.fromkeys(user_ids))
    found = {
        user.id: user
        for user in db.scalars(select(User).where(User.id.in_(unique_ids))).all()
    }
    missing = [user_id for user_id in unique_ids if user_id not in found]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"존재하지 않는 사용자가 {role_label}에 포함되어 있습니다.",
        )
    blocked = [
        found[user_id].name
        for user_id in unique_ids
        if not found[user_id].is_active and user_id not in keep_ids
    ]
    if blocked:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"퇴사(비활성) 처리된 인원은 {role_label}에 새로 넣을 수 없습니다: "
                + ", ".join(blocked)
            ),
        )
    return [found[user_id] for user_id in unique_ids]


def _load_major_project_members(
    db: Session,
    member_ids: list[int],
    keep_ids: set[int] | None = None,
) -> list[User]:
    """대프로젝트 참여자를 검증해서 불러온다.

    keep_ids 는 이미 이 대프로젝트(또는 그 아래 프로젝트)에 들어 있던 사람이다.
    퇴사했어도 그대로 둔다. 그러지 않으면 퇴사자가 한 명이라도 남은 대프로젝트는
    재직 중인 인턴을 새로 넣는 것조차 막힌다(2026-10-01 재현).
    """
    if not member_ids:
        return []
    return _load_active_users_keeping(db, member_ids, keep_ids or set(), "대프로젝트 참여자")


def _load_project_participants_for_major(
    db: Session,
    major_project: MajorProject,
    participant_ids: list[int],
    keep_ids: set[int] | None = None,
) -> list[User]:
    """프로젝트 참여 인원을 검증해서 불러온다.

    keep_ids 는 이미 이 프로젝트에 참여자로 등록돼 있던 사람의 id 다.
    퇴사해서 비활성이 되었더라도 이미 등록된 사람은 그대로 통과시킨다.
    그러지 않으면 퇴사자가 남은 프로젝트는 날짜 하나 바꾸는 것도 막힌다.
    새로 추가하는 사람에게는 기존 규칙을 그대로 적용한다.
    """
    keep_ids = keep_ids or set()
    unique_ids = list(dict.fromkeys(participant_ids))
    if not unique_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="프로젝트 참여 인원을 1명 이상 선택해주세요.",
        )
    major_member_ids = {user.id for user in major_project.members}
    invalid_ids = [
        user_id
        for user_id in unique_ids
        if user_id not in major_member_ids and user_id not in keep_ids
    ]
    if invalid_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="중프로젝트 참여자는 선택한 대프로젝트 참여자 안에서만 선택할 수 있습니다.",
        )
    # 이미 등록돼 있던 사람은 비활성이어도 함께 불러온다
    return _load_active_users_keeping(db, unique_ids, keep_ids, "프로젝트 참여 인원")


def _get_visible_project_ids_for_user(db: Session, current_user: User) -> set[int]:
    if current_user.role == "admin":
        return set(
            db.scalars(select(Project.id)).all()
        )

    member_project_ids = _get_member_project_ids_for_user(db, current_user)
    assigned_project_ids = set(
        db.scalars(
            select(SubProject.project_id)
            .where(SubProject.assignee_id == current_user.id)
            .distinct()
        ).all()
    )
    assigned_project_ids |= set(
        db.scalars(
            select(SubProject.project_id)
            .join(
                subproject_assignees,
                subproject_assignees.c.subproject_id == SubProject.id,
            )
            .where(subproject_assignees.c.user_id == current_user.id)
            .distinct()
        ).all()
    )
    return member_project_ids | assigned_project_ids


def _get_member_project_ids_for_user(db: Session, current_user: User) -> set[int]:
    major_project_ids = set(
        db.scalars(
            select(Project.id)
            .join(MajorProject, MajorProject.id == Project.major_project_id)
            .join(MajorProject.members)
            .where(User.id == current_user.id)
        ).all()
    )

    # Use whole-project membership as the primary visibility rule. Keep assigned
    # subprojects as a fallback for older data that may not have participants.
    participant_project_ids = set(
        db.scalars(
            select(project_participants.c.project_id).where(
                project_participants.c.user_id == current_user.id
            )
        ).all()
    )
    return major_project_ids | participant_project_ids


def _ensure_subproject_access(db: Session, sp: SubProject, current_user: User) -> None:
    if current_user.role == "admin":
        return
    if current_user.id in _subproject_assignee_ids(sp):
        return
    if sp.project_id in _get_visible_project_ids_for_user(db, current_user):
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="해당 하위 프로젝트에 접근할 수 없습니다.",
    )


def _can_edit_subproject_progress(db: Session, sp: SubProject, current_user: User) -> bool:
    if current_user.role == "admin":
        return True
    if current_user.id in _subproject_assignee_ids(sp):
        return True
    return (
        db.scalar(
            select(project_participants.c.project_id)
            .where(
                project_participants.c.project_id == sp.project_id,
                project_participants.c.user_id == current_user.id,
            )
            .limit(1)
        )
        is not None
    )


def _ensure_project_participant_write_access(
    project: Project | None,
    current_user: User,
    detail: str = "프로젝트 참여자만 하위 프로젝트를 추가하거나 수정할 수 있습니다.",
) -> None:
    if current_user.role == "admin":
        return
    if project and current_user.id in {user.id for user in project.participants or []}:
        return
    raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=detail)


def _validate_subproject_dates_within_project(
    project: Project | None,
    start_date: date,
    end_date: date,
) -> None:
    if end_date < start_date:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="종료일은 시작일 이후여야 합니다.",
        )
    if project is None:
        return
    # B-93: 시작일이 상위 프로젝트보다 앞서는 것은 허용한다.
    # 이미 진행 중이던 업무를 나중에 등록할 때 실제 착수일을 적어야 하기 때문이다.
    # 종료일 상한은 그대로 둔다 — 상위 기간을 넘겨 끝나는 일정은 계획 오류에 가깝다.
    if project.end_date is not None and end_date > project.end_date:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="하위 프로젝트 종료일은 상위 프로젝트 종료일 이내여야 합니다.",
        )


def _estimate_worked_minutes(db: Session, subproject_id: int, assignee_id: int | None) -> int:
    if assignee_id is None:
        return 0

    now = datetime.now(timezone.utc)
    logs = db.scalars(
        select(WorkLog).where(
            WorkLog.subproject_id == subproject_id,
            WorkLog.user_id == assignee_id,
        )
    ).all()

    total_seconds = 0
    for log in logs:
        total_seconds += log.duration_sec
        if log.status == WORKLOG_RUNNING and log.current_started_at:
            total_seconds += max(0, int((now - log.current_started_at).total_seconds()))
    if total_seconds <= 0:
        return 0
    return max(1, (total_seconds + 59) // 60)


def _build_history_keywords(project: Project, subproject: SubProject) -> str:
    tokens = [
        project.name,
        subproject.name,
        subproject.function_name,
        subproject.controller_name,
        subproject.vehicle_type,
        subproject.verification_level,
        subproject.priority,
        subproject.cr_no,
        subproject.etc_category,
    ]
    return " ".join(token.strip() for token in tokens if token and token.strip())


def _sync_subproject_execution_history(
    db: Session,
    project: Project,
    subproject: SubProject,
) -> None:
    existing_rows = db.scalars(
        select(ProjectExecutionHistory).where(
            ProjectExecutionHistory.subproject_id == subproject.id
        )
    ).all()

    # 관리자가 수동 편집한 행은 자동 동기화 대상에서 제외 — 보존만 한다.
    auto_rows = [row for row in existing_rows if not row.manual_override]

    assignee_ids = sorted(_subproject_assignee_ids(subproject))
    if subproject.status != STATUS_COMPLETED or not assignee_ids:
        for row in auto_rows:
            db.delete(row)
        return

    fallback_minutes = (
        subproject.total_minutes
        or subproject.avg_expected_minutes
        or max(1, (subproject.end_date - subproject.start_date).days + 1) * 60
    )
    auto_by_user = {row.user_id: row for row in auto_rows}
    for row in auto_rows:
        if row.user_id not in assignee_ids:
            db.delete(row)

    for assignee_id in assignee_ids:
        history = auto_by_user.get(assignee_id)
        if history is None:
            history = ProjectExecutionHistory(
                user_id=assignee_id,
                project_id=project.id,
                subproject_id=subproject.id,
            )
            db.add(history)

        worked_minutes = _estimate_worked_minutes(db, subproject.id, assignee_id)
        if worked_minutes <= 0:
            worked_minutes = fallback_minutes

        history.project_name = project.name
        history.subproject_name = subproject.name
        history.project_type = project.project_type
        history.role_in_project = "assignee"
        history.started_on = subproject.start_date
        history.ended_on = subproject.completed_on or subproject.end_date
        history.worked_minutes = worked_minutes
        history.completion_rate = float(subproject.progress)
        history.keyword_text = _build_history_keywords(project, subproject)
    # 같은 요청에서 다시 불려도 방금 만든 줄을 보도록 바로 반영한다 (중복 이력 방지).
    db.flush()


def _load_stage_minutes_map(
    db: Session,
    subproject_ids: list[int],
) -> dict[tuple[int, int], list[HistoryStageMinutes]]:
    """B-82: (user_id, subproject_id) -> 단계별 소요 시간.

    수행 이력 목록에서 한 번에 읽어 행마다 쿼리가 나가지 않게 한다.
    """
    if not subproject_ids:
        return {}

    entries = db.scalars(
        select(SubProjectTimeEntry)
        .where(SubProjectTimeEntry.subproject_id.in_(subproject_ids))
        .order_by(SubProjectTimeEntry.stage.asc())
    ).all()

    grouped: dict[tuple[int, int], list[HistoryStageMinutes]] = {}
    for entry in entries:
        minutes = entry.total_min
        if minutes <= 0:
            continue
        key = (entry.user_id, entry.subproject_id)
        grouped.setdefault(key, []).append(
            HistoryStageMinutes(
                stage=entry.stage,
                stage_label=STAGE_LABELS.get(entry.stage, entry.stage),
                minutes=minutes,
            )
        )
    return grouped


def _serialize_history_entry(
    history: ProjectExecutionHistory,
    user: User | None,
    project: Project | None = None,
    major_project: MajorProject | None = None,
    stage_minutes: list[HistoryStageMinutes] | None = None,
) -> ProjectHistoryEntry:
    history_project = project or history.project
    history_major_project = major_project or (
        history_project.major_project if history_project else None
    )
    return ProjectHistoryEntry(
        id=history.id,
        user_id=history.user_id,
        user_name=user.name if user else "",
        major_project_id=history_major_project.id if history_major_project else None,
        major_project_name=history_major_project.name if history_major_project else None,
        project_id=history.project_id,
        project_name=history.project_name,
        subproject_id=history.subproject_id,
        subproject_name=history.subproject_name,
        project_type=history.project_type,
        role_in_project=history.role_in_project,
        started_on=history.started_on,
        ended_on=history.ended_on,
        worked_minutes=history.worked_minutes,
        completion_rate=float(history.completion_rate),
        recorded_at=history.recorded_at,
        manual_override=bool(history.manual_override),
        stage_breakdown=stage_minutes or [],
    )


# custom_fields 를 "지정 안 함"과 "None 으로 지우기"를 구분하기 위한 표식
_UNSET = object()


def _apply_kefico_fields(sp: SubProject, payload) -> None:
    """payload에서 KEFICO 필드들 중 값이 들어온 것만 sp에 반영."""
    data = payload.model_dump(exclude_unset=True)
    for fname in _KEFICO_COPY_FIELDS:
        if fname in data:
            setattr(sp, fname, data[fname])
    # 커스텀 필드 반영
    # overflow 는 날짜·숫자 칸에 들어온 해석 불가 텍스트다(E-2).
    # 저장된 값을 지우지 않도록 기존 내용 위에 얹는다.
    overflow = data.get("free_text_overflow")
    if "custom_fields" in data:
        base = dict(data["custom_fields"]) if data["custom_fields"] is not None else None
    elif overflow:
        try:
            base = dict(json.loads(sp.custom_fields)) if sp.custom_fields else {}
        except (TypeError, ValueError):
            base = {}
    else:
        base = _UNSET

    if base is not _UNSET:
        if overflow:
            base = {**(base or {}), **overflow}
        sp.custom_fields = (
            json.dumps(base, ensure_ascii=False) if base is not None else None
        )


def _subproject_effective_weight(subproject: SubProject) -> float:
    """가중치가 명시된 경우 그 값을 사용, 없으면 소요 시간 기반으로 fallback."""
    if subproject.weight is not None:
        return float(subproject.weight)
    return float(
        max(
            1,
            subproject.total_minutes
            or subproject.avg_expected_minutes
            or max(1, (subproject.end_date - subproject.start_date).days + 1) * 60,
        )
    )


def _check_edit_version(current: int, expected: int | None, target: str) -> None:
    """편집 창을 연 뒤 다른 사람이 먼저 저장했으면 덮어쓰지 않고 막는다."""
    if expected is not None and expected != current:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"다른 사람이 먼저 이 {target} 고쳤습니다. "
                "입력한 내용을 따로 적어 두고, 창을 닫았다가 다시 열어 최신 내용에서 고쳐 주세요."
            ),
        )


def _serialize_project_response(project: Project) -> ProjectResponse:
    subprojects = list(project.subprojects or [])
    total_weight = sum(_subproject_effective_weight(subproject) for subproject in subprojects)
    weighted_progress = (
        sum(float(subproject.progress) * _subproject_effective_weight(subproject) for subproject in subprojects)
        / total_weight
        if total_weight > 0
        else 0.0
    )
    completed_count = sum(1 for subproject in subprojects if subproject.status == STATUS_COMPLETED)
    in_progress_count = sum(1 for subproject in subprojects if subproject.status == STATUS_IN_PROGRESS)

    return ProjectResponse(
        id=project.id,
        major_project_id=project.major_project_id,
        major_project=project.major_project,
        name=project.name,
        project_type=project.project_type,
        start_date=project.start_date,
        end_date=project.end_date,
        vehicle_sets=project.vehicle_sets,
        edit_version=project.edit_version or 1,
        created_by=project.created_by,
        created_by_name=project.created_by_name,
        created_at=project.created_at,
        participants=list(project.participants or []),
        progress_percent=round(weighted_progress, 2),
        subproject_count=len(subprojects),
        completed_subproject_count=completed_count,
        in_progress_subproject_count=in_progress_count,
    )



# ── B-96: 담당자별 검증 기록 -> 하위 프로젝트 전체 상태 ──────────────
#
# 검증 시간 창(B-73)에서 각자 상태를 골라도 목록의
# "1차 검증: - · InReview: 검증 전" 문구는 그대로였다.
# 그 문구는 하위 프로젝트의 단일 상태 칸을 읽는데, 담당자별 기록은
# 별도 표에 들어가 서로 이어져 있지 않았기 때문이다.
#
# B-74("각 담당자가 쓴 것을 기반으로 계산")의 취지대로 여기서 굴려 올린다.

# 진행 순서. 앞쪽이 덜 진행된 상태다.
_FIRST_VERIFY_ORDER = (
    "not_started",
    "in_progress",
    "review_waiting",
    "review_in_progress",
    "review_done",
    "all_pass",
)
_INREVIEW_ORDER = (
    "inreview_waiting",
    "inreview_in_progress",
    "inreview_done",
    "uploaded",
)
# 이슈는 순서와 무관하게 먼저 드러나야 한다. 앞에 있을수록 우선.
_ISSUE_PRIORITY = ("fail_issue", "pass_issue")


def _rollup_stage_state(states: list[str], order: tuple[str, ...]) -> str | None:
    """여러 담당자의 상태를 하나로 합친다.

    - 이슈(FAIL/PASS)가 하나라도 있으면 그것을 쓴다. 묻히면 안 되는 정보다.
    - 그 밖에는 가장 덜 진행된 상태를 쓴다. 한 사람이라도 안 끝났으면 안 끝난 것이다.
    """
    known = [state for state in states if state]
    if not known:
        return None
    for issue in _ISSUE_PRIORITY:
        if issue in known:
            return issue
    ranked = [(order.index(state), state) for state in known if state in order]
    if not ranked:
        return None
    return min(ranked)[1]


def _apply_time_entry_rollup(sp: SubProject, entries: list[SubProjectTimeEntry]) -> None:
    """담당자별 기록의 상태를 하위 프로젝트의 단계 상태 칸에 반영한다.

    해당 단계에 상태를 적은 기록이 하나도 없으면 기존 값을 그대로 둔다
    (손으로 적어 둔 값을 지우지 않기 위해서다).
    """
    first = _rollup_stage_state(
        [entry.state for entry in entries if entry.stage == STAGE_FIRST_VERIFY],
        _FIRST_VERIFY_ORDER,
    )
    if first is not None:
        sp.first_verify_status = first

    inreview = _rollup_stage_state(
        [entry.state for entry in entries if entry.stage == STAGE_INREVIEW],
        _INREVIEW_ORDER,
    )
    if inreview is not None:
        sp.inreview_status = inreview
