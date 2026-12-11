'use client';

import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  apiFetch,
  ApiError,
  defaultFieldSchema,
  effectiveFieldSchema,
  type FieldDefinition,
  type FieldOption,
  type Project,
  type ProjectFieldSchema,
  type SubProject,
  type UserBrief,
} from '../../lib/api';
import ConfirmDialog from '../ConfirmDialog';
import Modal from '../Modal';
import ProgressBar from '../ProgressBar';
import ModalFooter from './parts/ModalFooter';
import ModalHeader from './parts/ModalHeader';
import BasicSection from './sections/BasicSection';
import CustomFieldsSection, { parseMemberIds } from './sections/CustomFieldsSection';
import { buildSubProjectPayload } from './payload';
import {
  composeSubprojectName,
  EMPTY_FORM,
  fromSubProject,
  type FormState,
} from './types';
import {
  isTemplateForMajorProject,
  projectTemplatePrefix,
} from '../../lib/templateScope';
import {
  collectVehicleSuggestions,
  isVehicleSuggestionKey,
  type VehicleSuggestions,
} from '../../projects/lib/vehicleSuggestions';

const TEXT = {
  deleteTitle: '하위 프로젝트를 삭제할까요?',
  deleteDescription: '기록된 진행률과 검증 시간도 함께 삭제됩니다.\n되돌릴 수 없습니다.',
  createAria: '하위 프로젝트 추가',
  editAria: '하위 프로젝트 수정',
  adminOnly:
    '여기서는 관리자만 하위 프로젝트를 추가하거나 수정할 수 있습니다.',
} as const;

// B-122/B-123: 하위 프로젝트를 만들 때는 기능 담당자·검증 담당자를 받지 않는다.
// 만든 뒤 진행률 기록 창의 '담당자 지정'에서 프로젝트 참여자 누구나 정한다.
const CREATE_HIDDEN_FIELD_KEYS = new Set(['function_owner', 'verifier_id']);

const SYSTEM_FIELD_MAP: Record<string, keyof FormState> = {
  priority: 'priority',
  controller_name: 'controllerName',
  controller_version: 'controllerVersion',
  controller_country: 'controllerCountry',
  to_number: 'toNumber',
  to_assignee: 'toAssignee',
  verification_level: 'verificationLevel',
  vehicle_type: 'vehicleType',
  completed_on: 'completedOn',
  function_name: 'functionName',
  function_owner: 'functionOwner',
  verifier_id: 'verifierId',
  reviewer_id: 'reviewerId',
  inreviewer_id: 'inreviewerId',
  seat_no: 'seatNo',
  controller_no: 'controllerNo',
  avg_expected_minutes: 'avgExpectedMinutes',
  issue_note: 'issueNote',
  upload_done: 'uploadDone',
  special_note: 'specialNote',
  first_verify_status: 'firstVerifyStatus',
  first_setup_min: 'firstSetupMin',
  first_aud_min: 'firstAudMin',
  first_review_min: 'firstReviewMin',
  inreview_status: 'inreviewStatus',
  inreview_setup_min: 'inreviewSetupMin',
  inreview_aud_min: 'inreviewAudMin',
  inreview_feedback_min: 'inreviewFeedbackMin',
  cr_no: 'crNo',
  ip_addr: 'ipAddr',
  change_feedback_min: 'changeFeedbackMin',
  change_revalidate_min: 'changeRevalidateMin',
  lin_std_hold_note: 'linStdHoldNote',
  etc_category: 'etcCategory',
  etc_month: 'etcMonth',
  etc_days: 'etcDays',
  etc_note: 'etcNote',
};

const FIELD_SCHEMA_NAME_KEY = '__field_schema_name';
const LEGACY_FIELD_SCHEMA_TYPE_KEY = '__field_schema_type';

type Props = {
  open: boolean;
  mode: 'create' | 'edit';
  isAdmin: boolean;
  users: UserBrief[];
  projects: Project[];
  defaultDate?: string;
  lockedProjectId?: number;
  initial?: SubProject | null;
  canDelete?: boolean;
  functionNameOptionsByLevel?: Record<string, string[]>;
  /** 제어기·차종·지역·버전 입력란 자동완성 후보 (프로젝트 차종 세트와 합쳐서 사용) */
  vehicleSuggestions?: VehicleSuggestions;
  onClose: () => void;
  onSaved: () => void;
};

export default function TeamModal({
  open,
  mode,
  isAdmin,
  users,
  projects,
  defaultDate,
  lockedProjectId,
  initial,
  canDelete = isAdmin,
  functionNameOptionsByLevel = {},
  vehicleSuggestions,
  onClose,
  onSaved,
}: Props) {
  const [f, setF] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // A-28: 하위 프로젝트 삭제 확인창
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [fieldSchemas, setFieldSchemas] = useState<Record<string, ProjectFieldSchema>>({});
  // 빈 값으로 시작해 프로젝트에 할당된 템플릿(fieldSchemaOptions)으로 채운다.
  // 'general' 같은 내장 키로 시작하면 내장 "추가 정보" 스키마가 잘못 적용된다.
  const [selectedFieldSchemaType, setSelectedFieldSchemaType] = useState('');

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === f.projectId),
    [projects, f.projectId],
  );
  const initialProject = useMemo(
    () =>
      initial
        ? projects.find((project) => project.id === initial.project_id) ?? null
        : null,
    [initial, projects],
  );
  const projectType = selectedProject?.project_type ?? 'general';
  const fieldSchemaType = selectedFieldSchemaType;
  const fieldSchemaOptions = useMemo(
    () =>
      selectedProject
        ? orderedFieldSchemas(fieldSchemas, selectedProject, projects)
        : [],
    [fieldSchemas, projects, selectedProject],
  );
  const effectiveSchema = useMemo(
    () => effectiveFieldSchema(
      fieldSchemas[fieldSchemaType] ??
        fallbackFieldSchemaFromInitial(initial, fieldSchemaType) ??
        fieldSchemaOptions[0] ??
        emptyProjectTemplateSchema(selectedProject?.id ?? 0),
    ),
    [fieldSchemaOptions, fieldSchemaType, fieldSchemas, initial, selectedProject?.id],
  );
  const projectParticipants = useMemo(
    () => selectedProject?.participants ?? [],
    [selectedProject],
  );
  const fieldValueSuggestions = useMemo(
    () => collectVehicleSuggestions(projects, [], vehicleSuggestions),
    [projects, vehicleSuggestions],
  );
  const availableAssigneeIds = useMemo(() => {
    if (!selectedProject || selectedProject.participants.length === 0) {
      return new Set(users.map((user) => user.id));
    }
    return new Set(selectedProject.participants.map((user) => user.id));
  }, [selectedProject, users]);
  const availableFunctionOwnerIds = useMemo(
    () => new Set(projectParticipants.map((user) => String(user.id))),
    [projectParticipants],
  );
  // 화면에 보여 줄 칸. 만들 때는 담당자 칸 일부를 뺀다 (B-122/B-123).
  const formSchema = useMemo(
    () =>
      mode === 'create'
        ? {
            ...effectiveSchema,
            fields: effectiveSchema.fields.filter(
              (field) => !CREATE_HIDDEN_FIELD_KEYS.has(field.key),
            ),
          }
        : effectiveSchema,
    [effectiveSchema, mode],
  );
  const fieldValues = useMemo(() => getFieldValues(f), [f]);
  const requiredFieldMissing = formSchema.fields.some(
    (field) => field.required && !fieldValues[field.key]?.trim(),
  );
  const derivedName = deriveSubprojectName(f, effectiveSchema);
  // 사용자가 이름을 직접 입력한 뒤에는 템플릿/프로젝트 변경 시 자동 채움으로 덮어쓰지 않는다.
  const nameTouchedRef = useRef(false);
  const reloadOnCloseRef = useRef(false);

  useEffect(() => {
    if (open || !reloadOnCloseRef.current) return;
    reloadOnCloseRef.current = false;
    onSaved();
  }, [open, onSaved]);

  useEffect(() => {
    if (!open) return;
    nameTouchedRef.current = false;
    if (mode === 'edit' && initial) {
      setF(fromSubProject(initial));
    } else {
      const initProjectId = lockedProjectId ?? projects[0]?.id ?? '';
      const initProject =
        typeof initProjectId === 'number'
          ? projects.find((p) => p.id === initProjectId)
          : undefined;
      setF({
        ...EMPTY_FORM,
        projectId: initProjectId,
        startDate: defaultDate ?? initProject?.start_date ?? '',
        endDate: defaultDate ?? initProject?.end_date ?? '',
      });
    }
    setError('');
  }, [open, mode, initial, defaultDate, projects, lockedProjectId]);

  useEffect(() => {
    if (!open) return;
    apiFetch<ProjectFieldSchema[]>('/field-schemas')
      .then((saved) => {
        setFieldSchemas(
          Object.fromEntries(
            saved.map((schema) => [String(schema.project_type), schema]),
          ),
        );
      })
      .catch(() => {
        setFieldSchemas({});
      });
  }, [open]);

  useEffect(() => {
    if (!open || mode !== 'create') return;
    const nextSchema = fieldSchemaOptions[0];
    if (!nextSchema) {
      setSelectedFieldSchemaType('');
      setF((prev) => ({
        ...prev,
        // 템플릿 목록이 아직 없더라도 차종 세트로 만든 이름이나 직접 입력한 이름은 지우지 않는다.
        name:
          nameTouchedRef.current || selectedProject?.vehicle_sets?.length
            ? prev.name
            : '',
        customFields: withoutFieldSchemaMeta(prev.customFields),
      }));
      return;
    }
    setSelectedFieldSchemaType(String(nextSchema.project_type));
    const templateName = nextSchema.section_label;
    const templateWeight = nextSchema.weight ?? 5;
    const usesVehicleSet = !!selectedProject?.vehicle_sets?.length;
    setF((prev) => ({
      ...applyFieldDefaults(prev, nextSchema, false),
      // B-95: 차종 세트를 쓰는 프로젝트면 '템플릿 이름 - 차종' 으로 맞춘다.
      // 차종 세트 적용이 템플릿 확정보다 먼저 돌기 때문에 여기서 다시 만든다.
      name: nameTouchedRef.current
        ? prev.name
        : usesVehicleSet
          ? composeSubprojectName(templateName, prev.vehicleType)
          : templateName,
      weight: templateWeight,
    }));
  }, [fieldSchemaOptions, mode, open, projectType, selectedProject?.vehicle_sets?.length]);

  useEffect(() => {
    if (!open || mode !== 'edit' || !initial) return;
    const inferredType = inferFieldSchemaType(
      initial,
      fieldSchemas,
      selectedProject ?? initialProject,
      projects,
      projectType,
    );
    const templateName =
      templateNameForType(inferredType, fieldSchemas) ??
      savedFieldSchemaName(initial) ??
      defaultFieldSchema(inferredType).section_label;
    setSelectedFieldSchemaType(inferredType);
    setF((prev) => ({
      ...prev,
      customFields: {
        ...withoutFieldSchemaMeta(prev.customFields),
        [FIELD_SCHEMA_NAME_KEY]: templateName,
      },
    }));
  }, [fieldSchemas, initial, initialProject, mode, open, projectType, projects, selectedProject]);

  useEffect(() => {
    if (f.assigneeIds.length === 0) return;
    const nextAssigneeIds = f.assigneeIds.filter((id) =>
      availableAssigneeIds.has(id),
    );
    if (nextAssigneeIds.length === f.assigneeIds.length) return;
    setF((prev) => ({
      ...prev,
      assigneeIds: nextAssigneeIds,
      assigneeId: nextAssigneeIds[0] ?? '',
    }));
  }, [availableAssigneeIds, f.assigneeIds]);

  useEffect(() => {
    if (!f.functionOwner.trim()) return;
    if (availableFunctionOwnerIds.has(f.functionOwner)) return;
    setF((prev) => ({ ...prev, functionOwner: '' }));
  }, [availableFunctionOwnerIds, f.functionOwner]);

  useEffect(() => {
    setF((prev) => {
      const verifierIds = prev.verifierIds.filter((id) => availableAssigneeIds.has(id));
      const reviewerIds = prev.reviewerIds.filter((id) => availableAssigneeIds.has(id));
      const inreviewerIds = prev.inreviewerIds.filter((id) => availableAssigneeIds.has(id));
      if (
        verifierIds.length === prev.verifierIds.length &&
        reviewerIds.length === prev.reviewerIds.length &&
        inreviewerIds.length === prev.inreviewerIds.length
      ) return prev;
      return {
        ...prev,
        verifierIds,
        verifierId: verifierIds[0] ?? '',
        reviewerIds,
        reviewerId: reviewerIds[0] ?? '',
        inreviewerIds,
        inreviewerId: inreviewerIds[0] ?? '',
      };
    });
  }, [availableAssigneeIds]);

  // '프로젝트원 선택' 필드: 프로젝트에서 빠진 인원의 id 가 남아 있으면 정리한다 (역할 필드와 동일한 규칙).
  useEffect(() => {
    const memberFieldKeys = effectiveSchema.fields
      .filter(
        (field) =>
          field.field_type === 'members' &&
          !['verifier_id', 'reviewer_id', 'inreviewer_id'].includes(field.key),
      )
      .map((field) => field.key);
    if (memberFieldKeys.length === 0) return;
    setF((prev) => {
      const customFields = { ...prev.customFields };
      let changed = false;
      for (const key of memberFieldKeys) {
        const current = customFields[key];
        if (!current) continue;
        const next = parseMemberIds(current)
          .filter((id) => availableAssigneeIds.has(id))
          .join(',');
        if (next !== current) {
          customFields[key] = next;
          changed = true;
        }
      }
      return changed ? { ...prev, customFields } : prev;
    });
  }, [availableAssigneeIds, effectiveSchema]);

  // B-93: 시작일이 상위 프로젝트보다 앞서는 것은 막지 않는다.
  // 이미 진행 중이던 업무를 나중에 등록할 때 실제 착수일을 적어야 하기 때문이다.
  // 종료일 상한만 유지한다.
  const outsideProjectRange =
    !!selectedProject &&
    !!selectedProject.end_date &&
    !!f.endDate &&
    f.endDate > selectedProject.end_date;

  const invalid =
    !derivedName ||
    (mode === 'create' && fieldSchemaOptions.length === 0) ||
    !f.projectId ||
    // B-83: 담당자는 미지정으로 두고 나중에 항목에서 지정할 수 있다.
    !f.startDate ||
    !f.endDate ||
    f.endDate < f.startDate ||
    outsideProjectRange ||
    requiredFieldMissing;

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setF((prev) => ({ ...prev, [key]: value }));

  const handleFieldSchemaTypeChange = (nextType: string) => {
    setSelectedFieldSchemaType(nextType);
    const templateName =
      templateNameForType(nextType, fieldSchemas) ??
      defaultFieldSchema(nextType).section_label;
    const templateWeight = fieldSchemas[nextType]?.weight ?? 5;
    const schema = fieldSchemas[nextType];
    const usesVehicleSet =
      mode === 'create' && !!selectedProject?.vehicle_sets?.length;
    setF((prev) => ({
      ...(schema ? applyFieldDefaults(prev, schema, true) : prev),
      // B-95: 차종 세트를 쓰는 프로젝트면 '템플릿 이름 - 차종' 으로 다시 만든다.
      // 사용자가 이름을 직접 고쳤으면 건드리지 않는다.
      name: nameTouchedRef.current
        ? prev.name
        : usesVehicleSet
          ? composeSubprojectName(templateName, prev.vehicleType)
          : templateName,
      weight: templateWeight,
    }));
  };

  const handleNameChange = (value: string) => {
    nameTouchedRef.current = true;
    set('name', value);
  };

  function updateDynamicField(key: string, value: string) {
    setF((prev) => {
      const next: FormState = { ...prev, customFields: { ...prev.customFields } };
      setFieldOnDraft(next, key, value);
      return next;
    });
  }

  function optionsForField(field: FieldDefinition): FieldOption[] | undefined {
    if (field.options.length > 0) return field.options;
    if (field.key === 'function_owner') {
      return projectParticipants.map((user) => ({
        value: String(user.id),
        label: user.name,
      }));
    }
    if (field.key === 'function_name' && f.verificationLevel) {
      const functionNames = functionNameOptionsByLevel[f.verificationLevel] ?? [];
      if (functionNames.length > 0) {
        return functionNames.map((name) => ({
          value: name,
          label: name,
        }));
      }
    }
    if (
      field.key === 'verifier_id' ||
      field.key === 'reviewer_id' ||
      field.key === 'inreviewer_id'
    ) {
      return projectParticipants.map((user) => ({
        value: String(user.id),
        label: user.name,
      }));
    }
    if (isVehicleSuggestionKey(field.key) && field.field_type === 'text') {
      const values = fieldValueSuggestions[field.key];
      if (values.length > 0) {
        return values.map((value) => ({ value, label: value }));
      }
    }
    return undefined;
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!isAdmin || invalid) return;

    setSaving(true);
    setError('');

    try {
      const payload = buildSubProjectPayload({ ...f, name: derivedName });

      if (mode === 'create') {
        await apiFetch('/subprojects', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      } else if (initial) {
        // 창을 연 뒤 다른 사람이 먼저 저장했으면 서버가 409 로 막는다.
        const updatable = { ...payload, project_id: undefined, edit_version: initial.edit_version };

        await apiFetch(`/subprojects/${initial.id}`, {
          method: 'PUT',
          body: JSON.stringify(updatable),
        });
      }

      onSaved();
      onClose();
    } catch (nextError) {
      // 다른 사람이 먼저 저장했으면(409) 창을 닫을 때 목록을 새로 읽는다.
      // 바로 읽으면 이 창이 새 목록으로 다시 채워져 입력한 내용이 지워진다.
      if (nextError instanceof ApiError && nextError.status === 409) reloadOnCloseRef.current = true;
      setError((nextError as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // A-28: 브라우저 기본 confirm 대신 슈어로그 UI 확인창을 쓴다 (A-27 과 동일).
  const handleDelete = () => {
    if (!initial || !canDelete) return;
    setDeleteOpen(true);
  };

  const confirmDelete = async () => {
    if (!initial) return;
    setSaving(true);
    setError('');

    try {
      await apiFetch(`/subprojects/${initial.id}`, { method: 'DELETE' });
      setDeleteOpen(false);
      onSaved();
      onClose();
    } catch (nextError) {
      setDeleteOpen(false);
      setError((nextError as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      scrollable
      // B-94: 작성 중에 바깥을 눌러 창이 닫히면 입력이 통째로 날아간다.
      // 취소/닫기 버튼으로만 닫는다.
      closeOnBackdrop={false}
      ariaLabel={mode === 'create' ? TEXT.createAria : TEXT.editAria}
    >
      <ModalHeader
        mode={mode}
        selectedProject={selectedProject}
        canDelete={mode === 'edit' && canDelete}
        onDelete={handleDelete}
        onClose={onClose}
      />

      {!isAdmin && (
        <p className="mt-3 rounded-xl bg-verify-warn-bg px-4 py-3 text-sm text-verify-warn-fg">
          {TEXT.adminOnly}
        </p>
      )}

      {mode === 'edit' && initial && (
        <ProgressSummary subproject={initial} />
      )}

      <form onSubmit={submit} className="mt-4 space-y-5">
        <BasicSection
          f={f}
          set={set}
          onNameChange={handleNameChange}
          users={users}
          projects={projects}
          isAdmin={isAdmin}
          mode={mode}
          lockedProjectId={lockedProjectId}
          isEtc={projectType === 'etc_task'}
          fieldSchema={effectiveSchema}
          fieldSchemaOptions={fieldSchemaOptions}
          selectedFieldSchemaType={selectedFieldSchemaType}
          onFieldSchemaTypeChange={handleFieldSchemaTypeChange}
        />

        <CustomFieldsSection
          schema={formSchema}
          values={fieldValues}
          optionsForField={optionsForField}
          onChange={updateDynamicField}
          disabled={!isAdmin}
          roleUsers={projectParticipants}
          roleSelections={{
            verifier_id: f.verifierIds,
            reviewer_id: f.reviewerIds,
            inreviewer_id: f.inreviewerIds,
          }}
          onRoleSelectionChange={(key, userIds) => {
            const roleKey = key === 'verifier_id'
              ? 'verifier'
              : key === 'reviewer_id' ? 'reviewer' : 'inreviewer';
            setF((prev) => ({
              ...prev,
              [`${roleKey}Ids`]: userIds,
              [`${roleKey}Id`]: userIds[0] ?? '',
            }));
          }}
        />

        {error && (
          <p className="rounded-xl bg-verify-fail-bg px-4 py-3 text-sm text-verify-fail-fg">
            {error}
          </p>
        )}

        <ModalFooter
          mode={mode}
          saving={saving}
          invalid={invalid}
          isAdmin={isAdmin}
          onCancel={onClose}
        />
      </form>
    </Modal>

    {/* 같은 z-index 라 DOM 에서 모달보다 뒤에 와야 위에 그려진다 */}
    <ConfirmDialog
      open={deleteOpen}
      title={TEXT.deleteTitle}
      description={TEXT.deleteDescription}
      confirmLabel="삭제"
      busy={saving}
      onConfirm={() => void confirmDelete()}
      onClose={() => setDeleteOpen(false)}
    />
    </>
  );
}

function ProgressSummary({ subproject }: { subproject: SubProject }) {
  const progress = Math.min(100, Math.max(0, subproject.progress ?? 0));
  const doneTasks = subproject.subtasks.filter((task) => task.is_done).length;
  const totalTasks = subproject.subtasks.length;

  return (
    <section className="mt-4 rounded-xl border border-border bg-surface-muted p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-text-subtle">진행률</p>
          <p className="mt-1 text-lg font-bold text-text">{Math.round(progress)}%</p>
        </div>
        <p className="text-xs font-medium text-text-muted">
          {subproject.start_date} - {subproject.end_date}
          {totalTasks > 0 ? ` · 세부 항목 ${doneTasks}/${totalTasks}` : ''}
          {subproject.created_by_name ? ` · 생성: ${subproject.created_by_name}` : ''}
        </p>
      </div>
      <ProgressBar
        value={progress}
        className="mt-3"
        ariaLabel={`${subproject.name} 진행률`}
      />
    </section>
  );
}

function getFieldValues(f: FormState): Record<string, string> {
  return {
    ...f.customFields,
    priority: f.priority,
    controller_name: f.controllerName,
    controller_version: f.controllerVersion,
    controller_country: f.controllerCountry,
    to_number: f.toNumber,
    to_assignee: f.toAssignee,
    verification_level: f.verificationLevel,
    vehicle_type: f.vehicleType,
    completed_on: f.completedOn,
    function_name: f.functionName,
    function_owner: f.functionOwner,
    verifier_id: f.verifierId === '' ? '' : String(f.verifierId),
    reviewer_id: f.reviewerId === '' ? '' : String(f.reviewerId),
    inreviewer_id: f.inreviewerId === '' ? '' : String(f.inreviewerId),
    seat_no: f.seatNo,
    controller_no: f.controllerNo,
    avg_expected_minutes: f.avgExpectedMinutes,
    issue_note: f.issueNote,
    upload_done: f.uploadDone ? 'true' : 'false',
    special_note: f.specialNote,
    first_verify_status: f.firstVerifyStatus,
    first_setup_min: f.firstSetupMin,
    first_aud_min: f.firstAudMin,
    first_review_min: f.firstReviewMin,
    inreview_status: f.inreviewStatus,
    inreview_setup_min: f.inreviewSetupMin,
    inreview_aud_min: f.inreviewAudMin,
    inreview_feedback_min: f.inreviewFeedbackMin,
    cr_no: f.crNo,
    ip_addr: f.ipAddr,
    change_feedback_min: f.changeFeedbackMin,
    change_revalidate_min: f.changeRevalidateMin,
    lin_std_hold_note: f.linStdHoldNote,
    etc_category: f.etcCategory,
    etc_month: f.etcMonth,
    etc_days: f.etcDays,
    etc_note: f.etcNote,
  };
}

function inferFieldSchemaType(
  subproject: SubProject,
  fieldSchemas: Record<string, ProjectFieldSchema>,
  project: Project | null,
  projects: Project[],
  fallbackType: string,
) {
  const projectSchemas = project ? orderedFieldSchemas(fieldSchemas, project, projects) : [];
  const savedName = subproject.custom_fields?.[FIELD_SCHEMA_NAME_KEY];
  if (typeof savedName === 'string' && savedName) {
    const typeByName = typeForTemplateName(savedName, projectSchemas);
    if (typeByName) return typeByName;
  }

  const legacySavedType = subproject.custom_fields?.[LEGACY_FIELD_SCHEMA_TYPE_KEY];
  if (
    typeof legacySavedType === 'string' &&
    projectSchemas.some((schema) => schema.project_type === legacySavedType)
  ) {
    return legacySavedType;
  }

  const fieldValues = getFieldValues(fromSubProject(subproject));
  const populatedKeys = new Set(
    Object.entries(fieldValues)
      .filter(([key, value]) =>
        key !== FIELD_SCHEMA_NAME_KEY &&
        key !== LEGACY_FIELD_SCHEMA_TYPE_KEY &&
        value.trim() !== '',
      )
      .map(([key]) => key),
  );
  if (populatedKeys.size === 0) {
    return String(projectSchemas[0]?.project_type ?? fallbackType);
  }

  let bestType = String(projectSchemas[0]?.project_type ?? fallbackType);
  let bestScore = 0;
  for (const schema of projectSchemas) {
    const score = schema.fields.reduce(
      (sum, field) => sum + (populatedKeys.has(field.key) ? 1 : 0),
      0,
    );
    if (score > bestScore) {
      bestType = String(schema.project_type);
      bestScore = score;
    }
  }
  return bestType;
}

function templateNameForType(
  projectType: string,
  fieldSchemas: Record<string, ProjectFieldSchema>,
) {
  return fieldSchemas[projectType]?.section_label ?? null;
}

function deriveSubprojectName(f: FormState, schema: ProjectFieldSchema) {
  return (
    f.name.trim() ||
    f.functionName.trim() ||
    schema.section_label.trim()
  );
}

function typeForTemplateName(
  templateName: string,
  schemas: ProjectFieldSchema[],
) {
  return String(
    schemas.find((schema) => schema.section_label === templateName)?.project_type ?? '',
  ) || null;
}

function fallbackFieldSchemaFromInitial(
  subproject: SubProject | null | undefined,
  selectedType: string,
): ProjectFieldSchema | null {
  const savedName = subproject?.custom_fields?.[FIELD_SCHEMA_NAME_KEY];
  if (
    !selectedType ||
    typeof savedName !== 'string' ||
    savedName.trim() === ''
  ) {
    return null;
  }

  return {
    id: 0,
    project_type: selectedType,
    section_label: savedName,
    fields: [],
    weight: subproject?.weight ?? 5,
    created_by: null,
    updated_at: subproject?.updated_at ?? '',
  };
}

function savedFieldSchemaName(subproject: SubProject | null | undefined) {
  const savedName = subproject?.custom_fields?.[FIELD_SCHEMA_NAME_KEY];
  return typeof savedName === 'string' && savedName.trim() !== ''
    ? savedName
    : null;
}

function withoutFieldSchemaMeta(fields: Record<string, string>) {
  const next = { ...fields };
  delete next[FIELD_SCHEMA_NAME_KEY];
  delete next[LEGACY_FIELD_SCHEMA_TYPE_KEY];
  return next;
}

function applyFieldDefaults(
  draft: FormState,
  schema: ProjectFieldSchema,
  overwrite: boolean,
): FormState {
  const next: FormState = {
    ...draft,
    customFields: {
      ...withoutFieldSchemaMeta(draft.customFields),
      [FIELD_SCHEMA_NAME_KEY]: schema.section_label,
    },
  };

  for (const field of schema.fields) {
    const value = field.default_value ?? '';
    if (value === '') continue;

    const currentValue = getFieldValues(next)[field.key] ?? '';
    if (!overwrite && currentValue.trim() !== '') continue;
    setFieldOnDraft(next, field.key, value);
  }

  return next;
}

function emptyProjectTemplateSchema(projectId: number): ProjectFieldSchema {
  return {
    id: 0,
    project_type: projectId ? `${projectTemplatePrefix(projectId)}empty` : '',
    section_label: '템플릿 없음',
    fields: [],
    weight: 5,
    created_by: null,
    updated_at: '',
  };
}

function orderedFieldSchemas(
  fieldSchemas: Record<string, ProjectFieldSchema>,
  project: Project,
  projects: Project[],
) {
  const scopedTemplates = Object.values(fieldSchemas).filter(
    (schema) =>
      project.major_project_id !== null &&
      project.major_project_id !== undefined &&
      isTemplateForMajorProject(schema, project.major_project_id),
  );
  const legacyProjectIds = projects
    .filter((item) => item.major_project_id === project.major_project_id)
    .map((item) => item.id);
  const legacyTemplates = Object.values(fieldSchemas).filter((schema) =>
    legacyProjectIds.some((projectId) =>
      String(schema.project_type).startsWith(projectTemplatePrefix(projectId)),
    ),
  );
  return (scopedTemplates.length > 0 ? scopedTemplates : legacyTemplates)
    .sort((left, right) =>
      left.section_label.localeCompare(right.section_label, 'ko-KR'),
    );
}

function setFieldOnDraft(draft: FormState, key: string, value: string) {
  const formKey = SYSTEM_FIELD_MAP[key];
  if (!formKey) {
    draft.customFields[key] = value;
    return;
  }

  if (formKey === 'uploadDone') {
    draft.uploadDone = value === 'true';
    return;
  }
    if (
      formKey === 'verifierId' ||
      formKey === 'reviewerId' ||
      formKey === 'inreviewerId'
    ) {
      draft[formKey] = value === '' ? '' : Number(value);
      return;
    }

  (draft[formKey] as string) = value;
}
