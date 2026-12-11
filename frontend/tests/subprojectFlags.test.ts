import { describe, expect, it } from 'vitest';
import type { ProjectFieldSchema } from '../app/lib/api';
import {
  checkboxLabelsFromSchemas,
  subprojectFlags,
} from '../app/projects/lib/subprojectFlags';

function schema(fields: Array<{ key: string; label: string; field_type: string }>) {
  return {
    id: 1,
    project_type: 'major_project_1_template_1',
    section_label: '템플릿',
    weight: 5,
    created_by: null,
    updated_at: '',
    fields: fields.map((field, order) => ({ ...field, options: [], required: false, order })),
  } as ProjectFieldSchema;
}

const labels = checkboxLabelsFromSchemas([
  schema([
    { key: 'issue_check', label: '이슈', field_type: 'checkbox' },
    { key: 'retest', label: '재검증 필요', field_type: 'checkbox' },
    { key: 'upload_done', label: '업로드 완료', field_type: 'checkbox' },
    { key: 'memo', label: '메모', field_type: 'text' },
  ]),
]);

const labelsOf = (sp: Parameters<typeof subprojectFlags>[0]) =>
  subprojectFlags(sp, labels).map((flag) => flag.label);

describe('A-34: 하위 프로젝트 카드 표시', () => {
  it('이슈·특이사항에 내용이 있으면 표시하고 본문을 함께 넘긴다', () => {
    const flags = subprojectFlags({ issue_note: ' 차속 고정 ', special_note: 'J1979' }, labels);
    expect(flags).toEqual([
      { key: 'issue_note', label: '이슈', detail: '차속 고정' },
      { key: 'special_note', label: '특이사항', detail: 'J1979' },
    ]);
  });

  it('비어 있거나 공백뿐이면 표시하지 않는다', () => {
    expect(labelsOf({ issue_note: '   ', special_note: null })).toEqual([]);
  });

  it('체크한 템플릿 체크박스는 칸 제목으로 표시한다 (업로드 완료는 따로 보여 주므로 제외)', () => {
    expect(
      labelsOf({ custom_fields: { retest: 'true', upload_done: 'true', memo: 'true' } }),
    ).toEqual(['재검증 필요']);
    expect(labelsOf({ custom_fields: { retest: 'false' } })).toEqual([]);
  });

  it('이슈 체크박스와 이슈 내용을 같이 쓰면 한 번만 붙는다', () => {
    expect(labelsOf({ issue_note: '내용', custom_fields: { issue_check: 'true' } })).toEqual([
      '이슈',
    ]);
  });
});
