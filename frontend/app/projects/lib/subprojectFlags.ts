import type { ProjectFieldSchema, SubProject } from '../../lib/api';

/**
 * A-34: 하위 프로젝트 카드 제목 옆에 붙이는 표시.
 * - 이슈 / 특이사항 칸에 내용을 적으면 '이슈', '특이사항'
 * - 템플릿의 체크박스 칸을 체크하면 그 칸의 제목
 * 업로드 완료는 따로 초록색 배지로 보여 주므로 여기서는 뺀다.
 */
export type SubprojectFlag = {
  key: string;
  label: string;
  /** 마우스를 올렸을 때 보여 줄 내용 (이슈·특이사항 본문) */
  detail?: string;
};

const SEPARATE_BADGE_KEYS = new Set(['upload_done']);

/** 템플릿들의 체크박스 칸: 키 → 칸 제목. 같은 키가 여러 템플릿에 있으면 먼저 나온 제목을 쓴다. */
export function checkboxLabelsFromSchemas(
  schemas: ProjectFieldSchema[],
): Map<string, string> {
  const labels = new Map<string, string>();
  for (const schema of schemas) {
    for (const field of schema.fields) {
      if (field.field_type !== 'checkbox' || labels.has(field.key)) continue;
      labels.set(field.key, field.label.trim() || field.key);
    }
  }
  return labels;
}

function isChecked(value: unknown) {
  return value === true || value === 'true';
}

/** 칸에 실제 내용이 있는지. 체크박스로 쓰인 칸의 'false' 는 비어 있는 것으로 본다. */
function noteText(value: string | null | undefined) {
  const text = (value ?? '').trim();
  return text === 'false' ? '' : text;
}

export function subprojectFlags(
  sp: Pick<SubProject, 'issue_note' | 'special_note' | 'custom_fields'>,
  checkboxLabels: Map<string, string>,
): SubprojectFlag[] {
  const flags: SubprojectFlag[] = [];
  const push = (flag: SubprojectFlag) => {
    // 이슈 체크박스와 이슈 내용을 둘 다 쓰는 템플릿에서 같은 표시가 두 번 붙지 않게 한다.
    if (!flags.some((item) => item.label === flag.label)) flags.push(flag);
  };

  const issue = noteText(sp.issue_note);
  if (issue) push({ key: 'issue_note', label: '이슈', detail: issue === 'true' ? undefined : issue });
  const special = noteText(sp.special_note);
  if (special) {
    push({ key: 'special_note', label: '특이사항', detail: special === 'true' ? undefined : special });
  }

  for (const [key, label] of checkboxLabels) {
    if (SEPARATE_BADGE_KEYS.has(key)) continue;
    if (isChecked(sp.custom_fields?.[key])) push({ key, label });
  }
  return flags;
}
