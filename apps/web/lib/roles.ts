import type { Role } from './types';

export const ROLE_LABEL: Record<Role, string> = {
  OWNER: '소유자',
  OPERATOR: '운영자',
  CLIENT_REVIEWER: '고객 검수자',
  VIEWER: '열람자',
};

/**
 * What the UI offers per role (mirrors the server rules in packages/orchestrator Studio). Hiding a button is only a
 * convenience; the API refuses the action regardless.
 */
export type Permission = 'project.create' | 'project.run' | 'render.approve' | 'clientLink.manage' | 'authorization.grant' | 'catalog.write';
const MATRIX: Record<Permission, Role[]> = {
  'project.create': ['OWNER', 'OPERATOR'],
  'project.run': ['OWNER', 'OPERATOR'],
  'render.approve': ['OWNER', 'OPERATOR'],
  'clientLink.manage': ['OWNER', 'OPERATOR'],
  'authorization.grant': ['OWNER'],
  'catalog.write': ['OWNER', 'OPERATOR'],
};
export const can = (role: Role | null | undefined, p: Permission): boolean => !!role && MATRIX[p].includes(role);
