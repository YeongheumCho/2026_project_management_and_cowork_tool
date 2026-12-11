"""
프로젝트/소프로젝트/세부 태스크용 Pydantic 스키마.

KEFICO 5층 업무 반영: 공식검증 / 정기검증 / 변경점검증 / 기타업무 유형별 필드.
"""
import json
import re
from datetime import date, datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


ProjectType = str

VerifyState = Literal[
    "not_started",
    "in_progress",
    # B-26: 1차 검증 목록에 추가된 리뷰 단계
    "review_waiting",
    "review_in_progress",
    "all_pass",
    "fail_issue",
    "pass_issue",
    "review_done",
    "inreview_waiting",
    "inreview_in_progress",
    "inreview_done",
    "uploaded",
]

# 기본 검증 LEVEL 선택지 (프론트엔드 기본 템플릿과 같은 값).
# 템플릿에서 실마다 선택지를 바꿀 수 있으므로(B-117, 예: PHEV) 저장할 때 이 목록으로 막지 않는다.
VerificationLevel = Literal["basic", "LV1", "LV2", "BSW", "LV3", "LV4"]

EtcCategory = Literal[
    "education",
    "vacation",
    "business_trip",
    "fail_classification",
    "other",
]


# ---------- Project ----------


# 분 단위 입력의 상한. DB 정수 범위를 넘는 값이 들어오면 저장 중 서버 오류(500)가 났다.
# 100만 분은 약 694일로, 실제 입력으로는 넉넉하다.
MAX_MINUTES = 1_000_000

class ProjectParticipantBrief(BaseModel):
    id: int
    name: str
    center: str | None = None
    office: str | None = None
    team: str | None = None
    position: str | None = None
    # 퇴사(비활성) 인원도 기존 참여자로 남아 있을 수 있다(E-3).
    # 화면이 선택 목록에서 이들을 걸러내려면 이 값이 필요하다.
    is_active: bool = True

    model_config = ConfigDict(from_attributes=True)


class MajorProjectBrief(BaseModel):
    id: int
    name: str
    start_date: date | None = None
    end_date: date | None = None
    kickoff_date: date | None = None
    project_types: list[str] = Field(default_factory=list)
    is_default: bool = False

    model_config = ConfigDict(from_attributes=True)

    @field_validator("project_types", mode="before")
    @classmethod
    def _parse_project_types(cls, value: Any) -> list[str]:
        fallback = [
            "official_inspection",
            "regular_inspection",
            "change_inspection",
            "etc_task",
            "general",
        ]
        if value is None:
            return fallback
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
            except json.JSONDecodeError:
                return fallback
            value = parsed
        if not isinstance(value, list):
            return fallback
        result = [item.strip() for item in value if isinstance(item, str) and item.strip()]
        return list(dict.fromkeys(result)) or fallback


class MajorProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    start_date: date | None = None
    end_date: date | None = None
    kickoff_date: date | None = None
    project_types: list[str] = Field(default_factory=lambda: [
        "official_inspection",
        "regular_inspection",
        "change_inspection",
        "etc_task",
        "general",
    ])
    member_ids: list[int] = Field(default_factory=list)

    @model_validator(mode="after")
    def _check_dates(self):
        if self.start_date is not None and self.end_date is not None and self.end_date < self.start_date:
            raise ValueError("종료일은 시작일 이후여야 합니다")
        return self

    @field_validator("project_types")
    @classmethod
    def _check_project_types(cls, value: list[str]) -> list[str]:
        unique = list(dict.fromkeys(item.strip() for item in value if item.strip()))
        if not unique:
            raise ValueError("프로젝트 유형을 1개 이상 선택해주세요.")
        return unique


class MajorProjectUpdate(MajorProjectCreate):
    pass


class MajorProjectResponse(MajorProjectBrief):
    members: list[ProjectParticipantBrief] = []
    project_count: int = 0
    created_by: Optional[int] = None
    created_by_name: Optional[str] = None
    created_at: datetime


class ProjectVehicleSet(BaseModel):
    controller_name: str = Field(default="", max_length=100)
    vehicle_type: str = Field(default="", max_length=50)
    controller_country: str = Field(default="", max_length=50)
    controller_version: str = Field(default="", max_length=100)

    @model_validator(mode="after")
    def _strip_values(self):
        self.controller_name = self.controller_name.strip()
        self.vehicle_type = self.vehicle_type.strip()
        self.controller_country = self.controller_country.strip()
        self.controller_version = self.controller_version.strip()
        return self


class ProjectCreate(BaseModel):
    major_project_id: int
    name: str = Field(min_length=1, max_length=200)
    project_type: ProjectType = "general"
    participant_ids: list[int] = Field(min_length=1)
    start_date: date | None = None
    end_date: date | None = None
    vehicle_sets: list[ProjectVehicleSet] = Field(default_factory=list)

    @model_validator(mode="after")
    def _check_dates(self):
        if (
            self.start_date is not None
            and self.end_date is not None
            and self.end_date < self.start_date
        ):
            raise ValueError("종료일은 시작일 이후여야 합니다.")
        return self


class ProjectUpdate(BaseModel):
    major_project_id: int
    name: str = Field(min_length=1, max_length=200)
    project_type: ProjectType = "general"
    participant_ids: list[int] = Field(min_length=1)
    start_date: date | None = None
    end_date: date | None = None
    vehicle_sets: list[ProjectVehicleSet] = Field(default_factory=list)
    # 편집 창을 열 때 받은 버전. 보내지 않으면(예전 화면) 확인하지 않는다.
    edit_version: Optional[int] = None

    @model_validator(mode="after")
    def _check_dates(self):
        if (
            self.start_date is not None
            and self.end_date is not None
            and self.end_date < self.start_date
        ):
            raise ValueError("종료일은 시작일 이후여야 합니다.")
        return self


class ProjectResponse(BaseModel):
    id: int
    major_project_id: int | None = None
    major_project: MajorProjectBrief | None = None
    name: str
    project_type: str
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    vehicle_sets: list[ProjectVehicleSet] = Field(default_factory=list)
    edit_version: int = 1
    created_by: Optional[int] = None
    created_by_name: Optional[str] = None
    created_at: datetime
    participants: list[ProjectParticipantBrief] = []
    progress_percent: float = 0
    subproject_count: int = 0
    completed_subproject_count: int = 0
    in_progress_subproject_count: int = 0

    model_config = ConfigDict(from_attributes=True)

    @field_validator("vehicle_sets", mode="before")
    @classmethod
    def _parse_vehicle_sets(cls, value: Any) -> list[Any]:
        if value is None:
            return []
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except json.JSONDecodeError:
                return []
        return value if isinstance(value, list) else []


class ProjectMemberTimeSummary(BaseModel):
    user_id: int
    user_name: str
    total_seconds: int


class ProjectTimeSummary(BaseModel):
    project_id: int
    total_seconds: int
    members: list[ProjectMemberTimeSummary]


class HistoryStageMinutes(BaseModel):
    """B-82: 이 이력이 어떤 검증 단계에 얼마를 썼는지."""

    stage: str
    stage_label: str
    minutes: int


class ProjectHistoryEntry(BaseModel):
    id: int
    user_id: int
    user_name: str
    major_project_id: int | None = None
    major_project_name: str | None = None
    project_id: int | None = None
    project_name: str
    subproject_id: int | None = None
    subproject_name: str
    project_type: str
    role_in_project: str
    started_on: date | None = None
    ended_on: date | None = None
    worked_minutes: int
    completion_rate: float
    recorded_at: datetime
    manual_override: bool = False
    # 담당자별 검증 시간 기록이 있을 때만 채워진다.
    stage_breakdown: list[HistoryStageMinutes] = []


class ProjectHistoryCreate(BaseModel):
    user_id: int
    project_id: Optional[int] = None
    project_name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    project_type: str = Field(default="manual", min_length=1, max_length=50)
    subproject_id: Optional[int] = None
    subproject_name: str = Field(min_length=1, max_length=200)
    started_on: Optional[date] = None
    ended_on: Optional[date] = None
    worked_minutes: int = Field(default=0, ge=0, le=MAX_MINUTES)
    completion_rate: float = Field(default=100, ge=0, le=100)
    keyword_text: Optional[str] = None

    @model_validator(mode="after")
    def _check_dates(self):
        if self.subproject_id is None and not (self.project_name or "").strip():
            raise ValueError("프로젝트명을 입력해주세요.")
        if (
            self.started_on is not None
            and self.ended_on is not None
            and self.started_on > self.ended_on
        ):
            raise ValueError("시작일이 종료일보다 늦을 수 없습니다.")
        return self


class ProjectHistoryUpdate(BaseModel):
    """관리자가 업무 이력 행을 수동 편집할 때 사용. 모든 필드 옵션."""

    subproject_name: Optional[str] = None
    started_on: Optional[date] = None
    ended_on: Optional[date] = None
    worked_minutes: Optional[int] = Field(default=None, ge=0, le=MAX_MINUTES)
    keyword_text: Optional[str] = None


class ProjectHistoryMemberSummary(BaseModel):
    user_id: int
    user_name: str
    completed_count: int
    total_minutes: int
    last_completed_on: date | None = None


class ProjectHistorySummary(BaseModel):
    project_id: int
    total_completed_count: int
    members: list[ProjectHistoryMemberSummary]


# ---------- SubTask ----------

class SubTaskResponse(BaseModel):
    id: int
    name: str
    order_index: int
    weight: float
    is_done: bool
    done_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class SubTaskUpdate(BaseModel):
    is_done: Optional[bool] = None
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    weight: Optional[float] = Field(default=None, ge=0, le=100)


# ---------- SubProject ----------

# 템플릿 필드 키가 겹칠 수 있는 시스템 칸. 해석 못 하는 글자는 텍스트로 보존한다.
_FREE_TEXT_DATE_FIELDS = ("completed_on",)
_FREE_TEXT_INT_FIELDS = (
    "avg_expected_minutes",
    "first_setup_min",
    "first_aud_min",
    "first_review_min",
    "inreview_setup_min",
    "inreview_aud_min",
    "inreview_feedback_min",
    "change_feedback_min",
    "change_revalidate_min",
    "weight",
)
_FREE_TEXT_FLOAT_FIELDS = ("etc_days",)
_ETC_MONTH_RE = re.compile(r"^\d{4}-\d{2}$")


class _SubProjectKeficoFields(BaseModel):
    """KEFICO 5층 업무용 공통 선택 필드 (create/update 공유)."""

    # 공통 메타
    priority: Optional[str] = Field(default=None, max_length=20)
    controller_name: Optional[str] = Field(default=None, max_length=100)
    controller_version: Optional[str] = Field(default=None, max_length=100)
    controller_country: Optional[str] = Field(default=None, max_length=50)
    to_number: Optional[str] = Field(default=None, max_length=50)
    to_assignee: Optional[str] = Field(default=None, max_length=50)
    # B-117: 템플릿 선택지 값을 그대로 받는다 (DB 칸 길이 20자).
    verification_level: Optional[str] = Field(default=None, max_length=20)
    vehicle_type: Optional[str] = Field(default=None, max_length=50)
    function_name: Optional[str] = Field(default=None, max_length=200)
    function_owner: Optional[int] = None
    verifier_id: Optional[int] = None
    verifier_ids: list[int] | None = None
    reviewer_id: Optional[int] = None
    reviewer_ids: list[int] | None = None
    inreviewer_id: Optional[int] = None
    inreviewer_ids: list[int] | None = None
    seat_no: Optional[str] = Field(default=None, max_length=50)
    controller_no: Optional[str] = Field(default=None, max_length=50)
    avg_expected_minutes: Optional[int] = Field(default=None, ge=0, le=MAX_MINUTES)
    issue_note: Optional[str] = None
    upload_done: Optional[bool] = None
    special_note: Optional[str] = None
    completed_on: Optional[date] = None

    # 1차 검증 / InReview 상태·시간
    first_verify_status: Optional[VerifyState] = None
    first_setup_min: Optional[int] = Field(default=None, ge=0, le=MAX_MINUTES)
    first_aud_min: Optional[int] = Field(default=None, ge=0, le=MAX_MINUTES)
    first_review_min: Optional[int] = Field(default=None, ge=0, le=MAX_MINUTES)

    inreview_status: Optional[VerifyState] = None
    inreview_setup_min: Optional[int] = Field(default=None, ge=0, le=MAX_MINUTES)
    inreview_aud_min: Optional[int] = Field(default=None, ge=0, le=MAX_MINUTES)
    inreview_feedback_min: Optional[int] = Field(default=None, ge=0, le=MAX_MINUTES)

    # 변경점 검증 전용
    cr_no: Optional[str] = Field(default=None, max_length=100)
    ip_addr: Optional[str] = Field(default=None, max_length=100)
    change_feedback_min: Optional[int] = Field(default=None, ge=0, le=MAX_MINUTES)
    change_revalidate_min: Optional[int] = Field(default=None, ge=0, le=MAX_MINUTES)
    lin_std_hold_note: Optional[str] = None

    # 기타 업무 전용
    etc_category: Optional[EtcCategory] = None
    etc_month: Optional[str] = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    # DB 칸이 Numeric(5,2) 라 999.99 를 넘으면 저장 중 오류가 났다.
    etc_days: Optional[float] = Field(default=None, ge=0, le=999.99)
    etc_note: Optional[str] = None

    # 가중치 (1~10, 템플릿에서 상속)
    weight: Optional[int] = Field(default=None, ge=1, le=10)

    @model_validator(mode="before")
    @classmethod
    def _keep_free_text(cls, data):
        """템플릿에서 텍스트로 만든 값이 날짜·숫자 칸으로 들어와도 그대로 보존한다.

        템플릿 필드의 키를 사용자가 직접 적기 때문에 completed_on 같은
        시스템 칸과 겹칠 수 있다. 그때 "25년 9월" 처럼 날짜가 아닌 글자가 오면
        예전에는 영어 오류만 뜨고 저장이 막혔다.
        이제는 해석할 수 없는 값을 custom_fields 에 텍스트로 옮겨 담고
        해당 칸은 비워 둔다. 입력한 내용이 사라지지 않는다.
        """
        if not isinstance(data, dict):
            return data

        moved: dict[str, str] = {}

        def unparsable(name: str, parse) -> None:
            raw = data.get(name)
            if not isinstance(raw, str) or not raw.strip():
                return
            try:
                parse(raw.strip())
            except (ValueError, TypeError):
                moved[name] = raw.strip()
                data[name] = None

        for name in _FREE_TEXT_DATE_FIELDS:
            unparsable(name, date.fromisoformat)
        for name in _FREE_TEXT_INT_FIELDS:
            unparsable(name, int)
        for name in _FREE_TEXT_FLOAT_FIELDS:
            unparsable(name, float)

        # 기타 업무 '월'은 YYYY-MM 형식만 받는다
        etc_month = data.get("etc_month")
        if isinstance(etc_month, str) and etc_month.strip():
            if not _ETC_MONTH_RE.match(etc_month.strip()):
                moved["etc_month"] = etc_month.strip()
                data["etc_month"] = None

        # custom_fields 를 여기서 직접 만들지 않는다.
        # 부분 수정(PUT 한 칸만) 때 기존 custom_fields 를 통째로 지워버리기 때문이다.
        # 라우터가 저장된 값 위에 얹도록 별도 칸으로 넘긴다.
        data["free_text_overflow"] = moved or None
        return data

    # 커스텀 필드 (자유 형식)
    custom_fields: Optional[dict[str, Any]] = None

    # 해석하지 못해 텍스트로 보존할 값. _keep_free_text 가 채우고 라우터가 합친다.
    # 클라이언트가 보낸 값은 위 검증기가 항상 덮어쓰므로 무시된다.
    free_text_overflow: Optional[dict[str, str]] = None


class SubProjectCreate(_SubProjectKeficoFields):
    project_id: int
    name: str = Field(min_length=1, max_length=200)
    assignee_id: Optional[int] = None
    assignee_ids: list[int] | None = None
    start_date: date
    end_date: date
    @model_validator(mode="after")
    def _check_dates(self):
        if self.end_date < self.start_date:
            raise ValueError("종료일은 시작일 이후여야 합니다.")
        # B-83: 담당자는 미지정으로 두고 나중에 항목에서 지정할 수 있다.
        return self


class SubProjectUpdate(_SubProjectKeficoFields):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    assignee_id: Optional[int] = None
    assignee_ids: list[int] | None = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    # 편집 창을 열 때 받은 버전. 보내지 않으면(예전 화면) 확인하지 않는다.
    edit_version: Optional[int] = None

    @model_validator(mode="after")
    def _check_dates(self):
        if (
            self.start_date is not None
            and self.end_date is not None
            and self.end_date < self.start_date
        ):
            raise ValueError("종료일은 시작일 이후여야 합니다.")
        return self


class SubProjectBulkDelete(BaseModel):
    """C-17: 고른 하위 프로젝트를 한 번에 삭제."""

    subproject_ids: list[int] = Field(min_length=1, max_length=500)


class SubProjectBulkDeleteResult(BaseModel):
    deleted: int


class AssigneeBrief(BaseModel):
    id: int
    name: str

    model_config = ConfigDict(from_attributes=True)


class SubProjectResponse(BaseModel):
    id: int
    project_id: int
    name: str
    edit_version: int = 1
    assignee_id: Optional[int] = None
    assignee: Optional[AssigneeBrief] = None
    assignee_ids: list[int] = []
    assignees: list[AssigneeBrief] = []
    start_date: date
    end_date: date
    status: str
    progress: float
    subtasks: list[SubTaskResponse] = []
    created_by: Optional[int] = None
    created_by_name: Optional[str] = None
    created_at: datetime
    updated_at: datetime

    # KEFICO 공통 메타
    priority: Optional[str] = None
    controller_name: Optional[str] = None
    controller_version: Optional[str] = None
    controller_country: Optional[str] = None
    to_number: Optional[str] = None
    to_assignee: Optional[str] = None
    verification_level: Optional[str] = None
    vehicle_type: Optional[str] = None
    function_name: Optional[str] = None
    function_owner: Optional[int] = None
    verifier_id: Optional[int] = None
    verifier: Optional[AssigneeBrief] = None
    verifier_ids: list[int] = []
    verifiers: list[AssigneeBrief] = []
    reviewer_id: Optional[int] = None
    reviewer: Optional[AssigneeBrief] = None
    reviewer_ids: list[int] = []
    reviewers: list[AssigneeBrief] = []
    inreviewer_id: Optional[int] = None
    inreviewer: Optional[AssigneeBrief] = None
    inreviewer_ids: list[int] = []
    inreviewers: list[AssigneeBrief] = []
    seat_no: Optional[str] = None
    controller_no: Optional[str] = None
    avg_expected_minutes: Optional[int] = None
    issue_note: Optional[str] = None
    upload_done: bool = False
    special_note: Optional[str] = None
    completed_on: Optional[date] = None

    first_verify_status: Optional[str] = None
    first_setup_min: Optional[int] = None
    first_aud_min: Optional[int] = None
    first_review_min: Optional[int] = None
    first_total_min: int = 0

    inreview_status: Optional[str] = None
    inreview_setup_min: Optional[int] = None
    inreview_aud_min: Optional[int] = None
    inreview_feedback_min: Optional[int] = None
    inreview_total_min: int = 0

    total_minutes: int = 0

    cr_no: Optional[str] = None
    ip_addr: Optional[str] = None
    change_feedback_min: Optional[int] = None
    change_revalidate_min: Optional[int] = None
    lin_std_hold_note: Optional[str] = None

    etc_category: Optional[str] = None
    etc_month: Optional[str] = None
    etc_days: Optional[float] = None
    etc_note: Optional[str] = None

    weight: Optional[int] = None

    custom_fields: Optional[dict[str, Any]] = None

    model_config = ConfigDict(from_attributes=True)

    @field_validator("custom_fields", mode="before")
    @classmethod
    def _parse_custom_fields(cls, value: Any) -> Optional[dict[str, Any]]:
        if value is None or isinstance(value, dict):
            return value
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
            except json.JSONDecodeError:
                return None
            return parsed if isinstance(parsed, dict) else None
        return None

    @classmethod
    def from_orm_with_custom(cls, sp: Any) -> "SubProjectResponse":
        return cls.model_validate(sp)
