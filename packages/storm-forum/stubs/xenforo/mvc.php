<?php

namespace XF\Mvc {
    /**
     * @phpstan-import-type EntityMap from Entity\Manager
     * @phpstan-import-type RepositoryMap from \XF\App
     * @phpstan-import-type ServiceMap from \XF\App
     */
    abstract class Controller
    {
        /** @var \XF\App */
        protected $app;

        /** @var \XF\Http\Request */
        protected $request;

        /** @return \XF\App */
        public function app() {}

        /** @return \XF\Options */
        public function options() {}

        /** @return Entity\Manager */
        public function em() {}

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
         * @param string|array<string, string> $key
         * @param 'str'|'uint'|'bool'|null $type
         * @return ($key is array ? array<string, mixed> : ($type is 'str' ? string : ($type is 'uint' ? non-negative-int : bool)))
         */
        public function filter($key, $type = null) {}

        /** @return int */
        public function filterPage() {}

        /** @return bool */
        public function isPost() {}

        /**
         * Source: lw-addons/XenForo2-SelfAccountDelete (MIT).
         *
         * @param 'XF:Login' $name
         * @return \XF\ControllerPlugin\Login
         */
        public function plugin(string $name) {}

        /**
         * @param array<string, mixed> $parameters
         * @return string
         */
        public function buildLink(string $link, mixed $data = null, array $parameters = []) {}

        /**
         * @param array<string, mixed> $params
         * @return Reply\View
         */
        public function view(string $viewClass, string $templateName, array $params = []) {}

        /** @return Reply\Error */
        public function error(string $error, int $code = 200) {}

        /** @return Reply\Error */
        public function notFound() {}

        /** @return Reply\Error */
        public function noPermission(mixed $message = null) {}

        /** @return Reply\Exception */
        public function exception(Reply\AbstractReply $reply) {}

        /** @return Reply\Redirect */
        public function redirect(string $url) {}

        /** @return Reply\Redirect */
        public function redirectPermanently(string $url) {}

        /**
         * @param class-string<Controller> $controller
         * @return Reply\Reroute
         */
        public function rerouteController($controller, string $action) {}

        public function assertValidCsrfToken(string $token): void {}

        public function assertValidPage(int $page, int $perPage, int $total, string $linkType): void {}
    }

    /**
     * Route parameters are magic properties, null when the route has none.
     *
     * @property int|string|null $page
     * @property int|string|null $provider_id
     * @property int|string|null $thread_id
     * @property int|string|null $user_id
     */
    class ParameterBag
    {
        public function __get(string $name): mixed {}
    }

    class Router
    {
        /**
         * @param array<string, mixed> $parameters
         * @return string
         */
        public function buildLink(string $link, mixed $data = null, array $parameters = []) {}
    }

    class View
    {
        /** @var array<string, mixed> */
        protected $params;
    }
}

namespace XF\Mvc\Reply {
    abstract class AbstractReply
    {
        /** @return int */
        public function getResponseCode() {}

        /** @return string */
        public function getResponseType() {}

        public function setResponseType(string $type): void {}
    }

    class Error extends AbstractReply {}

    class Exception extends \Exception {}

    class Redirect extends AbstractReply
    {
        /** @return string */
        public function getUrl() {}
    }

    class Reroute extends AbstractReply {}

    class View extends AbstractReply
    {
        /** @return mixed */
        public function getParam(string $key) {}

        /** @param array<string, mixed> $params */
        public function setParams(array $params): void {}

        /** @return string */
        public function getTemplateName() {}

        public function setTemplateName(string $name): void {}
    }
}

namespace XF\Mvc\Entity {
    /**
     * @template-covariant TEntity of Entity
     * @implements \IteratorAggregate<int|string, TEntity>
     */
    class ArrayCollection implements \Countable, \IteratorAggregate
    {
        /** @param array<int|string, TEntity> $entities */
        public function __construct(array $entities) {}

        public function count(): int {}

        /** @return \Traversable<int|string, TEntity> */
        public function getIterator(): \Traversable {}

        /**
         * @param callable(TEntity): bool $filter
         * @return self<TEntity>
         */
        public function filter(callable $filter) {}

        /** @return array<int|string, TEntity> */
        public function toArray() {}
    }

    /** Columns, getters and relations are magic properties of each entity. */
    abstract class Entity
    {
        public function __get(string $name): mixed {}

        public function __set(string $name, mixed $value): void {}

        /** @return \XF\App */
        protected function app() {}

        /** @return int|string */
        public function getEntityId() {}

        /** @param array<string, mixed> $values */
        public function bulkSet(array $values): void {}

        public function setOption(string $name, mixed $value): void {}

        /** @return bool */
        public function save() {}

        /** @return bool */
        public function delete() {}

        /** @return bool */
        public function isUpdate() {}

        /** @param list<string> $columns */
        public function isChanged(array $columns): bool {}

        /** @return Structure */
        public static function getStructure(Structure $structure) {}

        /** @return void */
        protected function _preSave() {}

        /** @return void */
        protected function _postSave() {}

        /** @return void */
        protected function _postDelete() {}
    }

    /** @template TEntity of Entity */
    class Finder
    {
        /**
         * @param string|array<string, mixed> $condition
         * @param mixed $operator the value when the operator is left out
         * @return $this
         */
        public function where($condition, $operator = null, mixed $value = null) {}

        /**
         * @param 'ASC'|'DESC' $direction
         * @return $this
         */
        public function order(string $field, $direction = 'ASC') {}

        /**
         * @param string|list<string> $relations
         * @return $this
         */
        public function with($relations) {}

        /** @return $this */
        public function limitByPage(int $page, int $perPage) {}

        /** @return int */
        public function total() {}

        /** @return ArrayCollection<TEntity> */
        public function fetch() {}

        /** @return TEntity|null */
        public function fetchOne() {}
    }

    /**
     * @phpstan-type EntityMap array{
     *     'XF:Attachment': \XF\Entity\Attachment,
     *     'XF:ConnectedAccountProvider': \XF\Entity\ConnectedAccountProvider,
     *     'XF:Forum': \XF\Entity\Forum,
     *     'XF:Navigation': \XF\Entity\Navigation,
     *     'XF:Node': \XF\Entity\Node,
     *     'XF:Option': \XF\Entity\Option,
     *     'XF:Post': \XF\Entity\Post,
     *     'XF:Reaction': \XF\Entity\Reaction,
     *     'XF:Style': \XF\Entity\Style,
     *     'XF:StyleProperty': \XF\Entity\StyleProperty,
     *     'XF:StylePropertyGroup': \XF\Entity\StylePropertyGroup,
     *     'XF:Template': \XF\Entity\Template,
     *     'XF:Thread': \XF\Entity\Thread,
     *     'XF:User': \XF\Entity\User,
     *     'XF:UserConnectedAccount': \XF\Entity\UserConnectedAccount,
     *     'XF:UserGroup': \XF\Entity\UserGroup,
     *     'XF:UserGroupPromotion': \XF\Entity\UserGroupPromotion,
     *     'XF:Widget': \XF\Entity\Widget,
     * }
     */
    class Manager
    {
        /**
         * @template TName of key-of<EntityMap>
         * @param TName $shortName
         * @param list<string> $with
         * @return EntityMap[TName]|null
         */
        public function find($shortName, int|string $id, array $with = []) {}

        /**
         * @template TName of key-of<EntityMap>
         * @param TName $shortName
         * @return EntityMap[TName]
         */
        public function create($shortName) {}

        public function clearEntityCache(): void {}
    }

    class Structure
    {
        /** @var array<string, mixed> */
        public $getters;
    }
}
