<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

if (!class_exists(ErrorBoundary::class)) {
    require_once __DIR__ . '/ErrorBoundary.php';
}
if (!class_exists(HistoryRecords::class)) {
    require_once __DIR__ . '/HistoryRecords.php';
}
if (!class_exists(RequiredFile::class)) {
    require_once __DIR__ . '/RequiredFile.php';
}

final class Configuration extends \XF\Service\AbstractService
{
    private array $map = [];

    public function apply(array $manifest, string $stage): void
    {
        ErrorBoundary::run(__METHOD__, function () use ($manifest, $stage): void {
            $this->map = $this->app->registry()->get('stormForumMap') ?: [];
            $db = $this->db();
            $db->beginTransaction();
            try {
                $this->groups($manifest);
                $this->owner($stage);
                $this->nodes($manifest);
                $this->hideEmptyInstallerForums();
                $this->reactions($manifest);
                $this->options($manifest, $stage);
                $this->widgets($manifest);
                $this->navigation();
                $this->app->registry()->set('stormForumMap', $this->map);
                $this->app->registry()->set('stormForumConfigured', $manifest['schemaVersion']);
                $db->commit();
            } catch (\Throwable $e) {
                $db->rollback();
                throw $e;
            }
            $this->app->jobManager()->enqueueUnique('stormPermissions', 'XF:PermissionRebuild');
        }, __FILE__, __LINE__);
    }

    private function managed(string $key, string $type): \XF\Mvc\Entity\Entity
    {
        if (isset($this->map[$key])) {
            $entity = $this->em()->find($type, HistoryRecords::id($this->map[$key]) ?? 0);
            if (!$entity) {
                throw new \RuntimeException("Managed entity missing: {$key}");
            }
            return $entity;
        }
        return $this->em()->create($type);
    }

    private function remember(string $key, \XF\Mvc\Entity\Entity $entity): void
    {
        $this->map[$key] = $entity->getEntityId();
    }

    /** The native ID of a managed record; the stored map can hold it as a string of digits. */
    private function managedId(string $key): int
    {
        return HistoryRecords::id($this->map[$key] ?? null) ?? throw new \RuntimeException("Managed ID missing: {$key}");
    }

    private function permissions(int $groupId, array $values, ?int $nodeId = null): void
    {
        // XF silently ignores misspelled permission IDs. Check every managed ID first.
        $available = $this->repository('XF:Permission')->getPermissionsGrouped();
        foreach ($values as $group => $permissions) {
            foreach ($permissions as $permission => $_) {
                if (!isset($available[$group][$permission])) {
                    throw new \RuntimeException("Unknown XenForo permission: {$group}.{$permission}");
                }
            }
        }
        $group = $this->em()->find('XF:UserGroup', $groupId);
        if ($group === null) {
            throw new \RuntimeException("Managed user group missing: {$groupId}");
        }
        $service = $this->service('XF:UpdatePermissions');
        $service->setUserGroup($group);
        if ($nodeId !== null) {
            $service->setContent('node', $nodeId);
        }
        $service->updatePermissions($values);
    }

    private function groups(array $manifest): void
    {
        $trusted = $this->managed('group:trusted', 'XF:UserGroup');
        $trusted->title = 'Established Members';
        $trusted->display_style_priority = 5;
        $trusted->save();
        $this->remember('group:trusted', $trusted);
        // "unset" allows the established secondary group to grant permissions;
        // a global "deny" would override its grants permanently.
        $this->permissions(2, [
            'general' => ['submitWithoutApproval' => 'unset', 'editSignature' => 'unset'],
            'conversation' => ['start' => 'unset', 'receive' => 'allow'],
            'profilePost' => ['post' => 'unset', 'comment' => 'unset'],
        ]);
        $this->permissions($this->managedId('group:trusted'), [
            'general' => ['submitWithoutApproval' => 'allow', 'editSignature' => 'allow'],
            'conversation' => ['start' => 'allow'],
            'profilePost' => ['post' => 'allow', 'comment' => 'allow'],
        ]);
        foreach ([3, 4] as $staffId) {
            $this->permissions($staffId, ['general' => ['submitWithoutApproval' => 'allow', 'requireTfa' => 'allow', 'cleanSpam' => 'allow', 'stormViewStaffStats' => 'allow']]);
        }
        $promotion = $this->managed('promotion:trusted', 'XF:UserGroupPromotion');
        $promotion->title = 'The Storm: established member';
        $promotion->active = true;
        $promotion->user_criteria = [
            ['rule' => 'messages_posted', 'data' => ['messages' => $manifest['registration']['approvedPosts']]],
            ['rule' => 'registered_days', 'data' => ['days' => $manifest['registration']['accountAgeHours'] / 24]],
        ];
        $promotion->extra_user_group_ids = [$trusted->user_group_id];
        $promotion->save();
        $this->remember('promotion:trusted', $promotion);
    }

    private function owner(string $stage): void
    {
        if ($stage !== 'prod') {
            return;
        }
        // This is the same reviewed account identity guarded by storm:accounts.
        // An is_admin bit alone does not guarantee admin group permissions.
        $owner = $this->em()->find('XF:User', 1);
        if (!$owner || !$owner->is_admin || strtolower($owner->username) !== 'jerred'
            || $owner->email === '' || $owner->user_state !== 'valid') {
            throw new \RuntimeException('Production forum owner identity is not verified.');
        }
        if (!$owner->isMemberOf(3)) {
            $this->service('XF:User\UserGroupChange')->addUserGroupChange($owner->user_id, 'storm-owner', [3]);
        }
    }

    private function nodes(array $manifest): void
    {
        foreach ($manifest['nodes'] as $order => $definition) {
            $key = 'node:' . $definition['key'];
            $node = $this->managed($key, 'XF:Node');
            $node->title = $definition['title'];
            if (isset($definition['description'])) {
                $node->description = $definition['description'];
            }
            $node->node_type_id = $definition['type'];
            $node->node_name = $definition['key'];
            $node->parent_node_id = isset($definition['parent']) ? $this->map['node:' . $definition['parent']] : 0;
            $node->display_order = ($order + 1) * 10;
            $data = $node->getDataRelationOrDefault();
            if ($definition['type'] === 'Forum') {
                $data->forum_type_id = ($definition['article'] ?? false) === true ? 'article' : 'discussion';
                $data->count_messages = $definition['countMessages'] ?? true;
                $private = in_array($definition['access'], ['author-staff', 'staff'], true);
                $data->find_new = !$private;
                $data->allow_index = $private ? 'deny' : 'allow';
                $data->allowed_watch_notifications = $private ? 'none' : 'all';
            }
            $node->save();
            // New parents start with lft/rgt = 0. Materialize the native tree before
            // creating their children so XF can validate the parent relationship.
            $this->service('XF:Node\RebuildNestedSet', 'XF:Node', ['parentField' => 'parent_node_id'])->rebuildNestedSetInfo();
            $this->remember($key, $node);
            if ($definition['type'] !== 'Forum') {
                continue;
            }
            $id = $this->managedId($key);
            $access = $definition['access'];
            if (in_array($access, ['public', 'announcements'], true)) {
                $this->permissions(1, ['forum' => ['viewAttachment' => 'content_allow']], $id);
            }
            if ($access === 'public') {
                foreach ([2, $this->managedId('group:trusted')] as $groupId) {
                    $this->permissions($groupId, ['forum' => ['postThread' => 'content_allow', 'postReply' => 'content_allow']], $id);
                }
            }
            if ($access === 'author-staff') {
                // The native viewOthers gate protects thread queries, search and attachments.
                // Reset inherited grants at this node; staff can explicitly grant them back.
                $this->permissions(1, ['general' => ['viewNode' => 'reset']], $id);
                $this->permissions(2, ['forum' => ['viewOthers' => 'reset']], $id);
                $this->permissions($this->managedId('group:trusted'), ['forum' => ['viewOthers' => 'reset']], $id);
                foreach ([3, 4] as $staffId) {
                    $this->permissions($staffId, ['general' => ['viewNode' => 'content_allow'], 'forum' => ['viewOthers' => 'content_allow']], $id);
                }
            } elseif ($access === 'staff') {
                foreach ([1, 2, $this->managedId('group:trusted')] as $groupId) {
                    $this->permissions($groupId, ['general' => ['viewNode' => 'reset']], $id);
                }
                foreach ([3, 4] as $staffId) {
                    $this->permissions($staffId, ['general' => ['viewNode' => 'content_allow']], $id);
                }
            } elseif ($access === 'announcements') {
                foreach ([1, 2, $this->managedId('group:trusted')] as $groupId) {
                    $this->permissions($groupId, ['forum' => ['postThread' => 'reset']], $id);
                }
                foreach ([3, 4] as $staffId) {
                    $this->permissions($staffId, ['forum' => ['postThread' => 'content_allow']], $id);
                }
            }
        }
    }

    private function hideEmptyInstallerForums(): void
    {
        $category = $this->em()->find('XF:Node', 1);
        $forum = $this->em()->find('XF:Node', 2);
        if (!$category || !$forum || $category->title !== 'Main category' || $forum->title !== 'Main forum'
            || $category->node_type_id !== 'Category' || $forum->node_type_id !== 'Forum' || $forum->parent_node_id !== 1
            || $this->db()->fetchOne('SELECT COUNT(*) FROM xf_thread WHERE node_id = 2')
            || $this->db()->fetchOne('SELECT COUNT(*) FROM xf_node WHERE parent_node_id IN (1, 2) AND node_id <> 2')) {
            return;
        }
        $category->display_in_list = false;
        $category->save();
        $forum->display_in_list = false;
        if ($forum->Data) {
            $forum->Data->allow_index = 'deny';
            $forum->Data->save();
        }
        $forum->save();
        foreach ([1, 2] as $nodeId) {
            $this->permissions(1, ['general' => ['viewNode' => 'reset']], $nodeId);
        }
    }

    private function options(array $manifest, string $stage): void
    {
        $url = $manifest['stages'][$stage]['url'];
        $updates = [
            'boardTitle' => $manifest['title'], 'boardUrl' => $url,
            'boardDescription' => $manifest['description'] ?? '',
            'indexRoute' => 'storm-home/', 'useFriendlyUrls' => true,
            'defaultEmailAddress' => $manifest['sender'], 'contactEmailAddress' => $manifest['sender'],
            'registrationTimer' => $manifest['registration']['timerSeconds'],
            'registrationSetup' => ['enabled' => false, 'emailConfirmation' => true, 'moderation' => false, 'requireDob' => false, 'minimumAge' => 13],
            'captcha' => 'Turnstile', 'jobRunTrigger' => 'cron',
            'adminRequireTfa' => true,
            'attachmentMaxFileSize' => $manifest['attachmentLimitKiB'],
            'attachmentMaxPerMessage' => 10,
            'registrationCheckDnsBl' => ['check' => 1, 'action' => 'moderate', 'projectHoneyPotKey' => ''],
            'floodCheckLength' => 30, 'floodCheckLengthDiscussion' => 180,
            'maxContentSpamMessages' => 5,
            'stopForumSpam' => ['enabled' => true, 'denyThreshold' => 3, 'moderateThreshold' => 1, 'frequencyCutOff' => 5, 'lastSeenCutOff' => 7, 'hashEmail' => true, 'submitRejections' => false, 'apiKey' => false],
        ];
        $repository = $this->repository('XF:Option');
        foreach ($updates as $key => $value) {
            if (!$this->em()->find('XF:Option', $key)) {
                throw new \RuntimeException("Unknown option: {$key}");
            }
            $repository->updateOption($key, $value);
        }
    }

    private function reactions(array $manifest): void
    {
        // Keep native Like's ID and existing votes. Other classic types receive stable managed IDs.
        foreach ($manifest['reactions'] as $order => $definition) {
            $key = 'reaction:' . $definition['key'];
            $reaction = $definition['key'] === 'like' ? $this->em()->find('XF:Reaction', 1) : $this->managed($key, 'XF:Reaction');
            if (!$reaction) {
                throw new \RuntimeException('Native Like reaction missing');
            }
            $reaction->bulkSet(['emoji_shortname' => $definition['emoji'], 'image_url' => '', 'image_url_2x' => '', 'sprite_mode' => false,
                'reaction_score' => $definition['score'], 'display_order' => ($order + 1) * 10, 'active' => true]);
            $reaction->save();
            $phrase = $reaction->getMasterPhrase();
            $phrase->phrase_text = $definition['title'];
            $phrase->save();
            $this->remember($key, $reaction);
        }
        // Retire the five stock extras, retaining their IDs, labels and existing votes.
        // Leave independently installed/customized reactions untouched.
        foreach ([2 => ':heart_eyes:', 3 => ':rofl:', 4 => ':astonished:', 5 => ':slight_frown:', 6 => ':rage:'] as $id => $emoji) {
            $reaction = $this->em()->find('XF:Reaction', $id);
            if ($reaction && $reaction->emoji_shortname === $emoji && $reaction->active) {
                $reaction->active = false;
                $reaction->save();
            }
        }
        $this->repository('XF:Reaction')->rebuildReactionCache();
        $this->repository('XF:Reaction')->rebuildReactionSpriteCache();
    }

    private function widgets(array $manifest): void
    {
        $widget = $this->managed('widget:recent', 'XF:Widget');
        $widget->widget_key = 'storm_recent_threads';
        $widget->definition_id = 'new_threads';
        $widget->options = ['limit' => 5, 'node_ids' => array_values(array_map(fn($node) => $this->map['node:' . $node['key']], array_filter($manifest['nodes'], fn($node) => $node['type'] === 'Forum' && in_array($node['access'], ['public','announcements'], true))))];
        $widget->save();
        $phrase = $widget->getMasterPhrase();
        $phrase->phrase_text = 'Recent discussions';
        $phrase->save();
        $this->remember('widget:recent', $widget);
    }

    private function navigation(): void
    {
        // storm-theme/navigation.json is the tab list every Storm site renders. The
        // forum manages the Storm tabs from it; XenForo owns the native entries.
        $navigation = RequiredFile::jsonArray('/opt/storm-theme/navigation.json');
        if (($navigation['schemaVersion'] ?? null) !== 1 || !is_array($navigation['tabs'] ?? null)) {
            throw new \RuntimeException('Unsupported Storm navigation in /opt/storm-theme/navigation.json');
        }
        foreach (array_values($navigation['tabs']) as $index => $tab) {
            if (($tab['native'] ?? false) === true) {
                continue;
            }
            if (isset($tab['items'])) {
                throw new \RuntimeException('Managed Storm tabs cannot have menus: ' . $tab['id']);
            }
            $link = isset($tab['forumRoute']) ? "{{ link('" . $tab['forumRoute'] . "') }}" : $tab['href'];
            if (!isset($tab['forumRoute']) && !str_starts_with($link, 'https://')) {
                throw new \RuntimeException('Managed Storm tabs link to a route or an https URL: ' . $tab['id']);
            }
            $nav = $this->em()->find('XF:Navigation', $tab['id']) ?: $this->em()->create('XF:Navigation');
            $nav->navigation_id = $tab['id'];
            $nav->parent_navigation_id = '';
            $nav->display_order = $index + 1;
            $nav->enabled = true;
            $nav->navigation_type_id = 'basic';
            $nav->type_config = ['link' => $link, 'display_condition' => '', 'extra_attributes' => []];
            $phrase = $nav->getMasterPhrase();
            $phrase->phrase_text = $tab['title'];
            $nav->save();
            $phrase->save();
        }
    }
}
