<?php

namespace XF\Entity;

use XF\Mvc\Entity\Entity;

/**
 * @property int $attachment_id
 * @property int $content_id
 * @property string $content_type
 * @property bool $unassociated
 * @property AttachmentData|null $Data
 */
class Attachment extends Entity
{
    /** @return bool */
    public function canView() {}
}

/**
 * @property int $data_id
 * @property int $file_size
 * @property int $thumbnail_width
 * @property int $width
 */
class AttachmentData extends Entity
{
    /** @return string */
    public function getAbstractedDataPath() {}
}

/**
 * @property string $allow_index
 * @property string $allowed_watch_notifications
 * @property bool $count_messages
 * @property bool $find_new
 * @property string $forum_type_id
 * @property int $node_id
 * @property string $title
 * @property \XF\ForumType\AbstractHandler $TypeHandler
 */
class Forum extends Entity
{
    /** @return bool */
    public function canView() {}

    /** @return bool */
    public function canCreateThread() {}

    /** @return bool */
    public function rebuildLastPost() {}
}

/**
 * @property int $display_order
 * @property bool $enabled
 * @property string $navigation_id
 * @property string $navigation_type_id
 * @property string $parent_navigation_id
 * @property array<string, mixed> $type_config
 */
class Navigation extends Entity
{
    /** @return Phrase */
    public function getMasterPhrase() {}
}

/**
 * @property bool $display_in_list
 * @property int $node_id
 * @property string $node_type_id
 * @property int $parent_node_id
 * @property string $title
 * @property Forum|null $Data
 */
class Node extends Entity {}

class Option extends Entity {}

/** @property string $phrase_text */
class Phrase extends Entity {}

/**
 * @property int $attach_count
 * @property string $message
 * @property int $position
 * @property int $post_date
 * @property int $post_id
 * @property int $reaction_score
 * @property array<int, int> $reactions
 * @property int $thread_id
 * @property int $user_id
 * @property string $username
 */
class Post extends Entity {}

/**
 * @property bool $active
 * @property string $emoji_shortname
 * @property int $reaction_score
 * @property \Stringable $title
 */
class Reaction extends Entity
{
    /** @return Phrase */
    public function getMasterPhrase() {}
}

/**
 * @property bool $enable_variations
 * @property int $parent_id
 * @property int $style_id
 * @property string $title
 * @property bool $user_selectable
 */
class Style extends Entity {}

/**
 * @property bool $has_variations
 * @property string $property_name
 * @property mixed $property_value
 */
class StyleProperty extends Entity
{
    /** @return mixed */
    public function getVariationValue(string $variation) {}
}

class StylePropertyGroup extends Entity {}

/** @property StyleProperty $Property */
class StylePropertyMap extends Entity {}

/**
 * @property int $style_id
 * @property string $template
 * @property string $title
 * @property string $type
 */
class Template extends Entity {}

/**
 * @property bool $discussion_open
 * @property string $discussion_state
 * @property int $first_post_id
 * @property int $node_id
 * @property int $reply_count
 * @property int $thread_id
 * @property string $title
 * @property int $user_id
 * @property Post|null $FirstPost
 * @property Forum|null $Forum
 */
class Thread extends Entity
{
    /** @return bool */
    public function canView() {}

    /** @return bool */
    public function canReply() {}

    /** @return bool */
    public function rebuildCounters() {}
}

/**
 * `storm_minecraft_player` is the getter Storm\Forum\Entity\User adds.
 * Source of `security_lock`: Xon/XenForo2-PasswordTools (MIT).
 *
 * @property int $alerts_unviewed
 * @property int $avatar_date
 * @property int $conversations_unread
 * @property string $email
 * @property bool $is_admin
 * @property bool $is_banned
 * @property bool $is_moderator
 * @property bool $is_staff
 * @property int $last_activity
 * @property int $message_count
 * @property int $register_date
 * @property list<int> $secondary_group_ids
 * @property string $security_lock
 * @property array<string, mixed>|null $storm_minecraft_player
 * @property int $style_id
 * @property string $style_variation
 * @property int $user_group_id
 * @property int $user_id
 * @property string $user_state
 * @property string $username
 * @property UserAuth $Auth
 * @property UserProfile|null $Profile
 */
class User extends Entity
{
    public function canChangeStyle(mixed &$error = null): bool {}

    public function canViewFullProfile(): bool {}

    public function hasPermission(string $group, string $permission): bool {}

    public function isMemberOf(int $userGroupId): bool {}

    /** @return string|null */
    public function getAvatarUrl(string $size, ?string $forceType = null, bool $canonical = false) {}
}

/** @property int $user_id */
class UserAuth extends Entity
{
    /** @return \XF\Authentication\AbstractAuth */
    public function getAuthenticationHandler() {}

    /**
     * @param string $password
     * @return bool
     */
    public function authenticate($password) {}

    public function setPassword(string $password): void {}

    public function setNoPassword(): void {}
}

/**
 * @property string $provider
 * @property string $provider_key
 * @property int $user_id
 */
class UserConnectedAccount extends Entity {}

/**
 * Source: Xon/XenForo2-WarningImprovements (MIT).
 *
 * @property int $user_id
 */
class UserBan extends Entity {}

class UserGroup extends Entity {}

/** @property array<mixed> $user_criteria */
class UserGroupPromotion extends Entity {}

/**
 * Sources: OpenXBL/OpenXBL-XenForo (MIT) for the links, the local database for the date.
 *
 * @property array<string, mixed> $connected_accounts
 * @property int $password_date
 * @property int $user_id
 */
class UserProfile extends Entity {}

class Widget extends Entity {}

/**
 * @property array<string, mixed> $options
 * @property string $provider_id
 */
class ConnectedAccountProvider extends Entity {}
