<?php

namespace XF;

/**
 * The maps give each short name the class it resolves to, so a misspelt name is
 * an error and a lookup returns a concrete type.
 *
 * @phpstan-type RepositoryMap array{
 *     'XF:Option': Repository\OptionRepository,
 *     'XF:Permission': Repository\PermissionRepository,
 *     'XF:Reaction': Repository\ReactionRepository,
 *     'XF:Style': Repository\StyleRepository,
 *     'XF:StyleProperty': Repository\StylePropertyRepository,
 *     'XF:Thread': Repository\ThreadRepository,
 *     'XF:User': Repository\UserRepository,
 *     'XF:UserGroupPromotion': Repository\UserGroupPromotionRepository,
 * }
 * @phpstan-type ServiceMap array{
 *     'Storm\Forum:Configuration': \Storm\Forum\Service\Configuration,
 *     'Storm\Forum:MinecraftLinks': \Storm\Forum\Service\MinecraftLinks,
 *     'Storm\Forum:OwnedStyles': \Storm\Forum\Service\OwnedStyles,
 *     'Storm\Forum:Preferences': \Storm\Forum\Service\Preferences,
 *     'Storm\Forum:SeasonPolicy': \Storm\Forum\Service\SeasonPolicy,
 *     'XF:Attachment\Preparer': Service\Attachment\PreparerService,
 *     'XF:Node\RebuildNestedSet': Service\Node\RebuildNestedSetService,
 *     'XF:Style\ArchiveImport': Service\Style\ArchiveImportService,
 *     'XF:Style\Export': Service\Style\ExportService,
 *     'XF:Style\Import': Service\Style\ImportService,
 *     'XF:StyleProperty\Rebuild': Service\StyleProperty\RebuildService,
 *     'XF:Thread\Creator': Service\Thread\CreatorService,
 *     'XF:Thread\Deleter': Service\Thread\DeleterService,
 *     'XF:Thread\Replier': Service\Thread\ReplierService,
 *     'XF:UpdatePermissions': Service\UpdatePermissionsService,
 *     'XF:User\Avatar': Service\User\AvatarService,
 *     'XF:User\Merge': Service\User\MergeService,
 *     'XF:User\UserGroupChange': Service\User\UserGroupChangeService,
 * }
 * @phpstan-import-type EntityMap from Mvc\Entity\Manager
 * @implements \ArrayAccess<string, mixed>
 */
class App implements \ArrayAccess
{
    public function start(): void {}

    /** @return Mvc\Entity\Manager */
    public function em() {}

    /** @return Db\AbstractAdapter */
    public function db() {}

    /** @return DataRegistry */
    public function registry() {}

    /** @return Options */
    public function options() {}

    /** @return Container */
    public function container() {}

    /** @return Http\Request */
    public function request() {}

    /** @return Http\Response */
    public function response() {}

    /** @return Template\Templater */
    public function templater() {}

    /** @return Job\Manager */
    public function jobManager() {}

    /** @return AddOn\Manager */
    public function addOnManager() {}

    /** @return Mail\Mailer */
    public function mailer() {}

    /** @return Mvc\Router */
    public function router(string $type) {}

    /** @return Style */
    public function style(int $id) {}

    /**
     * @template TName of key-of<EntityMap>
     * @param TName $shortName
     * @return EntityMap[TName]|null
     */
    public function find($shortName, int|string $id) {}

    /**
     * @template TName of key-of<EntityMap>
     * @param TName $shortName
     * @return Mvc\Entity\Finder<EntityMap[TName]>
     */
    public function finder($shortName) {}

    /**
     * @template TName of key-of<RepositoryMap>
     * @param TName $identifier
     * @return RepositoryMap[TName]
     */
    public function repository($identifier) {}

    /**
     * @template TName of key-of<ServiceMap>
     * @param TName $class
     * @param mixed ...$arguments
     * @return ServiceMap[TName]
     */
    public function service($class, ...$arguments) {}

    /**
     * @template TController of Mvc\Controller
     * @param class-string<TController>|'Storm\Forum:Portal' $class
     * @return ($class is 'Storm\Forum:Portal' ? \Storm\Forum\Pub\Controller\Portal : TController)
     */
    public function controller($class, Http\Request $request) {}

    /**
     * @param 'XF:User' $class
     * @param array<mixed> $criteria
     * @return Criteria\UserCriteria
     */
    public function criteria($class, array $criteria) {}

    public function offsetExists(mixed $offset): bool {}

    public function offsetGet(mixed $offset): mixed {}

    public function offsetSet(mixed $offset, mixed $value): void {}

    public function offsetUnset(mixed $offset): void {}
}

class Container
{
    public function isCached(string $key): bool {}
}

class DataRegistry
{
    public function __construct(Db\AbstractAdapter $db) {}

    /** @return mixed */
    public function get(string $key) {}

    public function set(string $key, mixed $value): void {}

    public function delete(string $key): void {}
}

class FileWrapper
{
    public function __construct(string $filePath, string $fileName) {}
}

class InputFilterer {}

/**
 * Board options are magic properties.
 *
 * @property string $boardUrl
 * @property int $defaultStyleId
 * @property array<string, mixed> $emailTransport
 * @property array<string, mixed> $extraCaptchaKeys
 * @property array<string, mixed> $registrationSetup
 */
class Options
{
    public function __get(string $name): mixed {}

    public function __set(string $name, mixed $value): void {}
}

class PrintableException extends \Exception {}

/** @implements \ArrayAccess<string, mixed> */
class Style implements \ArrayAccess
{
    /** @return mixed */
    public function getPropertyVariation(string $name, string $variation) {}

    public function offsetExists(mixed $offset): bool {}

    public function offsetGet(mixed $offset): mixed {}

    public function offsetSet(mixed $offset, mixed $value): void {}

    public function offsetUnset(mixed $offset): void {}
}
