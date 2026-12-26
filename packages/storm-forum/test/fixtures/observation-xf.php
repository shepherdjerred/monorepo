<?php

declare(strict_types=1);

// Synthetic protocol fixture: XF bootstrap closes existing output buffers.
// This contains no licensed application code and never connects to a database.

namespace {
    final class XF
    {
        public static string $version = '';

        public static function start(string $root): void
        {
            while (ob_get_level() > 0) {
                ob_end_clean();
            }
        }
        public static function setupApp(string $class): object
        {
            return new class {
                public function start(): void {}
                public function registry(): object
                {
                    return new class {
                        public function get(string $key): bool
                        {
                            return $key === 'stormForumConfigured';
                        }
                    };
                }
                public function options(): object
                {
                    return (object) ['defaultStyleId' => 13];
                }
                public function addOnManager(): object
                {
                    return new class {
                        public function getById(string $id): object
                        {
                            return new class {
                                public function canInstall(): bool
                                {
                                    return false;
                                }
                                public function canUpgrade(): bool
                                {
                                    return false;
                                }
                            };
                        }
                    };
                }
                public function db(): object
                {
                    return new class {
                        public function fetchOne(string $query, ?int $styleId = null): int|string|false
                        {
                            if ($query === 'SELECT 1') {
                                return 1;
                            }
                            if ($styleId === 13 && str_starts_with($query, 'SELECT COUNT(*) FROM xf_template_map ')) {
                                // A database driver returns a count as an int or as text.
                                $count = json_decode((string) getenv('FIXTURE_TEMPLATE_COUNT'), true, 2, JSON_THROW_ON_ERROR);
                                return is_int($count) || is_string($count) ? $count : false;
                            }
                            if ($query !== "SELECT version_string FROM xf_addon WHERE addon_id = 'XF'") {
                                throw new \RuntimeException('Observation attempted an unexpected query.');
                            }
                            return \XF::$version;
                        }
                    };
                }
            };
        }
    }

    // The smoke test passes the version the release's own policy names.
    XF::$version = (string) getenv('FIXTURE_XENFORO_VERSION');
}

namespace XF\Install {
    final class Helper
    {
        public function __construct(object $app) {}
        public function isInstalled(): bool
        {
            return true;
        }
    }
}
