import { buildPlayersSearchParams, type PlayersRouteQuery } from "./router.ts";
import {
  buildStaffQuerySearch,
  type StaffQueryFilters,
} from "./router-staff-query.ts";

export function buildPlayersApiUrl(query: PlayersRouteQuery): string {
  return `/api/v1/players?${buildPlayersSearchParams(query, false).toString()}`;
}
export function buildStaffQueryApiUrl(filters: StaffQueryFilters): string {
  return `/api/staff/query${buildStaffQuerySearch(filters)}`;
}
export function buildPlayerApiUrl(id: string): string {
  return `/api/v1/players/${encodeURIComponent(id)}`;
}
export function buildStaffPlayerApiUrl(id: string): string {
  return `/api/staff/players/${encodeURIComponent(id)}`;
}
export function buildStaffPlayerRawUrl(id: string): string {
  return `/api/staff/players/${encodeURIComponent(id)}/raw`;
}
