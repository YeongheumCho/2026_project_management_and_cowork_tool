import { describe, expect, it } from 'vitest';
import type { Project } from '../app/lib/api';
import {
  applyProjectListFilter,
  collectVehicleTypes,
  EMPTY_PROJECT_LIST_FILTER,
  matchSubprojectsByVehicleType,
} from '../app/projects/components/ProjectListToolbar';

function project(id: number, vehicleTypes: string[]): Project {
  return {
    id,
    name: `P${id}`,
    project_type: 'general',
    major_project_id: 1,
    vehicle_sets: vehicleTypes.map((vehicle_type) => ({
      controller_name: 'VPC1.2',
      vehicle_type,
      controller_country: 'DOM',
      controller_version: 'T0510',
    })),
  } as Project;
}

const projects = [project(1, ['NQ6 HEV', 'MX5 PHEV']), project(2, [' NQ6 HEV ']), project(3, [])];
const subs = new Map([
  [1, [{ name: 'A-NQ6', vehicle_type: 'NQ6 HEV' }, { name: 'A-MX5', vehicle_type: 'MX5 PHEV' }]],
  [3, [{ name: 'C-CN8', vehicle_type: 'CN8 LV2' }]],
]);

const ids = (vehicleType: string) =>
  applyProjectListFilter(projects, { ...EMPTY_PROJECT_LIST_FILTER, vehicleType }, subs).map(
    (item) => item.id,
  );

describe('B-114/B-126: 차종 필터', () => {
  it('차종 세트와 하위 프로젝트에 쓰인 차종을 공백 정리해 한 번씩 모은다', () => {
    expect(collectVehicleTypes(projects, Array.from(subs.values()).flat())).toEqual([
      'CN8 LV2',
      'MX5 PHEV',
      'NQ6 HEV',
    ]);
  });

  it('차종 세트나 하위 프로젝트에 그 차종이 있는 프로젝트만 남긴다', () => {
    expect(ids('NQ6 HEV')).toEqual([1, 2]);
    expect(ids('MX5 PHEV')).toEqual([1]);
    expect(ids('CN8 LV2')).toEqual([3]);
    expect(ids('')).toEqual([1, 2, 3]);
  });

  it('카드 안에서는 고른 차종의 하위 프로젝트만 남긴다', () => {
    const list = subs.get(1) ?? [];
    expect(matchSubprojectsByVehicleType(list, 'MX5 PHEV').map((sp) => sp.name)).toEqual(['A-MX5']);
    expect(matchSubprojectsByVehicleType(list, '')).toBe(list);
  });
});
