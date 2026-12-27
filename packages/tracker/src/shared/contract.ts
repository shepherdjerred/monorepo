import type { AppRouter as ServerRouter } from "#server/router.ts";
import {
  ActorSchema as BaseActorSchema,
  ActorMetadataSchema as BaseActorMetadataSchema,
} from "./actor.ts";
import {
  StateTypeSchema as StateType,
  IssueKindSchema as IssueKindEnum,
  UrgencySchema as UrgencyEnum,
  ImpactSchema as ImpactEnum,
  EffortSchema as EffortEnum,
  FilterIssueKindSchema as FilterIssueKindEnum,
  FilterUrgencySchema as FilterUrgencyEnum,
  FilterImpactSchema as FilterImpactEnum,
  FilterEffortSchema as FilterEffortEnum,
  IdentifierSchema as Identifier,
  TeamKeySchema as TeamKey,
  CreateIssueSchema as CreateIssue,
  UpdateIssueSchema as UpdateIssue,
  BulkUpdateIssuesSchema as BulkUpdateIssues,
  IssueListSchema as IssueList,
  DueDateSchema as DueDate,
  ViewParamsSchema as ViewParams,
  CreateViewSchema as CreateView,
  UpdateViewSchema as UpdateView,
} from "./schema.ts";
import type { CLIENT_REQUEST_ID_HEADER as ClientRequestIdHeader } from "./live-updates.ts";
import {
  LiveChangeSchema as BaseLiveChangeSchema,
  LiveMessageSchema as BaseLiveMessageSchema,
} from "./live-updates.ts";
import {
  BacklinkEntityKindSchema as BaseBacklinkEntityKindSchema,
  BacklinkItemSchema as BaseBacklinkItemSchema,
  BacklinkMatchReasonSchema as BaseBacklinkMatchReasonSchema,
  BacklinksResultSchema as BaseBacklinksResultSchema,
  MentionsInputSchema as BaseMentionsInputSchema,
  MentionSourceResultSchema as BaseMentionSourceResultSchema,
  MentionSourceStatusSchema as BaseMentionSourceStatusSchema,
} from "./mentions.ts";
import type { z } from "zod";
import {
  ForumKindSchema as BaseForumKindSchema,
  ForumEmojiSchema as BaseForumEmojiSchema,
  ForumIdentifierSchema as BaseForumIdentifierSchema,
  ForumPostIdOrIdentifierSchema as BaseForumPostIdOrIdentifierSchema,
  ForumSortSchema as BaseForumSortSchema,
  ForumListSchema as BaseForumListSchema,
  ForumReferenceSchema as BaseForumReferenceSchema,
  CreateForumPostSchema as BaseCreateForumPostSchema,
  UpdateForumPostSchema as BaseUpdateForumPostSchema,
  ReplyForumSchema as BaseReplyForumSchema,
  UpdateForumReplySchema as BaseUpdateForumReplySchema,
  DeleteForumReplySchema as BaseDeleteForumReplySchema,
  ResolveForumSchema as BaseResolveForumSchema,
  ReopenForumSchema as BaseReopenForumSchema,
  PinForumSchema as BasePinForumSchema,
  AcceptForumReplySchema as BaseAcceptForumReplySchema,
  ClaimForumNoticeSchema as BaseClaimForumNoticeSchema,
  HandoffForumNoticeSchema as BaseHandoffForumNoticeSchema,
  VoteForumSchema as BaseVoteForumSchema,
  ReactForumSchema as BaseReactForumSchema,
  SubscribeForumSchema as BaseSubscribeForumSchema,
  MarkForumReadSchema as BaseMarkForumReadSchema,
  ForumIssueLinkSchema as BaseForumIssueLinkSchema,
  PromoteForumToIssueSchema as BasePromoteForumToIssueSchema,
  ForumInboxSchema as BaseForumInboxSchema,
} from "./forum.ts";

export const ForumKindSchema = BaseForumKindSchema.clone();
export const ForumEmojiSchema = BaseForumEmojiSchema.clone();
export const ForumIdentifierSchema = BaseForumIdentifierSchema.clone();
export const ForumPostIdOrIdentifierSchema =
  BaseForumPostIdOrIdentifierSchema.clone();
export const ForumSortSchema = BaseForumSortSchema.clone();
export const ForumListSchema = BaseForumListSchema.clone();
export const ForumReferenceSchema = BaseForumReferenceSchema.clone();
export const CreateForumPostSchema = BaseCreateForumPostSchema.clone();
export const UpdateForumPostSchema = BaseUpdateForumPostSchema.clone();
export const ReplyForumSchema = BaseReplyForumSchema.clone();
export const UpdateForumReplySchema = BaseUpdateForumReplySchema.clone();
export const DeleteForumReplySchema = BaseDeleteForumReplySchema.clone();
export const ResolveForumSchema = BaseResolveForumSchema.clone();
export const ReopenForumSchema = BaseReopenForumSchema.clone();
export const PinForumSchema = BasePinForumSchema.clone();
export const AcceptForumReplySchema = BaseAcceptForumReplySchema.clone();
export const ClaimForumNoticeSchema = BaseClaimForumNoticeSchema.clone();
export const HandoffForumNoticeSchema = BaseHandoffForumNoticeSchema.clone();
export const VoteForumSchema = BaseVoteForumSchema.clone();
export const ReactForumSchema = BaseReactForumSchema.clone();
export const SubscribeForumSchema = BaseSubscribeForumSchema.clone();
export const MarkForumReadSchema = BaseMarkForumReadSchema.clone();
export const ForumIssueLinkSchema = BaseForumIssueLinkSchema.clone();
export const PromoteForumToIssueSchema = BasePromoteForumToIssueSchema.clone();
export const ForumInboxSchema = BaseForumInboxSchema.clone();

export type AppRouter = ServerRouter & { readonly __wireContract?: never };
export type ActorEnvelope = z.infer<typeof BaseActorSchema>;
export const ActorSchema = BaseActorSchema.clone();
export const ActorMetadataSchema = BaseActorMetadataSchema.clone();
export const StateTypeSchema = StateType.clone();
export const IssueKindSchema = IssueKindEnum.clone();
export const UrgencySchema = UrgencyEnum.clone();
export const ImpactSchema = ImpactEnum.clone();
export const EffortSchema = EffortEnum.clone();
export const FilterIssueKindSchema = FilterIssueKindEnum.clone();
export const FilterUrgencySchema = FilterUrgencyEnum.clone();
export const FilterImpactSchema = FilterImpactEnum.clone();
export const FilterEffortSchema = FilterEffortEnum.clone();
export type IssueKind = z.infer<typeof IssueKindEnum>;
export type Urgency = z.infer<typeof UrgencyEnum>;
export type Impact = z.infer<typeof ImpactEnum>;
export type Effort = z.infer<typeof EffortEnum>;
export type FilterIssueKind = z.infer<typeof FilterIssueKindEnum>;
export type FilterUrgency = z.infer<typeof FilterUrgencyEnum>;
export type FilterImpact = z.infer<typeof FilterImpactEnum>;
export type FilterEffort = z.infer<typeof FilterEffortEnum>;
export const IdentifierSchema = Identifier.clone();
export const TeamKeySchema = TeamKey.clone();
export const CreateIssueSchema = CreateIssue.clone();
export const UpdateIssueSchema = UpdateIssue.clone();
export const BulkUpdateIssuesSchema = BulkUpdateIssues.clone();
export const IssueListSchema = IssueList.clone();
export const DueDateSchema = DueDate.clone();
export const ViewParamsSchema = ViewParams.clone();
export const CreateViewSchema = CreateView.clone();
export const UpdateViewSchema = UpdateView.clone();
export type DueDate = z.infer<typeof DueDate>;
export type ViewParams = z.infer<typeof ViewParams>;
export const LiveChangeSchema = BaseLiveChangeSchema.clone();
export const LiveMessageSchema = BaseLiveMessageSchema.clone();
/** Its literal type makes the compiler hold it equal to the server's value. */
export const CLIENT_REQUEST_ID_HEADER: typeof ClientRequestIdHeader =
  "x-tracker-request-id";
export type LiveChange = z.infer<typeof BaseLiveChangeSchema>;
export type LiveMessage = z.infer<typeof BaseLiveMessageSchema>;
export const BacklinkEntityKindSchema = BaseBacklinkEntityKindSchema.clone();
export const BacklinkItemSchema = BaseBacklinkItemSchema.clone();
export const BacklinkMatchReasonSchema = BaseBacklinkMatchReasonSchema.clone();
export const BacklinksResultSchema = BaseBacklinksResultSchema.clone();
export const MentionsInputSchema = BaseMentionsInputSchema.clone();
export const MentionSourceResultSchema = BaseMentionSourceResultSchema.clone();
export const MentionSourceStatusSchema = BaseMentionSourceStatusSchema.clone();
export type BacklinkEntityKind = z.infer<typeof BaseBacklinkEntityKindSchema>;
export type BacklinkItem = z.infer<typeof BaseBacklinkItemSchema>;
export type BacklinkMatchReason = z.infer<typeof BaseBacklinkMatchReasonSchema>;
export type BacklinksResult = z.infer<typeof BaseBacklinksResultSchema>;
export type MentionsInput = z.input<typeof BaseMentionsInputSchema>;
export type MentionSourceResult = z.infer<typeof BaseMentionSourceResultSchema>;
export type MentionSourceStatus = z.infer<typeof BaseMentionSourceStatusSchema>;
