'use client';

import type { SubProject } from '../../lib/api';
import { isSubprojectOverdue, todayISODate } from '../../lib/subprojectStatus';
import { VERIFY_TAG_LABEL, VERIFY_TAGS, verifyTagOf, type VerifyTag } from '../lib/verifyTag';

/**
 * B-92: 하위 프로젝트 목록 정렬·필터.
 *
 * 프로젝트 목록 툴바(ProjectListToolbar)와 같은 모양을 쓰되,
 * 프로젝트 카드 안에 들어가므로 더 작게 잡았다.
 */

export type SubProjectSortKey =
  | 'default'
  | 'name_asc'
  | 'name_desc'
  | 'progress_desc'
  | 'progress_asc';

// C-15: overdue 는 상태값이 아니라 '완료 전인데 종료일이 지남' 이다.
export type SubProjectStatusFilter = '' | 'in_progress' | 'completed' | 'planned' | 'overdue';

export type SubProjectListFilter = {
  sortKey: SubProjectSortKey;
  status: SubProjectStatusFilter;
  /** B-125: 검증 상태 태그. 비우면 전체 */
  verifyTag?: VerifyTag | '';
  /** B-126: 하위 프로젝트에 입력된 차종. 비우면 전체 */
  vehicleType?: string;
};

export const EMPTY_SUBPROJECT_FILTER: SubProjectListFilter = {
  sortKey: 'default',
  status: '',
  verifyTag: '',
  vehicleType: '',
};

const SORT_LABEL: Record<SubProjectSortKey, string> = {
  default: '기본 순서',
  name_asc: '이름 오름차순',
  name_desc: '이름 내림차순',
  progress_desc: '진행률 높은 순',
  progress_asc: '진행률 낮은 순',
};

const STATUS_LABEL: Record<SubProjectStatusFilter, string> = {
  '': '전체 상태',
  in_progress: '진행중',
  completed: '진행 완료',
  planned: '미진행',
  overdue: '기한 초과',
};

const controlClass =
  'h-8 rounded-lg border border-border bg-white px-2 text-micro text-text outline-none transition focus:border-brand';

/** 필터와 정렬을 적용한 목록을 돌려준다. 원본은 건드리지 않는다. */
export function applySubProjectFilter(
  subprojects: SubProject[],
  filter: SubProjectListFilter,
  todayIso: string = todayISODate(),
): SubProject[] {
  const byStatus =
    filter.status === 'overdue'
      ? subprojects.filter((sp) => isSubprojectOverdue(sp, todayIso))
      : filter.status
        ? subprojects.filter((sp) => sp.status === filter.status)
        : subprojects;
  const verifyTag = filter.verifyTag ?? '';
  const vehicleType = (filter.vehicleType ?? '').trim();
  const filtered =
    verifyTag || vehicleType
      ? byStatus.filter(
          (sp) =>
            (!verifyTag || verifyTagOf(sp) === verifyTag) &&
            (!vehicleType || (sp.vehicle_type ?? '').trim() === vehicleType),
        )
      : byStatus;

  if (filter.sortKey === 'default') return filtered;

  const sorted = filtered.slice();
  switch (filter.sortKey) {
    case 'name_asc':
      sorted.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
      break;
    case 'name_desc':
      sorted.sort((a, b) => b.name.localeCompare(a.name, 'ko'));
      break;
    case 'progress_desc':
      sorted.sort((a, b) => b.progress - a.progress);
      break;
    case 'progress_asc':
      sorted.sort((a, b) => a.progress - b.progress);
      break;
  }
  return sorted;
}

/** C-14: 완료된 것과 아닌 것으로 나눈다. 순서(정렬 결과)는 그대로 둔다. */
export function splitCompletedSubprojects(subprojects: SubProject[]): {
  active: SubProject[];
  completed: SubProject[];
} {
  const active: SubProject[] = [];
  const completed: SubProject[] = [];
  for (const sp of subprojects) {
    (sp.status === 'completed' ? completed : active).push(sp);
  }
  return { active, completed };
}

type Props = {
  value: SubProjectListFilter;
  onChange: (next: SubProjectListFilter) => void;
  total: number;
  visible: number;
  /** B-125: 검증 상태 태그 필터를 보여 줄지 */
  showVerifyTags?: boolean;
  /** B-126: 이 프로젝트 하위 프로젝트에 입력된 차종 */
  vehicleTypes?: string[];
};

export default function SubProjectListToolbar({
  value,
  onChange,
  total,
  visible,
  showVerifyTags = false,
  vehicleTypes = [],
}: Props) {
  const changed =
    value.sortKey !== EMPTY_SUBPROJECT_FILTER.sortKey ||
    value.status !== EMPTY_SUBPROJECT_FILTER.status ||
    !!value.verifyTag ||
    !!value.vehicleType;

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <select
        value={value.status}
        onChange={(event) =>
          onChange({
            ...value,
            status: event.target.value as SubProjectStatusFilter,
          })
        }
        className={controlClass}
        aria-label="하위 프로젝트 상태 필터"
      >
        {(Object.keys(STATUS_LABEL) as SubProjectStatusFilter[]).map((key) => (
          <option key={key} value={key}>
            {STATUS_LABEL[key]}
          </option>
        ))}
      </select>

      {showVerifyTags && (
        <select
          value={value.verifyTag ?? ''}
          onChange={(event) =>
            onChange({ ...value, verifyTag: event.target.value as VerifyTag | '' })
          }
          className={controlClass}
          aria-label="검증 상태 태그 필터"
        >
          <option value="">전체 검증 상태</option>
          {VERIFY_TAGS.map((tag) => (
            <option key={tag} value={tag}>
              {VERIFY_TAG_LABEL[tag]}
            </option>
          ))}
        </select>
      )}

      {(vehicleTypes.length > 0 || !!value.vehicleType) && (
        <select
          value={value.vehicleType ?? ''}
          onChange={(event) => onChange({ ...value, vehicleType: event.target.value })}
          className={controlClass}
          aria-label="하위 프로젝트 차종 필터"
        >
          <option value="">전체 차종</option>
          {vehicleTypes.map((vehicleType) => (
            <option key={vehicleType} value={vehicleType}>
              {vehicleType}
            </option>
          ))}
        </select>
      )}

      <select
        value={value.sortKey}
        onChange={(event) =>
          onChange({
            ...value,
            sortKey: event.target.value as SubProjectSortKey,
          })
        }
        className={controlClass}
        aria-label="하위 프로젝트 정렬"
      >
        {(Object.keys(SORT_LABEL) as SubProjectSortKey[]).map((key) => (
          <option key={key} value={key}>
            {SORT_LABEL[key]}
          </option>
        ))}
      </select>

      {changed && (
        <button
          type="button"
          onClick={() => onChange(EMPTY_SUBPROJECT_FILTER)}
          className="h-8 rounded-lg border border-border bg-white px-2.5 text-micro font-semibold text-text-muted transition hover:bg-surface-muted"
        >
          초기화
        </button>
      )}

      <span className="ml-auto text-micro text-text-subtle">
        {visible}/{total}건
      </span>
    </div>
  );
}
