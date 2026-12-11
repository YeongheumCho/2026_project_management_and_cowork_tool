import { describe, expect, it } from 'vitest';
import type { SubProject } from '../app/lib/api';
import {
  applySubProjectFilter,
  EMPTY_SUBPROJECT_FILTER,
} from '../app/projects/components/SubProjectListToolbar';
import { usesVerifyTags, verifyTagOf, type VerifyTag } from '../app/projects/lib/verifyTag';

function sp(
  id: number,
  first_verify_status: SubProject['first_verify_status'],
  vehicle_type: string | null = null,
): SubProject {
  return {
    id,
    name: `sp${id}`,
    status: 'in_progress',
    start_date: '2026-10-01',
    end_date: '2026-12-31',
    progress: 0,
    first_verify_status,
    vehicle_type,
  } as SubProject;
}

describe('B-125: 검증 상태 태그', () => {
  it('1차 검증 상태를 태그로 묶는다', () => {
    expect(verifyTagOf(sp(1, null))).toBe('waiting');
    expect(verifyTagOf(sp(1, 'not_started'))).toBe('waiting');
    expect(verifyTagOf(sp(1, 'in_progress'))).toBe('in_progress');
    expect(verifyTagOf(sp(1, 'review_in_progress'))).toBe('in_progress');
    expect(verifyTagOf(sp(1, 'review_done'))).toBe('done');
    expect(verifyTagOf(sp(1, 'fail_issue'))).toBe('done_issue');
    expect(verifyTagOf(sp(1, 'pass_issue'))).toBe('done_issue');
    expect(verifyTagOf(sp(1, 'all_pass'))).toBe('all_pass');
  });

  it('검증 유형이거나 검증 상태가 있는 프로젝트에만 태그를 쓴다', () => {
    expect(usesVerifyTags('regular_inspection', [])).toBe(true);
    expect(usesVerifyTags('etc_task', [sp(1, null)])).toBe(false);
    expect(usesVerifyTags('general', [sp(1, 'in_progress')])).toBe(true);
  });

  it('태그로 하위 프로젝트를 거른다', () => {
    const list = [sp(1, 'fail_issue'), sp(2, 'all_pass'), sp(3, null), sp(4, 'pass_issue')];
    const ids = (verifyTag: VerifyTag | '') =>
      applySubProjectFilter(list, { ...EMPTY_SUBPROJECT_FILTER, verifyTag }).map(
        (item) => item.id,
      );
    expect(ids('done_issue')).toEqual([1, 4]);
    expect(ids('waiting')).toEqual([3]);
    expect(ids('')).toEqual([1, 2, 3, 4]);
  });
});

describe('B-126: 카드 안 차종 필터', () => {
  it('입력된 차종이 같은 하위 프로젝트만 남기고, 태그 필터와 함께 쓸 수 있다', () => {
    const list = [sp(1, 'all_pass', 'MX5PE'), sp(2, 'in_progress', ' MX5PE '), sp(3, 'all_pass', 'NQ6')];
    const pick = (vehicleType: string, verifyTag: '' | 'all_pass' = '') =>
      applySubProjectFilter(list, { ...EMPTY_SUBPROJECT_FILTER, vehicleType, verifyTag }).map(
        (item) => item.id,
      );
    expect(pick('MX5PE')).toEqual([1, 2]);
    expect(pick('MX5PE', 'all_pass')).toEqual([1]);
    expect(pick('')).toEqual([1, 2, 3]);
  });
});
