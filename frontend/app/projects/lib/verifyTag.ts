import type { SubProject, VerifyState } from '../../lib/api';

/**
 * B-125: 검증 상태 태그.
 * 1차 검증 상태(first_verify_status)를 사람이 보기 쉬운 몇 가지 묶음으로 나눈다.
 * 카드에 태그로 붙이고, 하위 프로젝트 목록에서 태그로 거른다.
 */
export type VerifyTag = 'waiting' | 'in_progress' | 'done' | 'done_issue' | 'all_pass';

export const VERIFY_TAGS: VerifyTag[] = ['waiting', 'in_progress', 'done', 'done_issue', 'all_pass'];

export const VERIFY_TAG_LABEL: Record<VerifyTag, string> = {
  waiting: '검증 대기',
  in_progress: '검증 중',
  done: '검증 완료',
  done_issue: '검증 완료(FAIL/PASS ISSUE)',
  all_pass: '검증 완료(ALL PASS)',
};

export const VERIFY_TAG_CLASS: Record<VerifyTag, string> = {
  waiting: 'border-border bg-surface-muted text-text-muted',
  in_progress: 'border-brand-soft bg-brand-soft text-brand',
  done: 'border-verify-pass-bg bg-verify-pass-bg text-verify-pass-fg',
  done_issue: 'border-verify-fail-bg bg-verify-fail-bg text-verify-fail-fg',
  all_pass: 'border-verify-pass-fg bg-verify-pass-bg text-verify-pass-fg',
};

const TAG_BY_STATE: Partial<Record<VerifyState, VerifyTag>> = {
  not_started: 'waiting',
  in_progress: 'in_progress',
  // 리뷰를 기다리거나 리뷰 중인 것도 아직 검증이 끝나지 않은 것으로 본다.
  review_waiting: 'in_progress',
  review_in_progress: 'in_progress',
  // '검증 완료' 는 FAIL/PASS 구분 없이 끝난 상태다.
  review_done: 'done',
  fail_issue: 'done_issue',
  pass_issue: 'done_issue',
  all_pass: 'all_pass',
};

/** 1차 검증 상태가 비어 있으면 아직 시작 전(검증 대기)으로 본다. */
export function verifyTagOf(sp: Pick<SubProject, 'first_verify_status'>): VerifyTag {
  const state = sp.first_verify_status;
  return (state && TAG_BY_STATE[state]) || 'waiting';
}

const INSPECTION_PROJECT_TYPES = new Set([
  'official_inspection',
  'regular_inspection',
  'change_inspection',
]);

/** 검증 상태 태그를 보여 줄 프로젝트인지 (검증 유형이거나, 하위 프로젝트에 검증 상태가 하나라도 있으면). */
export function usesVerifyTags(
  projectType: string,
  subprojects: Pick<SubProject, 'first_verify_status'>[],
): boolean {
  return (
    INSPECTION_PROJECT_TYPES.has(projectType) ||
    subprojects.some((sp) => !!sp.first_verify_status)
  );
}
