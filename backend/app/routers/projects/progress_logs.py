from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.dependencies import get_current_user, get_db
from app.models.project import Project
from app.models.progress_log import ProgressLog
from app.models.user import User
from app.schemas.progress_log import (
    ProgressContribution,
    ProgressLogCreate,
    ProgressLogResponse,
    ProgressStageSummary,
    SubProjectProgressSummary,
)
from app.models.time_entry import STAGE_LABELS
from app.routers.projects._helpers import (
    ProgressStageGroup,
    _can_edit_subproject_progress,
    _load_subproject,
    _load_subproject_progress_logs,
    _progress_stage_groups,
    _recalc_status_and_progress_from_logs,
    _subproject_assignee_ids,
    _sync_subproject_execution_history,
)


router = APIRouter(tags=["projects"])

# B-124: 진행률 단계 이름. None 은 단계를 고르지 않은 기록.
PROGRESS_STAGE_LABELS: dict[str | None, str] = {None: "구분 없음", **STAGE_LABELS}


# ─────────────────────────────────────────────────────────────
#  ProgressLog 엔드포인트 (main_branch에서 병합)
#  사용자가 날짜별로 진행률(%)과 코멘트를 기록하는 업무 일지.
# ─────────────────────────────────────────────────────────────


@router.post(
    "/subprojects/{subproject_id}/progress",
    response_model=ProgressLogResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_subproject_progress_log(
    subproject_id: int,
    payload: ProgressLogCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    sp = _load_subproject(db, subproject_id)
    assignee_ids = _subproject_assignee_ids(sp)
    if not _can_edit_subproject_progress(db, sp, current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="등록된 프로젝트 참여 인원만 하위 프로젝트 진행률을 기록할 수 있습니다.",
        )

    progress_log = ProgressLog(
        project_id=sp.project_id,
        subproject_id=sp.id,
        user_id=current_user.id,
        progress_percent=payload.progress_percent,
        comment=payload.comment,
        work_date=payload.work_date,
        stage=payload.stage,
    )
    db.add(progress_log)
    db.flush()
    _recalc_status_and_progress_from_logs(db, sp)
    project = db.get(Project, sp.project_id)
    if project is not None:
        _sync_subproject_execution_history(db, project, sp)
    db.commit()
    db.refresh(progress_log)
    return progress_log


@router.get(
    "/subprojects/{subproject_id}/progress",
    response_model=list[ProgressLogResponse],
)
def list_subproject_progress_logs(
    subproject_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    sp = _load_subproject(db, subproject_id)
    if not _can_edit_subproject_progress(db, sp, current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="등록된 프로젝트 참여 인원만 하위 프로젝트 진행률 기록을 볼 수 있습니다.",
        )

    stmt = select(ProgressLog).where(ProgressLog.subproject_id == subproject_id)
    if current_user.role != "admin":
        stmt = stmt.where(ProgressLog.user_id == current_user.id)
    logs = db.scalars(
        stmt.order_by(ProgressLog.work_date.desc(), ProgressLog.id.desc())
    ).all()
    return logs


@router.get(
    "/subprojects/{subproject_id}/progress/summary",
    response_model=SubProjectProgressSummary,
)
def get_subproject_progress_summary(
    subproject_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """하위 프로젝트 진행률이 어떻게 계산됐는지 보여준다 (B-124: 단계별 계산 + 단계 평균).

    _recalc_status_and_progress_from_logs 와 같은 규칙으로 계산하며,
    개별 기록 본문이 아닌 담당자별 최신 퍼센트만 노출하므로 참여 인원 누구나 볼 수 있다.
    """
    sp = _load_subproject(db, subproject_id)
    if not _can_edit_subproject_progress(db, sp, current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="등록된 프로젝트 참여 인원만 하위 프로젝트 진행률 기록을 볼 수 있습니다.",
        )

    assignee_ids = _subproject_assignee_ids(sp)
    groups = _progress_stage_groups(_load_subproject_progress_logs(db, sp.id), assignee_ids)
    if not groups and assignee_ids:
        # 아직 기록이 없으면 담당자 몫만 0% 로 보여 준다.
        groups = [ProgressStageGroup(stage=None, owner_ids=sorted(assignee_ids))]

    owner_ids = sorted({user_id for group in groups for user_id in group.owner_ids})
    users_by_id = {
        user.id: user
        for user in db.scalars(select(User).where(User.id.in_(owner_ids))).all()
    } if owner_ids else {}

    stages: list[ProgressStageSummary] = []
    for group in groups:
        contributions = []
        for user_id in group.owner_ids:
            latest = group.latest_by_user.get(user_id)
            latest_percent = latest.progress_percent if latest else None
            contributions.append(
                ProgressContribution(
                    user_id=user_id,
                    user_name=users_by_id[user_id].name if user_id in users_by_id else f"#{user_id}",
                    is_assignee=user_id in assignee_ids,
                    latest_percent=latest_percent,
                    work_date=latest.work_date if latest else None,
                    contributed_percent=round(group.share * ((latest_percent or 0) / 100), 2),
                )
            )
        stages.append(
            ProgressStageSummary(
                stage=group.stage,
                stage_label=PROGRESS_STAGE_LABELS.get(group.stage, group.stage or ""),
                progress=round(group.progress, 2),
                owner_count=len(group.owner_ids),
                share_percent=round(group.share, 2),
                contributions=contributions,
            )
        )

    first = stages[0] if stages else None
    return SubProjectProgressSummary(
        subproject_id=sp.id,
        progress=float(sp.progress),
        owner_count=first.owner_count if first else 0,
        share_percent=first.share_percent if first else 0,
        contributions=first.contributions if first else [],
        stages=stages,
    )


@router.post(
    "/projects/{project_id}/progress",
    response_model=ProgressLogResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_progress_log(
    project_id: int,
    payload: ProgressLogCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """본인이 담당 프로젝트에서 오늘 한 일의 진행률을 기록한다."""
    project = db.get(Project, project_id)
    if not project:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="프로젝트를 찾을 수 없습니다.",
        )
    # 예전에는 참여하지 않은 사람도 아무 프로젝트에나 진행률을 남길 수 있었다.
    if current_user.role != "admin" and current_user.id not in {u.id for u in project.participants}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="참여 중인 프로젝트에만 진행률을 기록할 수 있습니다.",
        )

    progress_log = ProgressLog(
        project_id=project_id,
        user_id=current_user.id,
        progress_percent=payload.progress_percent,
        comment=payload.comment,
        work_date=payload.work_date,
    )
    db.add(progress_log)
    db.commit()
    db.refresh(progress_log)
    return progress_log


@router.get(
    "/projects/{project_id}/progress",
    response_model=list[ProgressLogResponse],
)
def list_project_progress_logs(
    project_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """본인이 이 프로젝트에 남긴 진행 기록 목록."""
    project = db.get(Project, project_id)
    if not project:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="프로젝트를 찾을 수 없습니다.",
        )

    logs = db.scalars(
        select(ProgressLog)
        .where(
            ProgressLog.project_id == project_id,
            ProgressLog.user_id == current_user.id,
        )
        .order_by(ProgressLog.work_date.desc(), ProgressLog.id.desc())
    ).all()
    return logs
