<?php

namespace XF\Authentication {
    abstract class AbstractAuth
    {
        /** @return bool */
        public function hasPassword() {}
    }
}

namespace XF\ForumType {
    abstract class AbstractHandler
    {
        /** @return string */
        public function getDefaultThreadType(\XF\Entity\Forum $forum) {}
    }
}

namespace XF\Repository {
    use XF\Entity\Style;
    use XF\Entity\StyleProperty;
    use XF\Entity\StylePropertyMap;
    use XF\Entity\User;
    use XF\Mvc\Entity\Finder;

    class OptionRepository
    {
        public function updateOption(string $name, mixed $value): void {}
    }

    class PermissionRepository
    {
        /** @return array<string, array<string, mixed>> */
        public function getPermissionsGrouped() {}
    }

    class ReactionRepository
    {
        public function rebuildReactionCache(): void {}

        public function rebuildReactionSpriteCache(): void {}

        public function reactToContent(int $reactionId, string $contentType, int $contentId, User $reactUser, bool $publish = true): void {}
    }

    class StyleRepository
    {
        /** @return int */
        public function getSelectedStyleIdForUser(User $user) {}

        public function triggerStyleDataRebuild(): void {}
    }

    class StylePropertyRepository
    {
        /** @return array<string, StyleProperty> */
        public function getEffectivePropertiesInStyle(Style $style) {}

        /** @return Finder<StylePropertyMap> */
        public function findPropertyMapInStyle(Style $style) {}

        /** @param array<string, mixed> $values */
        public function updatePropertyValues(Style $style, array $values): void {}
    }

    class ThreadRepository
    {
        public function rebuildThreadPostPositions(int $threadId): void {}

        public function rebuildThreadUserPostCounters(int $threadId): void {}
    }

    class UserRepository
    {
        /** @return User */
        public function getGuestUser() {}

        /** @return User */
        public function setupBaseUser() {}
    }

    class UserGroupPromotionRepository
    {
        public function updatePromotionsForUser(User $user): void {}
    }
}

namespace XF\Service {
    /**
     * @phpstan-import-type RepositoryMap from \XF\App
     * @phpstan-import-type ServiceMap from \XF\App
     */
    abstract class AbstractService
    {
        /** @var \XF\App */
        protected $app;

        public function __construct(\XF\App $app) {}

        /** @return \XF\Db\AbstractAdapter */
        protected function db() {}

        /** @return \XF\Mvc\Entity\Manager */
        protected function em() {}

        /**
         * @template TName of key-of<RepositoryMap>
         * @param TName $identifier
         * @return RepositoryMap[TName]
         */
        protected function repository($identifier) {}

        /**
         * @template TName of key-of<ServiceMap>
         * @param TName $class
         * @param mixed ...$arguments
         * @return ServiceMap[TName]
         */
        protected function service($class, ...$arguments) {}
    }

    class UpdatePermissionsService extends AbstractService
    {
        public function setUserGroup(?\XF\Entity\UserGroup $group): void {}

        public function setContent(string $type, int $id): void {}

        /** @param array<string, array<string, string>> $values */
        public function updatePermissions(array $values): void {}
    }
}

namespace XF\Service\Attachment {
    class PreparerService extends \XF\Service\AbstractService
    {
        /**
         * @param array<string, mixed> $extra
         * @return \XF\Entity\AttachmentData
         */
        public function insertDataFromFile(\XF\FileWrapper $file, int $userId, array $extra = []) {}
    }
}

namespace XF\Service\Node {
    class RebuildNestedSetService extends \XF\Service\AbstractService
    {
        public function rebuildNestedSetInfo(): void {}
    }
}

namespace XF\Service\Style {
    class ArchiveImportService extends \XF\Service\AbstractService
    {
        /**
         * @param mixed $errors
         * @param-out mixed $errors
         * @return bool
         */
        public function validateArchive(&$errors = null) {}

        /** @return string */
        public function getXmlFile() {}
    }

    class ExportService extends \XF\Service\AbstractService
    {
        public const EXPORT_VERSION_ID = 0;

        /** @return \DOMDocument */
        public function exportToXml() {}
    }

    class ImportService extends \XF\Service\AbstractService
    {
        public function setArchiveImporter(ArchiveImportService $importer): void {}

        public function setOverwriteStyle(\XF\Entity\Style $style): void {}

        public function isValidXml(\SimpleXMLElement $document, mixed &$error = null): bool {}

        public function isValidConfiguration(\SimpleXMLElement $document, mixed &$errors = null): bool {}

        /** @return \XF\Entity\Style */
        public function importFromXml(\SimpleXMLElement $document) {}
    }
}

namespace XF\Service\StyleProperty {
    class RebuildService extends \XF\Service\AbstractService
    {
        public function rebuildFullPropertyMap(): void {}
    }
}

namespace XF\Service\Thread {
    class CreatorService extends \XF\Service\AbstractService
    {
        public function setContent(string $title, string $message): void {}

        public function setDiscussionState(string $state): void {}

        public function setIsAutomated(): void {}

        public function validate(mixed &$errors = null): bool {}

        /** @return \XF\Entity\Thread */
        public function save() {}
    }

    class DeleterService extends \XF\Service\AbstractService
    {
        /**
         * @param 'soft'|'hard' $type
         * @return bool
         */
        public function delete($type, string $reason = '') {}
    }

    class ReplierService extends \XF\Service\AbstractService
    {
        public function setMessage(string $message): void {}

        public function setIsAutomated(): void {}

        /** @return \XF\Entity\Post */
        public function save() {}
    }
}

namespace XF\Service\User {
    use XF\Entity\User;

    class AvatarService extends \XF\Service\AbstractService
    {
        public function logIp(bool $logIp): void {}

        public function logChange(bool $logChange): void {}

        public function silentRunning(bool $silent): void {}

        public function setImage(string $file): bool {}

        /** @return bool */
        public function updateAvatar() {}
    }

    class MergeService extends \XF\Service\AbstractService
    {
        /** @return $this */
        public function setSource(User $source) {}

        /** @return $this */
        public function setTarget(User $target) {}

        /** @return User|null */
        public function getSource() {}

        /** @return User|null */
        public function getTarget() {}

        /**
         * @param int|float $maxRunTime
         * @return \XF\ContinuationResult
         */
        public function merge($maxRunTime = 0) {}

        /** @return void */
        protected function stepPreMerge() {}

        /** @return void */
        protected function stepFinalizeMerge() {}
    }

    class UserGroupChangeService extends \XF\Service\AbstractService
    {
        /** @param list<int> $groupIds */
        public function addUserGroupChange(int $userId, string $key, array $groupIds): void {}
    }
}

namespace XF {
    class ContinuationResult
    {
        /** @return bool */
        public function isCompleted() {}

        /** @return array<string, mixed> */
        public function getContinueData() {}
    }
}
