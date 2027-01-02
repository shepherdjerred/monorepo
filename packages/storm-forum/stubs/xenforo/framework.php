<?php

namespace XF\Cli {
    class App extends \XF\App {}

    class Runner
    {
        protected function registerCommands(\Symfony\Component\Console\Application $console): void {}
    }
}

namespace XF\Cli\Command {
    abstract class AbstractCommand extends \Symfony\Component\Console\Command\Command {}
}

namespace XF\Install {
    class App extends \XF\App {}

    class Helper
    {
        public function __construct(\XF\App $app) {}

        /** @return bool */
        public function isInstalled() {}
    }
}

namespace XF\Pub {
    class App extends \XF\App {}
}

namespace XF\AddOn {
    class Manager
    {
        /** @return AddOn|null */
        public function getById(string $id) {}
    }

    class AddOn
    {
        /** @return bool */
        public function canInstall() {}

        /** @return bool */
        public function canUpgrade() {}
    }

    abstract class AbstractSetup
    {
        /** @return \XF\Db\SchemaManager */
        protected function schemaManager() {}

        /** @return \XF\Db\AbstractAdapter */
        protected function db() {}
    }

    trait StepRunnerInstallTrait {}

    trait StepRunnerUpgradeTrait {}

    trait StepRunnerUninstallTrait {}
}

namespace XF\Criteria {
    class UserCriteria
    {
        public function isMatched(\XF\Entity\User $user): bool {}
    }
}

namespace XF\Db {
    /** Bound parameters are a scalar for one placeholder or a list for several. */
    abstract class AbstractAdapter
    {
        /**
         * @param scalar|list<scalar|null>|null $params
         * @return AbstractStatement
         */
        public function query(string $query, $params = []) {}

        /**
         * @param scalar|list<scalar|null>|null $params
         * @return mixed
         */
        public function fetchOne(string $query, $params = []) {}

        /**
         * @param scalar|list<scalar|null>|null $params
         * @return array<string, mixed>|false
         */
        public function fetchRow(string $query, $params = []) {}

        /**
         * @param scalar|list<scalar|null>|null $params
         * @return list<array<string, mixed>>
         */
        public function fetchAll(string $query, $params = []) {}

        /**
         * @param array<string, mixed> $values
         * @param scalar|list<scalar|null>|null $params
         * @return int
         */
        public function update(string $table, array $values, string $where, $params = []) {}

        /**
         * @param scalar|list<scalar|null>|null $params
         * @return int
         */
        public function delete(string $table, string $where, $params = []) {}

        public function beginTransaction(): void {}

        public function commit(): void {}

        public function rollback(): void {}

        public function rollbackAll(): void {}

        /** @return bool */
        public function inTransaction() {}
    }

    abstract class AbstractStatement
    {
        /** @return int */
        public function rowsAffected() {}
    }

    class SchemaManager
    {
        /** @param callable(Schema\Create): mixed $definition */
        public function createTable(string $table, callable $definition): void {}

        public function dropTable(string $table): void {}
    }
}

namespace XF\Db\Schema {
    class Create
    {
        /** @return Column */
        public function addColumn(string $name, string $type, ?int $length = null) {}

        public function addPrimaryKey(string $column): void {}

        public function addUniqueKey(string $column): void {}
    }

    class Column
    {
        /** @return $this */
        public function unsigned() {}
    }
}

namespace XF\Http {
    class Request
    {
        /**
         * @param array<string, mixed> $input
         * @param array<string, mixed> $files
         * @param array<string, mixed> $cookies
         * @param array<string, mixed> $server
         */
        public function __construct(\XF\InputFilterer $filterer, array $input, array $files, array $cookies, array $server) {}

        public function exists(string $key): bool {}

        /**
         * @param 'str' $type
         * @return string
         */
        public function filter(string $key, $type) {}

        /** @return mixed */
        public function getCookie(string $name) {}

        public function set(string $key, mixed $value): void {}

        /** @return mixed */
        public function getServer(string $key) {}

        /** @return string */
        public function getRoutePath() {}
    }

    class Response
    {
        /** @param array<string, string> $headers */
        public function setHeaders(array $headers): void {}

        public function setCookie(string $name, string|false $value, int $lifetime = 0): void {}

        public function setCookieRaw(string $name, string $value, int $lifetime, string $path, string $domain, bool $secure, bool $httpOnly, string $sameSite): void {}

        /** @return mixed */
        public function contentType(?string $type = null, ?string $charset = null) {}
    }
}

namespace XF\Job {
    class Manager
    {
        /** @param array<string, mixed> $params */
        public function enqueueUnique(string $key, string $class, array $params = [], bool $manual = true): void {}

        /** @return array<int, mixed> */
        public function getManualEnqueued() {}

        /** @return JobResult|null */
        public function runById(int $id, mixed $maxRunTime) {}
    }

    class JobResult
    {
        public const RESULT_FAILED = 'failed';

        /** @var string */
        public $result;

        /** @var int|null */
        public $continueDate;
    }
}

namespace XF\Mail {
    class Mailer
    {
        /** @return Mail */
        public function newMail() {}

        /** @return \Symfony\Component\Mailer\Transport\TransportInterface */
        public function getDefaultTransport() {}
    }
}

namespace XF\Template {
    class Templater
    {
        /**
         * @param array<string, mixed> $params
         * @return string
         */
        public function renderTemplate(string $template, array $params = []) {}

        /**
         * @param array<string, mixed> $arguments
         * @return string
         */
        public function renderMacro(string $template, string $name, array $arguments = []) {}
    }
}

namespace XF\Util {
    class File
    {
        /** @return bool */
        public static function validateZipEntryNames(\ZipArchive $zip) {}
    }

    class Xml
    {
        /** @return \SimpleXMLElement */
        public static function open(string $xml) {}

        /** @return \SimpleXMLElement */
        public static function openFile(string $file) {}
    }
}
