"""
ProgressLog Pydantic 스키마.
"""
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# B-124: 진행률을 기록할 업무 단계. 비우면 '구분 없음'.
ProgressStage = Literal["first_verify", "inreview", "change"]


class ProgressLogCreate(BaseModel):
    progress_percent: int = Field(ge=0, le=100)
    comment: str | None = Field(default=None, max_length=2000)
    # 화면의 날짜 칸과 같은 범위. 1900년 같은 잘못 입력한 날짜가 그대로 저장됐다.
    work_date: date = Field(ge=date(2000, 1, 1), le=date(2100, 12, 31))
    stage: ProgressStage | None = None


class ProgressContribution(BaseModel):
    user_id: int
    user_name: str
    is_assignee: bool
    latest_percent: int | None = None
    work_date: date | None = None
    contributed_percent: float


class ProgressStageSummary(BaseModel):
    """B-124: 한 업무 단계의 진행률과 담당자별 기여."""

    stage: str | None = None
    stage_label: str
    progress: float
    owner_count: int
    share_percent: float
    contributions: list[ProgressContribution]


class SubProjectProgressSummary(BaseModel):
    """하위 프로젝트 진행률이 어떻게 계산됐는지 보여주는 요약.

    B-124: 진행률은 기록이 있는 단계들(stages)의 평균이다.
    owner_count / share_percent / contributions 는 첫 단계 값이며 예전 화면 호환용이다.
    """

    subproject_id: int
    progress: float
    owner_count: int
    share_percent: float
    contributions: list[ProgressContribution]
    stages: list[ProgressStageSummary] = []


class ProgressLogResponse(BaseModel):
    id: int
    project_id: int
    subproject_id: int | None = None
    user_id: int
    user_name: str | None = None
    progress_percent: int
    comment: str | None
    work_date: date
    stage: str | None = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)
