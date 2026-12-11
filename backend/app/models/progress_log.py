"""
ProgressLog: 프로젝트별 일일 진척률 로그.

main_branch에서 도입된 기능이며, 날짜별로 본인이 오늘 한 일과 그때의 진행률(%)을
코멘트와 함께 기록한다. SubProject의 진척도 자동 계산과는 별개로,
사용자가 직접 기록하는 업무 일지 성격이다.
"""
from datetime import date, datetime

from sqlalchemy import Date, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base


# B-124: 진행률 단계 순서. None 은 '구분 없음'.
PROGRESS_STAGES = ("first_verify", "inreview", "change")
PROGRESS_STAGE_ORDER: tuple[str | None, ...] = (None, *PROGRESS_STAGES)


class ProgressLog(Base):
    __tablename__ = "progress_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    project_id: Mapped[int] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    subproject_id: Mapped[int | None] = mapped_column(
        ForeignKey("subprojects.id", ondelete="CASCADE"), nullable=True, index=True
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    progress_percent: Mapped[int] = mapped_column(Integer, nullable=False)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    work_date: Mapped[date] = mapped_column(Date, nullable=False)
    # B-124: 어느 업무 단계의 진행률인지 (first_verify / inreview / change).
    # 비어 있으면 단계 구분 없는 기록(예전 기록 포함).
    stage: Mapped[str | None] = mapped_column(String(20), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )

    project = relationship("Project", back_populates="progress_logs")
    subproject = relationship("SubProject")
    user = relationship("User")

    @property
    def user_name(self) -> str | None:
        return self.user.name if self.user else None
