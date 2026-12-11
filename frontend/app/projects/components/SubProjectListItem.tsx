'use client';

import {
  VERIFY_STATE_LABEL,
  verificationLevelLabel,
  type SubProject,
} from '../../lib/api';
import { colorForId } from '../../components/AppShell/colors';
import ProgressBar from '../../components/ProgressBar';
import {
  isSubprojectOverdue,
  subprojectBadgeClass,
  subprojectStatusLabel,
} from '../../lib/subprojectStatus';
import { subprojectFlags } from '../lib/subprojectFlags';
import { VERIFY_TAG_CLASS, VERIFY_TAG_LABEL, verifyTagOf } from '../lib/verifyTag';

type Props = {
  sp: SubProject;
  /** A-34: 이 프로젝트 템플릿의 체크박스 칸 (키 → 제목) */
  checkboxLabels?: Map<string, string>;
  /** B-125: 검증 상태 태그를 붙일지 */
  showVerifyTag?: boolean;
  /** C-17: 일괄 삭제용 선택 */
  selectable?: boolean;
  selected?: boolean;
  onSelectedChange?: (sp: SubProject, checked: boolean) => void;
  onClick: (sp: SubProject) => void;
  canEdit?: boolean;
  onEdit?: (sp: SubProject) => void;
  /** B-73: 담당자별 검증 시간 기록 창 열기 */
  onOpenTime?: (sp: SubProject) => void;
};

export default function SubProjectListItem({
  sp,
  checkboxLabels = EMPTY_LABELS,
  showVerifyTag = false,
  selectable = false,
  selected = false,
  onSelectedChange,
  onClick,
  onOpenTime,
  canEdit = false,
  onEdit,
}: Props) {
  const level = verificationLevelLabel(sp.verification_level) || null;
  const first = sp.first_verify_status
    ? VERIFY_STATE_LABEL[sp.first_verify_status]
    : null;
  const inReview = sp.inreview_status
    ? VERIFY_STATE_LABEL[sp.inreview_status]
    : null;
  const metaBits = [
    sp.controller_name,
    level,
    sp.vehicle_type,
    sp.function_name,
    crNoLabel(sp.cr_no),
  ].filter(Boolean);
  const assigneeLabel = sp.assignees?.length
    ? sp.assignees.map((assignee) => assignee.name).join(', ')
    : (sp.assignee?.name ?? '미지정');
  const verifierLabel = roleNames(sp.verifiers, sp.verifier);
  const reviewerLabel = roleNames(sp.reviewers, sp.reviewer);
  const inreviewerLabel = roleNames(sp.inreviewers, sp.inreviewer);
  // C-15: 완료 전인데 종료일이 지났으면 눈에 띄게 하고 할 일을 알려 준다.
  const overdue = isSubprojectOverdue(sp);
  // B-111: 일을 시작했는데(진행률이 있거나 완료) 검증 시간이 한 번도 안 남았으면 누락으로 보고 알려 준다.
  const timeMissing =
    !!onOpenTime && (sp.total_minutes ?? 0) === 0 && (sp.status === 'completed' || sp.progress > 0);
  const flags = subprojectFlags(sp, checkboxLabels);
  const verifyTag = showVerifyTag ? verifyTagOf(sp) : null;

  return (
    <li>
      <div
        className={`rounded-[20px] border bg-white px-4 py-4 shadow-[0_8px_24px_rgba(28,25,23,0.04)] ${
          overdue ? 'border-verify-fail-bg border-l-4 border-l-verify-fail-fg' : 'border-border'
        }`}
      >
        <div className="flex flex-wrap items-start gap-3">
          {selectable && (
            <input
              type="checkbox"
              checked={selected}
              onChange={(event) => onSelectedChange?.(sp, event.target.checked)}
              aria-label={`${sp.name} 선택`}
              className="mt-1 h-4 w-4 shrink-0 accent-brand"
            />
          )}
          <div className={`mt-1 h-2.5 w-2.5 rounded-full ${colorForId(sp.project_id)}`} />

          <button
            type="button"
            onClick={() => onClick(sp)}
            className="min-w-[220px] flex-1 text-left"
          >
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-md font-semibold text-text">{sp.name}</p>
              <span
                className={`rounded-full px-2.5 py-1 text-tiny font-bold uppercase tracking-[0.08em] ${subprojectBadgeClass(sp)}`}
              >
                {subprojectStatusLabel(sp)}
              </span>
              {verifyTag && (
                <span
                  className={`rounded-full border px-2.5 py-1 text-tiny font-bold ${VERIFY_TAG_CLASS[verifyTag]}`}
                  title="1차 검증 상태"
                >
                  #{VERIFY_TAG_LABEL[verifyTag]}
                </span>
              )}
              {timeMissing && (
                <span
                  className="rounded-full border border-verify-warn-bg bg-verify-warn-bg px-2.5 py-1 text-tiny font-bold text-verify-warn-fg"
                  title="세팅·AUD·작성 시간이 아직 한 번도 기록되지 않았습니다. '검증 시간'을 눌러 입력하거나, 개요 탭 스톱워치로 재면 자동으로 기록됩니다."
                >
                  검증 시간 미입력
                </span>
              )}
              {sp.upload_done && (
                <span className="rounded-full border border-verify-pass-bg bg-verify-pass-bg px-2.5 py-1 text-tiny font-bold uppercase tracking-[0.08em] text-verify-pass-fg">
                  업로드 완료
                </span>
              )}
              {flags.map((flag) => (
                <span
                  key={flag.key}
                  className="rounded-full border border-verify-warn-bg bg-verify-warn-bg px-2.5 py-1 text-tiny font-bold text-verify-warn-fg"
                  title={flag.detail}
                >
                  {flag.label}
                </span>
              ))}
            </div>

            {metaBits.length > 0 && (
              <p className="mt-1 text-micro text-text-muted">
                {metaBits.join(' · ')}
              </p>
            )}

            {(first || inReview) && (
              <p className="mt-1 text-micro text-text-muted">
                1차 검증: {first ?? '-'} · InReview: {inReview ?? '-'}
              </p>
            )}
            {(verifierLabel || reviewerLabel || inreviewerLabel) && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {verifierLabel && <RoleBadge label="검증" value={verifierLabel} />}
                {reviewerLabel && <RoleBadge label="리뷰" value={reviewerLabel} />}
                {inreviewerLabel && <RoleBadge label="InReview" value={inreviewerLabel} />}
              </div>
            )}
          </button>

          <div className="min-w-[150px] text-right">
            <p className="text-micro text-text-muted">
              {sp.start_date} -{' '}
              <span className={overdue ? 'font-semibold text-verify-fail-fg' : undefined}>
                {sp.end_date}
              </span>
            </p>
            <p className="mt-1 text-micro font-semibold text-text-muted">
              {assigneeLabel}
            </p>
            {sp.created_by_name && (
              <p className="mt-1 text-tiny text-text-subtle">생성: {sp.created_by_name}</p>
            )}
          </div>
        </div>

        {overdue && (
          <p className="mt-3 rounded-lg bg-verify-fail-bg px-3 py-2 text-micro text-verify-fail-fg">
            종료일({sp.end_date})이 지났는데 아직 완료되지 않았습니다. 진행률을 기록하거나,
            {canEdit && onEdit
              ? " 일정이 바뀌었으면 '하위 프로젝트 수정'에서 종료일을 고쳐 주세요."
              : ' 일정이 바뀌었으면 관리자에게 종료일 수정을 요청해 주세요.'}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-micro text-text-muted">
          {/*
            A-29: 최소 폭이 160px 이라 좁은 화면에서 줄바꿈 대신 진행률 바만 계속
            찌그러졌다(1280px 599px -> 640px 214px). 버튼 줄과 나란히 둘 수 없을
            만큼 좁아지면 아예 아래로 내려가도록 최소 폭을 키웠다.
          */}
          <div className="min-w-[280px] flex-1">
            <div className="mb-1 flex items-center justify-between">
              <span>진행률</span>
              <span className="font-semibold text-text">
                {sp.progress.toFixed(0)}%
              </span>
            </div>
            <ProgressBar
              value={sp.progress}
              ariaLabel={`${sp.name} 진행률`}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onClick(sp)}
              className="rounded-lg bg-brand px-3 py-1.5 text-tiny font-bold text-white hover:bg-brand-hover"
            >
              진행률 기록
            </button>
            {onOpenTime && (
              <button
                type="button"
                onClick={() => onOpenTime(sp)}
                className="rounded-lg border border-border bg-white px-3 py-1.5 text-tiny font-bold text-text-muted hover:bg-surface-muted"
              >
                검증 시간
              </button>
            )}
            {canEdit && onEdit && (
              <button
                type="button"
                onClick={() => onEdit(sp)}
                className="rounded-lg border border-brand-soft bg-white px-3 py-1.5 text-tiny font-bold text-brand hover:bg-brand-soft"
              >
                하위 프로젝트 수정
              </button>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

const EMPTY_LABELS = new Map<string, string>();

function RoleBadge({ label, value }: { label: string; value: string }) {
  return (
    <span className="rounded-full border border-border bg-surface-muted px-2 py-0.5 text-tiny font-semibold text-text-muted">
      {label}: <span className="text-text">{value}</span>
    </span>
  );
}

function roleNames(
  members: Array<{ id: number; name: string }> | undefined,
  legacyMember: { id: number; name: string } | null | undefined,
) {
  if (members?.length) return members.map((member) => member.name).join(', ');
  return legacyMember?.name ?? '';
}

function crNoLabel(crNo: string | null | undefined) {
  const trimmed = crNo?.trim();
  if (!trimmed) return null;
  return `VCDS-${trimmed.replace(/^VCDS[-\s]*/i, '')}`;
}
