import { MediaError } from "#application/errors.ts";

export type PlexBindingReason =
  | "missing_binding"
  | "binding_changed"
  | "scope_changed"
  | "ownership_changed"
  | "compensation_fence_active"
  | "series_pack_publication_pending"
  | "wrong_server"
  | "wrong_section"
  | "incomplete_inventory"
  | "ambiguous_item"
  | "unsupported_media_parts"
  | "unresolved_identity"
  | "unresolved_numbering"
  | "metadata_changed"
  | "verification_expired"
  | "inaccessible"
  | "reconciliation_required";

export class PlexBindingProtection extends MediaError {
  constructor(readonly reason: PlexBindingReason) {
    super(reason, "Plex binding verification required", 409);
  }
}
