'use client';

import { useMemo, useState, type ReactNode } from 'react';
import {
  PROJECT_TYPE_LABEL,
  type Project,
  type ProjectFieldSchema,
  type ProjectHistorySummary,
  type ProjectTimeSummary,
  type SubProject,
  type UserBrief,
} from '../../lib/api';
import ProgressBar from '../../components/ProgressBar';
import ConfirmDialog from '../../components/ConfirmDialog';
import { colorForId } from '../../components/AppShell/colors';
import {
  isLegacyTemplateForProject,
  isTemplateForMajorProject,
} from '../../lib/templateScope';
import {
  SUBPROJECT_OVERDUE_BADGE,
  SUBPROJECT_OVERDUE_LABEL,
  todayISODate,
} from '../../lib/subprojectStatus';
import SubProjectListItem from './SubProjectListItem';
import { checkboxLabelsFromSchemas } from '../lib/subprojectFlags';
import SubProjectListToolbar, {
  applySubProjectFilter,
  EMPTY_SUBPROJECT_FILTER,
  splitCompletedSubprojects,
  type SubProjectListFilter,
} from './SubProjectListToolbar';
import {
  collectVehicleTypes,
  matchSubprojectsByQuery,
  matchSubprojectsByVehicleType,
} from './ProjectListToolbar';
import { usesVerifyTags } from '../lib/verifyTag';
import { exportSubprojectsCsv, exportSubprojectsXlsx } from '../lib/subprojectExport';

const MULTI_ROLE_KEYS = new Set(['verifier_id', 'reviewer_id', 'inreviewer_id']);

type Props = {
  project: Project;
  subprojects: SubProject[];
  timeSummary: ProjectTimeSummary;
  historySummary: ProjectHistorySummary;
  /** 내보내기 시 '프로젝트원 선택' 필드의 id 를 이름으로 바꾸기 위한 템플릿·사용자 목록 */
  fieldSchemas?: ProjectFieldSchema[];
  users?: UserBrief[];
  isAdmin: boolean;
  canManageSubprojects: boolean;
  isOpen: boolean;
  /** B-108: 프로젝트 목록 검색어. 이름이 맞는 하위 프로젝트가 있으면 그것만 보여 준다. */
  subprojectQuery?: string;
  /** B-114/B-126: 목록에서 고른 차종. 고르면 그 차종의 하위 프로젝트만 보여 준다. */
  vehicleType?: string;
  /** B-107: 개요 탭 카드에서 넘어왔을 때 잠깐 강조한다. */
  highlighted?: boolean;
  onToggle: (projectId: number) => void;
  onAddSub: (projectId: number) => void;
  onCsvImport: (projectId: number) => void;
  onOpenSubProgress: (sp: SubProject) => void;
  /** B-73: 담당자별 검증 시간 기록 */
  onOpenSubTime?: (sp: SubProject) => void;
  onEditSub: (sp: SubProject) => void;
  onEditProject: (project: Project) => void;
  onDeleteProject: (project: Project) => void;
  onDuplicateProject: (project: Project) => void;
  /** C-17: 고른 하위 프로젝트 일괄 삭제. 실패하면 오류 문구를 돌려준다. */
  onDeleteSubs?: (subprojectIds: number[]) => Promise<string | null>;
};

export default function ProjectCard({
  project,
  subprojects,
  timeSummary,
  historySummary,
  fieldSchemas = [],
  users = [],
  isAdmin,
  canManageSubprojects,
  isOpen,
  subprojectQuery = '',
  vehicleType = '',
  highlighted = false,
  onToggle,
  onAddSub,
  onCsvImport,
  onOpenSubProgress,
  onOpenSubTime,
  onEditSub,
  onEditProject,
  onDeleteProject,
  onDuplicateProject,
  onDeleteSubs,
}: Props) {
  const exportOptions = useMemo(() => {
    const memberFieldKeys = new Set<string>();
    for (const schema of fieldSchemas) {
      const scoped =
        (project.major_project_id != null &&
          isTemplateForMajorProject(schema, project.major_project_id)) ||
        isLegacyTemplateForProject(schema, project.id);
      if (!scoped) continue;
      for (const field of schema.fields) {
        if (field.field_type === 'members' && !MULTI_ROLE_KEYS.has(field.key)) {
          memberFieldKeys.add(field.key);
        }
      }
    }
    return { memberFieldKeys, users };
  }, [fieldSchemas, project.id, project.major_project_id, users]);
  // A-34: 이 프로젝트에서 쓰는 템플릿의 체크박스 칸 제목 (카드 표시용)
  const checkboxLabels = useMemo(
    () =>
      checkboxLabelsFromSchemas(
        fieldSchemas.filter(
          (schema) =>
            (project.major_project_id != null &&
              isTemplateForMajorProject(schema, project.major_project_id)) ||
            isLegacyTemplateForProject(schema, project.id),
        ),
      ),
    [fieldSchemas, project.id, project.major_project_id],
  );
  // B-92: 정렬·필터는 이 카드 안에서만 쓰는 화면 상태다. 서버에는 보내지 않는다.
  const [subFilter, setSubFilter] = useState<SubProjectListFilter>(
    EMPTY_SUBPROJECT_FILTER,
  );
  // B-108: 검색어와 이름이 맞는 하위 프로젝트가 있으면 그것만 남긴다.
  // 프로젝트 이름만 맞은 경우(맞는 하위 프로젝트가 없음)에는 전부 보여 준다.
  // B-125: 검증 유형 프로젝트면 하위 프로젝트에 검증 상태 태그를 붙이고 태그로 거를 수 있게 한다.
  const showVerifyTags = usesVerifyTags(project.project_type, subprojects);
  // B-126: 이 프로젝트 하위 프로젝트에 입력된 차종 (카드 안 필터 선택지)
  const cardVehicleTypes = useMemo(() => collectVehicleTypes([], subprojects), [subprojects]);
  // B-114/B-126: 차종을 골랐으면 그 차종의 하위 프로젝트만 대상으로 삼는다.
  const vehicleMatches = useMemo(
    () => matchSubprojectsByVehicleType(subprojects, vehicleType),
    [subprojects, vehicleType],
  );
  const vehicleFiltering = vehicleType.trim() !== '';
  const queryMatches = useMemo(
    () => matchSubprojectsByQuery(vehicleMatches, subprojectQuery),
    [vehicleMatches, subprojectQuery],
  );
  const searching = queryMatches.length > 0;
  const visibleSubprojects = useMemo(
    () => applySubProjectFilter(searching ? queryMatches : vehicleMatches, subFilter),
    [searching, queryMatches, vehicleMatches, subFilter],
  );
  // C-14: 상태 필터가 '전체'일 때만 완료된 하위 프로젝트를 아래 묶음으로 뺀다.
  // 상태를 골랐으면 고른 것만 보이므로 나누지 않는다.
  const grouped = useMemo(
    // 검색 중에는 찾은 것이 접힌 묶음에 숨지 않게 나누지 않는다.
    () => (subFilter.status || searching ? null : splitCompletedSubprojects(visibleSubprojects)),
    [subFilter.status, searching, visibleSubprojects],
  );
  const [completedOpen, setCompletedOpen] = useState(() =>
    readOpenCompletedGroups().has(project.id),
  );
  const toggleCompleted = () => {
    setCompletedOpen((current) => {
      const next = !current;
      const ids = readOpenCompletedGroups();
      if (next) ids.add(project.id);
      else ids.delete(project.id);
      writeOpenCompletedGroups(ids);
      return next;
    });
  };
  // C-17: 여러 개 골라 한 번에 삭제
  const canBulkDelete = canManageSubprojects && !!onDeleteSubs && subprojects.length > 0;
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState('');
  // 이미 사라진 항목(다른 사람이 지움 등)은 고른 목록에서 뺀다.
  const selectedSubprojects = subprojects.filter((sp) => selectedIds.has(sp.id));
  const toggleSelected = (sp: SubProject, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(sp.id);
      else next.delete(sp.id);
      return next;
    });
  };
  const stopSelecting = () => {
    setSelecting(false);
    setSelectedIds(new Set());
    setBulkError('');
  };
  const confirmBulkDelete = async () => {
    if (!onDeleteSubs || selectedSubprojects.length === 0) return;
    setBulkBusy(true);
    const error = await onDeleteSubs(selectedSubprojects.map((sp) => sp.id));
    setBulkBusy(false);
    setBulkConfirmOpen(false);
    if (error) {
      setBulkError(error);
      return;
    }
    stopSelecting();
  };
  const renderItem = (sp: SubProject) => (
    <SubProjectListItem
      key={sp.id}
      sp={sp}
      checkboxLabels={checkboxLabels}
      showVerifyTag={showVerifyTags}
      selectable={selecting}
      selected={selectedIds.has(sp.id)}
      onSelectedChange={toggleSelected}
      onClick={onOpenSubProgress}
      onOpenTime={onOpenSubTime}
      canEdit={canManageSubprojects}
      onEdit={onEditSub}
    />
  );
  const total = project.subproject_count ?? subprojects.length;
  const done =
    project.completed_subproject_count ??
    subprojects.filter((sp) => sp.status === 'completed').length;
  const progress = project.progress_percent ?? 0;
  const isCompleted = total > 0 && done >= total;
  // C-15: 프로젝트 자체도 종료일이 지났는데 끝나지 않았으면 표시한다.
  const projectOverdue =
    !isCompleted && !!project.end_date && project.end_date < todayISODate();
  const typeLabel = PROJECT_TYPE_LABEL[project.project_type] ?? project.project_type;
  const topMembers = timeSummary.members.slice(0, 5);
  const topHistoryMembers = historySummary.members.slice(0, 5);
  const periodLabel =
    project.start_date && project.end_date
      ? `${project.start_date} ~ ${project.end_date}`
      : '기간 미설정';
  const majorProjectName = project.major_project?.name ?? '대프로젝트 미분류';

  return (
    <section
      id={`project-card-${project.id}`}
      className={`scroll-mt-24 overflow-hidden rounded-[24px] border bg-white shadow-[0_14px_40px_rgba(28,25,23,0.06)] ${
        highlighted ? 'border-brand ring-2 ring-brand/40' : 'border-border'
      }`}
    >
      <header className="border-b border-border-subtle px-5 py-4">
        <div className="flex flex-wrap items-start gap-3">
          <button
            type="button"
            onClick={() => onToggle(project.id)}
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-border-strong bg-surface-muted text-sm font-semibold text-text-muted transition hover:border-brand hover:text-brand"
            aria-label={isOpen ? '프로젝트 접기' : '프로젝트 펼치기'}
          >
            {isOpen ? '-' : '+'}
          </button>

          <div className="min-w-[220px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full ${colorForId(project.id)}`} />
              <h3 className="text-[17px] font-semibold tracking-[-0.02em] text-text">
                {project.name}
              </h3>
              <span className="rounded-full border border-brand-soft bg-brand-soft px-2.5 py-1 text-tiny font-bold text-brand">
                {majorProjectName}
              </span>
              <span className="rounded-full border border-brand-soft bg-white px-2.5 py-1 text-tiny font-bold text-brand">
                {typeLabel}
              </span>
              {projectOverdue && (
                <span
                  className={`rounded-full px-2.5 py-1 text-tiny font-bold ${SUBPROJECT_OVERDUE_BADGE}`}
                  title={`종료일(${project.end_date})이 지났는데 아직 완료되지 않았습니다.`}
                >
                  {SUBPROJECT_OVERDUE_LABEL}
                </span>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-micro text-text-muted">
              <span>생성일 {new Date(project.created_at).toLocaleDateString('ko-KR')}</span>
              {project.created_by_name && <span>생성: {project.created_by_name}</span>}
              <span>하위 프로젝트 {total}건</span>
              <span>완료 {done}건</span>
              <span>참여 인원 {project.participants.length}명</span>
              <span>{periodLabel}</span>
            </div>
          </div>

          <SummaryPanel>
            <div className="flex items-center justify-between text-micro font-semibold text-text-muted">
              <span>하위 프로젝트</span>
              <span className={isCompleted ? 'text-verify-pass-fg' : 'text-verify-info-fg'}>
                {done}/{total}
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between text-small font-bold text-text">
              <span>진행률</span>
              <span>{Math.round(progress)}%</span>
            </div>
            <ProgressBar
              value={progress}
              className="mt-2"
              ariaLabel={`${project.name} 진행률`}
            />
          </SummaryPanel>

          <SummaryPanel>
            <div className="flex items-center justify-between text-micro font-semibold text-text-muted">
              <span>투입 시간</span>
              <span className="text-text">
                {formatDuration(timeSummary.total_seconds)}
              </span>
            </div>
            <div className="mt-2 space-y-1.5">
              {topMembers.length === 0 ? (
                <p className="text-micro text-text-subtle">
                  아직 기록된 검증 시간이 없습니다.
                </p>
              ) : (
                topMembers.map((member) => (
                  <div
                    key={member.user_id}
                    className="flex items-center justify-between gap-3 text-micro text-text-muted"
                  >
                    <span className="truncate">{member.user_name}</span>
                    <span className="shrink-0 font-semibold text-text">
                      {formatDuration(member.total_seconds)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </SummaryPanel>

          <SummaryPanel>
            <div className="flex items-center justify-between text-micro font-semibold text-text-muted">
              <span>수행 이력</span>
              <span className="text-text">
                {historySummary.total_completed_count}건
              </span>
            </div>
            <div className="mt-2 space-y-1.5">
              {topHistoryMembers.length === 0 ? (
                <p className="text-micro text-text-subtle">
                  아직 완료 이력이 없습니다.
                </p>
              ) : (
                // B-119: 수행 이력은 담당자별 완료 건수만 보여 준다 (시간은 '투입 시간' 카드).
                topHistoryMembers.map((member) => (
                  <div
                    key={member.user_id}
                    className="flex items-center justify-between gap-3 text-micro text-text-muted"
                  >
                    <span className="truncate">{member.user_name}</span>
                    <span className="shrink-0 font-semibold text-text">
                      {member.completed_count}건
                    </span>
                  </div>
                ))
              )}
            </div>
          </SummaryPanel>

          {(isAdmin || canManageSubprojects) && (
            <div className="flex flex-wrap gap-2">
              {isAdmin && (
                <>
                  <ActionButton onClick={() => onEditProject(project)}>
                    프로젝트 수정
                  </ActionButton>
                  <ActionButton onClick={() => onDuplicateProject(project)}>
                    프로젝트 복사
                  </ActionButton>
                  <ActionButton tone="danger" onClick={() => onDeleteProject(project)}>
                    프로젝트 삭제
                  </ActionButton>
                  <ActionButton onClick={() => onCsvImport(project.id)}>
                    CSV 업무 가져오기
                  </ActionButton>
                  <ActionButton
                    onClick={() => exportSubprojectsCsv(project, subprojects, exportOptions)}
                    title="메모장으로 열고 고칠 수 있습니다. 고친 파일은 'CSV 업무 가져오기'로 다시 넣을 수 있습니다."
                  >
                    CSV 추출
                  </ActionButton>
                  <ActionButton
                    onClick={() => exportSubprojectsXlsx(project, subprojects, exportOptions)}
                    title="엑셀이 있는 PC에서 보고서·공유용으로 씁니다. 가져오기에는 CSV를 쓰세요."
                  >
                    XLSX 추출
                  </ActionButton>
                </>
              )}
              <button
                type="button"
                onClick={() => onAddSub(project.id)}
                className="rounded-[14px] bg-brand px-4 py-2 text-micro font-bold text-white shadow-[0_8px_20px_rgba(0,72,255,0.24)] transition hover:bg-brand-hover"
              >
                + 하위 프로젝트 추가
              </button>
            </div>
          )}
        </div>
      </header>

      {isOpen && (
        <div className="bg-surface-muted px-5 py-5">
          {/* B-92: 하위 프로젝트가 여러 건일 때만 정렬·필터를 보여준다. */}
          {subprojects.length > 1 && (
            <SubProjectListToolbar
              value={subFilter}
              onChange={setSubFilter}
              total={subprojects.length}
              visible={visibleSubprojects.length}
              showVerifyTags={showVerifyTags}
              vehicleTypes={cardVehicleTypes}
            />
          )}
          {canBulkDelete && (
            <div className="mb-3 flex flex-wrap items-center gap-2 text-micro">
              {selecting ? (
                <>
                  <span className="font-semibold text-text">
                    {selectedSubprojects.length}건 선택
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const shown =
                        grouped && !completedOpen ? grouped.active : visibleSubprojects;
                      setSelectedIds(new Set(shown.map((sp) => sp.id)));
                    }}
                    className="rounded-lg border border-border bg-white px-3 py-1.5 font-semibold text-text-muted hover:bg-surface-muted"
                  >
                    보이는 항목 모두 선택
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set())}
                    disabled={selectedSubprojects.length === 0}
                    className="rounded-lg border border-border bg-white px-3 py-1.5 font-semibold text-text-muted hover:bg-surface-muted disabled:opacity-50"
                  >
                    선택 해제
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBulkError('');
                      setBulkConfirmOpen(true);
                    }}
                    disabled={selectedSubprojects.length === 0}
                    className="rounded-lg border border-verify-fail-bg bg-white px-3 py-1.5 font-bold text-verify-fail-fg hover:bg-verify-fail-bg disabled:opacity-50"
                  >
                    선택한 {selectedSubprojects.length}건 삭제
                  </button>
                  <button
                    type="button"
                    onClick={stopSelecting}
                    className="rounded-lg px-3 py-1.5 font-semibold text-text-subtle hover:bg-surface-muted"
                  >
                    취소
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setSelecting(true)}
                  className="rounded-lg border border-border bg-white px-3 py-1.5 font-semibold text-text-muted hover:bg-surface-muted"
                >
                  여러 개 골라서 삭제
                </button>
              )}
              {bulkError && (
                <span className="font-semibold text-verify-fail-fg">{bulkError}</span>
              )}
            </div>
          )}
          {vehicleFiltering && (
            <p className="mb-3 rounded-lg bg-brand-soft px-3 py-2 text-micro font-semibold text-brand">
              차종 &quot;{vehicleType.trim()}&quot; 하위 프로젝트 {vehicleMatches.length}건만 보여 줍니다. (전체 {subprojects.length}건)
            </p>
          )}
          {searching && (
            <p className="mb-3 rounded-lg bg-brand-soft px-3 py-2 text-micro font-semibold text-brand">
              검색어 &quot;{subprojectQuery.trim()}&quot; 와 이름이 맞는 하위 프로젝트 {queryMatches.length}건만 보여 줍니다. (전체 {subprojects.length}건)
            </p>
          )}
          {subprojects.length === 0 ? (
            <p className="rounded-[18px] border border-dashed border-border-strong bg-white px-5 py-8 text-center text-sm text-text-subtle">
              아직 등록된 하위 프로젝트가 없습니다.
              {canManageSubprojects ? ' 오른쪽 버튼에서 바로 추가할 수 있습니다.' : ''}
            </p>
          ) : visibleSubprojects.length === 0 ? (
            <p className="rounded-[18px] border border-dashed border-border-strong bg-white px-5 py-8 text-center text-sm text-text-subtle">
              조건에 맞는 하위 프로젝트가 없습니다.
            </p>
          ) : grouped ? (
            <>
              {grouped.active.length > 0 ? (
                <ul className="space-y-3">{grouped.active.map(renderItem)}</ul>
              ) : (
                <p className="rounded-[18px] border border-dashed border-border-strong bg-white px-5 py-5 text-center text-sm text-text-subtle">
                  진행 중인 하위 프로젝트가 없습니다. 모두 완료되었습니다.
                </p>
              )}
              {grouped.completed.length > 0 && (
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={toggleCompleted}
                    aria-expanded={completedOpen}
                    className="flex w-full items-center gap-2 rounded-[14px] border border-border bg-white px-4 py-2.5 text-left text-small font-semibold text-text-muted transition hover:bg-surface-subtle"
                  >
                    <span
                      aria-hidden
                      className={`inline-block text-tiny transition-transform ${completedOpen ? 'rotate-90' : ''}`}
                    >
                      ▶
                    </span>
                    <span>완료된 하위 프로젝트</span>
                    <span className="rounded-full bg-verify-pass-bg px-2 py-0.5 text-tiny font-bold text-verify-pass-fg">
                      {grouped.completed.length}건
                    </span>
                    <span className="ml-auto text-tiny font-normal text-text-subtle">
                      {completedOpen ? '접기' : '펼치기'}
                    </span>
                  </button>
                  {completedOpen && (
                    <ul className="mt-3 space-y-3">{grouped.completed.map(renderItem)}</ul>
                  )}
                </div>
              )}
            </>
          ) : (
            <ul className="space-y-3">{visibleSubprojects.map(renderItem)}</ul>
          )}
        </div>
      )}
      <ConfirmDialog
        open={bulkConfirmOpen}
        title="하위 프로젝트 삭제"
        description={bulkDeleteDescription(selectedSubprojects)}
        confirmLabel={`${selectedSubprojects.length}건 삭제`}
        busy={bulkBusy}
        onConfirm={() => void confirmBulkDelete()}
        onClose={() => setBulkConfirmOpen(false)}
      />
    </section>
  );
}

/** C-17: 삭제 확인 문구. 이름은 앞의 5건까지만 적는다. */
function bulkDeleteDescription(subprojects: SubProject[]) {
  const names = subprojects.slice(0, 5).map((sp) => `· ${sp.name}`);
  if (subprojects.length > 5) names.push(`외 ${subprojects.length - 5}건`);
  return [
    `하위 프로젝트 ${subprojects.length}건을 삭제할까요?`,
    ...names,
    '기록된 진행률과 검증 시간도 함께 삭제되며 되돌릴 수 없습니다.',
  ].join('\n');
}

// C-14: 완료 묶음을 펼쳐 둔 프로젝트 id. 처음에는 모두 접혀 있다.
const OPEN_COMPLETED_KEY = 'surelog.projects.openCompletedGroups';

function readOpenCompletedGroups(): Set<number> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(OPEN_COMPLETED_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === 'number') : []);
  } catch {
    return new Set();
  }
}

function writeOpenCompletedGroups(ids: Set<number>) {
  try {
    window.localStorage.setItem(OPEN_COMPLETED_KEY, JSON.stringify([...ids]));
  } catch {
    // 저장소를 쓸 수 없으면 이번 화면에서만 유지한다.
  }
}

function SummaryPanel({ children }: { children: ReactNode }) {
  return (
    <div className="min-w-[220px] flex-1 rounded-[18px] border border-border-subtle bg-surface-muted px-4 py-3">
      {children}
    </div>
  );
}

function ActionButton({
  children,
  onClick,
  tone = 'default',
  title,
}: {
  children: ReactNode;
  onClick: () => void;
  tone?: 'default' | 'danger';
  /** 마우스를 올리면 보이는 짧은 설명 */
  title?: string;
}) {
  const className =
    tone === 'danger'
      ? 'rounded-[14px] border border-verify-fail-bg bg-white px-4 py-2 text-micro font-bold text-verify-fail-fg transition hover:bg-verify-fail-bg'
      : 'rounded-[14px] border border-brand-soft bg-white px-4 py-2 text-micro font-bold text-brand transition hover:bg-brand-soft';

  return (
    <button type="button" onClick={onClick} className={className} title={title}>
      {children}
    </button>
  );
}

function formatDuration(totalSeconds: number) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours === 0) return `${minutes}분`;
  if (minutes === 0) return `${hours}시간`;
  return `${hours}시간 ${minutes}분`;
}
