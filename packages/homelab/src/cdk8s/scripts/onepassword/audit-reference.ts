/** One place that consumes a 1Password item or one of its fields. */
export type AuditReference = {
  vault?: string;
  item: string;
  field?: string;
  jsonPath?: string;
  sectionId?: string;
  fieldId?: string;
  access?: "operator" | "onepassword" | "target";
  source: string;
  wholeItem?: boolean;
  managed?: boolean;
  optional?: boolean;
};
