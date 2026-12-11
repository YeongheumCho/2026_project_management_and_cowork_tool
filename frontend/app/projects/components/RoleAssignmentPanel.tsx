'use client';

import { useEffect, useMemo, useState } from 'react';
import { apiFetch, type SubProject, type UserBrief } from '../../lib/api';

/**
 * B-122/B-123: 하위 프로젝트 담당자 지정.
 * 하위 프로젝트를 만들 때는 기능 담당자·검증 담당자를 받지 않고,
 * 진행률 기록 창에서 프로젝트 참여자 누구나 정한다.
 */
type RoleKey = 'verifier' | 'reviewer' | 'inreviewer';

const ROLE_LABEL: Record<RoleKey, string> = {
  verifier: '검증 담당자',
  reviewer: '리뷰 담당자',
  inreviewer: 'InReview 담당자',
};

type Draft = {
  functionOwner: number | '';
  verifier: number[];
  reviewer: number[];
  inreviewer: number[];
};

function draftFrom(sp: SubProject): Draft {
  return {
    functionOwner: sp.function_owner ?? '',
    verifier: sp.verifier_ids ?? (sp.verifier_id != null ? [sp.verifier_id] : []),
    reviewer: sp.reviewer_ids ?? (sp.reviewer_id != null ? [sp.reviewer_id] : []),
    inreviewer: sp.inreviewer_ids ?? (sp.inreviewer_id != null ? [sp.inreviewer_id] : []),
  };
}

function sameDraft(left: Draft, right: Draft) {
  const sameList = (a: number[], b: number[]) =>
    a.length === b.length && a.every((id, index) => id === b[index]);
  return (
    left.functionOwner === right.functionOwner &&
    sameList(left.verifier, right.verifier) &&
    sameList(left.reviewer, right.reviewer) &&
    sameList(left.inreviewer, right.inreviewer)
  );
}

type Props = {
  subproject: SubProject;
  onSaved: () => Promise<void> | void;
};

export default function RoleAssignmentPanel({ subproject, onSaved }: Props) {
  const [participants, setParticipants] = useState<UserBrief[]>([]);
  const [loadError, setLoadError] = useState('');
  const [saved, setSaved] = useState<Draft>(() => draftFrom(subproject));
  const [draft, setDraft] = useState<Draft>(() => draftFrom(subproject));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const initial = draftFrom(subproject);
    setSaved(initial);
    setDraft(initial);
    setMessage(null);
  }, [subproject]);

  useEffect(() => {
    let cancelled = false;
    apiFetch<Array<{ id: number; participants: UserBrief[] }>>('/projects')
      .then((projects) => {
        if (cancelled) return;
        const project = projects.find((item) => item.id === subproject.project_id);
        setParticipants(project?.participants ?? []);
        setLoadError(project ? '' : '프로젝트 참여 인원을 불러오지 못했습니다.');
      })
      .catch((error: Error) => {
        if (!cancelled) setLoadError(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [subproject.project_id]);

  const names = useMemo(
    () => new Map(participants.map((user) => [user.id, user.name])),
    [participants],
  );
  const dirty = !sameDraft(draft, saved);

  const toggle = (role: RoleKey, userId: number) => {
    setMessage(null);
    setDraft((prev) => {
      const current = prev[role];
      const next = current.includes(userId)
        ? current.filter((id) => id !== userId)
        : [...current, userId];
      return { ...prev, [role]: next };
    });
  };

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await apiFetch<SubProject>(`/subprojects/${subproject.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          function_owner: draft.functionOwner === '' ? null : draft.functionOwner,
          verifier_ids: draft.verifier,
          reviewer_ids: draft.reviewer,
          inreviewer_ids: draft.inreviewer,
        }),
      });
      setSaved(draft);
      setMessage({ tone: 'ok', text: '담당자를 저장했습니다.' });
      await onSaved();
    } catch (error) {
      setMessage({ tone: 'error', text: (error as Error).message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-2xl border border-border bg-white p-4">
      <h3 className="text-base font-semibold text-text">담당자 지정</h3>
      <p className="mt-1 text-tiny text-text-subtle">프로젝트 참여자 누구나 정할 수 있습니다.</p>
      {loadError && <p className="mt-2 text-xs text-verify-fail-fg">{loadError}</p>}

      <label className="mt-3 block">
        <span className="text-xs font-medium text-text-muted">기능 담당자</span>
        <select
          value={draft.functionOwner}
          onChange={(event) => {
            setMessage(null);
            setDraft((prev) => ({
              ...prev,
              functionOwner: event.target.value === '' ? '' : Number(event.target.value),
            }));
          }}
          className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
        >
          <option value="">지정 안 함</option>
          {participants.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name}
            </option>
          ))}
          {/* 참여 인원에서 빠진 사람이 이미 지정돼 있으면 그대로 보여 준다 */}
          {draft.functionOwner !== '' && !names.has(draft.functionOwner) && (
            <option value={draft.functionOwner}>#{draft.functionOwner}</option>
          )}
        </select>
      </label>

      {(Object.keys(ROLE_LABEL) as RoleKey[]).map((role) => (
        <div key={role} className="mt-3">
          <p className="text-xs font-medium text-text-muted">
            {ROLE_LABEL[role]}
            {draft[role].length > 0 && (
              <span className="ml-1 text-text-subtle">({draft[role].length}명)</span>
            )}
          </p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {participants.length === 0 && (
              <span className="text-tiny text-text-subtle">선택할 수 있는 참여 인원이 없습니다.</span>
            )}
            {participants.map((user) => {
              const active = draft[role].includes(user.id);
              return (
                <button
                  key={user.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggle(role, user.id)}
                  className={`rounded-full border px-2.5 py-1 text-tiny font-semibold transition ${
                    active
                      ? 'border-brand bg-brand-soft text-brand'
                      : 'border-border bg-white text-text-muted hover:bg-surface-muted'
                  }`}
                >
                  {user.name}
                </button>
              );
            })}
          </div>
        </div>
      ))}

      <div className="mt-4 flex items-center justify-between gap-3">
        <span
          className={`text-xs ${message?.tone === 'error' ? 'text-verify-fail-fg' : 'text-text-subtle'}`}
        >
          {message?.text ?? (dirty ? '바뀐 내용이 있습니다.' : '')}
        </span>
        <button
          type="button"
          onClick={() => void save()}
          disabled={!dirty || saving}
          className="rounded-lg border border-brand-soft bg-white px-4 py-2 text-sm font-semibold text-brand hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? '저장 중...' : '담당자 저장'}
        </button>
      </div>
    </section>
  );
}
